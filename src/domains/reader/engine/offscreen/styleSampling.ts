/**
 * Base-style sampling for the offscreen extraction pass — the pure half of
 * `offscreen-renderer`.
 *
 * The renderer's job is to drive epub.js; deciding what a book's *body*
 * font size and line height actually are is a measurement problem with no
 * I/O in it, so it lives here where it can be reasoned about (and tested)
 * against a plain document instead of a live rendition.
 *
 * The reader scales a book by `target / baseFontSize`, so the measurement
 * is only as good as its agreement with what the reader scales. Three
 * things follow, and each was a way two books ended up at different sizes
 * on the same setting:
 *
 *  - It measures CSS px — the resolved `font-size`, which already folds in
 *    every `62.5%`/`em`/`rem` cascade a publisher ships. That is the very
 *    quantity the root scale multiplies. (It used to measure the canvas ink
 *    height of each paragraph's own text, which depends on WHICH GLYPHS the
 *    paragraph happens to contain: at one and the same 16px, a paragraph
 *    with no descenders read 13, plain prose 16, Chinese 17 and anything
 *    with an accented capital 18 — in a font that was not the book's, since
 *    the canvas lives in the host document.)
 *  - It measures where the text IS: the element each text node sits in, not
 *    the paragraph around it. Converted books routinely leave `<p>` at the
 *    default and size the text in a `<span>` inside, and plenty of books
 *    have no `<p>` at all.
 *  - It expects the document in the reader's NEUTRAL presentation
 *    (`applyNeutralPresentation`), and records sizes relative to the root it
 *    finds there — so the result is a property of the book, not of the
 *    device's default font size.
 *
 * Sizes accumulate into a size→volume histogram across the WHOLE book, and
 * the dominant style is the size that carried the most characters —
 * headings, footnotes, captions and front matter lose to the body text by
 * volume, which is exactly the intent. Nothing is filtered by length or by
 * tag to get there: a filter that drops short paragraphs drops verse and
 * dialogue with them, and volume already does the job.
 */
import { REFERENCE_ROOT_PX } from '../epubTheming';

/**
 * size (CSS px at a {@link REFERENCE_ROOT_PX} root, 2dp) → how much text was
 * set at it, and the line height that text was set on (summed per
 * character, so the mean is weighted the same way the size is).
 */
export type StyleAccumulator = Map<number, { charCount: number; lineHeightVolume: number }>;

/**
 * Zero-delay macrotask scheduler for epub.js queues (see QueueInternals).
 *
 * epub.js runs every queued task on a requestAnimationFrame tick, and one
 * `rendition.display()` crosses its queue several times — so each chapter of
 * the extraction loop pays multiple frame-lengths of pure idle (measured
 * ~40% of extraction wall time on Chromium, more on WebKit, on the Alice
 * fixture). Nothing this pipeline renders is ever painted, so frame
 * alignment buys nothing here. A MessageChannel macrotask (setTimeout(0) is
 * clamped to 4ms when chained) keeps queue tasks running back-to-back while
 * still yielding to the event loop for iframe load events. The LIVE reader
 * keeps the default rAF tick: it paints, and frame batching is correct there.
 */
export function createZeroDelayTick(): {
  tick: (this: unknown, callback: (time: number) => void) => void;
  dispose: () => void;
} {
  const channel = new MessageChannel();
  const pending: Array<() => void> = [];
  channel.port1.onmessage = () => pending.shift()?.();
  return {
    tick: (callback) => {
      pending.push(() => callback(performance.now()));
      channel.port2.postMessage(null);
    },
    dispose: () => {
      channel.port1.close();
      channel.port2.close();
    },
  };
}

/**
 * ONE measuring canvas for the whole extraction pass. The helpers below run
 * per sampled paragraph per chapter, so a canvas per call would mean tens of
 * thousands of canvases + 2D contexts for a 300-section book; the context is
 * stateless between calls (every call sets `font` before measuring), so a
 * single shared one is equivalent. Created lazily and cached (null = 2D
 * unavailable).
 */
