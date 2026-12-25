/**
 * Sentence extraction — the INGESTION-side half of TTS content preparation
 * (contract C8): walks a chapter's DOM and produces sentences with their CFIs,
 * plus the citation markers suppressed from spoken text.
 */
import { TextSegmenter } from '../tts/TextSegmenter';
import { Sanitizer } from '../tts/processors/Sanitizer';
import { createLogger } from '../logger';
import { epubTypes } from '../epub/structure/markup';
import { linksWithinSection } from '../epub/structure/paths';
import { withLookbehind } from '../lookbehind';
import type { SentenceNode, ExtractionResult, CitationMarker } from '~types/tts-content';

const logger = createLogger('TTS-Utils');

// Consumption types live in the types layer (so the TTS engine never imports
// the extractor); re-exported for ingestion-side callers.
export type { SentenceNode, ExtractionResult };

export { TTS_EXTRACTION_VERSION } from './extraction-version';

// Font-size ratio below which an inline element is treated as superscript/subscript.
// Used as a fixed diagnostic threshold — not a tuning target.
const CITATION_FONT_SIZE_RATIO = 0.85;

/** Citation text patterns: bare/bracketed numbers, parenthesized numbers, symbol markers. */
const CITATION_TEXT_RE = /^\[?\(?\d{1,3}\)?\]?$|^[*†‡§¶]+$/;

/**
 * Labels that only a matching link can tell from ordinary text: "12." opens
 * list items, "1024" is a page or a year, "[a]" may be an interpolation.
 */
const LINKED_LABEL_RE = /^[[(]?\d{1,4}[\])]?[.:)]?$|^\[[a-z]{1,2}\]$/i;

/** Numbers in a circle: "①", "㉑", "❶". */
const CIRCLED_NUMBER = '\\u2460-\\u2473\\u2776-\\u277f\\u24eb-\\u24f4\\u3251-\\u325f\\u32b1-\\u32bf';

/**
 * Note labels as Chinese books set them: "①", "〔1〕", "［12］", "【三】",
 * "注1", "[注]". On the line "（一）" and "①" also open list items, so these
 * count only where something else says note: raised, or a note's link.
 */
const CJK_LABEL_RE = new RegExp(
    String.raw`^(?:[${CIRCLED_NUMBER}]|[0-9０-９]{1,3}|[[(〔［【（](?:[注註]?[0-9０-９]{1,3}|[注註]?[〇一二三四五六七八九十百]{1,4}|[注註]|[注註]?[${CIRCLED_NUMBER}])[\])〕］】）]|[注註](?:[0-9０-９]{1,3}|[〇一二三四五六七八九十百]{1,4}|[${CIRCLED_NUMBER}])?)$`, 'u',
);
/** Of those, the ones a link inside the section is enough for. */
const CJK_LINKED_LABEL_RE = new RegExp(String.raw`^[${CIRCLED_NUMBER}〔［]`, 'u');

/** No label is longer than this; longer text is rejected without being flattened. */
const MAX_LABEL_LENGTH = 8;

/** What stands before the note word in an id: the way back ("r"), then the part of the book ("ch12", "fm1", "conc"). */
const NOTE_ID_PREFIX = String.raw`(?:r|ref|rev|back)?(?:(?:c|ch|chap|chapter|cap|app|a|p|part|s|sec|fm|bm|int|intro|pref)\d{1,3}|int|intro|pref|conc?|epi)?`;

/**
 * An id that names a note: "fn12", "ch2-note-3", "rch4fn1", "bm1en2", "NFIN4".
 * The word must begin a part of the id: generated ids end in random letters
 * ("_x0nf79").
 */
const NOTE_ID_RE = new RegExp(
    String.raw`(?:^|[-_.:])${NOTE_ID_PREFIX}e?(?:foot|end|fuss)?(?:f?note|nota|nts?|fn|ftn|fnt|edn|nf|nfin|ntf|en|anm)(?:[-_]?ref)?[-_]?\d{1,9}[a-z]?$`, 'i',
);

/** An id that says "footnote" in full, whatever follows it ("footnote_1f10bfd7"). */
const FOOTNOTE_ID_RE = /(?:^|[-_.:])(?:foot|end)[-_]?note(?![a-z])/i;

/** An id that names a page of the print edition, a verse of the Bible or an index entry ("page_85", "v27004009", "gi_index_dest_Ames"). */
const PLACE_ID_RE = /#(?:(?:.*[-_.:])?(?:(?:page|pg)[-_]?\d{1,5}|v\d{7,9})$|(?:.*[-_.:])?index[-_.:])/i;

/** The words for a note, which a link to one may stand beside: "see note 12". */
const NOTE_WORDS = '(?:foot|end)?notes?|anmerkung(?:en)?|(?:fu(?:ß|ss)|end)noten?|notas?|примечани[еяй]';
/** The same in short, with or without a full stop. After a whole word it ends the sentence: "several days. 4". */
const NOTE_ABBREVIATIONS = 'nn?|fn|anm|прим';

/**
 * Words that announce a pointer to a numbered place, whose number belongs to
 * the sentence ("see chapter 4"), in the languages books here are mostly in.
 */
