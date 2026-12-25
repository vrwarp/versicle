/**
 * Find a book's cover when the package doesn't declare one properly.
 *
 * epub.js only honours the two OPF markers (`properties="cover-image"`,
 * `<meta name="cover" content="{id}">`). Books in the wild instead put the
 * cover in a cover XHTML page (`<img>`, SVG `<image>`, a CSS background),
 * point the marker at an SVG wrapper or a thumbnail, declare it only in
 * `<guide>`/landmarks, or just name the file `cover.jpg`.
 *
 * The weaker the evidence for an image, the more the image itself has to look
 * like a front cover; see {@link Evidence}. A wrong picture (title page, author
 * photo, an advertisement for another book) is worse than the generated
 * placeholder, so an image that nothing singles out is never offered.
 */
import { byLocalName, epubTypes, linkTarget, parseMarkup } from './markup';
import type { Landmark } from './navParser';
import type { PackageIndex } from './packageIndex';
import type { ManifestEntry } from './packageModel';
import { basename, dirname, normalizePath, resolveRelative, safeDecode, splitFragment } from './paths';

type CoverReason =
  | 'cover-image-property'
  | 'meta-cover'
  | 'guide'
  | 'landmark'
  | 'cover-document'
  | 'named-image'
  | 'first-document'
  | 'likely-name'
  | 'unreferenced';

/**
 * What speaks for an image being the cover, strongest first:
 *  - `declared`: the package's own markers name the file. Right by default,
 *    at any reasonable size and shape.
 *  - `marked`: a page or a file name says "cover". Must be cover-sized.
 *  - `opening`: it stands alone on the first page. Must be cover-sized as well.
 *  - `inferred`: only its surroundings or part of its name suggest it. Must
 *    have the shape nearly every front cover has.
 *  - `guessed`: no more than that shape speaks for it, so it must be the only
 *    image of its list that has it.
 */
type Evidence = 'declared' | 'marked' | 'opening' | 'inferred' | 'guessed';

export interface CoverCandidate {
  /** OPF-relative path of the image (or of the file it is embedded in, with `data`). */
  href: string;
  mediaType: string;
  reason: CoverReason;
  evidence: Evidence;
  /** The document (or SVG wrapper) the image was found in, when it came from one. */
  via?: string;
  /** The image itself as a `data:` URI, when it is embedded rather than a file. */
  data?: string;
  /** The page it is on may present something else than the book, so it never takes the place of a declared cover. */
  doubtful?: true;
}

export interface CoverSourcePort {
  /** Text of a package file by OPF-relative path; `undefined` if missing or over budget. */
  readText(opfRelative: string): Promise<string | undefined>;
}

// ── Media types ───────────────────────────────────────────────────────────

const IMAGE_TYPES = new Map([
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['jpe', 'image/jpeg'],
  ['jfif', 'image/jpeg'],
  ['png', 'image/png'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['avif', 'image/avif'],
  ['svg', 'image/svg+xml'],
  ['bmp', 'image/bmp'],
]);

const DOCUMENT_EXTENSION = /\.(x?html?|xht|xml)$/i;

const isDocumentPath = (path: string): boolean => DOCUMENT_EXTENSION.test(splitFragment(path)[0]);

function extensionType(path: string): string {
  return IMAGE_TYPES.get(splitFragment(path)[0].split('.').pop()!.toLowerCase()) ?? '';
}

/**
 * The image type of a package file, or '' when it is not an image. The
 * extension outranks the manifest type: image files labelled `image/jpg`,
 * `application/octet-stream` or `application/xhtml+xml` are still images.
 */
function imageType(path: string, mediaType: string): string {
  return extensionType(path) || (mediaType.startsWith('image/') && !isDocumentPath(path) ? mediaType : '');
}

function isDocument(entry: ManifestEntry): boolean {
  return !imageType(entry.href, entry.mediaType) && (isDocumentPath(entry.href) || /html|xml/.test(entry.mediaType));
}

// ── Reading names ─────────────────────────────────────────────────────────

const words = (list: string): ReadonlySet<string> => new Set(list.split(/\s+/).filter(Boolean));

/** Words for a front cover in the languages books are commonly packaged in (accents stripped). */
const COVER_WORDS = words(`
  cover couverture copertina umschlag titelbild deckblatt omslag omslagsbild
  voorkant voorplat forside okladka obalka naslovnica kansikuva borito coperta hyoshi hyoushi fengmian
  обложка обкладинка вокладка корица εξωφυλλο غلاف כריכה
`);

/**
 * Cover words that are not enough by themselves: production shorthand, "front",
 * words for things a book may well have a picture of (a jacket, a cape, a lid), and
 * the Spanish pair of which either may be the cover and the other the title page.
 */
const WEAK_COVER_WORDS = words('front fc cov covs cvi cvr cvt couv ofc jacket tapa capa cubierta portada kapak kansi');

/** Scripts without spaces: found anywhere in a word. */
const COVER_IDEOGRAMS = /封面|封皮|封一|表紙|表纸|[书書][封皮]|표지/u;
const TITLE_IDEOGRAMS = /扉|[书書]名[页頁]/u;
const PLAINLY_OTHER_IDEOGRAMS = /地圖|地图|[书書][脊背]|版[权權][页頁信]|二[维維][码碼]|公[众眾][号號]/u;
/** Other sides, whose names contain that of the front: `封底`, `后封面`, `内封面`. */
const SIDE_IDEOGRAMS = /封底|封[二三四裡裏里]|[后後背内內]封|封面[背内內]|裏表紙|裡表紙|뒤표지/u;
/** What a picture shows stands last, after the title: `中国地图集封面` is no map. */
const ENDS_IN_COVER = new RegExp(`(?:${COVER_IDEOGRAMS.source})[图圖页頁]?片?$`, 'u');
const PART_IDEOGRAMS = /第[零〇一二两三四五六七八九十百千]*[章回节節]/u;
/** With a cover word and these, a name says nothing else. */
const NEUTRAL_IDEOGRAMS = /[图圖画畫页頁片大小原新书書]|正面|高清|[电電]子|[设設][计計]/gu;

/** Words that next to a cover word mean another side than the front. */
const SIDE_WORDS = words(`
  back rear inside spine flap flaps contra retro dos quarta cuarta quatrieme arriere trasera interior
  ruckseite rueckseite hinterseite hinten achter achterkant bak baksida bakside bagside tyl zadni зад задняя
`);
/** `4` and `4e` couverture, `cover_c4`, `umschlag_u4`, `cover_b`, `cover2`: likewise, or a later volume. */
const SIDE_MARK = /^(?:b|[cu]?[2-9]|[2-9](?:e|a|o|nd|rd|th|eme))$/;
/** After a number, makes it an edition or part of a measure: `cover 2nd edition`, `cover 5.5x8.5`. */
const NOT_A_SIDE = /^(?:ed|edn|edition|\d+x\d+)$/;
/** Words between a cover word and its side: `quarta di copertina`. */
const CONNECTING_WORD = /^(?:de|di|da|do|du|del|della|of|the)$/;

const TITLE_WORDS = words(`
  title titles titlepage booktitle halftitle halftitlepage half tit tp titel titelseite titelblatt titre titulo portadilla frontespizio
`);

/** Words that, alone in a name, leave no doubt that it is not the front cover. */
const PLAINLY_OTHER_WORDS = words('bc contraportada contracubierta contracapa contracoperta logo logos map maps mapa mapas karte carte');

/** Words for whatever else a book has pictures of. */
const OTHER_WORDS = words(`
  colophon imprint frontmatter backmatter matter fm bm frontispiece frontis frontispiz frontispicio
  toc contents copyright dedication epigraph acknowledgments introduction foreword preface
  appendix figure figures fig table chart diagram sample preview excerpt series
  author authors autor autora auteur autore headshot portrait photo photos bio publisher
  ad ads advert adverts advertisement promo buylink facebook twitter instagram
  icon icons ornament ornaments divider separator border bullet spacer blank
`);

/** Words for a numbered stretch of the text: its cover is not that of the book. */
const PART_WORDS = words('chapter chapters chap chp ch part pt section');

/** Words that say nothing either way. */
const NEUTRAL_WORDS = words(`
  image images img imgs imagen bild pic picture pictures art artwork illustration graphic graphics page pages pg
  final new large big full hi high low res main my the an of for and to de di da do du del della
  book ebook epub kindle kobo amazon apple google web digital print file html xhtml
  jpg jpeg png gif webp svg id item version copy msr oeb orig original
`);

/** Words that merely contain "cover". */
const NOT_A_COVER_WORD = /^(dis|re|un|under)cover|cover(age|ed|ing|let|t|up|s)s?$/;

/** Longest stretch of a name, label or title that is looked at. */
const MAX_NAME = 300;

interface NameReading {
  /** A front-cover word is present … */
  cover: boolean;
  /** … but only one of the weak ones (`cvi`, `jacket`). */
  weak: boolean;
  /** The cover it names is another side, or another volume's: `back-cover`, `cover4`. */
  side: boolean;
  /** Names some other part of the book. */
  other: boolean;
  /** Names the title page, the back cover, a logo or a map. */
  plainlyOther: boolean;
  /** Names the title page. */
  title: boolean;
  /** No word beyond the recognised and neutral ones. */
  pure: boolean;
  /** Has a short number, like one of a run: `cover1`, `cover-01`. */
  counted: boolean;
}

/** `Cover-Image_01` → `cover`, `image`, `01`; `bookcover2` → `book`, `cover`, `2`. Accents and case are folded. */
function nameTokens(name: string): string[] {
  const folded = safeDecode(name)
    .slice(0, MAX_NAME)
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/ł/gi, 'l')
    .normalize('NFC') // Korean syllables came apart as well.
    .toLowerCase()
    // Marks such as `4e`, `c4` and `v2` stay whole.
    .replace(/(\p{L}{3})(\p{N})/gu, '$1 $2')
    .replace(/(\p{N})(\p{L}{4})/gu, '$1 $2');
  return (folded.match(/[\p{L}\p{N}]+/gu) ?? []).flatMap((token) => {
    const at = NOT_A_COVER_WORD.test(token) ? -1 : token.indexOf('cover');
    return at < 0 ? token : [token.slice(0, at), 'cover', token.slice(at + 'cover'.length)].filter(Boolean);
  });
}

