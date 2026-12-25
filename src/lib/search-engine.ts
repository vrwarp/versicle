import type { SearchSection, DetailedSearchResult, SearchBatchResult } from '~types/search';

/** Excerpt context on each side of a match, in UTF-16 units. */
const EXCERPT_CONTEXT = 40;

/**
 * Build a context excerpt around a match, sliced from the ORIGINAL string with
 * the ORIGINAL match offsets (so excerpts stay aligned even when lowercasing
 * would change length — the Turkish-İ hazard). Shared by
 * {@link SearchEngine.searchDetailed} (the literal-scan path) and the semantic
 * ranker (semanticRank.ts) so the excerpt-windowing logic lives in one place.
 *
 * @param text - The full text the match was found in.
 * @param index - The start index of the match.
 * @param length - The length of the match.
 * @param context - Chars of context on each side (default 40).
 */
export function getExcerpt(
    text: string,
    index: number,
    length: number,
    context = EXCERPT_CONTEXT,
): string {
    const { start, end } = excerptWindow(text, index, length, context);
    return (start > 0 ? '...' : '') + text.substring(start, end) + (end < text.length ? '...' : '');
}

/** Where the match starts inside {@link getExcerpt}'s output for the same arguments. */
export function getExcerptMatchStart(
    text: string,
    index: number,
    length: number,
    context = EXCERPT_CONTEXT,
): number {
    const { start } = excerptWindow(text, index, length, context);
    return (start > 0 ? 3 : 0) + (index - start);
}

const isSplitPair = (text: string, at: number): boolean =>
    /[\ud800-\udbff]/.test(text.charAt(at - 1)) && /[\udc00-\udfff]/.test(text.charAt(at));

/**
 * The slice of `text` an excerpt shows. Offsets count UTF-16 units, so an edge
 * can fall inside a surrogate pair (an emoji, a rare hanzi); it moves outward
 * by one there, because half a pair renders as a replacement box.
 */
function excerptWindow(
    text: string,
    index: number,
    length: number,
    context: number,
): { start: number; end: number } {
    let start = Math.max(0, index - context);
    let end = Math.min(text.length, index + length + context);
    if (isSplitPair(text, start)) start -= 1;
    if (isSplitPair(text, end)) end += 1;
    return { start, end };
}

const escapeLiteral = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Characters typed one way and typeset another; each matches its whole group.
 * The middle dot joining the parts of a transliterated name has many code points.
 */
const EQUIVALENT_FORMS = [
    "'\u2018\u2019\u02bc\uff07",
    '"\u201c\u201d\uff02',
    '·‧・･•∙⋅',
    '。｡．',
    '、､',
    '…⋯',
    '~～〜',
    '-\u2010\u2011\u2012\u2013\u2014\u2015\u2212\u2500',
];

/**
 * Quotation marks across styles: a curly mark finds the corner brackets that
 * open (or close) like it (which pair is the outer one depends on the region),
 * never the other curly kind, so an English query
 * still tells single from double.
 */
const QUOTE_FORMS: Record<string, string> = {
    '\u2018': '「『﹁﹃｢',
    '\u201c': '「『﹁﹃｢',
    '\u2019': '」』﹂﹄｣',
    '\u201d': '」』﹂﹄｣',
    '"': '「」『』﹁﹂﹃﹄｢｣',
    '\uff02': '「」『』﹁﹂﹃﹄｢｣',
};
for (const mark of '「『﹁﹃｢') QUOTE_FORMS[mark] = '\u2018\u201c"「『﹁﹃｢';
for (const mark of '」』﹂﹄｣') QUOTE_FORMS[mark] = '\u2019\u201d"」』﹂﹄｣';

/** A printable ASCII character and its fullwidth form (IMEs type either). */
function otherWidth(char: string): string {
    const code = char.charCodeAt(0);
    if (char.length !== 1) return '';
    if (code > 0x20 && code < 0x7f) return String.fromCharCode(code + 0xfee0);
    if (code > 0xff00 && code < 0xff5f) return String.fromCharCode(code - 0xfee0);
    return '';
}