let measureContext: CanvasRenderingContext2D | null | undefined;

export function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureContext === undefined) {
    measureContext = document.createElement('canvas').getContext('2d');
  }
  return measureContext;
}

/** The canvas `font` shorthand for an element's resolved style. */
export function fontStringOf(computedStyle: CSSStyleDeclaration): string {
  return `${computedStyle.fontWeight} ${computedStyle.fontSize} ${computedStyle.fontFamily}`;
}

/**
 * Line height in px. An explicit `line-height` is authoritative; `normal`
 * resolves to the font's own bounding box, which is what the browser would
 * lay the line out at.
 */
export function getCanvasLineHeight(
  computedStyle: CSSStyleDeclaration,
  context: CanvasRenderingContext2D | null
): number {
  if (computedStyle.lineHeight !== 'normal') {
    return parseFloat(computedStyle.lineHeight);
  }

  if (!context) return 0;

  // Reconstruct the exact font string (e.g., "400 16px Times")
  context.font = fontStringOf(computedStyle);

  // Measure a standard character
  const metrics = context.measureText('M');

  // Calculate total pixel height based on font bounding box
  // Note: fontBoundingBox is supported in all modern browsers
  return metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
}

/**
 * Per-chapter cap on resolved-style reads. A chapter holding fewer
 * text-bearing elements than this is read in full; a longer one is sampled
 * evenly along its length. The answer wanted is which size carries the MOST
 * text, across a whole book of chapters, so a couple of hundred evenly
 * spread reads per chapter decide it as surely as reading every element —
 * and a book that makes every verse its own element (a 500-section study
 * Bible) has thousands of them per chapter.
 */
export const MAX_SAMPLED_ELEMENTS = 250;
/**
 * Text inside these is never body text, however much of it there is:
 * metadata containers, and ruby annotations — in a fully annotated book the
 * readings carry several letters per base character, so by volume the
 * ANNOTATION size would win and the book would be scaled to it.
 */
const NON_BODY_SELECTOR = 'aside, nav, footer, rt, rp';
/**
 * How many letters of an alphabetic text one Han character stands for. The
 * same sentence takes three to four times as many letters in English or in
 * pinyin, so counting both as one let the small translation or pinyin line
 * under each paragraph of a bilingual book outweigh its Chinese body.
 */
const HAN_VOLUME = 4;
const HAN_CHAR_RE = /\p{Script=Han}/gu;

/** How much text a string holds, in alphabetic letters. */
function textVolume(text: string): number {
  const han = text.match(HAN_CHAR_RE);
  if (!han) return text.length;
  // A supplementary-plane character is two code units and still one character.
  const hanUnits = han.reduce((units, char) => units + char.length, 0);
  return text.length - hanUnits + han.length * HAN_VOLUME;
}

/** `line-height: normal` when there is no canvas to ask the font. */
const FALLBACK_LINE_HEIGHT_RATIO = 1.2;
/** Fractional part of the golden ratio: `(n * this) % 1` never settles into a short cycle. */
const GOLDEN_FRACTION = 0.6180339887498949;

/**
 * Samples the text sizes of a single document/chapter and adds them to the
 * global accumulator.
 *
 * The document must already be in the reader's neutral presentation; see the
 * module header.
 */