/** What a file name, an id or a label says about being the front cover. */
function readName(name: string): NameReading {
  const reading: NameReading = {
    cover: false, weak: true, side: false, other: false, plainlyOther: false, title: false, pure: true, counted: false,
  };
  const tokens = nameTokens(name);
  /** The next word in one direction says that the cover word at `at` is not about the front. */
  const isMarked = (at: number, step: 1 | -1): boolean => {
    let next = at + step;
    while (CONNECTING_WORD.test(tokens[next] ?? '')) next += step;
    const mark = tokens[next] ?? '';
    // `vol_2_cover`: the number belongs to the word before it, and this may be the second volume.
    if (step < 0 && /^\d$/.test(mark) && /\p{L}/u.test(tokens[next - 1] ?? '')) return false;
    if (step > 0 && NOT_A_SIDE.test(tokens[next + 1] ?? '')) return false;
    return SIDE_WORDS.has(mark) || SIDE_MARK.test(mark);
  };
  tokens.forEach((token, at) => {
    const word = token.replace(/\p{N}+/gu, '');
    const isTitle = TITLE_WORDS.has(word) || TITLE_IDEOGRAMS.test(word);
    if (!word) reading.counted ||= token.length <= 3;
    else if (ENDS_IN_COVER.test(word) && !SIDE_IDEOGRAMS.test(word)) {
      reading.cover = true;
      reading.weak = false;
      reading.side ||= isMarked(at, -1) || isMarked(at, 1) || PART_IDEOGRAMS.test(word);
      reading.other ||= PART_IDEOGRAMS.test(word);
      if (word.replace(COVER_IDEOGRAMS, '').replace(NEUTRAL_IDEOGRAMS, '')) reading.pure = false;
    } else if (isTitle || SIDE_IDEOGRAMS.test(word) || SIDE_WORDS.has(word) || PLAINLY_OTHER_WORDS.has(word) || PLAINLY_OTHER_IDEOGRAMS.test(word)) {
      reading.title ||= isTitle;
      reading.plainlyOther = reading.other = true;
    } else if (COVER_WORDS.has(word) || WEAK_COVER_WORDS.has(word) || COVER_IDEOGRAMS.test(word)) {
      reading.cover = true;
      reading.weak &&= WEAK_COVER_WORDS.has(word);
      reading.side ||= isMarked(at, -1) || isMarked(at, 1);
    } else if (PART_WORDS.has(word)) reading.side = reading.other = true;
    else if (OTHER_WORDS.has(word)) reading.other = true;
    else if (word.length > 1 && !NEUTRAL_WORDS.has(word)) reading.pure = false;
  });
  reading.cover &&= !reading.side;
  return reading;
}

/** Says "front cover", with nothing against it. */
const saysCover = (r: NameReading): boolean => r.cover && !r.weak && !r.other;
/** Says "front cover" in so many words, and nothing else. */
const isCoverName = (r: NameReading): boolean => saysCover(r) && r.pure && !r.counted;
/** Says what it is, and it is not the cover. */
const isOtherName = (r: NameReading): boolean => r.plainlyOther && r.pure && !r.cover;
const isTitleName = (r: NameReading): boolean => r.title && isOtherName(r);

/** File name without folder and extension. */
const stem = (href: string): string => basename(href).replace(/\.[a-z0-9]{2,5}$/i, '');

/**
 * What a file's name and its manifest id say, taken together. An id is often
 * a counter or the file name again: it adds evidence, but does not
 * contradict a file that is called a cover.
 */
function readEntry(index: PackageIndex, href: string): NameReading {
  const file = readName(stem(href));
  if (file.cover) return file;
  const id = readName(index.find(href)?.entry.id ?? '');
  const other = file.other || id.other;
  return id.cover && !file.side ? { ...id, other } : { ...file, other, side: file.side || id.side };
}