const PLACE_WORDS = [
    NOTE_WORDS,
    'chapters?|sections?|parts?|questions?|figures?|tables?|pages?|verses?|steps?|items?|lines?|lessons?',
    'exercises?|examples?|problems?|equations?|theorems?|appendix|volumes?|numbers?|psalms?|books?|rules?|days?|weeks?',
    'paragraphs?|articles?|canons?|clauses?',
    '(?:turn|go|back|return|skip) to',
    'kapiteln?|abschnitte?n?|seiten?|abbildung(?:en)?|tabellen?|teil|hoofdstuk(?:ken)?',
    'chapitres?|parties?|tableaux?',
    'cap[ií]tulos?|secci[oó]n(?:es)?|p[aá]ginas?|figuras?|tablas?|partes?|capitol[oi]|sezion[ei]|se[cç][aã]o',
    'глав[аеуыой]{0,2}|раздел[аеу]?|част[ьи]|страниц[аеуы]',
].join('|');
const PLACE_ABBREVIATIONS = [
    NOTE_ABBREVIATIONS,
    'chaps?|chs?|secs?|sect|figs?|pp?|vv?|eqs?|vols?|nos?|pss?|paras?|pars?|arts?|kap|abb|cap|p[aá]gs?|гл|стр|рис|табл',
].join('|');

/** The same in Chinese, written with no space before the number: "如图3所示", "见表2、3". */
const CJK_NOTE_WORDS = '[注註]释?|[注註]釋';
/** Each place word is also the tail of everyday words (问题, 方式, 发表, 文章), after which a number is a note's. */
const CJK_PLACE_WORDS = [
    '第', '(?<![意企版地蓝藍宏])[图圖]', '(?<![发發代外年钟鐘手])表', '(?<![意看偏听聽遇预預远遠])[见見]',
    '(?<![文乐樂印勋勳徽宪憲])章', '(?<![环環细細情季礼禮关關调調])[节節]', '[页頁卷]', '(?<![信教链鏈面苗])[条條]',
    '(?<![方形模公仪儀样樣格正])式', '(?<![比惯慣案先事范範定])例', '(?<![问問话話课課主难難专專命议議标標])[题題]',
    '附录|附錄', CJK_NOTE_WORDS,
].join('|');

/** One of these words right before the number, or before a list the number continues: "chapters 3 and", "vv. 7,". */
function pointerPattern(words: string, abbreviations: string, cjkWords: string): RegExp {
    const listed = String.raw`\d{1,4}(?:\s?[–—-]\s?|[,;]\s+(?:and |or )?|\s+(?:and|or|to|through|und|bis|et|ou|y|o|e|и|&)\s+)`;
    return new RegExp(String.raw`(?:(?:(?:^|[^\p{L}\p{N}])(?:(?:${words})|(?:${abbreviations})\.?)\s+|[§¶]\s*)(?:${listed}){0,40}|(?:${cjkWords})\s*(?:\d{1,4}\s?[、，和及至与與到–—-]\s?){0,40})[(\[（]?$`, 'iu');
}
const placePointer = withLookbehind(
    () => pointerPattern(PLACE_WORDS, PLACE_ABBREVIATIONS, CJK_PLACE_WORDS),
    pointerPattern(PLACE_WORDS, PLACE_ABBREVIATIONS, `第|${CJK_NOTE_WORDS}`),
);
const NOTE_POINTER_RE = pointerPattern(NOTE_WORDS, NOTE_ABBREVIATIONS, `第|${CJK_NOTE_WORDS}`);

/** Nothing but the word itself, as where the number names the paragraph: "Exercise 4." */
const ONE_WORD_RE = /^\P{L}*\p{L}+\P{L}*$/u;

/** How much text before a link is read for such a word. */
const POINTER_CONTEXT = 160;

/** "Matt. 5:" before the verse, or "Matt. 5:3, " before the next one. */
const CHAPTER_AND_VERSE_RE = /\d:\s?(?:\d{1,3}(?:\s?[–—-]\s?|,\s+)){0,20}$/;

