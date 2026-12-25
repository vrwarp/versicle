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
  const unified = unifyHan(text);
  const base = pinyinFn(unified, { type: 'array', toneType: 'symbol' });
  return applyPolyphonicOverrides(unified, base);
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
const readingsCache = new WeakMap<Text, { key: string; readings: string[] }>();

/**
 * The aligned per-code-point readings for a node's CURRENT displayed text,
 * cached (see {@link readingsCache}). `pinyinSourceText` carries the
 * Simplified original when the displayed text is Traditional (pinyin-pro is
 * far stronger on Simplified); if the source ever disagrees in code-point
 * count, the displayed text is read instead so the array can never
 * misalign with the rects.
 */
export function getNodeReadings(textNode: Text, pinyinSourceText?: string): string[] {
  const displayedText = textNode.nodeValue || '';
  const sourceText = pinyinSourceText ?? displayedText;
  const aligned =
    sourceText === displayedText ||
    Array.from(sourceText).length === Array.from(displayedText).length;
  const key = aligned ? sourceText : displayedText;

  const cached = readingsCache.get(textNode);
  if (cached && cached.key === key) return cached.readings;

  const readings = getPinyin(key);
  readingsCache.set(textNode, { key, readings });
  return readings;
}

/**
 * Subtrees whose text is code or a control's value, never prose: rewriting
 * a Han font name inside a `<style>` (font-family: "宋体") to the display
 * script would detach the rule from the font it names.
 */
const NON_PROSE_ELEMENTS = new Set(['script', 'style', 'noscript', 'template', 'textarea']);

/** A Han text node of a section, and whether the overlay annotates it. */
interface HanTextNode {
  node: Text;
  /**
   * False inside `<ruby>`, at any depth: the publisher already set readings
   * there, so the text takes the display script but no second annotation.
   */
  annotate: boolean;
}

/**
 * Collect the Han text nodes of a section document (the walker half of the
 * pass), in document order. An SVG spine item has no `<body>`; its root
 * element is walked instead.
 */
export function collectHanTextNodes(doc: Document): HanTextNode[] {
  const root: Element | null = doc.body ?? doc.documentElement;
  const found: HanTextNode[] = [];
  const visit = (parent: Element, annotate: boolean): void => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
        if (HAN_RE.test(child.nodeValue ?? '')) found.push({ node: child as Text, annotate });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const element = child as Element;
        // localName, not tagName: XHTML (XML-parsed) section documents report
        // tagName in source case ('rt'), HTML-parsed ones upper-case it.
        if (NON_PROSE_ELEMENTS.has(element.localName)) continue;
        visit(element, annotate && element.localName !== 'ruby');
      }
    }
  };
  if (root) visit(root, true);
  return found;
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
  const codePoints = Array.from(textNode.nodeValue || '');

  // ONE reusable Range per node: setStart/setEnd per character instead of a
  // fresh Range allocation per glyph (thousands per chapter).
  let range: Range;
  try {
    range = doc.createRange();
  } catch {
    return positions;
  }

  let unit = 0;
  for (let cp = 0; cp < codePoints.length; cp++) {
    const char = codePoints[cp];
    // The dictionary echoes a character it has no reading for: an echo is
    // not pinyin, and drawn it would repeat the glyph above itself.
    if (HAN_RE.test(char) && readings[cp] && !HAN_RE.test(readings[cp])) {
      try {
        range.setStart(textNode, unit);
        range.setEnd(textNode, unit + char.length);

        const rect = range.getBoundingClientRect();
        // Optimization: Skip if rect has no dimensions
        if (rect.width > 0 && rect.height > 0) {
          positions.push({
            char,
            pinyin: readings[cp],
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
    unit += char.length;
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
