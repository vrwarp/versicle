import { tryFastMergeCfi, mergeCfiSlow } from '@kernel/cfi';
import type { SentenceNode } from '~types/tts-content';
import { getCachedSegmenter } from '@kernel/locale/segmenterCache';
import { TextScanningTrie } from './TextScanningTrie';

/**
 * Represents a segment of text (e.g., a sentence) with its location.
 */
export interface TextSegment {
    /** The NFKD-normalized text content of the segment (its length may differ from `length`). */
    text: string;
    /** The start index of the segment in the original (raw, un-normalized) text. */
    index: number;
    /** The length of the segment in the original (raw, un-normalized) text. */
    length: number;
}

/**
 * Abbreviations that are almost exclusively titles and should always trigger a merge
 * regardless of the next word.
 */
export const DEFAULT_ALWAYS_MERGE = ['Mr.', 'Mrs.', 'Ms.', 'Prof.', 'Gen.', 'Rep.', 'Sen.'];

/**
 * Words that strongly indicate the start of a new sentence.
 * If the next segment starts with one of these, we should not merge,
 * even if the previous segment ended with an ambiguous abbreviation (like "Dr.").
 */
export const DEFAULT_SENTENCE_STARTERS = [
    'He', 'She', 'It', 'They', 'We', 'You', 'I',
    'The', 'A', 'An', 'This', 'That', 'These', 'Those',
    'Here', 'There', 'Where', 'When', 'Why', 'How',
    'But', 'And', 'Or', 'So', 'Then',
    // Contractions and Interrogatives
    "It's", "He's", "She's", "That's", "There's", "Here's",
    "I'm", "You're", "We're", "They're",
    "What", "Who", "What's", "Who's"
];

// Pre-compiled regexes for performance

// RE_LAST_WORD through RE_TRAILING_PUNCTUATION are word-boundary helpers that the
// segmentation path does not use (refineSegments scans with TextScanningTrie instead);
// only TextSegmenter.test.ts exercises them.

// Matches the last sequence of non-whitespace characters in a string.
// \S+ = one or more non-whitespace characters
// $ = end of string
export const RE_LAST_WORD = /\S+$/;

// Matches the last two whitespace-separated words in a string.
// (?:...) = non-capturing group for the first word and its trailing space
// \S+\s+ = one or more non-whitespace chars followed by one or more whitespace chars
// \S+$ = the final word (non-whitespace) at the end of the string
export const RE_LAST_TWO_WORDS = /(?:\S+\s+)\S+$/;

// Matches the first sequence of non-whitespace characters in a string.
// ^ = start of string
// \S+ = one or more non-whitespace characters
export const RE_FIRST_WORD = /^\S+/;

