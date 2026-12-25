/**
 * The opening of a chapter as a flat list of text blocks — what a reader sees
 * at the top of the page, stripped of the markup that produced it.
 *
 * Heading detection (`./headings`) works on this list rather than on tags,
 * because half the books in the wild never use `<h1>`: the title is a
 * `<p class="ct">`, a centered bold `<div>`, an image with alt text, or three
 * separate elements. Reading stops after a few dozen blocks, so the cost does
 * not grow with the chapter.
 *
 * Works on a rendered document (pass `computedStyleReader`) and on a merely
 * parsed one (no reader: sizes are unknown and only tags/classes count).
 */
import { epubTypes } from './markup';

interface BlockStyle {
  /** Computed font size in CSS px (0 when unknown). */
  size: number;
  bold: boolean;
  centered: boolean;
  /** `display: block` on an element whose tag is inline (split-line spans). */
  block: boolean;
}

export type StyleReader = (el: Element) => BlockStyle | null;

export interface TextBlock {
  /** Lower-case local name of the block element. */
  tag: string;
  /** 1–6 for `h1`…`h6` or `role="heading"`, else 0. */
  level: number;
  /** Cleaned text; `\n` marks a forced line break. Capped at `MAX_BLOCK_TEXT`. */
  text: string;
  /** Length of the uncapped text. */
  length: number;
  /** Class names of the block and of wrappers that hold nothing else, lower-cased, space separated. */
  classes: string;
  /** The same plus ids, and those of wrappers that hold little else: what the page around the block is called. */
  hint: string;
  /** `epub:type`/`role` tokens of the block and its ancestors. */
  types: string;
  style: BlockStyle | null;
  /** Alt/title text of the first image, when the block shows no text of its own. */
  image: string | null;
}

export interface CollectOptions {
  /** Start at this element (a `#fragment` target) instead of the top. */
  from?: Element | null;
  /** Stop after this many blocks. */
  limit?: number;
  styleOf?: StyleReader;
}

export const MAX_BLOCK_TEXT = 300;
const DEFAULT_LIMIT = 40;
/** Characters a wrapper may hold besides a block and still say something about it. */
const MAX_WRAPPER_EXTRA = 120;

const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'caption', 'center', 'dd', 'details', 'div', 'dl', 'dt',
  'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'main', 'nav',
  'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);
const SKIPPED_TAGS = new Set(['script', 'style', 'head', 'template', 'noscript', 'math', 'audio', 'video', 'iframe', 'rt', 'rp', 'rtc']);

/** Inline elements a book wraps a number and a title in (`<span>7</span><span>The Road</span>`). */
const PART_TAGS = new Set(['span', 'b', 'strong']);
/** What follows a number of its own: a word. Not the rest of "3D", "20th" or "21ST". */
const WORD_START = /^[“"‘'(]?(?!(?:ST|ND|RD|TH)\b)\p{Lu}\p{L}/u;
/** "第一章", "卷三": a Chinese chapter number, set apart from its title by markup alone. */
const CJK_NUMBER_END = /(?:^|\s)(?:第[\d０-９〇零一二三四五六七八九十百千两兩]+[章回节節卷部篇集幕折话話讲講课課编編辑輯场場册冊]|[卷部篇][\d〇一二三四五六七八九十百]+)$/;
/** A note mark as Chinese books set it: "①", "〔1〕", "［12］", "【三】", "注1". */
const CJK_NOTE_MARK = /^(?:[①-⑳❶-❿㉑-㉟㊱-㊿]|[[(〔［【（][注註]?(?:[\d０-９]{1,3}|[〇一二三四五六七八九十百]{1,4})[\])〕］】）]|[[(〔［【（]?[注註][\d０-９]{0,3}[\])〕］】）]?)$/u;
const PAGE_NUMBER_CLASS = /(?:^|[\s_-])(?:page-?break|page-?(?:no|num|number)?|pg-?(?:no|num)?|folio)(?=$|[\s_-])/i;

const ELEMENT = 1;
const TEXT = 3;

function localName(el: Element): string {
  return el.localName.toLowerCase();
}

function isBlock(node: Node): boolean {
  return node.nodeType === ELEMENT && BLOCK_TAGS.has(localName(node as Element));
}

function hasBlockChild(el: Element): boolean {
  const inner = el.getElementsByTagName('*');
  for (let i = 0; i < inner.length; i++) if (BLOCK_TAGS.has(localName(inner[i]))) return true;
  return false;
}

/** Soft hyphens, zero-width characters and BOMs are typesetting, not text. */
export function cleanText(text: string): string {
  return text
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[\s]*/g, '\n')
    .trim();
}