// ── Reading pages ─────────────────────────────────────────────────────────

interface PageImage {
  /** OPF-relative path, or a `data:` URI. */
  ref: string;
  /** Characters of body text in front of the image; all there is for one with text printed over it. */
  textBefore: number;
  /** Its labels call it the cover … */
  saysCover: boolean;
  /** … or, plainly, something else. */
  saysOther: boolean;
}

interface PageReading {
  images: PageImage[];
  textLength: number;
  /** Markup reserved for cover pages (`epub:type="cover"`) is present. */
  isCover: boolean;
  /** The page says that it is the title page. */
  isTitle: boolean;
  /** The document title mentions the cover: no proof, but the page is hardly the title page then. */
  isTitledCover: boolean;
}

/** The best URL of a `srcset`: the one with the largest `2x` / `800w` descriptor. */
function largestOfSrcset(srcset: string | null): string | null {
  let best: { url: string; size: number } | null = null;
  for (const option of (srcset ?? '').split(/,\s+/)) {
    const [url, descriptor] = option.trim().split(/\s+/);
    const size = parseFloat(descriptor ?? '1') || 1;
    if (url && (!best || size > best.size)) best = { url, size };
  }
  return best?.url ?? null;
}

/** The image an element shows, if any (as written). */
function imageSource(el: Element, name: string): string | null {
  switch (name) {
    case 'img':
      return el.getAttribute('src') || largestOfSrcset(el.getAttribute('srcset'));
    case 'image':
      return linkTarget(el);
    case 'source':
      return largestOfSrcset(el.getAttribute('srcset'));
    case 'object':
    case 'embed': {
      const src = el.getAttribute(name === 'object' ? 'data' : 'src');
      return src && (/^image\//i.test(el.getAttribute('type') ?? '') || extensionType(src)) ? src : null;
    }
    default:
      return null;
  }
}

/**
 * Resolve a reference to a package path; `data:` images pass through, other
 * schemes are dropped. So are SVGs embedded in a page: they are placeholders
 * for pictures a script loads.
 */
function resolveImage(src: string | null, docPath: string): string | null {
  const ref = src?.trim();
  if (!ref) return null;
  if (/^data:image\/(?!svg)/i.test(ref)) return ref;
  if (/^[a-z][a-z0-9+.-]+:/i.test(ref)) return null;
  return splitFragment(resolveRelative(docPath, ref))[0] || null;
}

/** Shows one picture and next to no text. */
const isPicturePage = (page: PageReading): boolean => page.images.length === 1 && page.textLength <= LEAD_IN_TEXT;

const localName = (el: Element): string => el.localName.toLowerCase().replace(/^.*:/, '');

function readPage(doc: Document, docPath: string): PageReading {
  const page: PageReading = { images: [], textLength: 0, isCover: false, isTitle: false, isTitledCover: false };
  const root = byLocalName(doc, 'body')[0] ?? doc.documentElement;
  if (!root) return page;

  // Templates title every page alike and give every picture a class such as
  // "cover": neither makes a cover page. Calibre marks its own with a meta.
  const title = readName(byLocalName(doc, 'title')[0]?.textContent ?? '');
  page.isTitle = isTitleName(title);
  page.isTitledCover = title.cover;
  page.isCover = byLocalName(doc, 'meta').some((m) => m.getAttribute('name') === 'calibre:cover');

  const visit = (el: Element): void => {
    const name = localName(el);
    const types = epubTypes(el).map((t) => t.toLowerCase());
    if (types.includes('cover') || el.getAttribute('role') === 'doc-cover') page.isCover = true;
    // The title page may follow the cover in the same file.
    else if (page.images.length === 0 && types.some((t) => /^(?:half)?titlepage$/.test(t))) page.isTitle = true;
    const ref = resolveImage(imageSource(el, name), docPath);
    if (!ref || page.images.length >= MAX_PAGE_IMAGES || page.images.some((i) => i.ref === ref)) return;
    const labels = ['alt', 'title', 'id', 'class', 'aria-label'].map((a) => readName(el.getAttribute(a) ?? ''));
    page.images.push({ ref, textBefore: page.textLength, saysCover: labels.some((l) => l.cover), saysOther: labels.some(isOtherName) });
  };

  // Iterative walk: converted books nest markup deeply enough to overflow recursion.
  let node: Node | null = root;
  while (node) {
    const isElement: boolean = node.nodeType === 1;
    const skip: boolean = isElement && /^(script|style)$/.test(localName(node as Element));
    if (isElement && !skip) visit(node as Element);
    else if (node.nodeType === 3 || node.nodeType === 4) page.textLength += (node.nodeValue ?? '').replace(/\s+/g, '').length;
    let next: Node | null = skip ? null : node.firstChild;
    while (!next && node && node !== root) {
      next = node.nextSibling;
      if (!next) node = node.parentNode;
    }
    node = next;
  }
  return page;
}

/** Images looked at on one page; a page with more is no cover page. */
const MAX_PAGE_IMAGES = 50;
/** Text a cover page may carry in front of its pictures: a caption, a title. */
const COVER_PAGE_TEXT = 300;
/** Text in front of its first picture, which may be a description of the cover for screen readers. */
const COVER_DESCRIPTION = 600;
/** Text in front of a picture that still opens the page: a page label. */
const LEAD_IN_TEXT = 40;

/** Elements that paint, and elements whose content is not painted where it stands. */
const SVG_PAINTED = 'path, rect, circle, ellipse, line, polyline, polygon, text, use, image';
const SVG_UNPAINTED = 'defs, clipPath, mask, symbol, pattern, marker';
/** Pictures an SVG links that are offered in its place. */
const MAX_LINKED_PICTURES = 2;

/** An SVG attribute, which a style may set instead. */
function svgProperty(el: Element, name: string): string {
  const styled = (el.getAttribute('style') ?? '').split(';').find((part) => part.split(':')[0].trim().toLowerCase() === name);
  return styled?.slice(styled.indexOf(':') + 1) ?? el.getAttribute(name) ?? '';
}

/** The part of the drawing's width an element takes up (1 for all of it); NaN when the markup does not tell. */
function shareOfWidth(el: Element): number {
  const drawing = el.parentElement?.closest('svg');
  if (!drawing) return 1;
  const size = (value: string) => Number(value.trim().replace(/px$/i, '') || NaN);
  const width = svgProperty(el, 'width');
  const canvas = size(drawing.getAttribute('viewBox')?.trim().split(/[\s,]+/)[2] ?? svgProperty(drawing, 'width'));
  let share = width.includes('%') ? parseFloat(width) / 100 : size(width) / canvas;
  if (!width && localName(el) === 'svg') share = 1;
  for (let at: Element | null = el; at && at !== drawing; at = at.parentElement) {
    for (const [, kind, a, b] of svgProperty(at, 'transform').matchAll(/(scale|matrix)\(\s*([^\s,)]+)[\s,]*([^\s,)]*)/gi)) {
      share *= Math.hypot(Number(a), /matrix/i.test(kind) ? Number(b) : 0);
    }
  }
  return share * shareOfWidth(drawing);
}

