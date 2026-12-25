/**
 * End-of-chapter reference-section detection (GenAI feature module).
 *
 * Prompt minimization: asymmetric truncation (front 60% to ~8 words, tail 40%
 * to ~120 chars), sparse leadsWithMarker flags, deterministic enumerator hint
 * with forced agree/disagree justification.
 *
 * The GG-5 clamp: `referenceStartIndex` must be an integer in [-1, n-1].
 * Any other value would be read as a valid start (a model returning -2 would
 * flag EVERY group as reference and poison the synced contentAnalysis map),
 * so out-of-range throws GENAI_INVALID_RESPONSE and the callers'
 * status:'error' machinery handles it.
 *
 * There is deliberately NO positional guard on the answer: an early reference
 * start is often correct (an "End Notes" section, a chapter whose numbered
 * endnotes start at 35% of the groups, a bibliography, an index section), and
 * rejecting it would read the notes aloud and burn a retry on every revisit.
 * The detector instead records the position fraction of every accepted answer
 * in the `detectReferenceStart` telemetry, so an early index stays visible to
 * offline review without being enforced online.
 *
 * `agreedWithHeuristic` is only requested (and only required by the response
 * schema) when a deterministic hint was actually given: without a hint there
 * is nothing to agree with, so a forced boolean would be a meaningless value.
 */
import { z } from 'zod';
import { GenAIInvalidResponseError } from '../errors';
import { SchemaType, type GenAIClient } from '../contract';

/** Single-variant union today (matches ~types/content-analysis). */
type DetectedContentType = 'reference' | 'main';

export interface ReferenceDetectionNode {
  id: string;
  sampleText: string;
  leadsWithMarker?: boolean;
}

/**
 * The deterministic hints (each -1 when absent). HINT A is the start of a
 * tail run of text enumerators; HINT B is the start of a trailing run of
 * groups that each open with a linked citation marker — a run the detector
 * did NOT decide locally because nothing in the section refers to it and it
 * begins before half the section, so the model must say whether the section is all notes or merely linked verses.
 */
export interface ReferenceDetectionHints {
  enumeratorCandidate: number;
  leadingMarkerCandidate: number;
}

export interface ReferenceDetectionResult {
  classifications: { id: string; type: DetectedContentType }[];
  justification: string;
  /**
   * The model's verdict on the deterministic hint (HINT A); `null` when no
   * hint was given, so no agreement was asked for.
   */
  agreedWithHeuristic: boolean | null;
}

/** Caller context threaded to the client (consent gate + log correlation). */
export interface ReferenceDetectionContext {
  bookId?: string;
  bookTitle?: string;
  sectionTitle?: string;
  /** Ties the request/response/error entries of one detection together in the log. */
  correlationId?: string;
}

/** Han, kana and CJK punctuation: text whose words are not separated by spaces. */
const UNSPACED_TEXT = /[\u3001-\u30ff\u3400-\u9fff\uf900-\ufaff\uff01-\uff9f]|[\ud840-\ud88f][\udc00-\udfff]/;

/** Characters of unspaced text carrying about as much as one English word. */
const UNSPACED_CHARS_PER_WORD = 3;

/** The first `maxChars` characters, counted so that a surrogate pair is never cut in half. */
function sliceChars(text: string, maxChars: number): string {
  return Array.from(text.slice(0, maxChars * 2)).slice(0, maxChars).join('');
}

/** One unit of a word count: a character of unspaced text, or a run of anything else. */
const WORD_UNIT = /[\p{Script=Han}\u3001-\u30ff\uff01-\uff9f]|[^\s\p{Script=Han}\u3001-\u30ff\uff01-\uff9f]+/gu;

function truncateWords(text: string, maxWords: number): string {
  // A whole Chinese paragraph is ONE whitespace-separated word, so its characters
  // are counted instead; a Latin word still counts as one, so that a single Han
  // name does not shorten an English paragraph.
  if (UNSPACED_TEXT.test(text)) {
    const t = text.trim();
    let left = maxWords * UNSPACED_CHARS_PER_WORD;
    let end = 0;
    for (const unit of t.matchAll(WORD_UNIT)) {
      // Brackets split off a name are not words of their own.
      if (UNSPACED_TEXT.test(unit[0])) left -= 1;
      else if (/[\p{L}\p{N}]/u.test(unit[0])) left -= UNSPACED_CHARS_PER_WORD;
      if (left < 0) break;
      end = unit.index + unit[0].length;
    }
    return end < t.length ? t.slice(0, end) + '…' : t;
  }
  // Trim both ends: a trailing space would add a phantom empty "word" and
  // append the ellipsis to text that was not actually shortened.
  const words = text.trim().split(/\s+/);
  if (words.length <= maxWords) return text.trim();
  return words.slice(0, maxWords).join(' ') + '…';
}

function truncateChars(text: string, maxChars: number): string {
  const t = text.trim();
  if (t.length <= maxChars) return t;
  const cut = t.lastIndexOf(' ', maxChars);
  // In unspaced text the last space may be right after the entry number
  // ("[1] 鲁迅…"), and cutting there would leave only the number.
  if (cut < maxChars / 2 && UNSPACED_TEXT.test(t.slice(0, maxChars))) {
    const head = sliceChars(t, maxChars);
    return head.length < t.length ? head + '…' : t;
  }
  return (cut > 0 ? t.slice(0, cut) : t.slice(0, maxChars)) + '…';
}