/** A sentence of three words or more that has just ended. */
const ENDED_SENTENCE_RE = /\p{L}\S*\s+\S*\p{L}.*\s\S*\p{L}{2}[.!?…][”’"'»)\]]{0,2}$/u;
/**
 * How such a sentence ends. ENDED_SENTENCE_RE backtracks over the whole
 * context before it can fail, so text without this ending never reaches it:
 * an index asks the question for each of its thousands of page links.
 */
const SENTENCE_END_RE = /\p{L}{2}[.!?…][”’"'»)\]]{0,2}$/u;
/** A word inside running text, with the punctuation and quotes that follow it. */
const SENTENCE_WORD_RE = /\p{L}{2}[,;]?[”’"'»)\]]{0,2}$/u;
/** Shorter text without a full stop is an entry of an index or a contents list, not a sentence. */
const MIN_SENTENCE_LENGTH = 40;
/** So is text without a full stop that holds more numbers than this. */
const MAX_SENTENCE_NUMBERS = 2;

/**
 * Result of citation detection.
 *  - isCitation: element should be suppressed from spoken text.
 *  - marker: full marker metadata, present only when a CFI could be generated.
 *
 * Suppression is intentionally decoupled from capture: a qualifying <sup>/<a>
 * is always suppressed even if CFI generation fails, but it is only recorded
 * as a marker when its CFI is available.
 */
interface CitationDetection {
    isCitation: boolean;
    marker: CitationMarker | null;
}

const NO_CITATION: CitationDetection = { isCitation: false, marker: null };

/**
 * True when `el` is the first non-whitespace content of its nearest block-level ancestor —
 * i.e., the block "leads with" this marker. Typical of a footnote/endnote entry that opens
 * with its reference anchor, as opposed to an in-text citation that follows running prose.
 */
function isLeadingInBlock(el: Element): boolean {
    let node: Node = el;
    while (node.parentElement) {
        const parent = node.parentElement;
        // Any non-whitespace sibling before us at this level means we don't lead the block.
        let sib = node.previousSibling;
        while (sib) {
            if ((sib.textContent || '').trim() !== '') return false;
            sib = sib.previousSibling;
        }
        if (BLOCK_TAGS.has(parent.tagName.toUpperCase())) return true;
        node = parent;
    }
    return true;
}

/** Every character a label without letters can hold, plus surrounding whitespace. */
const CITATION_ALLOWED_TEXT_RE = /^[\s\d()[\]*†‡§¶]*$/;

/**
 * `el.textContent`, or null as soon as it can no longer be a label. Detection
 * runs on every <sup>/<sub>/<a>/<span> of every chapter, so a <span> wrapping
 * a whole paragraph is rejected without being flattened into a string first.
 */
function citationCandidateText(el: Element): string | null {
    let text = '';
    const visit = (node: Node): boolean => {
        if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
            const data = node.textContent || '';
            if (!CITATION_ALLOWED_TEXT_RE.test(data) && data.trim().length > MAX_LABEL_LENGTH) return false;
            text += data;
            return true;
        }
        for (const child of node.childNodes) {
            if (!visit(child)) return false;
        }
        return true;
    };
    return visit(el) ? text : null;
}

type TargetLookup = (href: string) => Element | null;

/**
 * Finds what a link leads to in the section being extracted, if it stays there:
 * every chapter of a Bible may have its own "v3". Ids given as `<a name>`
 * are indexed once, on first need: looking one up is a full scan, and a
 * chapter can hold thousands of links.
 */
function createTargetLookup(doc: Document, section: string | undefined): TargetLookup {
    let names: Map<string, Element> | undefined;
    return (href) => {
        const fragment = href.slice(href.indexOf('#') + 1);
        if (!href.includes('#') || !fragment || (section && !linksWithinSection(href, section))) return null;
        let id = fragment;
        try {
            id = decodeURIComponent(fragment);
        } catch {
            // Not percent-encoded after all: use it as written.
        }
        const byId = doc.getElementById(id);
        if (byId) return byId;
        if (!names) {
            names = new Map();
            for (const a of doc.querySelectorAll('a[name]')) names.set(a.getAttribute('name') ?? '', a);
        }
        return names.get(id) ?? null;
    };
}

/** The end of the text that precedes `el` in its block. */
function textBefore(el: Element, length: number): string {
    let text = '';
    for (let from: Element | null = el; from && text.length < length; from = from.parentElement) {
        if (from !== el && BLOCK_TAGS.has(from.tagName.toUpperCase())) break;
        for (let node = from.previousSibling; node && text.length < length; node = node.previousSibling) {
            text = (node.textContent || '') + text;
        }
    }
    return text.slice(-length);
}

/**
 * True when the sentence needs the number: "see chapter 4". A link whose id
 * names a note, or leads to one that links back, is needed only where the
 * sentence speaks of notes; after any other word ("in this chapter ⁴") or a
 * colon ("he wrote in 1559:⁵") it is a reference. The number in "Exercise 4."
 * at the start of a paragraph is its name, though the answer links back to it.
 */
function namesPlace(el: Element, href: string, label: string, lookup: TargetLookup): boolean {
    if (PLACE_ID_RE.test(href)) return true;
    const before = textBefore(el, POINTER_CONTEXT);
    if (NOTE_POINTER_RE.test(before)) return true;
    const id = href.slice(href.lastIndexOf('#') + 1);
    if (NOTE_ID_RE.test(id) || FOOTNOTE_ID_RE.test(id)) return false;
    if (!placePointer().test(before) && !CHAPTER_AND_VERSE_RE.test(before)) return false;
    return ONE_WORD_RE.test(before) || !isAnswered(href, label, el, lookup);
}

/** True for a number set against the end of a sentence without a space, as only references to notes are. */
function isGluedToSentence(el: Element): boolean {
    const before = textBefore(el, POINTER_CONTEXT);
    const isInSentence = before.length >= MIN_SENTENCE_LENGTH && SENTENCE_WORD_RE.test(before)
        && (before.match(/\d+/g) ?? []).length <= MAX_SENTENCE_NUMBERS;
    return (isInSentence || (SENTENCE_END_RE.test(before) && ENDED_SENTENCE_RE.test(before))) && !placePointer().test(`${before} `);
}

/** A link into a notes file ("notes.xhtml#x"), or to an id that names a note ("app2.xhtml#fn12"). */
function isNoteHref(href: string): boolean {
    return /notes|endnote|footnote/i.test(href) || (href.includes('#') && NOTE_ID_RE.test(href.slice(href.lastIndexOf('#') + 1)));
}

/** True for a number that opens a heading: the heading's own number, not a note's. */
function opensHeading(el: Element): boolean {
    return el.closest('h1, h2, h3, h4, h5, h6') !== null && isLeadingInBlock(el);
}

/**
 * True when `href` lands, in this same document, on the same label carried by
 * another link or superscript: the two ends of a note. This holds however the
 * publisher spelled the link ("#n1" or "chapter3.xhtml#d12e40") and the label
 * ("1", "1.", "[1]"). Neither end may be the number of a heading, which a
 * contents list or a "see chapter 7" shares with the heading's own link.
 */
function linksToSameLabel(href: string, label: string, from: Element, lookup: TargetLookup): boolean {
    return labelAtTarget(href, label, from, lookup) !== null;
}

/** The link or superscript with the same label that `href` lands on. */
function labelAtTarget(href: string, label: string, from: Element, lookup: TargetLookup): Element | null {
    const target = lookup(href);
    if (!target || target.contains(from) || from.contains(target) || opensHeading(from)) return null;
    const holder = firstTextAt(target)?.parentElement?.closest('a[href], sup');
    if (!holder || opensHeading(holder)) return null;
    const bare = (text: string) => text.replace(/[^\p{L}\p{N}*†‡§¶]/gu, '');
    return bare(holder.textContent || '') === bare(label) ? holder : null;
}

/**
 * The first text at or after a link's target. The id may sit on a label, on
 * an empty anchor before it, or on the block that opens with it.
 */
function firstTextAt(target: Element): Node | null {
    const doc = target.ownerDocument;
    const walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_TEXT);
    walker.currentNode = target;
    let node = walker.nextNode();
    while (node && !(node.textContent || '').trim()) node = walker.nextNode();
    return node;
}

/** True when `href` leads to the same label and that links back to this very link, as a note does and no chapter or verse. */
function isAnswered(href: string, label: string, from: Element, lookup: TargetLookup): boolean {
    const answer = labelAtTarget(href, label, from, lookup)?.closest('a[href]');
    if (!answer || answer.closest('h1, h2, h3, h4, h5, h6')) return false;
    const origin = lookup(answer.getAttribute('href') || '');
    return !!origin && (origin.contains(from) || from.contains(firstTextAt(origin)));
}

/** True when a stylesheet lifts the element off the baseline: as a superscript, or by a distance and in small print. */
function isRaised(el: Element, doc: Document): boolean {
    try {
        const style = doc.defaultView?.getComputedStyle(el);
        if (!style || !el.parentElement) return false;
        const { verticalAlign } = style;
        if (verticalAlign === 'super') return true;
        if (!/^(?:text-)?top$/.test(verticalAlign) && !(parseFloat(verticalAlign) > 0)) return false;
        const parentSize = parseFloat(doc.defaultView?.getComputedStyle(el.parentElement).fontSize ?? '');
        return parseFloat(style.fontSize) < parentSize * CITATION_FONT_SIZE_RATIO;
    } catch {
        return false;
    }
}

/** The element is, contains or sits inside a link, or is marked as a note reference. */
function isNoteReference(el: Element): boolean {
    if (el.tagName.toUpperCase() === 'A' || el.querySelector('a') || el.closest('a')) return true;
    const marked = (node: Element) =>
        node.getAttribute('epub:type') === 'noteref' || node.getAttribute('role') === 'doc-noteref';
    return marked(el) || Array.from(el.children).some(marked);
}

/** Units a raised number commonly follows: m², cm³, km², ft², s⁻¹ … */
const UNIT_BEFORE_EXPONENT_RE = /(?:^|[\s\d(/·×*])(?:[mcdkµn]?m|km|ft|in|yd|mi|s|g|kg|[mk]?[lL]|[kM]?[WVAJN]|Hz|Pa)$/;

/** True when the text right before `el` ends in a digit, or in a unit that itself follows a number. */
function followsDigitOrUnit(el: Element): boolean {
    const previous = el.previousSibling;
    if (!previous || previous.nodeType !== 3) return false;
    const before = previous.textContent ?? '';
    if (before === '' || /\s$/.test(before)) return false;
    if (/\d$/.test(before)) return true;
    return UNIT_BEFORE_EXPONENT_RE.test(before) && /\d[\s\u00a0]?[^\s\d]*$/.test(before.slice(-12));
}

/** A raised number that can be an exponent: "6", "-6", "−12". */
const EXPONENT_TEXT_RE = /^[-−–+]?\d{1,3}$/;

/**
 * The exponent a raised element writes, or null when it is not one.
 *
 * A raised number is a POWER when it directly follows a number ("10⁶",
 * "5 × 10³") or a unit after a number ("40 m²") and is not a link or marked
 * as a note. One exception: a raised number after a YEAR ("born in 1776¹²")
 * is a note marker — four digits standing alone, 1000–2999.
 */
function exponentOf(el: Element): string | null {
    const text = (el.textContent ?? '').trim();
    if (!EXPONENT_TEXT_RE.test(text)) return null;
    if (isNoteReference(el) || !followsDigitOrUnit(el)) return null;
    const before = el.previousSibling?.textContent ?? '';
    const base = /(?:^|[^\d.,])(\d+)$/.exec(before);
    if (base && base[1].length === 4 && Number(base[1]) >= 1000 && Number(base[1]) <= 2999) return null;
    return text.replace(/[−–]/, '-').replace(/^\+/, '');
}

/**
 * How a power is SAID, appended to its base ("10" + " to the 6"). Printed, an
 * exponent is only raised digits; handed to a voice as they stand they join
 * the base — "10⁷⁷" was read "one thousand seventy-seven".
 */
function spokenExponent(exponent: string, locale: string | undefined): string {
    const negative = exponent.startsWith('-');
    const n = negative ? exponent.slice(1) : exponent;
    const lang = (locale ?? 'en').toLowerCase().split(/[-_]/)[0];
    switch (lang) {
        case 'zh':
            if (!negative && n === '2') return '的平方';
            if (!negative && n === '3') return '的立方';
            return `的${negative ? (/hant|tw|hk|mo/i.test(locale ?? '') ? '負' : '负') : ''}${n}次方`;
        case 'ja':
            return `の${negative ? 'マイナス' : ''}${n}乗`;
        case 'es':
        case 'pt':
            return ` elevado a ${negative ? 'menos ' : ''}${n}`;
        case 'fr':
            return ` puissance ${negative ? 'moins ' : ''}${n}`;
        case 'de':
            return ` hoch ${negative ? 'minus ' : ''}${n}`;
        case 'en':
            if (!negative && n === '2') return ' squared';
            if (!negative && n === '3') return ' cubed';
            return ` to the ${negative ? 'minus ' : ''}${n}`;
        default:
            // No wording for this language: at least keep base and exponent apart.
            return ` ^ ${exponent}`;
    }
}

/**
 * Classifies an inline element as a citation marker and captures its metadata.
 * Handles <sup>, <sub>, <a> with note-link semantics, and CSS superscripts.
 */
function detectCitationMarkerElement(
    el: Element,
    cfiGenerator: (range: Range) => string | null,
    doc: Document,
    lookup: TargetLookup,
): CitationDetection {
    const tagName = el.tagName.toUpperCase();
    const candidate = citationCandidateText(el);
    if (candidate === null) return NO_CITATION;
    const text = candidate.trim();

    // The link may be the element itself, inside it, or around it.
    const anchor = tagName === 'A' ? el : el.querySelector('a[href]') ?? el.closest('a[href]');
    const href = anchor?.getAttribute('href') || '';

    const isCjkLabel = !CITATION_TEXT_RE.test(text) && CJK_LABEL_RE.test(text)
        && (tagName === 'SUP' || isNoteHref(href) || (href.startsWith('#') && CJK_LINKED_LABEL_RE.test(text)) || isRaised(el, doc));
    const isPlainLabel = isCjkLabel || CITATION_TEXT_RE.test(text);
    if (!isPlainLabel && !LINKED_LABEL_RE.test(text)) return NO_CITATION;

    // Guard: skip if inside MathML (superscript numbers are exponents there)
    if (el.closest && el.closest('math, [role="math"], .MathJax, .MathJax_Preview')) return NO_CITATION;

    const isNumeric = isCjkLabel || /\d/.test(text);

    // LOWERED text is never a note marker: a subscript is part of what the
    // sentence says (H₂O, x₁). Dropping it read "H2O" as "HO".
    if (tagName === 'SUB') return NO_CITATION;

    // A RAISED number is a note marker — unless it is an exponent (see
    // exponentOf). Dropping those read "10⁶ cells" as "10 cells".
    if (exponentOf(el) !== null) return NO_CITATION;

    const role = anchor?.getAttribute('role');
    // A reference to a source may be a year: "Hale (1931)" is read out, "[5]" is not.
    const isDeclaredNote = anchor?.getAttribute('epub:type') === 'noteref' || role === 'doc-noteref' || (role === 'doc-biblioref' && !/\d{4}/.test(text));

    if (!isPlainLabel && !isDeclaredNote && !linksToSameLabel(href, text, el, lookup)) return NO_CITATION;

    let isSuper = tagName === 'SUP';
    let fontSizeRatio: number | undefined;

    if (!isSuper) {
        if (tagName === 'A') {
            if (!isDeclaredNote && isNumeric && namesPlace(el, href, text, lookup) && !isRaised(el, doc)) return NO_CITATION;
            // Anchor is a citation if it has note-link semantics, or is raised
            // off the line. A linked symbol is never words to be read.
            const isNoteLink = isDeclaredNote || !isPlainLabel || href.startsWith('#') || isNoteHref(href)
                || (href.includes('#') && (!isNumeric || isGluedToSentence(el)));
            if (!isNoteLink && !linksToSameLabel(href, text, el, lookup) && !isRaised(el, doc)) return NO_CITATION;
            isSuper = true;
        } else {
            // SPAN or other inline: need computed style to confirm superscript.
            // No defaultView (e.g. DOMParser docs at read-time) → cannot classify → skip.
            const win = doc.defaultView;
            if (!win) return NO_CITATION;
            try {
                const style = win.getComputedStyle(el);
                const va = style.verticalAlign;
                if (va === 'sub') return NO_CITATION; // lowered: part of the text (see SUB above)
                if (va === 'super') {
                    isSuper = true;
                } else if (el.parentElement) {
                    const parentStyle = win.getComputedStyle(el.parentElement);
                    const elSize = parseFloat(style.fontSize);
                    const parentSize = parseFloat(parentStyle.fontSize);
                    if (parentSize > 0) {
                        fontSizeRatio = elSize / parentSize;
                        if (fontSizeRatio < CITATION_FONT_SIZE_RATIO) isSuper = true;
                    }
                }
            } catch {
                // ignore
            }
            if (!isSuper) return NO_CITATION;
        }
    }

    // Qualified citation → always suppress. Generate CFI to capture metadata; if
    // CFI generation fails, still suppress but record no marker.
    let cfi: string | null = null;
    try {
        const range = doc.createRange();
        range.selectNode(el);
        cfi = cfiGenerator(range);
    } catch {
        // ignore
    }
    if (!cfi) return { isCitation: true, marker: null };

    // Detect glued: marker immediately follows text without whitespace
    const prevSibling = el.previousSibling;
    const glued = prevSibling?.nodeType === Node.TEXT_NODE &&
        !/\s$/.test(prevSibling.textContent || '');

    return {
        isCitation: true,
        marker: {
            cfi,
            markerText: text,
            super: tagName === 'SUP' || isSuper,
            numeric: isNumeric,
            glued: !!glued,
            leading: isLeadingInBlock(el),
            fontSizeRatio,
            targetHref: href || undefined,
        },
    };
}

export interface ExtractionOptions {
    /** Sanitize extracted text (default true). */
    sanitizationEnabled?: boolean;
    /** Segmentation locale (book language). */
    locale?: string;
    /** File the text comes from, to tell its own ids from those of other files. */
    sectionHref?: string;
}

const BLOCK_TAGS = new Set([
    'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'LI', 'BLOCKQUOTE', 'PRE', 'SECTION', 'ARTICLE',
    'MAIN', 'ASIDE', 'HEADER', 'FOOTER', 'FIGURE', 'FIGCAPTION',
    'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'TD', 'TH', 'DL', 'DT', 'DD',
    'NAV', 'ADDRESS', 'HR',
    'CENTER', 'DETAILS', 'SUMMARY', 'FIELDSET', 'LEGEND'
]);

/** Tags whose subtrees never contribute spoken text. */
const IGNORED_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'IMG', 'VIDEO', 'AUDIO', 'IFRAME',
    'OBJECT', 'TITLE', 'META', 'LINK', 'BASE', 'HEAD',
    // Ruby annotations: the reading printed OVER the characters (pinyin,
    // furigana) and its fallback parentheses. Spoken, "漢字" came out as
    // "漢hàn字zì" — every word read twice.
    'RT', 'RP', 'RTC',
    // MathML's machine-readable copy of an equation (usually TeX): never shown.
    'ANNOTATION', 'ANNOTATION-XML',
]);

