/**
 * chunkSection — split a search section's plain text into sentence-snapped,
 * ~target-token windows with ~15% overlap, recording the CHARACTER OFFSETS of
 * each window into the section's text. Those offsets are the exact space the
 * read path uses to resolve a result back to a range/CFI in the book.
 *
 * Boundaries snap to sentence ends via the locale segmenter; window size uses
 * a per-script chars-per-token heuristic (~4 for alphabetic text, ~1.5 for
 * CJK). Pure:
 * it does not compute the section's text hash (that is stamped at import) and
 * does not emit CFIs — a real CFI needs the live reader view, so CFIs are filled
 * in later at query time.
 */
import { getCachedSegmenter } from '@kernel/locale/segmenterCache';

/** ~4 chars per token of alphabetic text. */
const CHARS_PER_TOKEN = 4;

/**
 * ~1.5 chars per token of CJK text. Measured with the alphabetic rate, a
 * "320-token" window over Chinese holds some 850 tokens: one vector averages
 * several pages, and a hit points at all of them.
 */
const CJK_CHARS_PER_TOKEN = 1.5;

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/**
 * The chars-per-token rate for one section's text, blended by its CJK share.
 * One rate per section keeps the window arithmetic linear in characters; text
 * without CJK gets exactly {@link CHARS_PER_TOKEN}.
 */
function charsPerTokenOf(text: string): number {
  let cjk = 0;
  for (const match of text.matchAll(CJK_CHAR)) cjk += match[0].length;
  if (cjk === 0) return CHARS_PER_TOKEN;
  const tokens = cjk / CJK_CHARS_PER_TOKEN + (text.length - cjk) / CHARS_PER_TOKEN;
  return text.length / tokens;
}

/** Window size the index is cut at. */
const TARGET_TOKENS = 320;

/** The rate every row without persisted chunk offsets was cut at. */
export const LEGACY_CHARS_PER_TOKEN = CHARS_PER_TOKEN;

export interface SectionChunk {
  text: string;
  /** Inclusive start offset into the section's concatenated text. */
  charStart: number;
  /** Exclusive end offset into the section's concatenated text. */
  charEnd: number;
  /** Coarse token count (chars over the section's chars-per-token rate). */
  tokenCount: number;
}

export interface ChunkSectionOptions {
  /** ~Target window size in tokens (default 320). */
  targetTokens?: number;
  /** Fractional overlap between adjacent windows (default 0.15). */
  overlapPct?: number;
  /** BCP-47 locale for sentence segmentation (default 'en'). */
  locale?: string;
  /**
   * Fixed chars-per-token rate, replacing the per-script one. Rows written
   * before chunk offsets were persisted were all cut at
   * {@link LEGACY_CHARS_PER_TOKEN}; the read path re-derives their boundaries
   * and must cut at the same rate, or a Chinese row stops aligning.
   */
  charsPerToken?: number;
}

/** A sentence span `[start, end)` in the section's text. */
export interface Sentence {
  start: number;
  end: number;
}

/**
 * Segment `text` into sentence spans, with each span's `end` trimmed to
 * exclude the trailing whitespace the Intl.Segmenter span carries (so a chunk
 * boundary lands right after the sentence terminator, never on a space). Falls
 * back to one whole-text span when Intl.Segmenter is unavailable.
 */