const responseZod = z.object({
  justification: z.string(),
  referenceStartIndex: z.number(),
  agreedWithHeuristic: z.boolean().optional(),
});

/**
 * The JSON-mode response schema. `agreedWithHeuristic` is present — and
 * required — only when the prompt carried a hint to agree or disagree with.
 */
export function buildResponseSchema(withHint: boolean): object {
  return {
    type: SchemaType.OBJECT,
    properties: {
      justification: { type: SchemaType.STRING },
      referenceStartIndex: { type: SchemaType.INTEGER },
      ...(withHint ? { agreedWithHeuristic: { type: SchemaType.BOOLEAN } } : {}),
    },
    required: [
      'justification',
      'referenceStartIndex',
      ...(withHint ? ['agreedWithHeuristic'] : []),
    ],
  };
}

function buildPrompt(
  nodes: ReferenceDetectionNode[],
  hints: ReferenceDetectionHints,
): string {
  const n = nodes.length;
  const splitPoint = Math.ceil(n * 0.6);

  const renderedNodes = nodes.map((node, i) => {
    const isTail = i >= splitPoint;
    const raw = node.sampleText;
    const sampleText = isTail ? truncateChars(raw, 120) : truncateWords(raw, 8);
    const entry: Record<string, unknown> = { id: parseInt(node.id, 10), sampleText };
    // A group flagged leadsWithMarker begins with a citation anchor — typical of a footnote
    // or endnote entry that opens with its reference number/symbol.
    if (node.leadsWithMarker) entry.leadsWithMarker = true;
    return entry;
  });

  const hintLines: string[] = [];
  if (hints.enumeratorCandidate >= 0) {
    hintLines.push(
      `- HINT A (enumerated bibliography): Group ${hints.enumeratorCandidate} starts a consecutive run of numbered entries (e.g. "[1] Author…"). This pattern suggests a bibliography-style reference section starting there.`,
    );
  }
  if (hints.leadingMarkerCandidate >= 0) {
    const count = n - hints.leadingMarkerCandidate;
    hintLines.push(
      `- HINT B (linked note block): Group ${hints.leadingMarkerCandidate} begins a run of ${count} groups, continuing to the end of the section, that each open with a citation marker linking back to the text — the shape of an endnote block. Beginning this early in the section it may instead be a passage whose every entry carries a linked number (e.g. scripture verses): decide from the text.`,
    );
  }
  const hintSection =
    hintLines.length > 0
      ? `\n### Hints from deterministic analysis (candidates, not ground truth):\n${hintLines.join('\n')}\nIn your justification, explicitly state whether you agree or disagree with each hint and why.\n`
      : '';

  return `You will be provided an array of text groups from an EPUB book section, ordered as they appear in the book.
Your task is to identify where the end-of-chapter "references" section begins. References include footnotes, bibliographies, citations, or endnotes.

A group may carry "leadsWithMarker": true, meaning that group BEGINS with a citation anchor/marker
(e.g. a footnote or endnote entry that opens with its reference number or symbol). A run of such
groups at the end of the section is a strong indicator of an endnote/footnote block — even when the
entries have no visible enumerator in the sample text.

### Task:
Find the index of the first group that clearly marks the beginning of the references section.
Once the references section begins, everything after it is also references.
If there is no references section at the end, return -1.
${hintSection}
Groups:
${JSON.stringify(renderedNodes)}`;
}

export function validateReferenceDetection(
  raw: unknown,
  nodes: ReadonlyArray<ReferenceDetectionNode>,
): { justification: string; referenceStartIndex: number; agreedWithHeuristic: boolean | null } {
  const nodeCount = nodes.length;
  const parsed = responseZod.safeParse(raw);
  if (!parsed.success) {
    throw new GenAIInvalidResponseError(
      'Reference-detection response failed schema validation',
      { issues: parsed.error.issues.slice(0, 5).map((i) => i.message) },
    );
  }
  const index = parsed.data.referenceStartIndex;
  if (!Number.isInteger(index) || index < -1 || index >= nodeCount) {
    throw new GenAIInvalidResponseError(
      `referenceStartIndex ${index} is outside [-1, ${nodeCount - 1}]`,
      { referenceStartIndex: index, nodeCount },
    );
  }
  return {
    justification: parsed.data.justification,
    referenceStartIndex: index,
    agreedWithHeuristic: parsed.data.agreedWithHeuristic ?? null,
  };
}

export async function detectReferenceSection(
  client: GenAIClient,
  nodes: ReferenceDetectionNode[],
  hints: ReferenceDetectionHints,
  context?: ReferenceDetectionContext,
): Promise<ReferenceDetectionResult> {
  if (nodes.length === 0) {
    return { classifications: [], justification: '', agreedWithHeuristic: null };
  }

  const withHint = hints.enumeratorCandidate >= 0 || hints.leadingMarkerCandidate >= 0;
  const result = await client.generateStructured({
    method: 'detectContentTypes',
    prompt: buildPrompt(nodes, hints),
    responseSchema: buildResponseSchema(withHint),
    validate: (raw) => validateReferenceDetection(raw, nodes),
    context,
  });

  const startIndex = result.referenceStartIndex;
  const classifications = nodes.map((node, index) => ({
    id: node.id,
    type: (startIndex !== -1 && index >= startIndex
      ? 'reference'
      : 'main') as DetectedContentType,
  }));

  return {
    classifications,
    justification: result.justification,
    agreedWithHeuristic: withHint ? result.agreedWithHeuristic : null,
  };
}