const HAN_RE = /\p{Script=Han}/u;

/** Characters set without spaces between them: ideographs and the punctuation that goes with them. */
const CJK_RUN = String.raw`\p{Script=Han}\u3001-\u3011\u3014-\u301f，．：；！？（）“”‘’…—`;
/** A line break of the source file inside a run of Chinese, with the indent of the next line. */
const CJK_LINE_BREAK_RE = new RegExp(String.raw`([${CJK_RUN}])[^\S\r\n]*[\r\n]\s*(?=[${CJK_RUN}])`, 'gu');

/**
 * Everything but what must stay as printed in a Chinese sentence: fullwidth
 * punctuation ("," for "，" is a typing error there, and "3:20" is not
 * "3：20"), the ellipsis, and raised digits, which would join their base
 * ("10²" → "102").
 */
const NOT_KEPT_IN_CHINESE_RE = /[^，：；！？（）～…⋯¹²³⁰⁴-⁹⁻]+/gu;
/** "（Smith，2020）": a reference in Latin script, which the sanitizer recognises by its ASCII brackets. */
const LATIN_IN_FULLWIDTH_PARENS_RE = /（([A-Za-z][A-Za-z\s,]*\d{4})）/g;

/** A title of two to four ideographs set wide with spaces: "目\u3000录", "后\u3000\u3000记". */
const SPACED_TITLE_RE = /^\s*\p{Script=Han}(?:\s+\p{Script=Han}){1,3}\s*$/u;