export function segmentSentences(text: string, locale: string): Sentence[] {
  const segmenter = getCachedSegmenter(locale);
  if (!segmenter) {
    const sentences: Sentence[] = [];
    // A closing quote or bracket belongs to the sentence it ends (他说：“好。”).
    // Only after a CJK stop: after a Latin one the mark may open the next.
    const re = /([^.!?。！？\n]+(?:[.!?。！？]*[。！？][”’」』）】》]+\n*|[.!?。！？\n]*))/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      const matchText = match[0];
      const trimmed = matchText.trim();
      if (trimmed.length > 0) {
        const start = match.index + matchText.indexOf(trimmed);
        const end = start + trimmed.length;
        sentences.push({ start, end });
      }
    }
    return sentences.length > 0 ? sentences : (text.trimEnd().length > 0 ? [{ start: 0, end: text.trimEnd().length }] : []);
  }
  const sentences: Sentence[] = [];
  for (const seg of segmenter.segment(text)) {
    const start = seg.index;
    // Drop trailing whitespace from the segment so `end` sits on the sentence
    // terminator (the leading whitespace stays inside the prior gap).
    const end = start + seg.segment.trimEnd().length;
    if (end > start) sentences.push({ start, end });
  }
  return sentences;
}

/** Clause and closing punctuation an oversized CJK sentence may be cut after. */
const CJK_CLAUSE_END = /[，、；：。！？…」』”’）》\s]/;

/** `index`, moved off the middle of a surrogate pair onto the pair's start. */
function snapToCodePoint(text: string, index: number): number {
  const code = text.charCodeAt(index);
  const before = text.charCodeAt(index - 1);
  return code >= 0xdc00 && code <= 0xdfff && before >= 0xd800 && before <= 0xdbff ? index - 1 : index;
}

/**
 * Cut every CJK sentence longer than `maxChars` into pieces of at most that
 * size, after a clause mark in the second half of the piece when there is one.
 * Unpunctuated classical text, verse and tables segment as ONE sentence
 * covering the section; a single window over it exceeds the embedding model's
 * input, which is truncated, so everything past the first pages would be
 * unfindable. Sentences without CJK pass through whole.
 */
function splitOversizedCjk(text: string, sentences: Sentence[], maxChars: number): Sentence[] {
  return sentences.flatMap((sentence) => {
    if (sentence.end - sentence.start <= maxChars) return [sentence];
    if (charsPerTokenOf(text.slice(sentence.start, sentence.end)) > CHARS_PER_TOKEN / 2) return [sentence];
    const pieces: Sentence[] = [];
    let start = sentence.start;
    while (sentence.end - start > maxChars) {
      const limit = start + maxChars;
      let cut = limit;
      while (cut > start + maxChars / 2 && !CJK_CLAUSE_END.test(text[cut - 1])) cut -= 1;
      if (cut <= start + maxChars / 2) cut = Math.max(start + 2, snapToCodePoint(text, limit));
      pieces.push({ start, end: cut });
      start = cut;
    }
    pieces.push({ start, end: sentence.end });
    return pieces;
  });
}

/**
 * Whether a section's text can yield at least one embedding chunk. This is the
 * SAME empty/whitespace guard {@link chunkSection} applies before it produces
 * any window (and {@link chunkSection} calls it), so "would be embedded" can
 * never drift from "actually gets embedded". A text-less spine item — an
 * image-only cover page, a blank section-break page — yields zero chunks and is
 * therefore never written into the embeddings row.
 *
 * Indexing-progress denominators MUST filter on this. The corpus
 * (`cache_search_text`) keeps EVERY spine item, including text-less ones, but
 * the indexer only ever embeds sections that produce chunks — so counting the
 * text-less sections in the total makes a book read as perpetually one section
 * shy of fully indexed.
 */
export function sectionHasEmbeddableText(text: string): boolean {
  return text.trim().length > 0;
}

/**
 * Was a section's row of `rowCount` vectors cut at the single legacy rate, in
 * windows too long for its CJK text? The count settles it: once the section is
 * embedded again it equals the chunker's, so no row is judged outdated twice.
 */
export function hasOversizedWindows(section: { href: string; title: string; text: string }, rowCount: number): boolean {
  const { text } = section;
  // Enough windows even for text that is all CJK: the common case, without a scan.
  if (rowCount * TARGET_TOKENS * CJK_CHARS_PER_TOKEN >= text.length) return false;
  const rate = charsPerTokenOf(text);
  if (rate === CHARS_PER_TOKEN || rowCount * Math.floor(TARGET_TOKENS * rate) >= text.length) return false;
  return chunkSection(section).chunks.length !== rowCount;
}

