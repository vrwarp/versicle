/**
 * compoundLookup — adjacent compound-word resolution inside a selection:
 * pure, with an injected async (batched) dictionary lookup.
 *
 * Candidate windows are up to MAX_WORD_LENGTH characters long and cover the
 * focused character; the LONGEST dictionary hit wins, earliest start breaking ties
 * (the iteration order keeps the first strictly-longer hit). Windows are
 * CODE-POINT windows (`Array.from`), so a selection containing astral Han or
 * emoji is never sliced through a surrogate pair — the triage card indexes
 * tiles by code point.
 */
import type { DictEntryTuple } from '@data/repos/dictionary';

export interface CompoundHit {
  word: string;
  pinyin: string;
  definition: string;
}

/**
 * Longest headword searched for, in code points: covers 中华人民共和国 (7) and
 * two-clause sayings such as 一波未平，一波又起 (9).
 */
const MAX_WORD_LENGTH = 10;

/**
 * The candidate windows around `charIndex`, over an ALREADY code-point-split
 * text. Splitting is the caller's job so a whole selection splits once
 * ({@link findCompoundWords}) instead of once per focused character.
 */
function candidatesFrom(chars: readonly string[], charIndex: number): string[] {
  const candidates: string[] = [];
  for (let start = Math.max(0, charIndex - MAX_WORD_LENGTH + 1); start <= charIndex; start++) {
    for (let end = charIndex + 1; end <= Math.min(chars.length, start + MAX_WORD_LENGTH); end++) {
      const substring = chars.slice(start, end).join('');
      if (Array.from(substring).length > 1) {
        candidates.push(substring);
      }
    }
  }
  return candidates;
}

/**
 * All multi-character candidate windows (length > 1) around `charIndex`
 * (a CODE-POINT index into `text`), ordered by start asc, end asc — the
 * scan order the picker relies on for tie-breaking.
 */
export function compoundCandidates(text: string, charIndex: number): string[] {
  return candidatesFrom(Array.from(text), charIndex);
}

/** The longest hit among `candidates` (earliest start wins ties). */
function pickLongest(
  candidates: readonly string[],
  entries: Map<string, DictEntryTuple>,
): CompoundHit | null {
  let best: CompoundHit | null = null;
  let bestLength = 1;
  for (const candidate of candidates) {
    const entry = entries.get(candidate);
    if (!entry) continue;
    const length = Array.from(candidate).length;
    if (length > bestLength) {
      bestLength = length;
      best = { word: candidate, pinyin: entry[0], definition: entry[1] };
    }
  }
  return best;
}

/**
 * Resolve the compound word covering `charIndex`: ONE batched lookup over
 * the candidate windows, then the longest hit (earliest start on ties).
 * Lengths compare in code points — same metric as the windows.
 */
export async function findCompoundWord(
  text: string,
  charIndex: number,
  lookup: (words: readonly string[]) => Promise<Map<string, DictEntryTuple>>,
): Promise<CompoundHit | null> {
  const candidates = compoundCandidates(text, charIndex);
  if (candidates.length === 0) return null;

  const entries = await lookup([...new Set(candidates)]);
  return pickLongest(candidates, entries);
}

/**
 * {@link findCompoundWord} for MANY focused characters at once: the text is
 * code-point-split ONCE, every index's candidate windows are unioned, and the
 * dictionary is consulted in a SINGLE lookup (one IDB transaction) instead of
 * one per character. Per-index resolution is identical to the single-index
 * function — same windows, same longest-wins/earliest-start tie-break.
 *
 * Awaiting one `getCompound` per Han character in a selection would open a
 * transaction per character AND re-split the whole selection each time
 * (quadratic in the selection length).
 */
export async function findCompoundWords(
  text: string,
  charIndices: readonly number[],
  lookup: (words: readonly string[]) => Promise<Map<string, DictEntryTuple>>,
): Promise<Map<number, CompoundHit | null>> {
  const chars = Array.from(text);
  const byIndex = new Map<number, string[]>();
  const union = new Set<string>();

  for (const charIndex of charIndices) {
    if (byIndex.has(charIndex)) continue;
    const candidates = candidatesFrom(chars, charIndex);
    byIndex.set(charIndex, candidates);
    for (const candidate of candidates) union.add(candidate);
  }

  const entries =
    union.size > 0 ? await lookup([...union]) : new Map<string, DictEntryTuple>();

  const hits = new Map<number, CompoundHit | null>();
  for (const [charIndex, candidates] of byIndex) {
    hits.set(charIndex, candidates.length === 0 ? null : pickLongest(candidates, entries));
  }
  return hits;
}