/**
 * Text with nothing to say that holds a mark of Chinese typesetting: a scene
 * break ("＊＊＊", "※", "◆◆◆") or a line of dots or dashes left alone by a
 * line break ("……", "——"). As a sentence of its own it is a silent stop.
 */
const SILENT_CJK_RE = /^(?=.*[\u3001-\u3011\u3014-\u301f\u30fb，．：；！？（）＊＃～—…※●○◎■□◆◇▲△▼▽★☆])[\p{P}\s＃～●○◎■□◆◇▲△▼▽★☆]+$/su;

/**
 * The outbound text of a sentence, from its text as printed: compatibility
 * characters (ligatures, no-break spaces, fullwidth letters) become plain ones.
 *
 * Punctuation in a Chinese sentence stays fullwidth.
 *
 * Chinese has no spaces, so a line the file breaks inside a sentence continues
 * without one ("你\n好" is one word), except in preformatted text.
 */
function normalizeSentence(raw: string, isPre: boolean): string {
    if (!HAN_RE.test(raw)) return (isPre ? raw : raw.replace(/[\n\r]/g, ' ')).normalize('NFKD');
    if (SPACED_TITLE_RE.test(raw)) return raw.replace(/\s+/g, '').normalize('NFKD');
    const text = isPre ? raw : raw.replace(CJK_LINE_BREAK_RE, '$1').replace(/[\n\r]/g, ' ');
    return text
        .replace(LATIN_IN_FULLWIDTH_PARENS_RE, '($1)')
        .replace(NOT_KEPT_IN_CHINESE_RE, (run) => run.normalize('NFKD'));
}