/**
 * Chunk a section into sentence-snapped, ~targetTokens windows with ~overlapPct
 * overlap. Each chunk's `text` is exactly `text.slice(charStart, charEnd)`, so
 * the offsets round-trip the source. Empty/whitespace-only text yields no
 * chunks.
 */
export function chunkSection(
  section: { href: string; title: string; text: string },
  options: ChunkSectionOptions = {},
): { chunks: SectionChunk[] } {
  const { targetTokens = TARGET_TOKENS, overlapPct = 0.15, locale = 'en' } = options;
  const text = section.text;
  if (!sectionHasEmbeddableText(text)) return { chunks: [] };

  const charsPerToken = options.charsPerToken ?? charsPerTokenOf(text);
  const targetChars = Math.max(1, Math.floor(targetTokens * charsPerToken));
  const overlapChars = Math.max(0, Math.floor(targetChars * overlapPct));

  const segmented = segmentSentences(text, locale);
  // A fixed rate asks for the boundaries of an existing row, which was cut
  // before oversized sentences were split.
  const sentences =
    options.charsPerToken === undefined ? splitOversizedCjk(text, segmented, targetChars) : segmented;
  if (sentences.length === 0) return { chunks: [] };

  const chunks: SectionChunk[] = [];
  let i = 0;
  // When >= 0, the NEXT window begins at this CHAR offset (a mid-sentence
  // overlap continuation into an oversized single sentence) rather than at
  // `sentences[i].start`. See the j===i branch below.
  let charStartOverride = -1;
  while (i < sentences.length) {
    const windowStart = charStartOverride >= 0 ? charStartOverride : sentences[i].start;
    charStartOverride = -1;
    let windowEnd = sentences[i].end;
    let j = i;

    // Grow the window sentence-by-sentence until it reaches ~targetChars,
    // snapping the boundary to a sentence end (never mid-sentence).
    while (
      j + 1 < sentences.length &&
      sentences[j + 1].end - windowStart <= targetChars
    ) {
      j += 1;
      windowEnd = sentences[j].end;
    }

    const chunkText = text.slice(windowStart, windowEnd);
    chunks.push({
      text: chunkText,
      charStart: windowStart,
      charEnd: windowEnd,
      tokenCount: Math.ceil(chunkText.length / charsPerToken),
    });

    if (j + 1 >= sentences.length) break;

    // Advance with ~overlapPct overlap: the next window starts at the FIRST
    // sentence (after the window's first) that extends into the overlap zone
    // `[windowEnd - overlapChars, windowEnd)`, so adjacent windows share
    // ~overlapChars of context. Always make forward progress (at least one
    // sentence past the window start) to avoid an infinite loop.
    const overlapStart = windowEnd - overlapChars;
    let next = j + 1;
    for (let k = i + 1; k <= j; k++) {
      if (sentences[k].end > overlapStart) {
        next = k;
        break;
      }
    }

    // No sentence in `(i, j]` reached the overlap zone: this window was a SINGLE
    // sentence (j===i) — either genuinely oversized (> targetChars) or merely
    // unable to grow because the next sentence is too big. A sentence-snapped
    // overlap is then impossible (the next sentence starts AT/after windowEnd),
    // so the overlap would be silently lost. Continue the next window from a
    // MID-sentence offset inside the overlap zone so adjacent windows still
    // share ~overlapChars, then still advance `i` past this sentence (no
    // re-chunking of the oversized sentence, guaranteed forward progress).
    if (next > j && overlapChars > 0) {
      const ov = snapToCodePoint(text, Math.max(windowStart + 1, overlapStart));
      if (ov > windowStart && ov < sentences[next].start) {
        charStartOverride = ov;
      }
    }
    i = Math.max(next, i + 1);
  }

  return { chunks };
}