/** Chinese has no spaces: a line the file breaks between ideographs goes on without one, unless a chapter number ends there. */
function joinHanLines(text: string): string {
  if (!/[\r\n]/.test(text)) return text;
  return text.replace(/(\p{Script=Han})[^\S\r\n]*[\r\n]\s*(?=\p{Script=Han})/gu, (match, last: string, offset: number) =>
    CJK_NUMBER_END.test(text.slice(0, offset) + last) ? match : last,
  );
}

/** The number of a printed page, left in the text where that page began. */
function isPageNumber(el: Element): boolean {
  const marked =
    epubTypes(el).includes('pagebreak') ||
    /\bdoc-pagebreak\b/.test(el.getAttribute('role') ?? '') ||
    PAGE_NUMBER_CLASS.test(el.getAttribute('class') ?? '');
  // `<div class="page">` may also wrap a whole page that holds only "7".
  return marked && !hasBlockChild(el) && /^(?:\d{1,4}|[ivxlc]{1,7})$/i.test((el.textContent ?? '').trim());
}

/**
 * A note reference (`<sup>1</sup>`, `<a epub:type="noteref">`, or a linked
 * number glued to the word before it) is not part of a title. The exponent of
 * "mc²" is.
 */
function isNoteReference(el: Element, before: string): boolean {
  const name = localName(el);
  if (name !== 'sup' && name !== 'a') return false;
  const types = epubTypes(el);
  if (types.includes('noteref') || /\bdoc-noteref\b/.test(el.getAttribute('role') ?? '')) return true;
  const text = (el.textContent ?? '').trim();
  if (CJK_NOTE_MARK.test(text)) return name === 'sup' || !!el.querySelector('sup') || ((el.getAttribute('href') ?? '').includes('#') && before.trim() !== '');
  if (!/^[[(]?(\d{1,3}|[*†‡§¶]+|[a-z])[\])]?$/.test(text)) return false;
  // "XIXᵉ siècle", "MᶜCarthy": a raised letter is part of the word unless it links to a note.
  if (/[a-z]/.test(text) && name === 'sup' && !el.querySelector('a') && localName(el.parentElement ?? el) !== 'a') return false;
  if (name === 'sup' && /^[23]$/.test(text) && !el.querySelector('a') && /(?:^|[^\p{L}])\p{L}{1,2}$/u.test(before)) return false;
  return name === 'sup' || !!el.querySelector('sup') || localName(el.parentElement ?? el) === 'sup' || /[\p{L}.,;:!?”’)]$/u.test(before);
}

function imageText(el: Element): string {
  const alt = el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('aria-label') || '';
  return cleanText(alt.replace(/\n/g, ' '));
}

interface Gathered {
  text: string;
  image: string | null;
}

/**
 * Text of a run of inline nodes. `<br>` and block-displayed spans become line
 * breaks; a number and a word in elements of their own with no space between
 * them (`<span>7</span><span>The Road</span>`) are separated so they do not fuse.
 */
