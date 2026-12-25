/**
 * PinyinGeometryEngine — the pure pinyin geometry pass.
 *
 * Code-point SAFE by construction (CH-1): pinyin-pro returns one entry per
 * Unicode CODE POINT while DOM Range offsets count UTF-16 CODE UNITS, so the
 * loop iterates code points and advances a parallel code-unit cursor. The
 * Han test is the full `\p{Script=Han}` property — Ext-B+ astral characters
 * included.
 *
 * pinyin-pro is loaded lazily (it is a sizable dictionary) but TYPED
 * against the real package types (CH-11). No store imports, no epubjs
 * imports: callers inject nothing but DOM nodes and offsets, so this module
 * is trivially unit-testable.
 */
import type { PinyinPosition } from '@domains/chinese/types';
import { applyPolyphonicOverrides } from './polyphonic';

/**
 * The Han test (CH-1): the full Unicode script property, NOT the BMP block
 * range `[一-鿿]` — Ext-B+ characters (e.g. U+20000 𠀀) are surrogate
 * PAIRS in UTF-16 and invisible to a per-code-unit block test. Apply to one
 * CODE POINT at a time (no /g state).
 */
export const HAN_RE = /\p{Script=Han}/u;

type PinyinFn = typeof import('pinyin-pro').pinyin;

let pinyinFn: PinyinFn | null = null;

/** Lazily load pinyin-pro (idempotent). */
export async function ensurePinyin(): Promise<void> {
  if (!pinyinFn) {
    pinyinFn = (await import('pinyin-pro')).pinyin;
  }
}

/**
 * Per-code-point pinyin for `text` (tone symbols). Requires
 * {@link ensurePinyin} to have resolved — synchronous on purpose so the
 * geometry loop never awaits between DOM reads.
 *
 * pinyin-pro segments the text and disambiguates most polyphonic (多音字)
 * characters by context, but its phrase dictionary leaves a curated tail
 * wrong; {@link applyPolyphonicOverrides} corrects those against the
 * context-word rules (Simplified + Traditional). Both layers operate on the
 * SAME per-code-point alignment, so the geometry loop indexing is unchanged.
 */
export function getPinyin(text: string): string[] {
  if (!pinyinFn) {
    throw new Error('Pinyin module not loaded. Call ensurePinyin() first.');
  }
  const codePoints = Array.from(unifyHan(text));
  const seams = findWordSeams(codePoints);
  const joined = codePoints.filter((_, i) => !seams.has(i)).join('');
  const base = pinyinFn(joined, { type: 'array', toneType: 'symbol' });
  const readings = applyPolyphonicOverrides(joined, base);
  if (seams.size === 0) return readings;
  let next = 0;
  return codePoints.map((_, i) => (seams.has(i) ? '' : readings[next++]));
}

const IGNORABLE_RE = /\p{Default_Ignorable_Code_Point}/u;
const INVISIBLE_ONLY_RE = /^\p{Default_Ignorable_Code_Point}+$/u;
const SOURCE_SPACE_RE = /[ \t\r\n]/;

/**
 * Indices of the code points that sit inside a Chinese word without being
 * part of it: invisible characters (zero-width space, soft hyphen, variation
 * selector) and the whitespace of a line the source file wraps between two
 * Han characters. Left in, they cut 银行 into 银 and 行.
 */
function findWordSeams(codePoints: string[]): Set<number> {
  const seams = new Set<number>();
  for (let i = 0; i < codePoints.length; i++) {
    if (IGNORABLE_RE.test(codePoints[i])) {
      seams.add(i);
      continue;
    }
    if (!SOURCE_SPACE_RE.test(codePoints[i])) continue;
    let end = i;
    while (end < codePoints.length && SOURCE_SPACE_RE.test(codePoints[end])) end++;
    const wrapped =
      codePoints.slice(i, end).includes('\n') &&
      HAN_RE.test(codePoints[i - 1] ?? '') &&
      HAN_RE.test(codePoints[end] ?? '');
    if (wrapped) for (let at = i; at < end; at++) seams.add(at);
    i = end - 1;
  }
  return seams;
}

/**
 * Han code points outside the unified blocks that merely duplicate a unified
 * character: Kangxi radicals (U+2F00, the ⼈ of a PDF-converted book) and
 * compatibility ideographs (U+F900, U+2F800).
 */
const HAN_COMPAT_RE = /[\u2f00-\u2fdf\uf900-\ufaff\u{2f800}-\u{2fa1f}]/gu;

/**
 * `text` with compatibility Han folded to the unified character, which is
 * the only form the pinyin dictionary knows. Each of them folds to exactly
 * one code point, so per-code-point alignment is kept.
 */
function unifyHan(text: string): string {
  return text.replace(HAN_COMPAT_RE, (char) => char.normalize('NFKC'));
}