const LOOKALIKE = /[\u2e80-\u2fd5\uf900-\ufaff\u{2f800}-\u{2fa1f}]/u;

let compatibilityForms: Map<string, string> | null = null;

/**
 * Code points that render as `char` but are encoded apart from it: Kangxi and
 * CJK radicals (converted PDFs are full of them) and compatibility ideographs.
 */
function lookalikesOf(char: string): string {
    if (!compatibilityForms) {
        compatibilityForms = new Map();
        const blocks = [[0x2e80, 0x2fd5], [0xf900, 0xfaff], [0x2f800, 0x2fa1f]];
        for (const [first, last] of blocks) {
            for (let code = first; code <= last; code++) {
                const form = String.fromCodePoint(code);
                const unified = form.normalize('NFKC');
                if (unified === form) continue;
                compatibilityForms.set(unified, (compatibilityForms.get(unified) ?? '') + form);
            }
        }
    }
    return compatibilityForms.get(char) ?? '';
}

/**
 * Scripts written without spaces, and their punctuation. Whitespace beside one
 * is typography, not a word boundary: a wrapped source line, justified
 * headings (第 一 章), or the thin gap set between Chinese and Latin.
 */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u;

/**
 * Characters a book can hold INSIDE a word without showing them, as regex
 * class content: soft hyphens (publishers hyphenate with `&shy;`), zero-width
 * spaces and joiners, word joiners, variation selectors. Disjoint from `\s` on
 * purpose (U+FEFF is whitespace to a RegExp), so skipping them next to a
 * whitespace run cannot backtrack.
 */
const INVISIBLE = '\\ufe00-\\ufe0f\\u{e0100}-\\u{e01ef}\\u00ad\\u200b-\\u200d\\u2060';
const INVISIBLE_RE = new RegExp(`[${INVISIBLE}]`, 'u');

/**
 * A gap the reader did not type: at most one line break, and none followed by
 * an ideographic space, which starts an indented new paragraph.
 */
const UNTYPED_GAP = `(?:[^\\S\\n]|[${INVISIBLE}])*(?:\\n(?:[^\\S\\n\\u3000]|[${INVISIBLE}])*(?!\\u3000))?`;

/**
 * A reading printed over the character before it. The corpus is the section's
 * `textContent`, which runs `<rt>` text in with the base text (床chuáng前qián),
 * so a word in an annotated book is split by it. Only Bopomofo, tone-marked
 * pinyin and the common neutral-tone syllables count: other Latin letters
 * between two characters are text. Every repeat is bounded.
 */
const TONED = '\u0101\u00e1\u01ce\u00e0\u0113\u00e9\u011b\u00e8\u012b\u00ed\u01d0\u00ec\u014d\u00f3\u01d2\u00f2\u016b\u00fa\u01d4\u00f9\u01d6\u01d8\u01da\u01dc';
const PINYIN = `(?:[a-z\u00fc]{0,3}[${TONED}][a-z]{0,3}|de|le|zi|me|men|ma|ne|ba|a|zhe|tou|li)`;
const READING = `[(（]?(?:${PINYIN}(?: ?${PINYIN}){0,3}|[\u02ca\u02c7\u02cb\u02d9\u3105-\u312f]{1,5})[)）]?`;
const HAN = /\p{Script=Han}/u;

/**
 * In-memory full-text scan over a book's plain text (one entry per spine
 * section). Matching is a case-insensitive escaped-literal scan (quote- and
 * whitespace-tolerant, see `literalPattern`) against the
 * ORIGINAL string: an escaped literal cannot backtrack — ReDoS is a hazard of
 * query-derived *patterns*, which this engine never builds — and
 * original-string offsets mean excerpts and `charOffset` stay aligned even
 * when lowercasing would change string length (the Turkish-İ hazard of a
 * lowercase-then-slice approach).
 *
 * Runs in the search worker (Comlink-exposed) or directly in tests.
 */
export class SearchEngine {
    // Stores content as: BookID -> (Href -> {text, title})
    private books = new Map<string, Map<string, { text: string; title?: string }>>();

