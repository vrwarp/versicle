/**
 * Sentence extraction — the INGESTION-side half of TTS content preparation
 * (contract C8): walks a chapter's DOM and produces sentences with their CFIs,
 * plus the citation markers suppressed from spoken text.
 */
import { TextSegmenter } from '../tts/TextSegmenter';
import { Sanitizer } from '../tts/processors/Sanitizer';
import { createLogger } from '../logger';
import { linksWithinSection } from '../epub/structure/paths';
import type { SentenceNode, ExtractionResult, CitationMarker } from '~types/tts-content';

const logger = createLogger('TTS-Utils');

// Consumption types live in the types layer (so the TTS engine never imports
// the extractor); re-exported for ingestion-side callers.
export type { SentenceNode, ExtractionResult };

/**
 * Version of the sentence-extraction algorithm, stamped onto newly written
 * `cache_tts_preparation` rows (`CacheTtsPreparation.extractionVersion`).
 *
 * v3 ("raw at rest"): rows store UNREFINED sentences — no ingest-time
 * refineSegments pass bakes the import-time abbreviation/starter settings into
 * persisted rows. Playback always refines against the CURRENT settings
 * (SectionQueueBuilder), so v1/v2 rows keep working — they were simply refined
 * once more than necessary. Old rows are retained until the re-ingestion wave
 * (`src/domains/library/reingest.ts`) replaces them.
 *
 * v2: segmentation offsets are computed against the RAW text (NFKD applies only
 * to the outbound sentence text), so Range/CFI positions are correct for
 * non-ASCII books. Rows without a version (implicit v1) were segmented against
 * NFKD-normalized text and may carry drifted CFIs wherever decomposable
 * characters (é, ﬁ, …) precede a sentence start.
 */
export const TTS_EXTRACTION_VERSION = 3;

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

/** One of these words right before the number, or before a list the number continues: "chapters 3 and", "vv. 7,". */
function pointerPattern(words: string, abbreviations: string): RegExp {
    const listed = String.raw`\d{1,4}(?:\s?[–—-]\s?|[,;]\s+(?:and |or )?|\s+(?:and|or|to|through|und|bis|et|ou|y|o|e|и|&)\s+)`;
    return new RegExp(String.raw`(?:(?:(?:^|[^\p{L}\p{N}])(?:(?:${words})|(?:${abbreviations})\.?)\s+|[§¶]\s*)(?:${listed}){0,40}|第\s*)[(\[]?$`, 'iu');
}
const PLACE_POINTER_RE = pointerPattern(PLACE_WORDS, PLACE_ABBREVIATIONS);
const NOTE_POINTER_RE = pointerPattern(NOTE_WORDS, NOTE_ABBREVIATIONS);

/** Nothing but the word itself, as where the number names the paragraph: "Exercise 4." */
const ONE_WORD_RE = /^\P{L}*\p{L}+\P{L}*$/u;

/** How much text before a link is read for such a word. */
const POINTER_CONTEXT = 160;

/** "Matt. 5:" before the verse, or "Matt. 5:3, " before the next one. */
const CHAPTER_AND_VERSE_RE = /\d:\s?(?:\d{1,3}(?:\s?[–—-]\s?|,\s+)){0,20}$/;

/** A sentence of three words or more that has just ended. */
const ENDED_SENTENCE_RE = /\p{L}\S*\s+\S*\p{L}.*\s\S*\p{L}{2}[.!?…][”’"'»)\]]{0,2}$/u;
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
    if (!PLACE_POINTER_RE.test(before) && !CHAPTER_AND_VERSE_RE.test(before)) return false;
    return ONE_WORD_RE.test(before) || !isAnswered(href, label, el, lookup);
}

/** True for a number set against the end of a sentence without a space, as only references to notes are. */
function isGluedToSentence(el: Element): boolean {
    const before = textBefore(el, POINTER_CONTEXT);
    const isInSentence = before.length >= MIN_SENTENCE_LENGTH && SENTENCE_WORD_RE.test(before)
        && (before.match(/\d+/g) ?? []).length <= MAX_SENTENCE_NUMBERS;
    return (isInSentence || ENDED_SENTENCE_RE.test(before)) && !PLACE_POINTER_RE.test(`${before} `);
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

    const isPlainLabel = CITATION_TEXT_RE.test(text);
    if (!isPlainLabel && !LINKED_LABEL_RE.test(text)) return NO_CITATION;

    // Guard: skip if inside MathML (superscript numbers are exponents there)
    if (el.closest && el.closest('math, [role="math"], .MathJax, .MathJax_Preview')) return NO_CITATION;

    const isNumeric = /\d/.test(text);

    // The link may be the element itself, inside it, or around it.
    const anchor = tagName === 'A' ? el : el.querySelector('a[href]') ?? el.closest('a[href]');
    const href = anchor?.getAttribute('href') || '';
    const role = anchor?.getAttribute('role');
    // A reference to a source may be a year: "Hale (1931)" is read out, "[5]" is not.
    const isDeclaredNote = anchor?.getAttribute('epub:type') === 'noteref' || role === 'doc-noteref' || (role === 'doc-biblioref' && !/\d{4}/.test(text));

    if (!isPlainLabel && !isDeclaredNote && !linksToSameLabel(href, text, el, lookup)) return NO_CITATION;

    let isSuper = tagName === 'SUP' || tagName === 'SUB';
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
                if (va === 'super' || va === 'sub') {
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
            super: tagName === 'SUP' || tagName === 'SUB' || isSuper,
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
    'NAV', 'ADDRESS', 'HR'
]);

/** Tags whose subtrees never contribute spoken text. */
const IGNORED_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'IMG', 'VIDEO', 'AUDIO', 'IFRAME',
    'OBJECT', 'TITLE', 'META', 'LINK', 'BASE', 'HEAD',
]);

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

    let textBuffer = '';
    let textNodes: { node: Node, length: number }[] = [];

    const flushBuffer = () => {
        if (!textBuffer.trim()) {
            textBuffer = '';
            textNodes = [];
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
            let processedText = segment.text;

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
    };

    function* traverse(node: Node): Generator<void, void, void> {
        if (node.nodeType === Node.ELEMENT_NODE) {
            const el = node as Element;
            const tagName = el.tagName.toUpperCase();

            // Skip ignored tags
            if (IGNORED_TAGS.has(tagName)) {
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
                for (const child of node.childNodes) yield* traverse(child);
            }

            if (isBlock) {
                flushBuffer();
                yield;
            }

        } else if (node.nodeType === Node.TEXT_NODE) {
            const val = node.textContent || '';
            if (val.length > 0) {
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