/**
 * Soft hyphens, zero-width spaces, word joiners and BOMs only guide line
 * breaking; inside a word they split it for the voice and hide it from the
 * pronunciation rules. The zero-width (non-)joiners stay: Persian and Indic
 * spelling and emoji sequences need them.
 */
const TYPESETTING_CHARS_RE = /[\u00ad\u200b\u2060\ufeff]/g;

/** True for an element the `hidden` attribute or a stylesheet hides. */
function isHidden(el: Element): boolean {
    try {
        // No display is known without a window or outside the document: trust the attribute.
        const display = el.ownerDocument.defaultView?.getComputedStyle(el).display;
        return display ? display === 'none' : el.hasAttribute('hidden');
    } catch {
        return el.hasAttribute('hidden');
    }
}

/** The number of a printed page and nothing else: "112", "xii", "Page 7", "[p. 7]". */
const PAGE_LABEL_RE = /^[[({]?\s*(?:(?:page|pg|p)\b\.?\s*)?(?:\d{1,4}|[ivxlcdm]{1,8})\s*[\])}]?$/i;

/** True for the page number of the print edition, set in the text where that page began. */
function isPrintedPageNumber(el: Element): boolean {
    if (el.getAttribute('role') !== 'doc-pagebreak' && !epubTypes(el).includes('pagebreak')) return false;
    // Some books mark a wrapper around the whole page: its text is still read.
    return PAGE_LABEL_RE.test((el.textContent ?? '').trim());
}