// Matches common opening punctuation marks (quotes, brackets, etc.) at the start of a string.
// ^ = start of string
// ['"([<{]+ = one or more characters from the set of opening punctuation
export const RE_LEADING_PUNCTUATION = /^['"([<{]+/;

// Matches sentence-ending punctuation marks (.,!?;:) at the end of a string.
// [.,!?;:] = character class containing common sentence delimiters
// $ = end of string
export const RE_TRAILING_PUNCTUATION = /[.,!?;:]$/;

// Fallback sentence splitting regex.
// Captures sequences of characters ending with sentence-ending punctuation (.!? and CJK 。！？｡).
// Capture group 1:
//   [^.!?。！？｡]+ = one or more characters that are NOT sentence-ending punctuation
//   [.!?]*[。！？｡][.!?。！？｡]*[”’…]* = a run with CJK punctuation, plus the closing
//     quotes/brackets after it: `“你好！”他说。` must not leave `”` to the next sentence
//   [.!?]+ = or a run of ASCII punctuation alone
// /g = global flag to find all matches
// Used when Intl.Segmenter is not available.
export const RE_SENTENCE_FALLBACK = /([^.!?。！？｡]+(?:[.!?]*[。！？｡][.!?。！？｡]*[”’」』】》）〉〕〗〞﹂﹄］]*|[.!?]+))/g;

// Matches a single letter (a-z, A-Z) or Roman numeral (1-9) followed by a period and optional whitespace.
// Used to identify abbreviations that should not trigger a sentence break unless followed by a starter.
// The letter must stand alone. `\b` is not enough: it also matches inside "didn't." and, because
// segment text is NFKD (accents are separate characters), before the last letters of "canción."
// A capital after an apostrophe is still an initial ("d'A. Dumas").
export const RE_SINGLE_LETTER_OR_ROMAN_NUMERAL = /(?:^|[^\p{L}\p{M}\p{N}_'’]|(?:^|[^\p{L}\p{M}])['’]|['’](?=[A-Z]))(?:[a-zA-Z]|I{1,3}|IV|V|VI{1,3}|IX|i{1,3}|iv|v|vi{1,3}|ix)\.\s*$/u;

const RE_WEB_ADDRESS = /https?:\/\/|www\./i;
/** Text that stops in the middle of a web address, at the "?" or "!" the segmenter takes for the end of a sentence. */
const RE_ENDS_IN_WEB_ADDRESS = /(?:https?:\/\/|www\.)[\x21-\x7e]*[?!]$/i;

/**
 * Puts web addresses cut at their query back together. Left in two, the query
 * is no longer recognised as part of an address and is read out on its own.
 */
function joinWebAddresses(segments: { segment: string; index: number }[]): { segment: string; index: number }[] {
    const joined: { segment: string; index: number }[] = [];
    for (const current of segments) {
        const last = joined.at(-1);
        if (last && RE_ENDS_IN_WEB_ADDRESS.test(last.segment) && /^[a-z0-9_%&=/#]/i.test(current.segment)) {
            last.segment += current.segment;
        } else {
            joined.push({ ...current });
        }
    }
    return joined;
}

/** Quotes and brackets that only ever open, as printed in Chinese books. */
const CJK_OPENING_MARKS = '“‘「『〝﹁﹃（【《〈〔〖［([';

/** Something a voice can say: `“……”` and `※※※` have none. */
const RE_SPEAKABLE = /[\p{L}\p{N}]/u;

const RE_HAN = /\p{Script=Han}/u;
const RE_HAN_GLOBAL = /\p{Script=Han}/gu;

/** A sentence that is only a list number: `2. ` or `２．`. */
const RE_LIST_MARKER = /^\s*[0-9０-９]{1,3}[.．]\s*$/;
const RE_STARTS_HAN = /^\p{Script=Han}/u;

/** Longest Chinese sentence spoken as one utterance (about 40 seconds). */
const MAX_HAN_SENTENCE = 160;

/**
 * Robust text segmentation utility using Intl.Segmenter with fallback and post-processing.
 * Handles edge cases like abbreviations (e.g., "Mr.", "i.e.") to prevent incorrect sentence splitting.
 */
export class TextSegmenter {
    private segmenter: Intl.Segmenter | undefined;

    // Static cache for refined segments options
    private static cache = {
        abbreviations: [] as string[],
        abbrTrie: new TextScanningTrie(),
        alwaysMerge: [] as string[],
        mergeTrie: new TextScanningTrie(),
        sentenceStarters: [] as string[],
        starterTrie: new TextScanningTrie()
    };

    /**
     * Initializes the TextSegmenter.
     *
     * @param locale - The locale for Intl.Segmenter (default 'en').
     */
    constructor(locale: string = 'en') {
        this.segmenter = getCachedSegmenter(locale);
    }

    /**
     * Segments a text string into sentences or logical units.
     *
     * Segmentation runs against the RAW input: `index`/`length` are offsets into
     * `text` exactly as passed, so callers can map segments back onto source DOM
     * text nodes (Range/CFI bookkeeping). Only the outbound segment `text` is
     * NFKD-normalized (nbsp → space, accent/ligature decomposition). Normalizing
     * the input *before* segmenting would shift offsets by the cumulative length
     * change of every decomposable character (é → e+◌́, ﬁ → fi) and corrupt
     * persisted CFIs in non-ASCII books.
     *
     * @param text - The text to segment.
     * @returns An array of TextSegment objects.
     */
    segment(text: string): TextSegment[] {
        if (!text) return [];

        if (this.segmenter) {
            const segments = Array.from(this.segmenter.segment(text), (s) => ({ segment: s.segment, index: s.index }));
            const starts = (RE_WEB_ADDRESS.test(text) ? joinWebAddresses(segments) : segments).map(s => s.index);
            const pairedQuotes = TextSegmenter.countStraightQuotes(text) % 2 === 0;
            let quotesBefore = 0;
            for (let i = 1; i < starts.length; i++) {
                const previous = starts[i - 1];
                starts[i] = TextSegmenter.beforeOpeningMarks(text, previous, starts[i]);
                quotesBefore += TextSegmenter.countStraightQuotes(text.slice(previous, starts[i]));
                // `他说。"走吧。"`: a straight quote opens or closes by its turn.
                // With an odd total the turns cannot be told apart.
                if (
                    pairedQuotes && quotesBefore % 2 === 1 && text[starts[i] - 1] === '"' &&
                    starts[i] - 1 > previous && RE_HAN.test(text.slice(previous, starts[i]))
                ) {
                    starts[i]--;
                    quotesBefore--;
                }
            }
            // `2. 第二项。`: the marker belongs to its item. Left on its own it
            // could be joined to the end of the item before.
            const joined = starts.filter((start, i) =>
                i === 0 || !(RE_LIST_MARKER.test(text.slice(starts[i - 1], start)) && RE_STARTS_HAN.test(text.slice(start, start + 2))));
            const bounded = joined.flatMap((start, i) =>
                TextSegmenter.splitLongHan(text, start, joined[i + 1] ?? text.length));
            return bounded.map((index, i) => {
                const raw = text.slice(index, bounded[i + 1]);
                return { text: raw.normalize('NFKD'), index, length: raw.length };
            });
        }

        return this.fallbackSegment(text);
    }

    /**
     * Checks if a character code represents a whitespace character.
     * Covers common ASCII and Unicode whitespace to match Regex `\s`.
     */
    public static isWhitespace(code: number): boolean {
        return TextScanningTrie.isWhitespace(code);
    }

    /**
     * Checks if a character code represents a common punctuation mark to strip.
     * Includes quotes, brackets, and sentence delimiters.
     */
    public static isPunctuation(code: number): boolean {
        return TextScanningTrie.isPunctuation(code);
    }

    /**
     * Closing quotes/brackets that may follow a sentence's terminal punctuation:
     * " ' ) ] } and ’ ” » plus the CJK closers 」 』 】 》 ） 〉 〕 〗 〞 〟, and the marks
     * that close a quotation in other languages: „…“ ‚…‘ »…« ›…‹ ‹…›.
     */
    private static isClosingMark(code: number): boolean {
        return (
            code === 34 || code === 39 || code === 41 || code === 93 || code === 125 ||
            code === 0x2019 || code === 0x201d || code === 0xbb ||
            code === 0x2018 || code === 0x201c || code === 0xab || code === 0x2039 || code === 0x203a ||
            code === 0x300d || code === 0x300f || code === 0x3011 || code === 0x300b || code === 0xff09 ||
            code === 0x3009 || code === 0x3015 || code === 0x3017 || code === 0x301e || code === 0x301f
        );
    }

    private static countStraightQuotes(text: string): number {
        let count = 0;
        for (let i = text.indexOf('"'); i !== -1; i = text.indexOf('"', i + 1)) count++;
        return count;
    }

    /**
     * Moves a sentence break back over the opening quotes/brackets in front of it.
     * Chinese prints no space between a sentence and the quotation that follows,
     * and Unicode sentence breaking lets any quote or bracket close a sentence:
     * `他说。“走吧。”` breaks after `“`, leaving the next sentence without its
     * opening quote. Applies only to sentences with Han text; `start` is where
     * the preceding sentence begins and `end` is the break.
     */
    private static beforeOpeningMarks(text: string, start: number, end: number): number {
        let i = end;
        while (i > start + 1 && CJK_OPENING_MARKS.includes(text[i - 1])) i--;
        if (i === end) return end;
        return RE_HAN.test(text.slice(start, i)) ? i : end;
    }

    /**
     * Breaks a very long Chinese sentence at clause punctuation and returns the
     * start of every piece. Chinese prose can run for hundreds of characters on
     * commas alone; spoken as one utterance that is over a minute of audio,
     * which engines cut off and the reader cannot skip within. A strong pause
     * (；：……) is preferred to a comma; with neither, the sentence stays whole.
     * A mark in front of a digit is skipped, since it may be inside `10：30`.
     */
    private static splitLongHan(text: string, start: number, end: number): number[] {
        const pieces = [start];
        if (end - start <= MAX_HAN_SENTENCE || !RE_HAN.test(text.slice(start, end))) return pieces;
        let from = start;
        while (end - from > MAX_HAN_SENTENCE) {
            const window = text.slice(from, from + MAX_HAN_SENTENCE);
            // Latin prose is measured in words; leave a mostly-Latin run whole.
            if ((window.match(RE_HAN_GLOBAL)?.length ?? 0) * 2 < window.length) break;
            let at = -1;
            for (const marks of ['；：…', '，、']) {
                let i = window.length - 1;
                while (i >= MAX_HAN_SENTENCE / 3 && !(marks.includes(window[i]) && !/[0-9０-９]/.test(text[from + i + 1]))) i--;
                if (i >= MAX_HAN_SENTENCE / 3) {
                    at = from + i + 1;
                    break;
                }
            }
            if (at === -1) break;
            // The rest of a `……` run and any closing quote belong to this piece.
            // (Straight quotes stay out: after a comma they usually open.)
            while (at < end && (text[at] === '…' || (!'"\''.includes(text[at]) && TextSegmenter.isClosingMark(text.charCodeAt(at))))) at++;
            if (at >= end) break;
            pieces.push(at);
            from = at;
        }
        return pieces;
    }

    /** Words that cannot end a phrase (left side) or that continue one (right side). */
    private static readonly CONNECTORS = new Set([
        'a', 'an', 'the', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'from', 'with', 'and', 'or', '&',
    ]);

    /** True when `left` ends, or `right` begins, with a connector word. */
    private static continuesAcrossBreak(left: string, leftEnd: number, right: string): boolean {
        let start = leftEnd;
        while (start >= 0 && !TextScanningTrie.isWhitespace(left.charCodeAt(start))) start--;
        const lastWord = left.substring(start + 1, leftEnd + 1).toLowerCase();
        // (`start >= 0`: a connector ending a longer phrase — a lone "A" is a
        // label or list marker, not a dangling article.)
        if (start >= 0 && TextSegmenter.CONNECTORS.has(lastWord)) return true;

        const trimmed = right.trimStart();
        const firstSpace = trimmed.search(/\s/);
        const firstWord = firstSpace === -1 ? trimmed : trimmed.substring(0, firstSpace);
        // Lowercase only: a capitalised "The…" / "A…" usually opens a new
        // sentence or title.
        return firstWord === firstWord.toLowerCase() && TextSegmenter.CONNECTORS.has(firstWord);
    }

    /**
     * Helper to merge two text strings with appropriate separation.
     * Uses manual scanning to avoid expensive trimEnd() and regex allocations.
     */
    private static mergeText(left: string, right: string, locale: string = 'en'): string {
        let i = left.length - 1;
        while (i >= 0) {
            const code = left.charCodeAt(i);
            if (TextScanningTrie.isWhitespace(code)) {
                i--;
            } else {
                break;
            }
        }

        // Chinese text takes a Chinese full stop even in a book tagged as
        // another language (many Chinese EPUBs declare `en`). Both sides must
        // be Chinese: an English sentence may end on a Han word it quotes.
        const isCJK = locale.startsWith('zh') || locale.startsWith('ja') || locale.startsWith('ko') ||
            (RE_HAN.test(left.substring(i - 1, i + 1)) && RE_HAN.test(right));
        let separator = isCJK ? '。' : '. ';
        if (i >= 0) {
            // A sentence that ends inside a quotation or bracket carries its
            // terminal punctuation BEFORE the closer (`“How am I to get in?”`),
            // so look through trailing closers for it — otherwise the merge
            // injects a second terminator (`…get in?”. asked Alice`).
            let p = i;
            while (p > 0 && TextSegmenter.isClosingMark(left.charCodeAt(p))) p--;
            const code = left.charCodeAt(p);
            // Check for punctuation: . , ! ? ; : AND CJK equivalents 。 ， ！ ？ ； ：,
            // the Indic । ॥, the Arabic-script ؟ ؛ ، ۔, and the dash of speech cut off (“But I—”)
            if (
                code === 46 || code === 44 || code === 33 || code === 63 || code === 59 || code === 58 ||
                code === 12290 || code === 65292 || code === 65281 || code === 65311 || code === 65307 || code === 65306 ||
                code === 0x964 || code === 0x965 || code === 0x61f || code === 0x61b || code === 0x60c || code === 0x6d4 ||
                code === 0x2014
            ) {
                separator = ' ';
            } else if (isCJK && (code === 0x3001 || code === 0x2014 || code === 0x2015 || code === 0x2026)) {
                // `一、` + `绪论`, `“可是——”` + `他停住了。`: the enumeration comma,
                // dash and ellipsis are pauses already; `一、。绪论` is not Chinese.
                separator = ' ';
            } else if (!isCJK && TextSegmenter.continuesAcrossBreak(left, i, right)) {
                // One phrase the book broke across lines or elements — a
                // heading such as "Introduction to / Systematic Theology" or
                // "The Book of / Jonah". A full stop there was read aloud as
                // a break ("Introduction to. Systematic Theology") and showed
                // up in the chapter title.
                separator = ' ';
            }
            return left.substring(0, i + 1) + separator + right;
        } else {
            return right;
        }
    }

    /**
     * Fallback segmentation logic using simple regex if Intl.Segmenter is unavailable.
     * Same contract as `segment`: raw-text `index`/`length`, NFKD-normalized `text`.
     *
     * @param text - The text to segment.
     * @returns An array of TextSegment objects.
     */
    private fallbackSegment(text: string): TextSegment[] {
        const sentences: TextSegment[] = [];
        let match;
        let lastIndex = 0;

        // Reset regex state
        RE_SENTENCE_FALLBACK.lastIndex = 0;

        while ((match = RE_SENTENCE_FALLBACK.exec(text)) !== null) {
            if (match[0].length === 0) {
                RE_SENTENCE_FALLBACK.lastIndex++;
                continue;
            }

            sentences.push({
                text: match[0].normalize('NFKD'),
                index: match.index,
                length: match[0].length
            });
            lastIndex = match.index + match[0].length;
        }

        if (lastIndex < text.length) {
            const remaining = text.substring(lastIndex);
            if (remaining.trim().length > 0) {
                sentences.push({
                    text: remaining.normalize('NFKD'),
                    index: lastIndex,
                    length: remaining.length
                });
            }
        }
        return sentences;
    }

    /**
     * Dynamically refines a list of sentences by merging them based on current abbreviation settings.
     * This allows for reactive segmentation (changing abbreviations without re-ingesting).
     *
     * @param sentences - The list of sentences to refine.
     * @param abbreviations - Current list of abbreviations.
     * @param alwaysMerge - List of abbreviations that always force a merge.
     * @param sentenceStarters - List of words that prevent a merge.
     * @param minSentenceLength - Minimum characters for a sentence (optional).
     * @returns A new list of refined (merged) sentences.
     */
    public static refineSegments(
        sentences: SentenceNode[],
        abbreviations: string[],
        alwaysMerge: string[],
        sentenceStarters: string[],
        minSentenceLength: number = 0,
        locale: string = 'en'
    ): SentenceNode[] {
        if (!sentences || sentences.length === 0) return [];

        const merged: SentenceNode[] = [];

        // Check cache for abbreviations
        if (TextSegmenter.cache.abbreviations !== abbreviations) {
            TextSegmenter.cache.abbreviations = abbreviations;
            const trie = new TextScanningTrie();
            abbreviations.forEach(s => trie.insert(s, true)); // Insert reversed
            TextSegmenter.cache.abbrTrie = trie;
        }
        const abbrTrie = TextSegmenter.cache.abbrTrie;

        // Check cache for alwaysMerge
        if (TextSegmenter.cache.alwaysMerge !== alwaysMerge) {
            TextSegmenter.cache.alwaysMerge = alwaysMerge;
            const trie = new TextScanningTrie();
            alwaysMerge.forEach(s => trie.insert(s, true)); // Insert reversed
            TextSegmenter.cache.mergeTrie = trie;
        }
        const mergeTrie = TextSegmenter.cache.mergeTrie;

        // Check cache for sentenceStarters
        if (TextSegmenter.cache.sentenceStarters !== sentenceStarters) {
            TextSegmenter.cache.sentenceStarters = sentenceStarters;
            const trie = new TextScanningTrie();
            sentenceStarters.forEach(s => trie.insert(s, false)); // Insert forward
            TextSegmenter.cache.starterTrie = trie;
        }
        const starterTrie = TextSegmenter.cache.starterTrie;

        for (let i = 0; i < sentences.length; i++) {
            // Optimization: Assume sentences are already normalized by TextSegmenter.segment() during ingestion.
            // Avoiding re-normalization improves performance significantly.

            // Optimization: Delay cloning. We only clone if we are pushing to 'merged' to start a new segment.
            // If we merge into the previous segment, we read from 'current' (immutable in this context)
            // and write to 'last' (already cloned/created).
            const current = sentences[i];

            if (merged.length > 0) {
                const last = merged[merged.length - 1];

                // Check if last segment ends with an abbreviation
                // OPTIMIZATION: Use Trie scan to avoid substring allocation and lowercasing
                if (abbrTrie.hasMatchEnd(last.text) || RE_SINGLE_LETTER_OR_ROMAN_NUMERAL.test(last.text)) {
                    let shouldMerge = false;

                    // Check if the abbreviation is in the alwaysMerge list
                    if (mergeTrie.hasMatchEnd(last.text)) {
                        shouldMerge = true;
                    } else {
                        // Check the next segment (current)
                        // OPTIMIZATION: Use Trie scan to avoid substring allocation
                        if (!starterTrie.matchesStart(current.text)) {
                            shouldMerge = true;
                        }
                    }

                    if (shouldMerge) {
                        // Merge current into last
                        last.text += (last.text.endsWith(' ') ? '' : ' ') + current.text;

                        // Merge CFIs
                        // Optimization: Try fast path first
                        const fastMergedCfi = tryFastMergeCfi(last.cfi, current.cfi);
                        if (fastMergedCfi) {
                            last.cfi = fastMergedCfi;
                        } else {
                            const slowMergedCfi = mergeCfiSlow(last.cfi, current.cfi);
                            if (slowMergedCfi) {
                                last.cfi = slowMergedCfi;
                            }
                        }

                        // Merge Source Indices
                        if (current.sourceIndices) {
                            last.sourceIndices = (last.sourceIndices || []).concat(current.sourceIndices);
                        }

                        continue;
                    }
                }
            }

            // Not merged, start new segment (clone to separate from input)
            merged.push({ ...current });
        }

        if (minSentenceLength <= 0) {
            return merged;
        }

        return this.mergeByLength(merged, minSentenceLength, locale);
    }

    /**
     * Merges sentences that are shorter than the minimum length with adjacent sentences.
     *
     * @param sentences - The list of sentences to merge.
     * @param minLength - The minimum character length.
     * @returns A new list of merged sentences.
     */
    public static mergeByLength(sentences: SentenceNode[], minLength: number, locale: string = 'en'): SentenceNode[] {
        if (!sentences || sentences.length === 0) return [];

        // In Chinese a silent line of dialogue (`“……”`) or an ornament (`※※※`)
        // is its own paragraph, and NFKD spells `……` as six periods, which can
        // pass a minimum tuned to Chinese. With nothing to speak it is always short.
        const isChinese = locale.toLowerCase().startsWith('zh');
        const isShort = (text: string) =>
            text.length < minLength || (isChinese && minLength > 0 && !RE_SPEAKABLE.test(text));

        const lengthMerged: SentenceNode[] = [];
        let buffer: SentenceNode | null = null;

        for (let i = 0; i < sentences.length; i++) {
            const current = sentences[i];

            if (!buffer) {
                buffer = { ...current };
                continue;
            }

            // Check if buffer is too short
            if (isShort(buffer.text)) {
                // Merge current into buffer
                buffer.text = TextSegmenter.mergeText(buffer.text, current.text, locale);

                // Merge CFIs
                const fastMergedCfi = tryFastMergeCfi(buffer.cfi, current.cfi);
                if (fastMergedCfi) {
                    buffer.cfi = fastMergedCfi;
                } else {
                    const slowMergedCfi = mergeCfiSlow(buffer.cfi, current.cfi);
                    if (slowMergedCfi) {
                        buffer.cfi = slowMergedCfi;
                    }
                }

                // Merge Source Indices
                if (current.sourceIndices) {
                    buffer.sourceIndices = (buffer.sourceIndices || []).concat(current.sourceIndices);
                }
            } else {
                lengthMerged.push(buffer);
                buffer = { ...current };
            }
        }

        if (buffer) {
            // Handle last item: if it's still short, try to merge it BACK into the last pushed item
            if (isShort(buffer.text) && lengthMerged.length > 0) {
                const last = lengthMerged[lengthMerged.length - 1];

                last.text = TextSegmenter.mergeText(last.text, buffer.text, locale);

                const fastMergedCfi = tryFastMergeCfi(last.cfi, buffer.cfi);
                if (fastMergedCfi) {
                    last.cfi = fastMergedCfi;
                } else {
                    const slowMergedCfi = mergeCfiSlow(last.cfi, buffer.cfi);
                    if (slowMergedCfi) {
                        last.cfi = slowMergedCfi;
                    }
                }

                // Merge Source Indices
                if (buffer.sourceIndices) {
                    last.sourceIndices = (last.sourceIndices || []).concat(buffer.sourceIndices);
                }
            } else {
                lengthMerged.push(buffer);
            }
        }

        return lengthMerged;
    }
}