export function accumulateChapterStyles(
  doc: Document,
  win: Window,
  accumulator: StyleAccumulator,
  context: CanvasRenderingContext2D | null = getMeasureContext()
): void {
  if (!doc.body) return;

  // Sizes are recorded relative to the root this document resolved, so a
  // device whose default font is not 16px records the same book the same.
  const rootPx = parseFloat(win.getComputedStyle(doc.documentElement).fontSize);
  if (!(rootPx > 0)) return;
  const toReference = REFERENCE_ROOT_PX / rootPx;

  // Pass 1 — how much text each element holds DIRECTLY, in document order.
  // Nothing but the text is touched here, so it can afford to cover the
  // whole chapter: a paragraph broken up by inline markup is several text
  // nodes and still one entry, and where the text really sits (a <span>
  // inside the <p>) is the entry that gets it.
  const volumes = new Map<Element, number>();
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // Whitespace-only nodes are source indentation, not text.
    const charCount = textVolume((node.nodeValue ?? '').trim());
    if (charCount === 0) continue;

    const holder = node.parentElement;
    if (!holder) continue;

    volumes.set(holder, (volumes.get(holder) ?? 0) + charCount);
  }
  const holders = [...volumes];

  // `line-height: normal` is a property of the font, and a chapter is set in
  // a handful of fonts: ask the canvas once per font, not once per element
  // (asking per element was this pass's largest single cost on a long
  // chapter).
  const normalLineHeights = new Map<string, number>();
  const lineHeightOf = (computedStyle: CSSStyleDeclaration): number => {
    if (computedStyle.lineHeight !== 'normal') return getCanvasLineHeight(computedStyle, context);
    const font = fontStringOf(computedStyle);
    let lineHeight = normalLineHeights.get(font);
    if (lineHeight === undefined) {
      lineHeight = getCanvasLineHeight(computedStyle, context);
      normalLineHeights.set(font, lineHeight);
    }
    return lineHeight;
  };

  // Pass 2 — resolve styles, at most MAX_SAMPLED_ELEMENTS of them. A chapter
  // over the cap is cut into equal blocks and ONE element is read per block,
  // so the sample spans the chapter instead of stopping partway (a prefix
  // of a single-file book is its title page, copyright notice and contents).
  // The position inside each block walks around rather than staying fixed,
  // so regular markup — speaker/speech, verse/refrain — cannot fall in step
  // with the blocks and hide one of its halves.
  const stride = Math.ceil(holders.length / MAX_SAMPLED_ELEMENTS);
  for (let start = 0, block = 0; start < holders.length; start += stride, block++) {
    const offset = Math.floor(((block * GOLDEN_FRACTION) % 1) * stride);
    const [holder, volume] = holders[Math.min(start + offset, holders.length - 1)];
    if (holder.closest(NON_BODY_SELECTOR)) continue;

    const computedStyle = win.getComputedStyle(holder);
    const fontPx = parseFloat(computedStyle.fontSize);
    if (!(fontPx > 0)) continue;

    let lineHeight = lineHeightOf(computedStyle);
    if (!(lineHeight > 0)) lineHeight = fontPx * FALLBACK_LINE_HEIGHT_RATIO;

    // Two decimals keeps a real difference (13.33 vs 13.5) and still folds
    // float noise from long em cascades into one bucket.
    const size = Math.round(fontPx * toReference * 100) / 100;
    // Each element stands for its whole block, which keeps a sampled chapter
    // weighing what it would have weighed read in full.
    const charCount = volume * stride;

    const existing = accumulator.get(size) || { charCount: 0, lineHeightVolume: 0 };
    existing.charCount += charCount;
    existing.lineHeightVolume += lineHeight * toReference * charCount;
    accumulator.set(size, existing);
  }
}

/**
 * Evaluates the global accumulator to find the mathematically dominant
 * style: the size that carried the most CHARACTERS (one long body paragraph
 * outweighs a run of short captions), with the mean line height that text
 * was set on.
 */
export function calculateDominantStyle(
  accumulator: StyleAccumulator
): { fontSize: number; lineHeight: number } | null {
  if (accumulator.size === 0) return null;

  let dominantSize = 0;
  let maxVolume = -1;

  for (const [size, data] of accumulator.entries()) {
    if (data.charCount > maxVolume) {
      maxVolume = data.charCount;
      dominantSize = size;
    }
  }

  const dominantData = accumulator.get(dominantSize)!;

  return {
    fontSize: dominantSize,
    lineHeight: dominantData.lineHeightVolume / dominantData.charCount,
  };
}