/** Inline tags books put on lines of their own with a stylesheet. */
const LINE_TAGS = new Set(['SPAN', 'B', 'STRONG']);

/** True when a stylesheet gives an inline element a line of its own, as the parts of a chapter title. */
function isOwnLine(el: Element): boolean {
    if (!LINE_TAGS.has(el.tagName.toUpperCase()) || el.closest('sup, sub')) return false;
    try {
        const style = el.ownerDocument.defaultView?.getComputedStyle(el);
        // A floated drop cap also computes to `display: block`, but belongs to its word.
        return style?.display === 'block' && (style.cssFloat || 'none') === 'none';
    } catch {
        return false;
    }
}

/** Cooperative-yield seam for {@link extractSentencesFromNodeAsync}. */
export interface ExtractionYieldControl {
    /**
     * Consulted at every flush point (block boundary). True hands the main
     * thread back before the next block is segmented.
     */
    shouldYield(): boolean;
    /** How to yield; defaults to a macrotask hop. */
    yieldFn?(): Promise<void>;
}

/**
 * One extraction run, shared verbatim by the sync and async entry points.
 *
 * `walk` is a generator that yields at every flush point — the only places
 * where pausing is safe and useful, since a flush is where a block's buffered
 * text is segmented, sanitized and turned into ranges + CFIs. The synchronous
 * driver simply runs it to completion; the async one may await between
 * yields. Output is identical either way: yielding changes no state.
 */