/**
 * An SVG shown as an image never loads the files it links, so a picture in a
 * file of its own has to be offered by itself. What the SVG paints without
 * those files makes it worth showing; then a linked picture has to fill most
 * of it, as it may be a seal or a sticker on a drawn cover.
 */
function readSvg(doc: Document, docPath: string): { linked: string[]; paints: boolean } {
  const isLinked = (el: Element) => localName(el) === 'image' && !/^\s*data:/i.test(linkTarget(el) ?? '');
  const isPainted = (el: Element): boolean => {
    if (isLinked(el) || el.closest(SVG_UNPAINTED)) return false;
    if (localName(el) !== 'use') return true;
    const target = doc.getElementById((linkTarget(el) ?? '').trim().slice(1));
    return target !== null && ![target, ...byLocalName(target, 'image')].some(isLinked);
  };
  const paints = Array.from(doc.querySelectorAll(SVG_PAINTED)).some(isPainted);
  const isMain = (el: Element) => !paints || (shareOfWidth(el) >= 0.5 && !el.closest('pattern, clipPath, mask, marker'));
  const linked = byLocalName(doc, 'image')
    .filter((el) => isLinked(el) && isMain(el))
    .map((el) => resolveImage(linkTarget(el), docPath))
    .filter((ref): ref is string => ref !== null && extensionType(ref) !== 'image/svg+xml');
  return { linked: linked.slice(0, MAX_LINKED_PICTURES), paints };
}

// ── Reading stylesheets ───────────────────────────────────────────────────

/** Styles in the wild may be damaged or enormous (embedded fonts): everything here takes one pass over at most this much. */
const MAX_CSS = 256 * 1024;