/**
 * Per-node readings cache: the reading pass (pinyin-pro segmentation +
 * polyphonic overrides) is pure string work over text that never changes for
 * a given node — only its GEOMETRY moves on relocation / resize. The cache
 * lets remeasure passes (every page turn and scroll-settle) be rect-reads
 * only instead of recomputing readings for the whole chapter. Keyed weakly
 * on the Text node; the entry stores the exact string the readings were
 * computed from, so a node whose displayed text changes (Traditional toggle
 * re-running before the cache was built, a mutated DOM) recomputes instead
 * of serving stale readings. cn→tw is code-point aligned, so both display
 * scripts share one entry (the Simplified source key).
 */
const readingsCache = new WeakMap<
  Text,
  { key: string; source: string; displayed: string; context: ReadingContext; readings: string[] }
>();

/** Text that continues a node's text on the same line, across inline markup. */
export interface ReadingContext {
  before: string;
  after: string;
}

const NO_CONTEXT: ReadingContext = { before: '', after: '' };

/**
 * The aligned per-code-point readings for a node's CURRENT displayed text,
 * cached (see {@link readingsCache}). `pinyinSourceText` carries the
 * Simplified original when the displayed text is Traditional (pinyin-pro is
 * far stronger on Simplified); if the source ever disagrees in code-point
 * count, the displayed text is read instead so the array can never
 * misalign with the rects. `context` is read along with the text, so a word
 * split by inline markup (`<em>银</em>行`) is still disambiguated as a word;
 * only the node's own readings are returned.
 */
export function getNodeReadings(
  textNode: Text,
  pinyinSourceText?: string,
  context: ReadingContext = NO_CONTEXT,
): string[] {
  const displayedText = textNode.nodeValue || '';
  const sourceText = pinyinSourceText ?? displayedText;
  const cached = readingsCache.get(textNode);
  if (
    cached &&
    cached.source === sourceText &&
    cached.displayed === displayedText &&
    cached.context.before === context.before &&
    cached.context.after === context.after
  ) {
    return cached.readings;
  }

  const length = Array.from(displayedText).length;
  const aligned = sourceText === displayedText || Array.from(sourceText).length === length;
  const own = aligned ? sourceText : displayedText;
  const key = `${context.before}\u0000${own}\u0000${context.after}`;

  const start = Array.from(context.before).length;
  const readings =
    cached?.key === key
      ? cached.readings
      : getPinyin(context.before + own + context.after).slice(start, start + length);
  readingsCache.set(textNode, { key, source: sourceText, displayed: displayedText, context, readings });
  return readings;
}

/** One annotated glyph of a node: its text, reading and code-unit offset. */
interface AnnotatedGlyph {
  char: string;
  pinyin: string;
  unit: number;
}

/**
 * The glyphs of a node that carry a reading, for exactly this text and
 * readings array. Remeasures visit every node of the chapter on each page
 * turn, so the per-character split and Han test run once per displayed text.
 */
const glyphCache = new WeakMap<Text, { text: string; readings: string[]; glyphs: AnnotatedGlyph[] }>();

function annotatedGlyphs(textNode: Text, readings: string[]): AnnotatedGlyph[] {
  const text = textNode.nodeValue || '';
  const cached = glyphCache.get(textNode);
  if (cached && cached.text === text && cached.readings === readings) return cached.glyphs;

  const glyphs: AnnotatedGlyph[] = [];
  let unit = 0;
  let cp = 0;
  for (const char of text) {
    const pinyin = readings[cp++];
    // The dictionary echoes a character it has no reading for: an echo is
    // not pinyin, and drawn it would repeat the glyph above itself.
    if (pinyin && HAN_RE.test(char) && !HAN_RE.test(pinyin)) glyphs.push({ char, pinyin, unit });
    unit += char.length;
  }
  glyphCache.set(textNode, { text, readings, glyphs });
  return glyphs;
}

/**
 * Subtrees whose text is code or a control's value, never prose: rewriting
 * a Han font name inside a `<style>` (font-family: "宋体") to the display
 * script would detach the rule from the font it names.
 */
const NON_PROSE_ELEMENTS = new Set(['script', 'style', 'noscript', 'template', 'textarea']);

/** A Han text node of a section, and whether the overlay annotates it. */
export interface HanTextNode {
  node: Text;
  /**
   * False inside `<ruby>`, at any depth: the publisher already set readings
   * there, so the text takes the display script but no second annotation.
   */
  annotate: boolean;
  /** The Han node this one directly continues / is continued by, if any. */
  previous: HanTextNode | null;
  next: HanTextNode | null;
}

/**
 * Elements that do not interrupt a line of text: a word may run through
 * their edges. Every other element edge, `<br>` included, ends the word.
 */
const INLINE_ELEMENTS = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'cite', 'code', 'del', 'dfn', 'em', 'font', 'i', 'ins',
  'kbd', 'mark', 'q', 'rb', 'rbc', 'ruby', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'tspan',
  'tt', 'u', 'var', 'wbr',
]);

/** Ruby parts set beside the line: they neither continue nor end its words. */
const RUBY_ANNOTATION_ELEMENTS = new Set(['rt', 'rtc', 'rp']);

/**
 * Collect the Han text nodes of a section document (the walker half of the
 * pass), in document order. An SVG spine item has no `<body>`; its root
 * element is walked instead.
 */