function gather(nodes: readonly Node[], styleOf?: StyleReader): Gathered {
  let text = '';
  let image: string | null = null;
  let boundary = false;

  const visit = (node: Node): void => {
    if (text.length > MAX_BLOCK_TEXT * 4) {
      text += node.textContent ?? '';
      return;
    }
    if (node.nodeType === TEXT) {
      const piece = joinHanLines(node.nodeValue ?? '').replace(/\s+/g, ' ');
      if (!piece) return;
      if (boundary && /\d[.:]?$/.test(text) && WORD_START.test(piece)) text += ' ';
      if (boundary && CJK_NUMBER_END.test(text) && /^\p{Script=Han}/u.test(piece)) text += ' ';
      boundary = false;
      text += piece;
      return;
    }
    if (node.nodeType !== ELEMENT) return;
    const el = node as Element;
    const name = localName(el);
    if (SKIPPED_TAGS.has(name) || isPageNumber(el) || isNoteReference(el, text)) return;
    if (name === 'br') {
      text += '\n';
      return;
    }
    if (name === 'img' || name === 'image' || name === 'svg') {
      const alt = imageText(el);
      // A one-letter alt is a drop cap drawn as a picture: part of the word.
      if (/^\p{L}$/u.test(alt)) text += alt;
      else if (image === null || !image) image = alt;
      if (name === 'svg') Array.from(el.getElementsByTagName('*')).forEach((c) => {
        if (localName(c) === 'image' && !image) image = imageText(c);
      });
      return;
    }
    const breaks = name === 'span' && !!styleOf?.(el)?.block;
    if (breaks) text += '\n';
    boundary = PART_TAGS.has(name);
    for (const child of Array.from(el.childNodes)) visit(child);
    boundary = PART_TAGS.has(name);
    if (breaks) text += '\n';
  };
  for (const node of nodes) visit(node);
  return { text, image };
}

/** Descend through wrappers holding all the text, to read the size the text is really set in. */
function textElement(el: Element): Element {
  let current = el;
  for (let depth = 0; depth < 6; depth++) {
    const total = (current.textContent ?? '').trim().length;
    const next = Array.from(current.children).find((c) => (c.textContent ?? '').trim().length >= total * 0.6);
    if (!next || total === 0) break;
    current = next;
  }
  return current;
}

function headingLevel(el: Element): number {
  const match = /^h([1-6])$/.exec(localName(el));
  if (match) return Number(match[1]);
  if ((el.getAttribute('role') ?? '').toLowerCase() !== 'heading') return 0;
  const level = Number(el.getAttribute('aria-level'));
  return level >= 1 && level <= 6 ? level : 2;
}

function tokens(el: Element): string {
  return `${el.getAttribute('class') ?? ''} ${el.getAttribute('id') ?? ''}`.trim();
}

/** Length of an element's text, without the source's line breaks and indents where they could matter. */
function textLengthOf(el: Element): number {
  const text = (el.textContent ?? '').trim();
  return (text.length > MAX_BLOCK_TEXT * 4 ? text : cleanText(text)).length;
}

/** `read`, asked once per element. Only for as long as the document does not change. */
function oncePerElement<T>(read: (el: Element) => T): (el: Element) => T {
  const known = new Map<Element, T>();
  return (el) => {
    let value = known.get(el);
    if (value === undefined) known.set(el, (value = read(el)));
    return value;
  };
}

const joinTokens = (tokens: readonly string[]) => tokens.join(' ').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * What the markup calls a block. A wrapper of its own names it (`<div
 * class="chapter-title"><p>…</p></div>`); one around a few short lines says
 * something about the page; one around the whole text says nothing.
 */
function describe(el: Element, inner: Element, textLength: number, lengthOf: (el: Element) => number): Pick<TextBlock, 'classes' | 'hint' | 'types'> {
  const own = inner === el ? [el] : [el, inner];
  const classes = own.map((e) => e.getAttribute('class') ?? '');
  const hints = own.map(tokens);
  const types = [...epubTypes(el), el.getAttribute('role') ?? ''];
  let extra = 0;
  for (let up = el.parentElement, depth = 0; up && depth < 8 && localName(up) !== 'html'; up = up.parentElement, depth++) {
    types.push(...epubTypes(up), up.getAttribute('role') ?? '');
    if (extra > MAX_WRAPPER_EXTRA) continue;
    extra = localName(up) === 'body' ? Infinity : lengthOf(up) - textLength;
    if (extra <= MAX_WRAPPER_EXTRA) hints.push(tokens(up));
    if (extra <= 0) classes.push(up.getAttribute('class') ?? '');
  }
  return { classes: joinTokens(classes), hint: joinTokens(hints), types: joinTokens(types) };
}