/** Resolve CSS escapes: `a\ b\28 1\29 .jpg` → `a b(1).jpg`. */
function unescapeCss(css: string): string {
  return css.replace(/\\(?:([0-9a-f]{1,6})\s?|([^\n]))/gi, (whole, hex: string | undefined, char: string) => {
    if (!hex) return char;
    const code = parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** The first `url(…)` of a `background` declaration; none for a background that repeats, which is a texture. */
function backgroundUrl(declarations: string): string | null {
  if (/[\s:)]repeat(?:-[xy])?(?![\w-])/i.test(declarations)) return null;
  let at = 0;
  for (const declaration of declarations.split(';')) {
    const url = /^\s*background(?:-image)?\s*:/i.test(declaration) ? declaration.search(/url\(/i) : -1;
    if (url >= 0) {
      // From here on in the whole text: a `data:` URI contains semicolons.
      const rest = declarations.slice(at + url + 'url('.length).trimStart();
      const quote = /^["']/.exec(rest)?.[0];
      let end = rest.indexOf(quote ?? ')', quote ? 1 : 0);
      while (!quote && end > 0 && rest[end - 1] === '\\') end = rest.indexOf(')', end + 1);
      return end < 0 ? null : unescapeCss(rest.slice(quote ? 1 : 0, end)).trim();
    }
    at += declaration.length + 1;
  }
  return null;
}

/**
 * `url(…)` of every CSS rule that both sets a background and applies to
 * something in `doc`. In a stylesheet `shared` between pages, the background
 * of the whole page is the paper the book is printed on.
 */
function backgroundUrls(css: string, doc: Document, shared: boolean): string[] {
  const urls: string[] = [];
  // Whatever follows the last `}` is an unfinished rule.
  for (const rule of css.slice(0, MAX_CSS).replace(/\/\*[^]*?(?:\*\/|$)/g, '').split('}').slice(0, -1)) {
    const open = rule.lastIndexOf('{');
    const url = open < 0 ? null : backgroundUrl(rule.slice(open + 1));
    if (!url) continue;
    // Drop an enclosing `@media … {` and a preceding `@import …;`.
    const selector = rule.slice(0, open).split(/[{;]/).pop()!.trim();
    try {
      const isPaper = (el: Element) => shared && /^(?:html|body)$/.test(localName(el));
      if (Array.from(doc.querySelectorAll(selector)).some((el) => !isPaper(el))) urls.push(url);
    } catch {
      // A selector this platform cannot parse.
    }
  }
  return urls;
}

// ── Where the book uses its images ────────────────────────────────────────

const IMAGE_SUFFIX = `\\.(?:${[...IMAGE_TYPES.keys()].join('|')})`;
const ENDS_LIKE_IMAGE = new RegExp(`${IMAGE_SUFFIX}$`);
const MENTIONS_IMAGE = new RegExp(IMAGE_SUFFIX, 'i');
/** Where an image extension ends, in folded text. */
const IMAGE_ENDS = new RegExp(`${IMAGE_SUFFIX}(?![a-z0-9])`, 'g');

const COMMON_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

/**
 * `text` with its entities decoded as HTML does. Nearly every chapter has
 * some, so the parser, which knows them all, is only asked about a text with
 * others than the common ones.
 */
function decodeEntities(text: string): string {
  let isCommon = !text.includes('\0');
  const plain = text.replace(
    /&(?:(amp|lt|gt|quot|apos|nbsp);|#(\d{1,7});|#[xX]([0-9a-fA-F]{1,6});|(?=([a-zA-Z0-9#]))|)/g,
    (whole, name?: string, decimal?: string, hex?: string, other?: string) => {
      if (name) return COMMON_ENTITIES[name];
      if (decimal || hex) {
        const code = decimal ? parseInt(decimal, 10) : parseInt(hex!, 16);
        // Outside these ranges HTML maps some codes to other characters.
        if ((code >= 0x20 && code < 0x7f) || (code >= 0xa0 && code < 0xd800)) return String.fromCharCode(code);
        isCommon = false;
      }
      if (other) isCommon = false;
      return whole;
    },
  );
  if (isCommon) return plain;
  // Without a `<` it finds nothing but text.
  return new DOMParser().parseFromString(text.replace(/</g, '&lt;'), 'text/html').documentElement.textContent ?? '';
}

/** Text with its entities and percent escapes decoded. */
function decodeNames(text: string): string {
  return (text.includes('&') ? decodeEntities(text) : text).replace(/(?:%[0-9a-f]{2})+/gi, safeDecode);
}

/** Decoded text in the form file names are compared in: Unicode composed, case and whitespace folded. */
const foldDecoded = (text: string): string => text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ');

const foldNames = (text: string): string => foldDecoded(decodeNames(text));

/** File names to look for in the texts of a book, in folded form. */
class WantedNames {
  private readonly names: Set<string>;
  /** How many of the names have each length. */
  private readonly perLength = new Map<number, number>();
  /** Names without the extension of an image, which have to be searched for one by one. */
  readonly unlikeImages: Set<string>;

  constructor(names: Iterable<string>) {
    this.names = new Set(names);
    for (const { length } of this.names) this.perLength.set(length, (this.perLength.get(length) ?? 0) + 1);
    this.unlikeImages = new Set([...this.names].filter((name) => !ENDS_LIKE_IMAGE.test(name)));
  }

  get size(): number {
    return this.names.size;
  }

  get lengths(): ReadonlyMap<number, number> {
    return this.perLength;
  }

  has(name: string): boolean {
    return this.names.has(name);
  }

  delete(name: string): void {
    if (!this.names.delete(name)) return;
    this.unlikeImages.delete(name);
    const left = this.perLength.get(name.length)! - 1;
    if (left > 0) this.perLength.set(name.length, left);
    else this.perLength.delete(name.length);
  }
}

/** Comparisons of names made for one book; far more than any real one needs. */
const MAX_LOOKUPS = 4_000_000;

/**
 * Which of the `wanted` names the text contains; undefined when
 * the `budget` of comparisons does not suffice to tell. References are not
 * parsed: a name is looked for as it stands, and counts unless it is the tail
 * of a longer one. Whole books are searched for hundreds of names, so only
 * the places where an image extension ends are compared.
 */
function namesIn(text: string, wanted: WantedNames, budget: { left: number }): Set<string> | undefined {
  if (budget.left < 0) return undefined;
  const found = new Set<string>();
  const { lengths, unlikeImages } = wanted;
  for (const raw of text.includes('\\') ? [text, unescapeCss(text)] : [text]) {
    const decoded = decodeNames(raw);
    // Most chapters mention no image: folding their prose would be the bulk of the work.
    if (unlikeImages.size === 0 && !MENTIONS_IMAGE.test(decoded)) continue;
    const folded = foldDecoded(decoded);
    for (const match of folded.matchAll(IMAGE_ENDS)) {
      if ((budget.left -= lengths.size) < 0) return undefined;
      const end = match.index + match[0].length;
      for (const length of lengths.keys()) {
        const name = folded.slice(Math.max(0, end - length), end);
        if (wanted.has(name) && !/[\p{L}\p{N}_-]/u.test(folded[end - length - 1] ?? '')) found.add(name);
      }
    }
    for (const name of unlikeImages) if (folded.includes(name)) found.add(name);
  }
  return found;
}

/** A place in the package that is not a page of the reading order. */
const ELSEWHERE = -1;

interface ImageUse {
  /** Every text file of the package could be read. */
  complete: boolean;
  /** Spine position of the first page that names the image, ELSEWHERE, or undefined when nothing does. */
  shownAt(href: string): number | undefined;
}

// ── Finding candidates ────────────────────────────────────────────────────

/** Leading spine documents that may be the cover page. */
const LEADING_PAGES = 3;
/** Documents further back opened because their name says "cover". */
const MAX_NAMED_PAGES = 2;
/** Unreferenced images worth measuring before giving up on telling them apart. */
const MAX_UNREFERENCED = 6;

interface CoverHints {
  landmarks?: readonly Landmark[];
  /** The package's `dc:identifier`s: publishers name cover files by ISBN. */
  identifiers?: readonly string[];
}

/**
 * The search for a cover, in stages from the best evidence to the weakest.
 * Each stage returns the images it adds, best first; callers stop as soon as
 * one turns out to be a cover. Only the first three may put another image in
 * the place of a declared one.
 */
export class CoverSearch {
  private readonly leading: readonly string[];
  private readonly texts = new Map<string, Promise<string | undefined>>();
  private readonly pages = new Map<string, Promise<PageReading | undefined>>();
  private readonly names = new Map<string, NameReading>();
  private readonly seen = new Set<string>();
  private use?: Promise<ImageUse>;
  private allImages?: ReadonlyArray<{ href: string; name: NameReading }>;
  private allNamedPages?: readonly string[];
  private found: CoverCandidate[] = [];

  constructor(
    private readonly index: PackageIndex,
    private readonly port: CoverSourcePort,
    private readonly hints: CoverHints = {},
  ) {
    this.leading = index.spine.slice(0, LEADING_PAGES);
  }

  /** The package's cover-image and meta cover. Opens no documents in a well-formed book. */
  async declared(): Promise<CoverCandidate[]> {
    const { manifest, metaCover } = this.index.model;
    // EPUB 3 cover-image property (may wrongly point at an XHTML page).
    for (const entry of manifest.filter((m) => m.properties.includes('cover-image'))) {
      await this.addReference(entry.href, 'cover-image-property', 'declared');
    }
    // EPUB 2 <meta name="cover">: an id by spec, an href or file name in the wild.
    if (metaCover) {
      const byId = this.index.findById(metaCover) ?? manifest.find((m) => m.id.toLowerCase() === metaCover.toLowerCase());
      await this.addReference(byId?.href ?? metaCover, 'meta-cover', 'declared');
    }
    return this.take();
  }

  /** The cover pages `<guide>` (including vendor types such as `other.ms-coverimage-standard`) and the landmarks name. */
  async referenced(): Promise<CoverCandidate[]> {
    const { guide, navPath } = this.index.model;
    for (const { type, href } of guide) {
      if (saysCover(readName(type))) await this.addReference(splitFragment(href)[0], 'guide', 'marked');
    }
    for (const mark of (this.hints.landmarks ?? []).filter((l) => l.type === 'cover')) {
      const path = navPath ? resolveRelative(navPath, mark.href) : mark.href;
      await this.addReference(splitFragment(path)[0], 'landmark', 'marked');
    }
    return this.take();
  }

  /** The page the book opens with, when it says that it is the cover. In a boxed set it may be that of the first volume. */
  async openingCover(): Promise<CoverCandidate[]> {
    const opening = await this.openingPage();
    if (opening) await this.addCoverPage(opening.href, saysCover, () => this.namedPages.length > 1);
    return this.take();
  }

  /**
   * For a package that marks no cover: a cover page right behind the opening
   * one, a file named exactly as covers are (`cover.jpg`, or the book's
   * ISBN), or the picture that opens the book.
   */
  async conventional(): Promise<CoverCandidate[]> {
    const untried = this.untriedImages();
    const opening = await this.openingPage();
    // Each volume of a boxed set has a cover page too, in a folder of its own.
    const isSet = this.namedPages.length > 1;
    const beside = this.leading.filter((href) => !isSet || (opening && dirname(href) === dirname(opening.href)));
    for (const href of beside) await this.addCoverPage(href);

    // A book that advertises others may hold their `cover_9780….jpg`: they come last.
    const named = untried.filter(({ name }) => isCoverName(name));
    const groups = [
      untried.filter(({ href }) => this.isNamedByIsbn(href)),
      named.filter(({ href }) => !/\d/.test(stem(href))),
      named,
    ].filter((files) => files.length > 0);
    const shownLater: string[] = [];
    for (const files of groups) {
      const use = await this.imageUse();
      // Several such files can only be told apart by where they are shown.
      for (const { href } of use.complete || files.length === 1 ? files : []) {
        if (!(await this.isUpFront(href, use))) continue;
        if (opening && (use.shownAt(href) ?? ELSEWHERE) > this.index.spineIndexOf(opening.href)) shownLater.push(href);
        else await this.addImage(href, 'named-image', 'marked');
      }
    }
    // Behind a picture that opens the book, `cover.jpg` is that of a part or of an earlier edition.
    if (opening && isPicturePage(opening.page)) await this.addOpeningPicture(opening.href, opening.page);
    for (const href of shownLater) await this.addImage(href, 'named-image', 'marked');
    if (opening) await this.addOpeningPicture(opening.href, opening.page);
    // Shown by a colophon, say, but there is no other file it could be.
    for (const files of groups) if (files.length === 1) await this.addImage(files[0].href, 'named-image', 'marked');
    return this.take();
  }

  /** Pages that say they are the cover, though the book opens with something else. */
  async coverPages(): Promise<CoverCandidate[]> {
    for (const href of this.leading) await this.addCoverPage(href, (name) => name.cover && !name.other);
    for (const href of this.namedPages.slice(0, MAX_NAMED_PAGES)) await this.addCoverPage(href);
    return this.take();
  }

  /**
   * Files with a suggestive name (`mybook_cover_final.jpg`) that is not known
   * to be that of an illustration. With a cover at hand, such a name must be
   * checked against the whole book: it may be that of an advertised one.
   */
  async likelyNames(hasCover = false): Promise<CoverCandidate[]> {
    const likely = this.untriedImages().filter(({ name }) => name.cover && !(name.weak && name.other));
    if (likely.length === 0) return [];
    const use = await this.imageUse();
    const upFront: typeof likely = [];
    for (const image of likely) if (await this.isUpFront(image.href, use)) upFront.push(image);
    const strong = upFront.filter(({ name }) => !name.weak);
    // Without the whole book, only a clear name that is the only one counts.
    if (!use.complete && (hasCover || strong.length !== 1)) return [];
    for (const { href } of strong) await this.addImage(href, 'likely-name', 'inferred');
    // Weak words also name title pages and thumbnails.
    for (const { href } of use.complete ? upFront : []) await this.addImage(href, 'likely-name', 'guessed');
    return this.take();
  }

  /**
   * A page with a picture and no text at all behind a few lines
   * of text, such as a notice of the shop. What follows the title page or
   * longer text is an illustration.
   */
  async behindText(): Promise<CoverCandidate[]> {
    let textBefore = 0;
    for (const href of this.leading) {
      const page = await this.page(href);
      if (!page || href === this.index.model.navPath) continue;
      if (page.images.length > 0) {
        if (page.textLength === 0 && textBefore <= COVER_PAGE_TEXT) await this.addOpeningPicture(href, page, 'inferred');
        break;
      }
      if (this.isTitlePage(href, page)) break;
      textBefore += page.textLength;
    }
    return this.take();
  }

  /**
   * Last resort: pictures that no text file of the package mentions, as
   * production tools leave the cover in the manifest without a page of its own.
   */
  async unused(): Promise<CoverCandidate[]> {
    const nameless = this.untriedImages().filter(({ name }) => !name.cover && !name.side && !name.other);
    if (nameless.length === 0) return [];
    const use = await this.imageUse();
    const unused = use.complete ? nameless.filter(({ href }) => use.shownAt(href) === undefined) : [];
    if (unused.length <= MAX_UNREFERENCED) {
      for (const { href } of unused) await this.addImage(href, 'unreferenced', 'guessed');
    }
    return this.take();
  }

  /** Every image file of the package, with what its name says. */
  private get images(): ReadonlyArray<{ href: string; name: NameReading }> {
    return (this.allImages ??= this.index.model.manifest
      .filter((m) => imageType(m.href, m.mediaType))
      .map(({ href }) => ({ href, name: this.readName(href) })));
  }

  /** What a file's name says; the stages ask about the same files over and over. */
  private readName(href: string): NameReading {
    let name = this.names.get(href);
    if (!name) this.names.set(href, (name = readEntry(this.index, href)));
    return name;
  }

  /** Those no earlier stage offered in vain. */
  private untriedImages(): ReadonlyArray<{ href: string; name: NameReading }> {
    return this.images.filter(({ href }) => !this.seen.has(href.toLowerCase()));
  }

  /** The pages, anywhere in the book, whose name says that they are the cover. */
  private get namedPages(): readonly string[] {
    return (this.allNamedPages ??= this.index.spine.filter((href) => isCoverName(this.readName(href))));
  }

  private isTitlePage(href: string, page: PageReading): boolean {
    return page.isTitle || isTitleName(this.readName(href));
  }

  private isNamedByIsbn(href: string): boolean {
    const isbn = /^(97[89]\d{10})(?:\.main)?$/i.exec(stem(href))?.[1];
    return isbn !== undefined && (this.hints.identifiers ?? []).some((id) => id.replace(/\D/g, '').endsWith(isbn));
  }

  private take(): CoverCandidate[] {
    const found = this.found;
    this.found = [];
    return found;
  }

  /** Text of a file; each is read once, however many stages look at it, as a reader may have a budget. */
  private text(path: string): Promise<string | undefined> {
    const href = this.index.find(path)?.entry.href ?? path;
    let text = this.texts.get(href);
    if (!text) this.texts.set(href, (text = this.port.readText(href).catch(() => undefined)));
    return text;
  }

  private page(href: string): Promise<PageReading | undefined> {
    let page = this.pages.get(href);
    if (!page) this.pages.set(href, (page = this.openPage(href)));
    return page;
  }

  private async openPage(href: string): Promise<PageReading | undefined> {
    const entry = this.index.find(href)?.entry;
    const picture = (ref: string, textBefore = 0): PageImage => ({ ref, textBefore, saysCover: false, saysOther: false });
    if (entry && imageType(entry.href, entry.mediaType)) {
      // A picture file listed in the spine directly is its own page.
      return { images: [picture(href)], textLength: 0, isCover: false, isTitle: false, isTitledCover: false };
    }
    const text = await this.text(href);
    if (text === undefined) return undefined;
    const doc = parseMarkup(text, 'application/xhtml+xml');
    const page = readPage(doc, href);
    if (page.images.length === 0 && page.textLength <= LEAD_IN_TEXT) {
      for (const ref of await this.backgrounds(doc, href)) page.images.push(picture(ref, page.textLength > 0 ? Infinity : 0));
    }
    return page;
  }

  /** Images a page paints with CSS: inline, in a `<style>`, or in a stylesheet when neither has one. */
  private async backgrounds(doc: Document, href: string): Promise<Set<string>> {
    const found = new Set<string>();
    const add = (url: string | null, base: string) => {
      const ref = resolveImage(url, base);
      if (ref) found.add(ref);
    };
    for (const el of Array.from(doc.querySelectorAll('[style]'))) add(backgroundUrl(el.getAttribute('style') ?? ''), href);
    for (const el of byLocalName(doc, 'style')) for (const url of backgroundUrls(el.textContent ?? '', doc, false)) add(url, href);
    for (const link of byLocalName(doc, 'link').filter((l) => /stylesheet/i.test(l.getAttribute('rel') ?? ''))) {
      if (found.size > 0) break;
      const sheet = resolveImage(link.getAttribute('href'), href);
      const css = sheet && (await this.text(sheet));
      if (css) for (const url of backgroundUrls(css, doc, true)) add(url, sheet);
    }
    return found;
  }

  /** The first page that shows anything. */
  private async openingPage(): Promise<{ href: string; page: PageReading } | undefined> {
    for (const href of this.leading) {
      const page = await this.page(href);
      if (page && href !== this.index.model.navPath && (page.textLength > 0 || page.images.length > 0)) return { href, page };
    }
    return undefined;
  }

  /**
   * No page shows the image, or one of the first does, without prose around
   * it. Among prose or further in, a picture of a cover is an illustration.
   */
  private async isUpFront(href: string, use: ImageUse): Promise<boolean> {
    const at = use.shownAt(href);
    if (at === undefined || at === ELSEWHERE) return true;
    const page = at < LEADING_PAGES ? await this.page(this.index.spine[at]) : undefined;
    return page !== undefined && page.textLength <= COVER_PAGE_TEXT;
  }

  /** Add a reference that may be an image or a document showing it, which then is only marked. */
  private async addReference(path: string, reason: CoverReason, evidence: Evidence): Promise<void> {
    const entry = this.index.find(path)?.entry;
    if (!entry || !isDocument(entry)) return this.addImage(path, reason, evidence);
    const page = await this.page(entry.href);
    // Packages also call the title page the cover. Calibre does the reverse: its cover page is `titlepage.xhtml`.
    const isTitle = page && !page.isCover && !page.isTitledCover && this.isTitlePage(entry.href, page);
    if (page) await this.addPage(entry.href, page, reason, isTitle);
  }

  /** Add what a page shows when its markup or its name says that it is the cover. */
  private async addCoverPage(href: string, isTrusted = saysCover, isDoubtful = () => false): Promise<void> {
    const page = await this.page(href);
    if (page && (page.isCover || isTrusted(this.readName(href)))) {
      await this.addPage(href, page, 'cover-document', isDoubtful());
    }
  }

  /**
   * Add the images a cover page presents: those called the cover first, and
   * SVGs, whose size is unknown, last. Among the others only a plain name
   * counts, as `photo_01.jpg` or `series.jpg` may well be the cover here. The
   * rest of the book may follow in the same file, with pictures among its prose.
   */
  private async addPage(href: string, page: PageReading, reason: CoverReason, isDoubtful = false): Promise<void> {
    const images = page.images
      .filter(({ textBefore }, at) =>
        page.textLength <= COVER_PAGE_TEXT || textBefore <= LEAD_IN_TEXT || (at === 0 && textBefore <= COVER_DESCRIPTION))
      .map((image) => ({ ref: image.ref, rank: this.rank(image), isSvg: this.typeOf(image.ref) === 'image/svg+xml' }))
      .map((image) => (image.rank === 2 ? { ...image, rank: 1 } : image))
      .sort((a, b) => Number(a.isSvg) - Number(b.isSvg) || a.rank - b.rank);
    // Title art sharing the cover's page never stands in for it.
    const wanted = images.some((i) => i.rank === 0) ? images.filter((i) => i.rank < 3) : images;
    for (const { ref } of wanted) await this.addImage(ref, reason, 'marked', href, isDoubtful);
  }

  /**
   * The picture that opens the book is the cover by convention, unless this
   * is the title page. One alone on its page may have any name that does not
   * plainly say otherwise: `ch001_001.jpg` opens a comic. Its label is not
   * enough to refuse it, as covers labelled "Title" exist.
   */
  private async addOpeningPicture(href: string, page: PageReading, evidence?: Evidence): Promise<void> {
    if (this.isTitlePage(href, page)) return;
    const mayBeCover = (image: PageImage): boolean => {
      if (!isPicturePage(page)) return this.rank(image) < 2;
      const name = this.nameOf(image.ref);
      return !isOtherName(name) && !(name.plainlyOther && image.saysOther);
    };
    const images = page.images.filter(mayBeCover);
    const isAlone = page.textLength <= LEAD_IN_TEXT && images.length === 1;
    for (const { ref, textBefore } of images) {
      if (textBefore <= LEAD_IN_TEXT) await this.addImage(ref, 'first-document', evidence ?? (isAlone ? 'opening' : 'inferred'), href);
    }
  }

  /** 0 for an image called the cover, 1 when nothing is said, 2 when its name mentions something else, 3 when it plainly is that. */
  private rank(image: PageImage): 0 | 1 | 2 | 3 {
    const name = this.nameOf(image.ref);
    if (image.saysCover || name.cover) return 0;
    if (image.saysOther || name.plainlyOther || name.side) return 3;
    return name.other ? 2 : 1;
  }

  private nameOf(ref: string): NameReading {
    return ref.startsWith('data:') ? readName('') : this.readName(ref);
  }

  private typeOf(ref: string): string {
    const entry = this.index.find(ref)?.entry;
    return imageType(entry?.href ?? ref, entry?.mediaType ?? '');
  }

  /** Add an image by path or `data:` URI, once. */
  private async addImage(ref: string, reason: CoverReason, evidence: Evidence, via?: string, isDoubtful = false): Promise<void> {
    const origin = { ...(via ? { via } : {}), ...(isDoubtful ? { doubtful: true as const } : {}) };
    if (ref.startsWith('data:')) {
      const mediaType = /^data:([^;,]+)/i.exec(ref)?.[1].toLowerCase() ?? '';
      const href = via ?? '';
      if (!this.claim(`${href}#${ref.length}:${ref.slice(-32)}`)) return;
      this.found.push({ href, mediaType, reason, evidence, ...origin, data: ref });
      return;
    }
    const entry = this.index.find(ref)?.entry;
    const href = entry?.href ?? normalizePath(ref);
    const mediaType = this.typeOf(ref);
    if (!mediaType || !this.claim(href)) return;
    const text = mediaType === 'image/svg+xml' ? await this.text(href) : undefined;
    if (text !== undefined) {
      const { linked, paints } = readSvg(parseMarkup(text), href);
      for (const picture of linked) await this.addImage(picture, reason, evidence === 'declared' ? 'marked' : evidence, href, isDoubtful);
      if (!paints) return;
    }
    this.found.push({ href, mediaType, reason, evidence, ...origin });
  }

  private claim(key: string): boolean {
    const folded = key.toLowerCase();
    if (this.seen.has(folded)) return false;
    this.seen.add(folded);
    return true;
  }

  private imageUse(): Promise<ImageUse> {
    return (this.use ??= this.lookUpImages());
  }

  /** Look for the file name of every image in every document, SVG and stylesheet of the package. */
  private async lookUpImages(): Promise<ImageUse> {
    const key = (href: string) => foldNames(basename(href)).trim();
    const pending = new WantedNames(this.images.map(({ href }) => key(href)));
    const first = new Map<string, number>();
    const { manifest, spine } = this.index.model;
    const others = manifest
      .filter((m) => isDocument(m) || /css|svg/.test(m.mediaType) || /\.(css|svg)$/i.test(m.href))
      .map((m) => m.href)
      .filter((href) => this.index.spineIndexOf(href) < 0);
    const budget = { left: MAX_LOOKUPS };
    let complete = true;
    for (const [position, href] of [...spine, ...others].entries()) {
      if (pending.size === 0) break;
      const at = position < spine.length ? position : ELSEWHERE;
      // A picture listed in the spine is a page of its own.
      const isPicture = pending.has(key(href)) && !/\.svg$/i.test(href);
      // Not kept: a whole book is large, and nothing reads it again.
      const text = isPicture ? '' : await (this.texts.get(href) ?? this.port.readText(href).catch(() => undefined));
      const names = isPicture ? [key(href)] : text === undefined ? undefined : namesIn(text, pending, budget);
      if (!names) complete = false;
      for (const name of names ?? []) {
        first.set(name, at);
        pending.delete(name);
      }
    }
    return { complete, shownAt: (href) => first.get(key(href)) };
  }
}

// ── Validation ────────────────────────────────────────────────────────────

type ImageProbeResult = { width: number; height: number } | 'undecodable' | 'unknown';
export type ImageProbe = (blob: Blob) => Promise<ImageProbeResult>;

export interface CoverPick {
  candidate: CoverCandidate;
  blob: Blob;
  width?: number;
  height?: number;
  /** A declared thumbnail, or a wide picture on a cover page: a better one may be marked as the cover elsewhere. */
  provisional?: boolean;
}

interface CoverRejection {
  candidate: CoverCandidate;
  why: 'missing' | 'undecodable' | 'implausible-size' | 'unverifiable' | 'ambiguous';
}

export interface CoverChoice {
  pick?: CoverPick;
  rejected: CoverRejection[];
}

/** Portrait-ish and big enough to be a cover, not a logo, icon or spacer. */
export function isPlausibleCoverSize(width: number, height: number): boolean {
  if (width < 150 || height < 200) return false;
  const ratio = width / height;
  return ratio >= 0.4 && ratio <= 1.1;
}

/** The shape nearly every book cover has; required of images nothing but position speaks for. */
function isTypicalCoverSize(width: number, height: number): boolean {
  const ratio = width / height;
  return width >= 200 && height >= 300 && ratio >= 0.5 && ratio <= 0.9;
}

/** Smaller than a library card shows it: probably a thumbnail of the real cover. */
const isThumbnail = (width: number, height: number): boolean => width * height < 200 * 300;

/** An opened-out jacket (back, spine and front in one scan) or a landscape cover. */
const isWide = (width: number, height: number): boolean => height >= 300 && width / height > 1.1 && width / height <= 2.6;

const MIN_DECLARED_SIDE = 48;

type Fit = 'good' | 'provisional' | 'no';

function sizeFit(evidence: Evidence, width: number, height: number): Fit {
  switch (evidence) {
    case 'declared':
      if (width < MIN_DECLARED_SIDE || height < MIN_DECLARED_SIDE) return 'no';
      return isThumbnail(width, height) ? 'provisional' : 'good';
    case 'marked':
      if (isPlausibleCoverSize(width, height)) return 'good';
      return isWide(width, height) ? 'provisional' : 'no';
    case 'opening':
      return isPlausibleCoverSize(width, height) ? 'good' : 'no';
    case 'inferred':
    case 'guessed':
      return isTypicalCoverSize(width, height) ? 'good' : 'no';
  }
}

/** Evidence that stands without a look at the image: a marker, or a page or name that says so. */
const isSaidToBeCover = ({ evidence }: CoverCandidate): boolean => evidence === 'declared' || evidence === 'marked';

/**
 * May a full-size image take the place of the provisional cover in hand? In
 * place of a DECLARED one it has to be called the cover too, as position or a
 * likeness in size prove nothing, and to have its proportions. In place of a
 * wide picture anything will do that has more than its shape to show for it.
 */
function outdoes(held: CoverPick, candidate: CoverCandidate, width: number, height: number): boolean {
  if (candidate.doubtful) return false;
  if (held.candidate.evidence !== 'declared') return candidate.evidence !== 'guessed';
  if (!isSaidToBeCover(candidate)) return false;
  return Math.abs(width / height / (held.width! / held.height!) - 1) <= 0.06;
}

function dataUriToBlob(uri: string): Blob | undefined {
  const [, type, payload] = /^data:([^;,]*)[^,]*;base64,([^]*)$/i.exec(uri) ?? [];
  if (!payload) return undefined;
  try {
    return new Blob([Uint8Array.from(atob(payload.replace(/\s+/g, '')), (c) => c.charCodeAt(0))], { type });
  } catch {
    return undefined;
  }
}

/**
 * Read and validate candidates in order; the first good one wins.
 *
 * `held` is a provisional pick from an earlier list: it is returned unless a
 * candidate outdoes it.
 */
export async function chooseCover(
  candidates: CoverCandidate[],
  readBlob: (candidate: CoverCandidate) => Promise<Blob | undefined>,
  probe: ImageProbe,
  held?: CoverPick,
): Promise<CoverChoice> {
  const rejected: CoverRejection[] = [];
  /** The one `guessed` image that could be the cover; with a second there is no telling. */
  let guess: CoverPick | undefined;
  let ambiguous = false;

  for (const candidate of candidates) {
    const blob = candidate.data
      ? dataUriToBlob(candidate.data)
      : await readBlob(candidate).catch(() => undefined);
    if (!blob || blob.size === 0) {
      rejected.push({ candidate, why: 'missing' });
      continue;
    }
    const probed = await probe(blob).catch((): ImageProbeResult => 'undecodable');
    if (probed === 'undecodable') {
      rejected.push({ candidate, why: 'undecodable' });
      continue;
    }
    if (probed === 'unknown') {
      // No decoder on this platform (or a vector image): only evidence that
      // stands without a size check is trusted.
      if (!held && isSaidToBeCover(candidate)) return { pick: { candidate, blob }, rejected };
      rejected.push({ candidate, why: 'unverifiable' });
      continue;
    }
    const { width, height } = probed;
    const pick: CoverPick = { candidate, blob, width, height };
    const fit = sizeFit(candidate.evidence, width, height);
    // Wide art on a title page the package calls the cover is just that.
    const isTitleArt = fit === 'provisional' && candidate.doubtful && candidate.reason !== 'cover-document';
    if (fit === 'no' || isTitleArt) {
      rejected.push({ candidate, why: 'implausible-size' });
      continue;
    }
    if (fit === 'provisional') {
      held ??= { ...pick, provisional: true };
      continue;
    }
    if (held) {
      if (!outdoes(held, candidate, width, height)) continue;
    } else if (candidate.evidence === 'guessed') {
      ambiguous = ambiguous || guess !== undefined;
      guess = pick;
      continue;
    }
    return { pick, rejected };
  }
  if (held) return { pick: held, rejected };
  if (guess && ambiguous) rejected.push({ candidate: guess.candidate, why: 'ambiguous' });
  return { pick: ambiguous ? undefined : guess, rejected };
}
