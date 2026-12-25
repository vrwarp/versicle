/**
 * Memoized custom + Bible abbreviation merge. The memo keeps the returned
 * array reference stable across calls with the same inputs so TextSegmenter
 * can skip rebuilding its internal trie caches.
 */
import { loadBibleLexicon } from './bible-lexicon';
import { createLogger } from '../logger';

const logger = createLogger('AbbreviationMerger');

export class AbbreviationMerger {
    private lastInputs: { custom: string[]; bible: boolean } | null = null;
    private lastResult: string[] | null = null;

    constructor(private readonly loadBible: typeof loadBibleLexicon = loadBibleLexicon) {}

    /** Async because the Bible list is lazy-loaded JSON (one fetch, cached). */
    async merge(customAbbreviations: string[], includeBible: boolean): Promise<string[]> {
        if (
            this.lastInputs &&
            this.lastInputs.custom === customAbbreviations &&
            this.lastInputs.bible === includeBible
        ) {
            return this.lastResult!;
        }

        let merged = customAbbreviations;
        if (includeBible) {
            try {
                const { abbreviations } = await this.loadBible();
                merged = [...customAbbreviations, ...abbreviations];
            } catch (e) {
                // The list only refines sentence breaks, so read the chapter without
                // it. Not memoized: the next chapter tries the download again.
                logger.warn('Bible abbreviations unavailable', e);
                return customAbbreviations;
            }
        }

        this.lastInputs = { custom: customAbbreviations, bible: includeBible };
        this.lastResult = merged;
        return merged;
    }
}
