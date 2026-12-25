/**
 * Bible lexicon loader: the abbreviation list and pronunciation rules live
 * in `bible-lexicon.json`, loaded through ONE dynamic import so the ruleset
 * stays out of the entry chunk on both threads (the worker bundles it as its
 * own async chunk too — `npm run check:worker-chunk` asserts it is only
 * reachable through that dynamic import).
 */
import type { LexiconRule } from '~types/user-data';

/** The raw shape of one Bible rule as stored in bible-lexicon.json. */
interface RawBibleRule {
    original: string;
    replacement: string;
    isRegex?: boolean;
    matchType?: LexiconRule['matchType'];
    applyBeforeGlobal?: boolean;
    language?: string;
}

export interface BibleLexiconData {
    /** Bible book-name abbreviations fed into sentence segmentation. */
    abbreviations: string[];
    /** Pronunciation rules (en verse-reference expansion, zh book names, …). */
    rules: RawBibleRule[];
}

let dataPromise: Promise<BibleLexiconData> | null = null;

/** Lazily loads the Bible lexicon data (one fetch, shared promise). */
export function loadBibleLexicon(): Promise<BibleLexiconData> {
    if (!dataPromise) {
        dataPromise = import('./bible-lexicon.json').then(
            (m) => (m as { default: BibleLexiconData }).default ?? (m as unknown as BibleLexiconData),
        ).catch((e) => {
            // Don't cache a failed chunk load (flaky network / stale deploy): let the next call retry.
            dataPromise = null;
            throw e;
        });
    }
    return dataPromise;
}

/** Printed forms the data lacks: John's letters in formal numerals (约壹, 約貳), and 啓 for 啟. */
const ZH_VARIANT_CHARS: Record<string, string[]> = { 一: ['壹'], 二: ['贰', '貳'], 三: ['叁', '參', '叄'], 啟: ['啓'] };

export function zhSpellings(abbreviation: string): string[] {
    const last = abbreviation.slice(-1);
    return [abbreviation, ...(ZH_VARIANT_CHARS[last] ?? []).map((char) => abbreviation.slice(0, -1) + char)];
}
