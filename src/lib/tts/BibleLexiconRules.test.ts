import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { loadBibleLexicon } from './bible-lexicon';
import { lexiconApplier } from './LexiconApplier';
import { bibleLexiconProvider } from './systemLexicon';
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

/** What a Chinese book is read as with the shipped Bible rules. */
const speakChinese = async (text: string): Promise<string> =>
    lexiconApplier.applyLexicon(text, await bibleLexiconProvider.load('zh'));

describe('regression: Chinese Bible abbreviations are only expanded in citations', () => {
    it.each([
        '太3个了',
        '约3天后',
        '诗3首。',
        '“约30人”',
        '提前30分钟到',
        '出5人',
        '可3天不够',
        '但2个人',
        '大约3:15到达',
        '門3扇',
    ])('leaves %s alone', async (text) => {
        expect(await speakChinese(text)).toBe(text);
    });

    it.each([
        ['太 5章', '馬太福音 5章'],
        ['太5-7章', '馬太福音5-7章'],
        ['創1至3章', '創世記1至3章'],
        ['(诗23)', '(詩篇23)'],
        ['林前 13', '哥林多前書 13'],
        ['诗23篇', '詩篇23篇'],
        ['太五3', '馬太福音五章3节'],
        ['约三16', '約翰福音三章16节'],
        ['约三 4', '約翰三書 4'],
    ])('still expands %s', async (text, expected) => {
        expect(await speakChinese(text)).toBe(expected);
    });

    it.each([
        ['太5:3', '馬太福音5'],
        ['約3：16', '約翰福音3'],
        ['约一1:9', '約翰一書1'],
        ['约三1:4', '約翰三書1'],
        ['参太5:3', '参馬太福音5'],
        ['請見羅3:23', '請見羅馬書3'],
        ['太5:3和路6:20', '和路加福音6'],
    ])('expands %s', async (text, expected) => {
        expect(await speakChinese(text)).toContain(expected);
    });
});

describe('regression: Chinese chapter and verse are not read as a clock time', () => {
    it.each([
        ['约3:16', '約翰福音3章16节'],
        ['约翰福音 3：16。', '约翰福音3章16节。'],
        ['诗23:1', '詩篇23篇1节'],
        ['太5:3-12', '馬太福音5章3至12节'],
        ['太5:3~12', '馬太福音5章3至12节'],
        ['太5:3-6:2', '馬太福音5章3节至6章2节'],
        ['羅八28', '羅馬書八章28节'],
        ['林前十三4-7', '哥林多前書十三章4至7节'],
    ])('%s', async (text, expected) => {
        expect(await speakChinese(text)).toBe(expected);
    });

    it('keeps real times', async () => {
        expect(await speakChinese('他3:16到家')).toBe('他3:16到家');
    });
});

describe('regression: Latin verse and chapter marks in a Chinese book', () => {
    it.each([
        ['参v.5', '参第5節'],
        ['见 vv 12', '见 第12節'],
        ['(ch. 3)', '(第3章)'],
    ])('%s', async (text, expected) => {
        expect(await speakChinese(text)).toBe(expected);
    });
});

describe('regression: printed variants of the Chinese Bible abbreviations', () => {
    it.each([
        ['约壹1:9', '約翰一書1章9节'],
        ['約貳1:5', '約翰二書1章5节'],
        ['約參1:4', '約翰三書1章4节'],
        ['啓3:20', '啟示錄3章20节'],
    ])('%s', async (text, expected) => {
        expect(await speakChinese(text)).toBe(expected);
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
