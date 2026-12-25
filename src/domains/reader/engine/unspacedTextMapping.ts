/**
 * Page positions for text written WITHOUT spaces (Chinese, Japanese).
 *
 * epub.js finds the first and last text on a page by cutting each text node
 * into "words" at spaces and measuring them. A paragraph with no spaces is a
 * single word, so a page that begins in the middle of one was reported as
 * beginning at the paragraph's START — a place on the previous page. That
 * position is what gets saved, so a Chinese book reopened a page or more too
 * early, and slipped further back each time it was reopened from there.
 *
 * Here every CJK character is its own "word", so the reported position is
 * the first character actually on the page. Text with spaces is cut exactly
 * as before.
 */
import type { Rendition } from 'epubjs';
import { internals } from './epubjsInternals';

/** Han (the supplementary planes included), kana, bopomofo, hangul, CJK punctuation, squared and full-width forms. */
const UNSPACED_SCRIPT_RE = /[\u{20000}-\u{3FFFF}\u2E80-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/u;
const HIGH_SURROGATE_RE = /[\uD800-\uDBFF]/;

type SplitFn = (this: unknown, node: Node, splitter?: string) => Range[];
interface MappingPrototype {
  splitTextNodeIntoRanges: SplitFn & { unspacedAware?: true };
}

/** One range per CJK character, one per run of anything else; whitespace is skipped. */
export function splitUnspacedText(node: Node): Range[] {
  const text = node.textContent ?? '';
  const doc = node.ownerDocument as Document;
  const ranges: Range[] = [];
  const push = (from: number, to: number) => {
    const range = doc.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    ranges.push(range);
  };

  let runStart = -1;
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    const width = HIGH_SURROGATE_RE.test(char) && i + 1 < text.length ? 2 : 1;
    const breaksRun = /\s/.test(char) || width === 2 || UNSPACED_SCRIPT_RE.test(char);
    if (breaksRun) {
      if (runStart !== -1) push(runStart, i);
      runStart = -1;
      if (!/\s/.test(char)) push(i, i + width);
    } else if (runStart === -1) {
      runStart = i;
    }
    i += width;
  }
  if (runStart !== -1) push(runStart, text.length);
  return ranges;
}

/**
 * Teach this rendition's page mapping about unspaced text. Safe to call on
 * every render: the mapping class is patched once.
 */
export function installUnspacedTextMapping(rendition: Rendition): void {
  const mapping = internals(rendition).manager?.mapping;
  if (!mapping) return;
  const proto = Object.getPrototypeOf(mapping) as MappingPrototype | null;
  if (!proto || typeof proto.splitTextNodeIntoRanges !== 'function' || proto.splitTextNodeIntoRanges.unspacedAware) return;

  const original = proto.splitTextNodeIntoRanges;
  const patched: MappingPrototype['splitTextNodeIntoRanges'] = function (node, splitter) {
    if (node.nodeType === 3 && UNSPACED_SCRIPT_RE.test(node.textContent ?? '')) {
      const ranges = splitUnspacedText(node);
      if (ranges.length > 0) return ranges;
    }
    return original.call(this, node, splitter);
  };
  patched.unspacedAware = true;
  proto.splitTextNodeIntoRanges = patched;
}