function createExtractionRun(
    rootNode: Node,
    cfiGenerator: (range: Range) => string | null,
    options: ExtractionOptions,
): { walk: () => Generator<void, void, void>; finish: () => ExtractionResult } {
    // Collect raw sentences first
    const rawSentences: SentenceNode[] = [];
    const citationMarkers: CitationMarker[] = [];
    const doc = rootNode.ownerDocument || (rootNode as Document);
    const lookup = createTargetLookup(doc, options.sectionHref);

    // Default sanitization to true if not specified
    const sanitizationEnabled = options.sanitizationEnabled !== undefined ? options.sanitizationEnabled : true;

    // Initialize segmenter
    const segmenter = new TextSegmenter(options.locale || 'en');
    const isChinese = /^zh(?:$|[-_])/i.test(options.locale ?? '');

    let textBuffer = '';
    let textNodes: { node: Node, length: number }[] = [];
    /**
     * Exponents in the buffer: [start, end) is the raised digits as PRINTED,
     * `spoken` what to say in their place. Only the sentence TEXT changes —
     * ranges and CFIs are still measured against the printed text, so
     * highlighting and "play from here" land where they did.
     */
    let exponents: { start: number; end: number; spoken: string }[] = [];

    /** Set at both edges of an inline element on a line of its own: the next text must not join the last. */
    let startsNewLine = false;

    const flushBuffer = () => {
        if (!textBuffer.trim()) {
            textBuffer = '';
            textNodes = [];
            exponents = [];
            return;
        }

        // Check if we are inside a PRE tag (or nested within one)
        const firstNode = textNodes.length > 0 ? textNodes[0].node : null;
        let isPre = false;
        if (firstNode && firstNode.parentElement) {
            // Use closest if available (standard in browsers) or traverse up
            const parent = firstNode.parentElement;
            // Check for 'pre' (HTML/XHTML) or 'PRE' (canonical uppercase)
            if (parent.closest) {
                isPre = !!parent.closest('pre, PRE');
            } else {
                // Fallback if closest is missing
                let current: Element | null = parent;
                while (current) {
                    if (current.tagName.toUpperCase() === 'PRE') {
                        isPre = true;
                        break;
                    }
                    current = current.parentElement;
                }
            }
        }

        const textForSegmentation = isPre ? textBuffer : textBuffer.replace(/[\n\r]/g, ' ');
        const segments = segmenter.segment(textForSegmentation);

        // Segments arrive in order, so the node cursor only ever moves
        // FORWARD: the node holding the previous segment's start is the
        // earliest one this segment's start can be in. (Restarting from node 0
        // for every segment would be O(segments × nodes) per block — quadratic
        // in a long paragraph of many inline runs.)
        let startIndex = 0;
        let startBase = 0;

        for (const segment of segments) {
            // Exponent offsets count printed characters, so splice before normalizing.
            let processedText = textBuffer.slice(segment.index, segment.index + segment.length);

            // Say exponents as powers (last first, so earlier offsets hold).
            for (let i = exponents.length - 1; i >= 0; i--) {
                const { start: from, end: to, spoken } = exponents[i];
                if (from < segment.index || to > segment.index + segment.length) continue;
                processedText =
                    processedText.slice(0, from - segment.index) + spoken + processedText.slice(to - segment.index);
            }

            // Only from the spoken text: ranges still count these characters.
            processedText = processedText.replace(TYPESETTING_CHARS_RE, '');
            if (isChinese && SILENT_CJK_RE.test(processedText)) continue;
            processedText = normalizeSentence(processedText, isPre);

            if (sanitizationEnabled) {
                processedText = Sanitizer.sanitize(processedText);
            }

            if (!processedText.trim()) continue;

            const start = segment.index;
            const end = segment.index + segment.length;

            while (
                startIndex < textNodes.length &&
                startBase + textNodes[startIndex].length <= start
            ) {
                startBase += textNodes[startIndex].length;
                startIndex += 1;
            }
            // Start lies past the end of the buffered nodes: drop the sentence.
            if (startIndex >= textNodes.length) continue;

            let endIndex = startIndex;
            let endBase = startBase;
            while (endIndex < textNodes.length && endBase + textNodes[endIndex].length < end) {
                endBase += textNodes[endIndex].length;
                endIndex += 1;
            }
            if (endIndex >= textNodes.length) continue; // end lies past the buffered nodes

            const range = doc.createRange();
            range.setStart(textNodes[startIndex].node, Math.max(0, start - startBase));
            range.setEnd(textNodes[endIndex].node, Math.max(0, end - endBase));

            try {
                const cfi = cfiGenerator(range);
                if (cfi) {
                    rawSentences.push({
                        text: processedText.trim(),
                        cfi: cfi
                    });
                }
            } catch (e) {
                logger.warn("Failed to generate CFI for range", e);
            }
        }

        textBuffer = '';
        textNodes = [];
        exponents = [];
    };

    function* traverse(node: Node): Generator<void, void, void> {
        if (node.nodeType === Node.ELEMENT_NODE) {
            const el = node as Element;
            const tagName = el.tagName.toUpperCase();

            // Skip ignored tags, hidden elements and printed page numbers
            if (IGNORED_TAGS.has(tagName) || (el !== rootNode && isHidden(el)) || isPrintedPageNumber(el)) {
                return;
            }

            // Citation detection: capture marker metadata and suppress from spoken text.
            // Handles <sup>, <sub>, <a> with note-link semantics, and CSS superscripts.
            if (tagName === 'SUP' || tagName === 'SUB' || tagName === 'A' || tagName === 'SPAN') {
                const { isCitation, marker } = detectCitationMarkerElement(el, cfiGenerator, doc, lookup);
                if (isCitation) {
                    if (marker) citationMarkers.push(marker);
                    return; // suppress from spoken text
                }
            }

            // A raised exponent: buffered as printed, spoken as a power.
            if (tagName === 'SUP') {
                const exponent = exponentOf(el);
                if (exponent !== null) {
                    const start = textBuffer.length;
                    for (const child of node.childNodes) yield* traverse(child);
                    exponents.push({ start, end: textBuffer.length, spoken: spokenExponent(exponent, options.locale) });
                    return;
                }
            }

            const isBlock = BLOCK_TAGS.has(tagName);
            const isBreak = tagName === 'BR';

            if (isBlock) {
                flushBuffer();
                yield;
            }

            if (isBreak) {
                flushBuffer();
                yield;
            } else {
                const ownLine = isOwnLine(el);
                if (ownLine) startsNewLine = true;
                for (const child of node.childNodes) yield* traverse(child);
                if (ownLine) startsNewLine = true;
            }

            if (isBlock) {
                flushBuffer();
                yield;
            }

        } else if (node.nodeType === Node.TEXT_NODE) {
            const val = node.textContent || '';
            if (val.length > 0) {
                // Where the markup has a space, the segmenter decides as in any other text.
                if (startsNewLine && /\S$/.test(textBuffer) && /^\S/.test(val)) {
                    flushBuffer();
                    yield;
                }
                startsNewLine = false;
                textBuffer += val;
                textNodes.push({ node, length: val.length });
            }
        }
    }

    return {
        walk: () => traverse(rootNode),
        finish: () => {
            flushBuffer();

            // Assign source indices to raw sentences
            rawSentences.forEach((s, i) => {
                s.sourceIndices = [i];
            });

            // RAW AT REST (extraction v3): no ingest-time refinement — persisted
            // rows carry the raw segmentation; playback refines against current
            // settings.
            return { sentences: rawSentences, citationMarkers };
        },
    };
}

/**
 * Extracts sentences from a DOM Node (e.g., document body).
 *
 * @param rootNode - The root DOM node to traverse.
 * @param cfiGenerator - A callback function that generates a CFI string from a DOM Range.
 * @param options - Configuration options for segmentation.
 * @returns An ExtractionResult with sentences and captured citation markers.
 */
export const extractSentencesFromNode = (
    rootNode: Node,
    cfiGenerator: (range: Range) => string | null,
    options: ExtractionOptions = {}
): ExtractionResult => {
    const run = createExtractionRun(rootNode, cfiGenerator, options);
    for (const _ of run.walk()) { /* run to completion, never yielding */ }
    return run.finish();
};

/**
 * The same extraction, able to hand the main thread back INSIDE a chapter.
 *
 * The synchronous pass is one unbroken traversal of a whole chapter — DOM
 * walk, Intl.Segmenter, sanitization, createRange and a CFI per sentence —
 * so yielding only BETWEEN chapters would let a single-XHTML book block the
 * main thread for the entire book. `control`
 * is consulted at each block boundary; the output is byte-identical to
 * {@link extractSentencesFromNode} (the C8 fixtures pin it).
 */
export const extractSentencesFromNodeAsync = async (
    rootNode: Node,
    cfiGenerator: (range: Range) => string | null,
    options: ExtractionOptions = {},
    control?: ExtractionYieldControl,
): Promise<ExtractionResult> => {
    const run = createExtractionRun(rootNode, cfiGenerator, options);
    const yieldToHost = control?.yieldFn ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
    for (const _ of run.walk()) {
        if (control?.shouldYield()) await yieldToHost();
    }
    return run.finish();
};
