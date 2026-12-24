import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { loadBibleLexicon } from './bible-lexicon';
import { lexiconApplier } from './LexiconApplier';
import type { LexiconRule } from '~types/user-data';

describe('Bible Lexicon Rules', () => {
    // Prepared like the system lexicon provider's compiled rules (systemLexicon.ts);
    // the rule JSON loads lazily
    let rules: LexiconRule[] = [];

    beforeAll(async () => {
        const { rules: raw } = await loadBibleLexicon();
        rules = raw.map((r, i) => ({
            ...r,
            id: `bible-${i}`,
            created: 0,
            order: i,
            bookId: 'global' // Dummy
        }));
    });

    it('pronounces verse suffixes correctly', () => {
        // We expect "a" suffix to be replaced with "ae" to force long vowel pronunciation
        // "Matthew 1:2a" -> "Matthew 1:2 ae"
        let result = lexiconApplier.applyLexicon('Matthew 1:2a', rules);
        expect(result).toMatch(/Matthew 1:2 ae$/);

        result = lexiconApplier.applyLexicon('v43a', rules);
        // "v43" -> "verse 43"
        // "43a" -> "43 ae"
        expect(result).toMatch(/verse 43 ae$/);

        // "vv. 5b-7a" -> "verse 5b-7 ae"
        result = lexiconApplier.applyLexicon('vv. 5b-7a', rules);
        expect(result).toContain('verse 5b-7 ae');
    });

    it('preserves other text', () => {
        const text = "This is a test 123.";
        const result = lexiconApplier.applyLexicon(text, rules);
        expect(result).toBe(text);
    });

    describe('regression: ordinary lowercase words before a number are not Bible books', () => {
        it.each([
            'The answer is 42.',
            'I am 30 years old.',
            'See pp. 475 for more.',
            'There were so 5 of them, and he 3 times refused the job 2 days running.',
        ])('%s', (text) => {
            expect(lexiconApplier.applyLexicon(text, rules)).toBe(text);
        });

        it('still expands real, capitalized references', () => {
            expect(lexiconApplier.applyLexicon('See Is 42 and Am. 3', rules)).toBe('See Isaiah 42 and Amos 3');
        });
    });

    it('does not affect times like 1 a.m.', () => {
        const text = "It was 1 a.m.";
        const result = lexiconApplier.applyLexicon(text, rules);
        expect(result).toBe(text);
    });
});

describe('regression: loadBibleLexicon does not cache a failed load', () => {
    afterEach(() => {
        vi.doUnmock('./bible-lexicon.json');
        vi.resetModules();
    });

    it('retries the dynamic import after the first attempt rejects', async () => {
        vi.resetModules();
        let attempts = 0;
        const data = { abbreviations: ['Gen'], rules: [] };
        vi.doMock('./bible-lexicon.json', () => ({
            // Reading `default` happens inside the loader's .then(); throwing there
            // rejects the load exactly like a failed chunk fetch would.
            get default() {
                attempts++;
                if (attempts === 1) throw new Error('chunk load failed');
                return data;
            },
        }));
        const { loadBibleLexicon: freshLoad } = await import('./bible-lexicon');

        await expect(freshLoad()).rejects.toThrow('chunk load failed');
        await expect(freshLoad()).resolves.toEqual({ abbreviations: ['Gen'], rules: [] });
    });
});
