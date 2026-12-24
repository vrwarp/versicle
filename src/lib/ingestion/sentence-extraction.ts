/**
 * Sentence extraction — the INGESTION-side half of TTS content preparation
 * (contract C8): walks a chapter's DOM and produces sentences with their CFIs,
 * plus the citation markers suppressed from spoken text.
 */
import { TextSegmenter } from '../tts/TextSegmenter';
import { Sanitizer } from '../tts/processors/Sanitizer';
import { createLogger } from '../logger';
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
// v4: raised/lowered numbers that are part of the text (exponents, chemical
// formulas, units) are spoken instead of being dropped as footnote markers,
// and ruby annotations (<rt>/<rp>: printed pinyin or furigana) are no longer
// read after the characters they annotate. Bumped so existing books are
// prepared again.
// v5: an exponent is spoken as a power ("10 to the 77") instead of as digits
// joined to its base ("1077"), and a raised number after a year is a note.
export const TTS_EXTRACTION_VERSION = 5;

// Font-size ratio below which an inline element is treated as superscript/subscript.
// Used as a fixed diagnostic threshold — not a tuning target.
const CITATION_FONT_SIZE_RATIO = 0.85;

/** Citation text patterns: bare/bracketed numbers, parenthesized numbers, symbol markers. */
const CITATION_TEXT_RE = /^\[?\(?\d{1,3}\)?\]?$|^[*†‡§¶]+$/;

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

/**
 * Every character that can survive `trim()` in a string CITATION_TEXT_RE can
 * match: digits and bracket/paren glyphs (alternative 1), the symbol markers
 * (alternative 2), and whitespace (trimmed away at the ends, fatal anywhere
 * else).
 */
const CITATION_ALLOWED_TEXT_RE = /^[\s\d()[\]*†‡§¶]*$/;

/**
 * `el.textContent`, or null as soon as a character appears that
 * CITATION_TEXT_RE could never match — such a character is not whitespace, so
 * it survives the trim and the regex is guaranteed to fail. Detection runs on
 * every <sup>/<sub>/<a>/<span> of every chapter, so a <span> wrapping a whole
 * paragraph is rejected without being flattened into a string first.
 */
function citationCandidateText(el: Element): string | null {
    let text = '';
    const visit = (node: Node): boolean => {
        if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
            const data = node.textContent || '';
            if (!CITATION_ALLOWED_TEXT_RE.test(data)) return false;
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
            return `的${negative ? '负' : ''}${n}次方`;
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
 * Handles <sup>, <sub>, <a> with note-link semantics, and CSS-superscript <span>.
 */
function detectCitationMarkerElement(el: Element, cfiGenerator: (range: Range) => string | null, doc: Document): CitationDetection {
    const tagName = el.tagName.toUpperCase();
    const candidate = citationCandidateText(el);
    if (candidate === null) return NO_CITATION;
    const text = candidate.trim();

    if (!CITATION_TEXT_RE.test(text)) return NO_CITATION;

    // Guard: skip if inside MathML (superscript numbers are exponents there)
    if (el.closest && el.closest('math, [role="math"], .MathJax, .MathJax_Preview')) return NO_CITATION;

    const isNumeric = /^\[?\(?\d{1,3}\)?\]?$/.test(text);

    // LOWERED text is never a note marker: a subscript is part of what the
    // sentence says (H₂O, x₁). Dropping it read "H2O" as "HO".
    if (tagName === 'SUB') return NO_CITATION;

    // A RAISED number is a note marker — unless it is an exponent (see
    // exponentOf). Dropping those read "10⁶ cells" as "10 cells".
    if (isNumeric && exponentOf(el) !== null) return NO_CITATION;

    let isSuper = tagName === 'SUP';
    let fontSizeRatio: number | undefined;

    if (!isSuper) {
        if (tagName === 'A') {
            // Anchor is a citation if it has note-link semantics
            const href = el.getAttribute('href') || '';
            const hasEpubType = el.getAttribute('epub:type') === 'noteref';
            const hasRole = el.getAttribute('role') === 'doc-noteref';
            const isNoteLink = href.startsWith('#') || /notes|endnote|footnote/i.test(href);
            if (!hasEpubType && !hasRole && !isNoteLink) return NO_CITATION;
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

    // Find target href from self or nearest child <a>
    const anchor = tagName === 'A' ? el : el.querySelector('a');
    const targetHref = anchor?.getAttribute('href') || undefined;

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
            targetHref,
        },
    };
}

export interface ExtractionOptions {
    /** Sanitize extracted text (default true). */
    sanitizationEnabled?: boolean;
    /** Segmentation locale (book language). */
    locale?: string;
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
    // Ruby annotations: the reading printed OVER the characters (pinyin,
    // furigana) and its fallback parentheses. Spoken, "漢字" came out as
    // "漢hàn字zì" — every word read twice.
    'RT', 'RP',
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

    // Default sanitization to true if not specified
    const sanitizationEnabled = options.sanitizationEnabled !== undefined ? options.sanitizationEnabled : true;

    // Initialize segmenter
    const segmenter = new TextSegmenter(options.locale || 'en');

    let textBuffer = '';
    let textNodes: { node: Node, length: number }[] = [];
    /**
     * Exponents in the buffer: [start, end) is the raised digits as PRINTED,
     * `spoken` what to say in their place. Only the sentence TEXT changes —
     * ranges and CFIs are still measured against the printed text, so
     * highlighting and "play from here" land where they did.
     */
    let exponents: { start: number; end: number; spoken: string }[] = [];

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
            let processedText = segment.text;

            // Say exponents as powers (last first, so earlier offsets hold).
            for (let i = exponents.length - 1; i >= 0; i--) {
                const { start: from, end: to, spoken } = exponents[i];
                if (from < segment.index || to > segment.index + segment.length) continue;
                processedText =
                    processedText.slice(0, from - segment.index) + spoken + processedText.slice(to - segment.index);
            }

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

            // Skip ignored tags
            if (IGNORED_TAGS.has(tagName)) {
                return;
            }

            // Citation detection: capture marker metadata and suppress from spoken text.
            // Handles <sup>, <sub>, <a> with note-link semantics, and CSS-superscript <span>.
            if (tagName === 'SUP' || tagName === 'SUB' || tagName === 'A' || tagName === 'SPAN') {
                const { isCitation, marker } = detectCitationMarkerElement(el, cfiGenerator, doc);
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