    /**
     * Sentence vectors by text, least recently used first. Embedding is
     * deterministic and costs a full on-device model run, and the same texts
     * recur: the query on every result card, and passages that match again.
     */
    private sentenceEmbeddings = new Map<string, Float32Array>();

    /** Entries kept in {@link sentenceEmbeddings} (~1.5 KB of floats each). */
    private static readonly SENTENCE_CACHE_MAX = 1024;

    /** Default scan cap per query; the result says when it was hit. */
    static readonly DEFAULT_LIMIT = 50;

    /**
     * Initializes an empty storage for a book, clearing any previous data.
     *
     * @param bookId - The unique identifier of the book.
     */
    initIndex(bookId: string) {
        this.books.set(bookId, new Map());
    }

    /**
     * Adds documents (sections) to the store for a book.
     *
     * @param bookId - The unique identifier of the book.
     * @param sections - An array of sections to add.
     */
    addDocuments(bookId: string, sections: SearchSection[]) {
        let bookStore = this.books.get(bookId);
        if (!bookStore) {
            bookStore = new Map();
            this.books.set(bookId, bookStore);
        }

        // Check if the number of documents being added is excessively large
        const LARGE_INDEX_THRESHOLD = 2000;
        if (sections.length > LARGE_INDEX_THRESHOLD) {
            console.warn(`Search Index Warning: Adding ${sections.length} documents. Index size may impact performance.`);
        }

        sections.forEach(section => {
            const text = section.text;
            if (text) {
                bookStore.set(section.href, { text, title: section.title });
            }
        });
    }

    /**
     * Indexes a book's sections for searching.
     * Replaces existing data for the book.
     *
     * @param bookId - The unique identifier of the book.
     * @param sections - An array of sections containing text and location data to be indexed.
     */
    indexBook(bookId: string, sections: SearchSection[]) {
        this.initIndex(bookId);
        this.addDocuments(bookId, sections);
    }

    /**
     * The query as an escaped LITERAL — user input is never interpreted as a
     * pattern — loosened only where typed text and typeset text differ while
     * reading the same:
     *  - a straight or curly quote matches any quote of its kind (books
     *    typeset `don’t`; keyboards type `don't`), a hyphen or dash matches
     *    any other (`1914-18` finds `1914–18`), three dots match an ellipsis;
     *  - a run of whitespace matches any run of whitespace (a phrase that
     *    wraps across a line break in the source still matches);
     *  - an accented letter matches whether it is stored as one character or
     *    as a letter plus a combining mark;
     *  - other quotes, dashes and dots match their typeset forms, and
     *    halfwidth matches fullwidth ({@link EQUIVALENT_FORMS});
     *  - next to a Chinese character a space is optional on either side
     *    ({@link UNSPACED}): one the reader typed, or one the book contains;
     *  - the reading printed over a character ({@link READING}) is skipped;
     *  - a character with `variants` matches any of those forms;
     *  - with `skipInvisible`, soft hyphens and zero-width characters inside
     *    the book's words are stepped over.
     * None of it can backtrack: every alternative and every repeated class is
     * disjoint from what follows it, or bounded.
     *
     * Empty when the query has no visible character to look for.
     */
    private static literalPattern(
        query: string,
        skipInvisible: boolean,
        variants: Record<string, string> = {},
    ): string {
        const typed = query
            .replace(new RegExp(`[${INVISIBLE}]`, 'gu'), '')
            .replace(/\s+/gu, ' ')
            .replace(/\.\.\./g, '\u2026')
            .trim();
        // A letter keeps its combining marks: the pair is one typed character.
        const chars = typed.match(/\P{M}\p{M}*|\p{M}+/gu) ?? [];
        const skip = skipInvisible ? `[${INVISIBLE}]*` : '';
        const optionalSpace = (i: number): boolean =>
            chars[i] === ' ' && UNSPACED.test((chars[i - 1] ?? '') + (chars[i + 1] ?? ''));
        return chars
            .map((char, i) => {
                const next = chars[i + 1] ?? '';
                if (optionalSpace(i)) return `[\\s${INVISIBLE}]*`;
                if (char === ' ') return '\\s+' + skip;
                // An optional space already steps over what is invisible.
                let gap = next && !optionalSpace(i + 1) ? skip : '';
                if (next && next !== ' ' && UNSPACED.test(char + next)) {
                    gap = UNTYPED_GAP;
                    if (HAN.test(char)) gap += `(?:${READING}${UNTYPED_GAP})?`;
                }
                return SearchEngine.charPattern(char, variants) + gap;
            })
            .join('');
    }