export function collectHanTextNodes(doc: Document): HanTextNode[] {
  const root: Element | null = doc.body ?? doc.documentElement;
  const found: HanTextNode[] = [];
  // The Han node of the current line the walk has just left, while nothing
  // but inline element edges and ruby annotations has followed it.
  let open: HanTextNode | null = null;
  const visit = (parent: Element, annotate: boolean, onLine: boolean): void => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
        if (!child.nodeValue) continue;
        if (!HAN_RE.test(child.nodeValue)) {
          // A node of nothing but invisible characters does not end the line.
          if (onLine && !INVISIBLE_ONLY_RE.test(child.nodeValue)) open = null;
          continue;
        }
        const entry: HanTextNode = { node: child as Text, annotate, previous: null, next: null };
        if (open && onLine) {
          entry.previous = open;
          open.next = entry;
        }
        found.push(entry);
        if (onLine) open = entry;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const element = child as Element;
        // localName, not tagName: XHTML (XML-parsed) section documents report
        // tagName in source case ('rt'), HTML-parsed ones upper-case it.
        if (NON_PROSE_ELEMENTS.has(element.localName)) continue;
        const besideLine = !onLine || RUBY_ANNOTATION_ELEMENTS.has(element.localName);
        const inline = besideLine || INLINE_ELEMENTS.has(element.localName);
        if (!inline) open = null;
        visit(element, annotate && element.localName !== 'ruby', !besideLine);
        if (!inline) open = null;
      }
    }
  };
  if (root) visit(root, true, true);
  return found;
}

/**
 * Code points of neighboring text read with a node: longer than any phrase
 * in the pinyin dictionary that a split could cut.
 */
const CONTEXT_CODE_POINTS = 8;

/** The text around `entry` on its line, as `sourceOf` gives each node's. */
export function readingContextOf(
  entry: HanTextNode,
  sourceOf: (node: Text) => string,
): ReadingContext {
  let before: string[] = [];
  for (let at = entry.previous; at && before.length < CONTEXT_CODE_POINTS; at = at.previous) {
    before = [...Array.from(sourceOf(at.node)).slice(-CONTEXT_CODE_POINTS), ...before];
  }
  let after: string[] = [];
  for (let at = entry.next; at && after.length < CONTEXT_CODE_POINTS; at = at.next) {
    after = [...after, ...Array.from(sourceOf(at.node)).slice(0, CONTEXT_CODE_POINTS)];
  }
  return {
    before: before.slice(-CONTEXT_CODE_POINTS).join(''),
    after: after.slice(0, CONTEXT_CODE_POINTS).join(''),
  };
}

/** The Han text nodes the overlay annotates (no `<ruby>` content). */
export function findHanTextNodes(doc: Document): Text[] {
  return collectHanTextNodes(doc)
    .filter((entry) => entry.annotate)
    .map((entry) => entry.node);
}

/**
 * The measure half of the geometry pass for ONE text node: one
 * {@link PinyinPosition} per Han code point with a non-empty rect,
 * positioned at the character center in container coordinates (rect +
 * iframe offsets — scrolled-doc mode stacks several section iframes, so
 * each view contributes its own offsets). `readings` is the aligned
 * per-code-point array from {@link getNodeReadings} — computed separately
 * so callers can batch all DOM WRITES (the display-script pass) before any
 * geometry READ, avoiding write/read layout thrash across nodes.
 */
export function measureNodePinyinPositions(
  doc: Document,
  textNode: Text,
  iframeOffset: { top: number; left: number },
  readings: string[],
): PinyinPosition[] {
  const positions: PinyinPosition[] = [];
  const glyphs = annotatedGlyphs(textNode, readings);
  if (glyphs.length === 0) return positions;

  // ONE reusable Range per node: setStart/setEnd per character instead of a
  // fresh Range allocation per glyph (thousands per chapter).
  let range: Range;
  try {
    range = doc.createRange();
  } catch {
    return positions;
  }

  for (const { char, pinyin, unit } of glyphs) {
    try {
      range.setStart(textNode, unit);
      range.setEnd(textNode, unit + char.length);

      const rect = range.getBoundingClientRect();
      // Optimization: Skip if rect has no dimensions
      if (rect.width > 0 && rect.height > 0) {
        positions.push({
          char,
          pinyin,
          // Document-relative top/left via the iframe offsets
          top: rect.top + iframeOffset.top,
          left: rect.left + iframeOffset.left + rect.width / 2, // character center
          width: rect.width,
          height: rect.height,
        });
      }
    } catch {
      // Range errors can happen during rapid updates
    }
  }

  return positions;
}

/**
 * The full geometry pass for ONE text node — readings ({@link
 * getNodeReadings}, cached) then rects ({@link measureNodePinyinPositions}).
 * Kept as the single-node entry point (and the characterization surface);
 * the content processor calls the two halves itself to phase writes before
 * reads across the whole section.
 */
export function collectNodePinyinPositions(
  doc: Document,
  textNode: Text,
  iframeOffset: { top: number; left: number },
  pinyinSourceText?: string,
): PinyinPosition[] {
  const readings = getNodeReadings(textNode, pinyinSourceText);
  return measureNodePinyinPositions(doc, textNode, iframeOffset, readings);
}
