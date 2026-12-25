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

describe('regression: book rules run on sentences that hold no number', () => {
    const load = async (): Promise<LexiconRule[]> =>
        (await loadBibleLexicon()).rules.map((r, i) => ({ ...r, id: `bible-${i}`, created: 0, order: i }));

    afterEach(() => vi.restoreAllMocks());

    it('skips every number-only rule when the sentence has no digit', async () => {
        const rules = await load();
        lexiconApplier.applyLexicon('warm the compile cache', rules);
        const replace = vi.spyOn(RegExp.prototype, Symbol.replace);
        lexiconApplier.applyLexicon('The answer is simple, and so am I.', rules);
        // Only the few rules without the trailing number lookahead (and initialisms) remain.
        expect(replace.mock.calls.length).toBeLessThan(10);
    });

    it('gives the output of running every rule', async () => {
        const rules = await load();
        const everyRule = (text: string) =>
            rules.reduce(
                (t, r) => t.replace(new RegExp(r.original.normalize('NFKD'), 'g'), r.replacement.normalize('NFKD')),
                text.normalize('NFKD'),
            );
        for (const text of ['See Gen 1:2a and 1 Cor. 3:4-5.', 'He is in Rome', '約3:16 但3個月', 'v43a', 'Rom. ch. viii']) {
            expect(lexiconApplier.applyLexicon(text, rules, { initialisms: false })).toBe(everyRule(text));
            expect(lexiconApplier.applyLexiconWithTrace(text, rules, { initialisms: false }).final).toBe(everyRule(text));
        }
    });

    it('still runs a number rule on a digit an earlier rule wrote', () => {
        const base = { created: 0, isRegex: true, matchType: 'regex' as const };
        const rules: LexiconRule[] = [
            { ...base, id: 'a', original: 'three', replacement: '3', order: 0 },
            { ...base, id: 'b', original: '\\b(Gen|Ge)\\.?(?=\\s?\\d+)', replacement: 'Genesis', order: 1 },
        ];
        expect(lexiconApplier.applyLexicon('Gen three', rules)).toBe('Genesis 3');
    });

    it('does not process a sentence again when it is played after its preload', async () => {
        const rules = await load();
        const text = 'Compare Rom. 8:28 with this.';
        const first = lexiconApplier.applyLexicon(text, rules);
        const replace = vi.spyOn(RegExp.prototype, Symbol.replace);
        expect(lexiconApplier.applyLexicon(text, rules)).toBe(first);
        expect(replace).not.toHaveBeenCalled();
    });
});