    /** One query character: itself, or any of the forms it is typeset in. */
    private static charPattern(char: string, variants: Record<string, string>): string {
        const forms = new Set([char, char.normalize('NFC'), char.normalize('NFD')]);
        for (const group of EQUIVALENT_FORMS) {
            if (group.includes(char)) for (const form of group) forms.add(form);
        }
        for (const form of QUOTE_FORMS[char] ?? '') forms.add(form);
        for (const form of otherWidth(char)) forms.add(form);
        if (char === '\u2026') forms.add('...');
        if (Object.prototype.hasOwnProperty.call(variants, char)) {
            for (const form of variants[char]) forms.add(form);
        }
        // Every form so far may itself be stored as one of its lookalikes.
        if (UNSPACED.test(char)) {
            if (LOOKALIKE.test(char)) forms.add(char.normalize('NFKC'));
            for (const form of Array.from(forms)) for (const other of lookalikesOf(form)) forms.add(other);
        }
        const single: string[] = [];
        const longer: string[] = [];
        for (const form of forms) (Array.from(form).length === 1 ? single : longer).push(escapeLiteral(form));
        if (single.length > 1) single.splice(0, single.length, `[${single.join('').replace('-', '\\-')}]`);
        const alternatives = [...longer, ...single];
        return alternatives.length === 1 ? alternatives[0] : `(?:${alternatives.join('|')})`;
    }

    /**
     * Per-occurrence search: every hit carries `charOffset`, `matchLength` and
     * a per-section `occurrence` ordinal so navigation can land on the EXACT
     * match; `truncated` reports when the result cap was hit. `variants` maps
     * a query character to other forms the text may store it as (the caller
     * supplies Simplified/Traditional pairs; this layer holds no tables).
     */
    searchDetailed(
        bookId: string,
        query: string,
        opts: { limit?: number; variants?: Record<string, string> } = {},
    ): SearchBatchResult {
        const bookStore = this.books.get(bookId);
        const trimmed = query.trim();
        if (!bookStore || !trimmed) return { results: [], truncated: false };

        const limit = opts.limit ?? SearchEngine.DEFAULT_LIMIT;
        const source = SearchEngine.literalPattern(trimmed, false, opts.variants);
        if (!source) return { results: [], truncated: false };
        const plain = new RegExp(source, 'giu');
        // Slower to scan with, so only for the sections that need it.
        const skipping = new RegExp(SearchEngine.literalPattern(trimmed, true, opts.variants), 'giu');

        const results: DetailedSearchResult[] = [];
        let truncated = false;

        outer: for (const [href, section] of bookStore.entries()) {
            const pattern = INVISIBLE_RE.test(section.text) ? skipping : plain;
            pattern.lastIndex = 0;
            let occurrence = 0;
            let match: RegExpExecArray | null;

            while ((match = pattern.exec(section.text)) !== null) {
                // Escaped non-empty literals cannot match zero-width, but the
                // guard keeps the loop structurally safe.
                if (match[0].length === 0) {
                    pattern.lastIndex += 1;
                    continue;
                }
                occurrence += 1;

                if (results.length >= limit) {
                    truncated = true;
                    break outer;
                }

                results.push({
                    href,
                    sectionTitle: section.title,
                    excerpt: getExcerpt(section.text, match.index, match[0].length),
                    charOffset: match.index,
                    matchLength: match[0].length,
                    matchStartInExcerpt: getExcerptMatchStart(section.text, match.index, match[0].length),
                    matchLengthInExcerpt: match[0].length,
                    occurrence,
                });
            }
        }

        return { results, truncated };
    }