/** The leaf block holding `node`, or null when `node` sits in a mixed container. */
function leafBlockOf(node: Element): Element | null {
  for (let el: Element | null = node; el; el = el.parentElement) {
    if (isBlock(el)) return localName(el) === 'body' || hasBlockChild(el) ? null : el;
  }
  return null;
}

function nextSkippingChildren(node: Node, root: Node): Node | null {
  for (let n: Node | null = node; n && n !== root; n = n.parentNode) {
    if (n.nextSibling) return n.nextSibling;
  }
  return null;
}

/** Where collection starts for a fragment target: the block it opens, or the one after it. */
function startNode(from: Element, root: Node, styleOf?: StyleReader): Node | null {
  const leaf = leafBlockOf(from);
  if (!leaf) return from;
  // An anchor parked at the END of the previous paragraph belongs to what follows.
  if (headingLevel(leaf) === 0 && leaf !== from) {
    const all = cleanText(gather([leaf], styleOf).text).length;
    let before = 0;
    const range = leaf.ownerDocument.createRange();
    try {
      range.setStart(leaf, 0);
      range.setEndBefore(from);
      before = range.toString().trim().length;
    } catch {
      before = 0;
    }
    if (before > 20 && before > all / 2) return nextSkippingChildren(leaf, root);
  }
  return leaf;
}

/** Read the first blocks of `root` (or of the part starting at `from`), in document order. */
export function collectTextBlocks(root: Element, options: CollectOptions = {}): TextBlock[] {
  const { from, limit = DEFAULT_LIMIT, styleOf } = options;
  const blocks: TextBlock[] = [];
  // The blocks of a chapter share their wrappers, and each holds the text of the whole chapter.
  const lengthOf = oncePerElement(textLengthOf);
  const textElementOf = oncePerElement(textElement);

  const emit = (el: Element, nodes: readonly Node[]) => {
    const { text: raw, image } = gather(nodes, styleOf);
    const text = cleanText(raw);
    if (!text && image === null) return;
    const inner = textElementOf(el);
    blocks.push({
      tag: localName(el),
      level: headingLevel(el),
      text: text.slice(0, MAX_BLOCK_TEXT),
      length: text.length,
      ...describe(el, inner, text.length, lengthOf),
      style: styleOf?.(inner) ?? null,
      image: text ? null : image,
    });
  };

  let node: Node | null = from && root.contains(from) ? startNode(from, root, styleOf) : root.firstChild;
  while (node && blocks.length < limit) {
    if (node.nodeType === ELEMENT) {
      const el = node as Element;
      if (SKIPPED_TAGS.has(localName(el)) || el.hasAttribute('hidden') || isPageNumber(el)) {
        node = nextSkippingChildren(el, root);
        continue;
      }
      if (hasBlockChild(el)) {
        node = el.firstChild ?? nextSkippingChildren(el, root);
        continue;
      }
      if (isBlock(el)) {
        emit(el, Array.from(el.childNodes));
        node = nextSkippingChildren(el, root);
        continue;
      }
    }
    // Inline content directly inside a container: one anonymous block per run.
    const run: Node[] = [];
    let last: Node = node;
    for (let n: Node | null = node; n; n = n.nextSibling) {
      if (n.nodeType === ELEMENT && (isBlock(n) || hasBlockChild(n as Element))) break;
      run.push(n);
      last = n;
    }
    const parent = node.parentElement ?? root;
    if (run.length > 0) emit(parent, run);
    node = nextSkippingChildren(last, root);
  }
  return blocks;
}

/** Style reader over a rendered document; null when the document has no window. */
export function computedStyleReader(doc: Document): StyleReader | undefined {
  const view = doc.defaultView;
  if (!view || typeof view.getComputedStyle !== 'function') return undefined;
  return (el) => {
    try {
      const css = view.getComputedStyle(el);
      const weight = Number(css.fontWeight);
      return {
        size: parseFloat(css.fontSize) || 0,
        bold: css.fontWeight === 'bold' || weight >= 600,
        centered: css.textAlign === 'center' || css.textAlign === '-webkit-center',
        // A floated drop cap also computes to `display: block`.
        block: css.display === 'block' && css.cssFloat === 'none',
      };
    } catch {
      return null;
    }
  };
}