    /**
     * Pure-compute helpers for ranking text chunks by semantic similarity to a
     * query, run inside the search worker. They operate ONLY over transferred
     * typed arrays (no IndexedDB, no store/yjs/zustand access), so the worker
     * stays pure: all embedding storage I/O happens on the main thread and the
     * worker only ever receives the packed int8 vectors. Embeddings are stored
     * quantized to int8 to cut memory/transfer ~4x; quantization is per-vector
     * (`scale = max(|v|)/127`) so each vector keeps its own dynamic range, and a
     * cosine is then a single integer dot product rescaled by the two float
     * scales once.
     */

    /**
     * Quantize a float32 embedding to int8 with a single per-vector scale.
     * `q[i] = round(v[i] / scale)` where `scale = max(|v|) / 127`; a zero (or
     * all-zero) vector yields a zero int8 row and `scale === 0`.
     */
    quantizeInt8PerVector(vec: Float32Array): { vectors: Int8Array; scale: number } {
        let maxAbs = 0;
        for (let i = 0; i < vec.length; i++) {
            const a = Math.abs(vec[i]);
            if (a > maxAbs) maxAbs = a;
        }
        const vectors = new Int8Array(vec.length);
        if (maxAbs === 0) {
            return { vectors, scale: 0 };
        }
        const scale = maxAbs / 127;
        for (let i = 0; i < vec.length; i++) {
            // round-half-away-from-zero, clamped to the signed-int8 range.
            let q = Math.round(vec[i] / scale);
            if (q > 127) q = 127;
            else if (q < -128) q = -128;
            vectors[i] = q;
        }
        return { vectors, scale };
    }

    /**
     * Cosine similarity between a query int8 vector and a packed corpus of
     * int8 rows. `aVecs` packs one or more `dims`-length rows back-to-back;
     * each row's dot product with `bVec` is accumulated as an int32 (a plain
     * JS number stays exact well within ±2^53), then multiplied by
     * `aScale * bScale` ONCE — never per element. Returns the BEST (max)
     * cosine across the packed rows. A zero-scale (zero vector) row contributes
     * a cosine of 0.
     */
    int8Cosine(
        aVecs: Int8Array,
        aScale: number,
        bVec: Int8Array,
        bScale: number,
        dims: number,
    ): number {
        if (dims <= 0 || bScale === 0 || aScale === 0) return 0;

        const bNorm = SearchEngine.int8Norm(bVec, bScale, dims);
        if (bNorm === 0) return 0;

        const rows = Math.floor(aVecs.length / dims);
        let best = 0;
        for (let r = 0; r < rows; r++) {
            const cosine = SearchEngine.rowCosine(aVecs, r * dims, aScale, bVec, bScale, bNorm, dims);
            if (cosine > best) best = cosine;
        }
        return best;
    }

    /** |v| in the dequantized space: `scale * sqrt(Σ q²)` over the first `dims` entries. */
    private static int8Norm(vec: Int8Array, scale: number, dims: number): number {
        let sq = 0;
        for (let i = 0; i < dims; i++) sq += vec[i] * vec[i];
        return scale * Math.sqrt(sq);
    }

    /**
     * Cosine of the one packed row starting at `base` against `bVec`, whose norm
     * the caller supplies: it is constant across every row of a query.
     */
    private static rowCosine(
        aVecs: Int8Array,
        base: number,
        aScale: number,
        bVec: Int8Array,
        bScale: number,
        bNorm: number,
        dims: number,
    ): number {
        let dot = 0; // int8·int8 accumulated as an exact int32-range number
        let aSq = 0;
        for (let i = 0; i < dims; i++) {
            const av = aVecs[base + i];
            dot += av * bVec[i];
            aSq += av * av;
        }
        if (aSq === 0) return 0; // zero row → cosine 0
        // Apply the two float32 scales once: the scales cancel in the
        // cosine ratio's numerator/denominator, but keeping them explicit
        // matches the textbook cosine formula and stays exact for non-unit
        // vectors.
        const aNorm = aScale * Math.sqrt(aSq);
        return (aScale * bScale * dot) / (aNorm * bNorm);
    }

    /**
     * Rank the packed int8 corpus rows by cosine against an int8 query vector,
     * returning the top-`limit` rows as `{ row, cosine }` descending — the
     * semantic-search ranking step. `packedVecs` packs one `dims`-length int8
     * row per chunk back-to-back; `scales[r]` is row `r`'s per-vector float
     * scale. Each row's cosine is computed via the SAME {@link rowCosine}
     * formula {@link int8Cosine} uses, so the per-row and batch paths can never
     * drift.
     *
     * Pure compute over typed arrays only (no IndexedDB/store access): it
     * crosses the worker boundary exactly like {@link searchDetailed}.
     */
    rankInt8(
        packedVecs: Int8Array,
        scales: Float32Array,
        queryVec: Int8Array,
        queryScale: number,
        dims: number,
        limit: number,
    ): { row: number; cosine: number }[] {
        if (dims <= 0 || limit <= 0 || queryScale === 0) return [];

        const queryNorm = SearchEngine.int8Norm(queryVec, queryScale, dims);
        if (queryNorm === 0) return [];

        const rows = Math.floor(packedVecs.length / dims);
        const scored: { row: number; cosine: number }[] = [];
        for (let r = 0; r < rows; r++) {
            const scale = scales[r] ?? 0;
            if (scale === 0) continue; // zero vector → cosine 0
            const cosine = SearchEngine.rowCosine(packedVecs, r * dims, scale, queryVec, queryScale, queryNorm, dims);
            if (cosine > 0) scored.push({ row: r, cosine });
        }

        scored.sort((a, b) => b.cosine - a.cosine);
        return scored.slice(0, limit);
    }

    /** Embed `text`, reusing the cached vector. A failed embed caches nothing. */
    private embedCached(text: string, embed: (text: string) => Float32Array): Float32Array {
        const cached = this.sentenceEmbeddings.get(text);
        const vector = cached ?? embed(text);
        if (cached) this.sentenceEmbeddings.delete(text);
        this.sentenceEmbeddings.set(text, vector);
        if (this.sentenceEmbeddings.size > SearchEngine.SENTENCE_CACHE_MAX) {
            const oldest = this.sentenceEmbeddings.keys().next().value;
            if (oldest !== undefined) this.sentenceEmbeddings.delete(oldest);
        }
        return vector;
    }

    /**
     * Ranks sentences within a chunk by semantic similarity to a query using Ternlight.
     * Dynamic import of @ternlight/mini ensures it is only loaded on demand in the worker.
     */
    async findBestSentences(
        query: string,
        chunksSentences: string[][],
    ): Promise<{ index: number; cosine: number; scores: number[] }[]> {
        if (chunksSentences.length === 0) return [];
        try {
            const tern = await import('@ternlight/mini');
            const queryEmb = this.embedCached(query, tern.embed);

            const results = chunksSentences.map((sentences) => {
                let bestIndex = 0;
                let bestCosine = -1;
                const scores: number[] = [];

                for (let i = 0; i < sentences.length; i++) {
                    const sText = sentences[i].trim();
                    if (sText.length === 0) {
                        scores.push(-1);
                        continue;
                    }

                    try {
                        const sEmb = this.embedCached(sText, tern.embed);
                        const sim = tern.cosineSim(queryEmb, sEmb);
                        scores.push(sim);
                        if (sim > bestCosine) {
                            bestCosine = sim;
                            bestIndex = i;
                        }
                    } catch (err) {
                        console.error('worker error embedding sentence:', sText, err);
                        scores.push(-1);
                    }
                }

                return { index: bestIndex, cosine: bestCosine >= 0 ? bestCosine : 0, scores };
            });

            return results;
        } catch (error) {
            console.error('worker failed to run Ternlight sentence selection:', error);
            return chunksSentences.map(sentences => ({ index: 0, cosine: 0, scores: sentences.map(() => 0) }));
        }
    }
}
