/**
 * LexiconEngine suite. Assembly, filtering, ordering, Bible-injection and
 * applier regressions live here as named `describe('regression: …')`
 * blocks, run against the injected-deps LexiconAssembler (no store module
 * mocks). The fuzz/perf/trace companions are
 * LexiconEngine.{fuzz,perf,trace}.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import { LexiconAssembler, type LexiconStateView } from './LexiconEngine';
import { bibleLexiconProvider, type SystemLexiconProvider } from './systemLexicon';
import { lexiconApplier, processInitialisms, INITIALISMS_SYSTEM_RULE } from './LexiconApplier';
import * as bibleLexicon from './bible-lexicon';
import { loadBibleLexicon } from './bible-lexicon';
import { LexiconService } from './LexiconService';
import { useLexiconStore } from '@store/useLexiconStore';
import { bookContent } from '@data/repos/bookContent';
import type { LexiconRule } from '~types/user-data';

/** Assembler over a mutable in-memory state with manual change events. */
function makeAssembler(opts: {
    rules?: LexiconRule[];
    settings?: LexiconStateView['settings'];
    systemProviders?: SystemLexiconProvider[];
    globalBible?: boolean;
    citesScripture?: (bookId: string) => Promise<boolean | undefined>;
    scriptVariants?: (text: string) => Promise<string[]>;
} = {}) {
    const state: LexiconStateView = { rules: {}, settings: opts.settings ?? {} };
    (opts.rules ?? []).forEach(r => { state.rules[r.id] = r; });
    const listeners = new Set<() => void>();
    const assembler = new LexiconAssembler({
        getState: () => state,
        subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); },
        systemProviders: opts.systemProviders,
        citesScripture: opts.citesScripture,
        scriptVariants: opts.scriptVariants,
    });
    if (opts.globalBible !== undefined) assembler.setGlobalBibleEnabled(opts.globalBible);
    return {
        assembler,
        state,
        emitChange: () => listeners.forEach(l => l()),
        setRules: (rules: LexiconRule[]) => {
            state.rules = {};
            rules.forEach(r => { state.rules[r.id] = r; });
            listeners.forEach(l => l());
        },
    };
}

/** A one-rule fake system provider (stands in for the Bible set). */
const fakeBibleProvider = (rules: Array<Partial<LexiconRule> & { original: string; replacement: string }>): SystemLexiconProvider => ({
    id: 'bible',
    appliesTo: bibleLexiconProvider.appliesTo,
    load: async () => Object.freeze(rules.map((r, i) => ({
        id: `bible-${i}`,
        isRegex: false,
        matchType: 'ignore_case' as const,
        applyBeforeGlobal: false,
        created: 0,
        order: Number.MAX_SAFE_INTEGER - rules.length + i,
        ...r,
    }))),
});

const NO_SYSTEM: SystemLexiconProvider[] = [];

describe('regression: LexiconService.test (assembly + filtering)', () => {
    it('filters rules by language correctly', async () => {
        const h = makeAssembler({
            rules: [
                { id: '1', original: 'a', replacement: 'b', isRegex: false, order: 0, created: 0 }, // no language (global)
                { id: '2', original: 'c', replacement: 'd', isRegex: false, language: 'en', order: 1, created: 0 },
                { id: '3', original: 'e', replacement: 'f', isRegex: false, language: 'zh', order: 2, created: 0 },
            ],
            systemProviders: NO_SYSTEM,
        });

        // Unscoped request returns all rules (no language filter)
        expect((await h.assembler.getCompiled()).rules).toHaveLength(3);

        // Requesting 'en' returns global unscoped rules + 'en' rules
        const en = (await h.assembler.getCompiled(undefined, 'en')).rules;
        expect(en.map(r => r.id)).toEqual(['1', '2']);

        // Requesting 'zh' returns global unscoped rules + 'zh' rules
        const zh = (await h.assembler.getCompiled(undefined, 'zh')).rules;
        expect(zh.map(r => r.id)).toEqual(['1', '3']);
    });

    it('returns rules sorted by order', async () => {
        const h = makeAssembler({
            rules: [
                { id: '1', order: 2, original: 'c', replacement: 'd', created: 0 },
                { id: '2', order: 0, original: 'a', replacement: 'b', created: 0 },
                { id: '3', order: 1, original: 'b', replacement: 'c', created: 0 },
            ],
            systemProviders: NO_SYSTEM,
        });
        const result = (await h.assembler.getCompiled()).rules;
        expect(result.map(r => r.id)).toEqual(['2', '3', '1']);
    });

    it('filters by bookId (book rules + globals)', async () => {
        const h = makeAssembler({
            rules: [
                { id: '1', bookId: 'book1', original: 'x', replacement: 'y', created: 0 },
                { id: '2', original: 'global', replacement: 'z', created: 0 }, // implicit global
            ],
            systemProviders: NO_SYSTEM,
        });

        expect((await h.assembler.getCompiled('book1')).rules).toHaveLength(2);

        const book2 = (await h.assembler.getCompiled('book2')).rules;
        expect(book2.map(r => r.id)).toEqual(['2']);
    });
});

describe('regression: LexiconServiceSort', () => {
    const rule = (id: string, over: Partial<LexiconRule>): LexiconRule =>
        ({ id, original: id, replacement: 'x', created: 0, ...over } as LexiconRule);

    it('prioritizes Book rules before Global rules when applyBefore is true', async () => {
        const h = makeAssembler({
            rules: [rule('g1', { bookId: 'global' }), rule('b1', { bookId: 'b1', applyBeforeGlobal: true })],
            systemProviders: NO_SYSTEM,
        });
        expect((await h.assembler.getCompiled('b1')).rules.map(r => r.id)).toEqual(['b1', 'g1']);
    });

    it('prioritizes Global rules before Book rules when applyBefore is false/undefined', async () => {
        const h = makeAssembler({
            rules: [rule('g1', { bookId: 'global' }), rule('b1', { bookId: 'b1', applyBeforeGlobal: false })],
            systemProviders: NO_SYSTEM,
        });
        expect((await h.assembler.getCompiled('b1')).rules.map(r => r.id)).toEqual(['g1', 'b1']);
    });

    it('handles mixed priorities within the same book', async () => {
        const h = makeAssembler({
            rules: [
                rule('g1', { bookId: 'global' }),
                rule('b_after', { bookId: 'b1', applyBeforeGlobal: false }),
                rule('b_before', { bookId: 'b1', applyBeforeGlobal: true }),
            ],
            systemProviders: NO_SYSTEM,
        });
        expect((await h.assembler.getCompiled('b1')).rules.map(r => r.id)).toEqual(['b_before', 'g1', 'b_after']);
    });

    it('respects order within priority groups', async () => {
        const h = makeAssembler({
            rules: [
                rule('g_early', { bookId: 'global', order: 0 }),
                rule('g_late', { bookId: 'global', order: 10 }),
                rule('b_high_1', { bookId: 'b1', applyBeforeGlobal: true, order: 5 }),
                rule('b_high_2', { bookId: 'b1', applyBeforeGlobal: true, order: 2 }),
                rule('b_low_1', { bookId: 'b1', applyBeforeGlobal: false, order: 1 }),
                rule('b_low_2', { bookId: 'b1', applyBeforeGlobal: false, order: 0 }),
            ],
            systemProviders: NO_SYSTEM,
        });
        expect((await h.assembler.getCompiled('b1')).rules.map(r => r.id))
            .toEqual(['b_high_2', 'b_high_1', 'g_early', 'g_late', 'b_low_2', 'b_low_1']);
    });
});

describe('regression: LexiconServiceBible (system-rule injection)', () => {
    it('places Bible rules between Global and Book(after) rules', async () => {
        const h = makeAssembler({
            rules: [
                { id: 'g1', original: 'Global', replacement: 'G', created: 0, bookId: 'global', applyBeforeGlobal: false, order: 2 },
                { id: 'b_before', original: 'Before', replacement: 'B', created: 0, bookId: 'b1', applyBeforeGlobal: true, order: 1 },
                { id: 'b_after', original: 'After', replacement: 'A', created: 0, bookId: 'b1', applyBeforeGlobal: false, order: 3 },
            ],
            systemProviders: [fakeBibleProvider([{ original: 'Bible', replacement: 'Bib' }])],
            globalBible: true,
        });

        const ids = (await h.assembler.getCompiled('b1')).rules.map(r => r.id);
        // 1. High-priority book rules → 2. Globals → 3. Bible (system defaults) → 4. Standard book rules
        expect(ids).toEqual(['b_before', 'g1', 'bible-0', 'b_after']);
    });

    it('omits Bible rules when the per-book preference is off', async () => {
        const h = makeAssembler({
            rules: [{ id: 'g1', original: 'Global', replacement: 'G', created: 0, bookId: 'global' }],
            settings: { b1: { bibleLexiconEnabled: 'off' } },
            systemProviders: [fakeBibleProvider([{ original: 'Bible', replacement: 'Bib' }])],
            globalBible: true,
        });
        expect((await h.assembler.getCompiled('b1')).rules.map(r => r.id)).toEqual(['g1']);
    });

    it('injects Bible rules when the per-book preference overrides a disabled global flag', async () => {
        const h = makeAssembler({
            rules: [],
            settings: { b1: { bibleLexiconEnabled: 'on' } },
            systemProviders: [fakeBibleProvider([{ original: 'Bible', replacement: 'Bib' }])],
            globalBible: false,
        });
        expect((await h.assembler.getCompiled('b1')).rules.map(r => r.id)).toEqual(['bible-0']);
    });

    describe('automatic per-book state (scripture detection)', () => {
        const bible = [fakeBibleProvider([{ original: 'Bible', replacement: 'Bib' }])];
        const ids = async (h: ReturnType<typeof makeAssembler>, bookId?: string) =>
            (await h.assembler.getCompiled(bookId)).rules.map(r => r.id);

        it('omits Bible rules for an undecided book whose text does not cite scripture', async () => {
            const h = makeAssembler({ systemProviders: bible, globalBible: true, citesScripture: async () => false });
            expect(await ids(h, 'novel')).toEqual([]);
        });

        it('injects them for a book that does, and for one that could not be scanned', async () => {
            const cites: Record<string, boolean | undefined> = { commentary: true, unscanned: undefined };
            const h = makeAssembler({ systemProviders: bible, globalBible: true, citesScripture: async (id) => cites[id] });
            expect(await ids(h, 'commentary')).toEqual(['bible-0']);
            expect(await ids(h, 'unscanned')).toEqual(['bible-0']);
        });

        it('an explicit per-book choice beats the scan in both directions', async () => {
            const citesScripture = vi.fn(async (id: string) => id === 'commentary');
            const h = makeAssembler({
                settings: { novel: { bibleLexiconEnabled: 'on' }, commentary: { bibleLexiconEnabled: 'off' } },
                systemProviders: bible,
                globalBible: true,
                citesScripture,
            });
            expect(await ids(h, 'novel')).toEqual(['bible-0']);
            expect(await ids(h, 'commentary')).toEqual([]);
            // Settled without the scan: it is never asked for.
            expect(citesScripture).not.toHaveBeenCalled();
        });

        it('a disabled global flag settles an undecided book without scanning it', async () => {
            const citesScripture = vi.fn(async () => true);
            const h = makeAssembler({ systemProviders: bible, globalBible: false, citesScripture });
            expect(await ids(h, 'commentary')).toEqual([]);
            expect(citesScripture).not.toHaveBeenCalled();
        });

        it('the book-less (global) lexicon follows the global flag alone', async () => {
            const citesScripture = vi.fn(async () => false);
            const h = makeAssembler({ systemProviders: bible, globalBible: true, citesScripture });
            expect(await ids(h)).toEqual(['bible-0']);
            expect(citesScripture).not.toHaveBeenCalled();
        });

        it('switching an undecided non-scripture book to "on" brings the rules in', async () => {
            const h = makeAssembler({ systemProviders: bible, globalBible: true, citesScripture: async () => false });
            expect(await ids(h, 'novel')).toEqual([]);

            h.state.settings = { novel: { bibleLexiconEnabled: 'on' } };
            h.emitChange();
            expect(await ids(h, 'novel')).toEqual(['bible-0']);
        });
    });

    it('the real Bible provider filters by language prefix and compiles once per language', async () => {
        const en1 = await bibleLexiconProvider.load('en');
        const en2 = await bibleLexiconProvider.load('en');
        const zh = await bibleLexiconProvider.load('zh-TW');
        expect(en1).toBe(en2); // memoized, stable identity
        expect(en1.length).toBeGreaterThan(0);
        expect(Object.isFrozen(en1)).toBe(true);

        const { rules: raw } = await loadBibleLexicon();
        const zhTagged = raw.filter(r => r.language === 'zh').length;
        const untagged = raw.filter(r => !r.language).length;
        expect(zhTagged).toBeGreaterThan(0); // the data ships zh book-name rules
        // 'zh-TW' prefix-matches rules tagged 'zh'; 'en' excludes them.
        // (The provider appends its own zh verse-wording rules to the data's.)
        expect(zh.length).toBeGreaterThanOrEqual(untagged + zhTagged);
        expect(en1.length).toBe(raw.filter(r => !r.language || 'en'.startsWith(r.language.toLowerCase())).length);
    });
});

describe('CompiledLexicon memo + invalidation (5c-PR3: S15 dies)', () => {
    it('returns the SAME CompiledLexicon (stable rules identity) for repeated calls', async () => {
        const h = makeAssembler({
            rules: [{ id: '1', original: 'a', replacement: 'b', created: 0 }],
            systemProviders: NO_SYSTEM,
        });
        const a = await h.assembler.getCompiled('book1', 'en');
        const b = await h.assembler.getCompiled('book1', 'en');
        expect(b).toBe(a);              // memo hit
        expect(b.rules).toBe(a.rules);  // stable identity → LexiconApplier WeakMap stays hot
        expect(Object.isFrozen(a.rules)).toBe(true);
    });

    it('memoizes the book path too (the legacy early-return skipped the cache write)', async () => {
        const h = makeAssembler({ rules: [], systemProviders: NO_SYSTEM });
        const spy = vi.fn(h.assembler['deps' as never]['getState' as never]);
        const a = await h.assembler.getCompiled('book1', 'en');
        const b = await h.assembler.getCompiled('book1', 'en');
        expect(b).toBe(a);
        void spy;
    });

    it('a store change bumps the version and produces a fresh lexicon', async () => {
        const h = makeAssembler({
            rules: [{ id: '1', original: 'a', replacement: 'b', created: 0 }],
            systemProviders: NO_SYSTEM,
        });
        const before = await h.assembler.getCompiled('book1', 'en');

        h.setRules([
            { id: '1', original: 'a', replacement: 'b', created: 0 },
            { id: '2', original: 'c', replacement: 'd', created: 0 },
        ]);

        const after = await h.assembler.getCompiled('book1', 'en');
        expect(after).not.toBe(before);
        expect(after.version).toBeGreaterThan(before.version);
        expect(after.rules.map(r => r.id)).toEqual(['1', '2']);
    });

    it('a global Bible flag change invalidates; an identical write does not', async () => {
        const h = makeAssembler({
            rules: [],
            systemProviders: [fakeBibleProvider([{ original: 'Bible', replacement: 'Bib' }])],
            globalBible: true,
        });
        const withBible = await h.assembler.getCompiled('book1', 'en');
        expect(withBible.rules.map(r => r.id)).toEqual(['bible-0']);

        h.assembler.setGlobalBibleEnabled(true); // no change → same memo
        expect(await h.assembler.getCompiled('book1', 'en')).toBe(withBible);

        h.assembler.setGlobalBibleEnabled(false);
        const without = await h.assembler.getCompiled('book1', 'en');
        expect(without.rules).toHaveLength(0);
        expect(without.version).toBeGreaterThan(withBible.version);
    });

    it('notifies invalidation subscribers (the engine drops its handle mid-playback)', () => {
        const h = makeAssembler({ systemProviders: NO_SYSTEM });
        const listener = vi.fn();
        h.assembler.subscribe(listener);
        h.emitChange();
        expect(listener).toHaveBeenCalledTimes(1);
    });
});

describe('regression: a superseded assembly does not evict the current memo', () => {
    it('keeps the fresh lexicon identity when a slow, stale assembly finishes last', async () => {
        let releaseScan!: (cites: boolean) => void;
        const slowScan = new Promise<boolean>((resolve) => { releaseScan = resolve; });
        let scans = 0;
        const h = makeAssembler({
            rules: [{ id: '1', original: 'a', replacement: 'b', created: 0 }],
            systemProviders: NO_SYSTEM,
            // The first request waits on the whole-book scan; later ones have it stored.
            citesScripture: () => (scans++ === 0 ? slowScan : Promise.resolve(false)),
        });

        const stale = h.assembler.getCompiled('book1', 'en');
        await Promise.resolve();
        h.emitChange(); // a store write supersedes the in-flight assembly
        const fresh = await h.assembler.getCompiled('book1', 'en');

        releaseScan(false);
        expect((await stale).version).toBeLessThan(fresh.version);

        const again = await h.assembler.getCompiled('book1', 'en');
        expect(again).toBe(fresh);
        expect(again.rules).toBe(fresh.rules);
    });
});

describe('regression: LexiconServiceInitialisms', () => {
    describe('core phonetic replacement', () => {
        it('replaces "A." with "Eigh" when followed by another initial', () => {
            expect(processInitialisms('A. W. Tozer')).toBe('Eigh W Tozer');
        });
        it('handles C. S. Lewis', () => {
            expect(processInitialisms('C. S. Lewis')).toBe('C S Lewis');
        });
        it('handles J. R. R. Tolkien', () => {
            expect(processInitialisms('J. R. R. Tolkien')).toBe('J R R Tolkien');
        });
        it('handles middle initials like "John F. Kennedy"', () => {
            expect(processInitialisms('John F. Kennedy')).toBe('John F Kennedy');
        });

        describe('regression: a one-letter word ending a sentence keeps its stop', () => {
            it.each([
                ['So did I. He left.', 'So did I. He left.'],
                ['Plan A. The next step.', 'Plan A. The next step.'],
                ['I. M. Pei designed it.', 'I M Pei designed it.'],
                ['A. Lincoln spoke.', 'Eigh Lincoln spoke.'],
            ])('%s', (input, expected) => {
                expect(processInitialisms(input)).toBe(expected);
            });
        });
    });

    describe('edge cases - no false positives', () => {
        it('does NOT alter "A" used as an article in normal text', () => {
            const text = 'A man walked into a room.';
            expect(processInitialisms(text)).toBe(text);
        });
        it('does NOT alter a sentence-final single letter followed by a sentence starter', () => {
            // Formerly pinned as "…is Eigh We continue here." — the known false positive.
            const text = 'The answer is A. We continue here.';
            expect(processInitialisms(text)).toBe(text);
        });
        it('does NOT alter lowercase initials', () => {
            expect(processInitialisms('a. w. tozer')).toBe('a. w. tozer');
        });
        it('does NOT alter a standalone capital letter without a period', () => {
            const text = 'Grade A work from the team.';
            expect(processInitialisms(text)).toBe(text);
        });
    });

    describe('multiple initialisms and boundaries', () => {
        it('handles two separate initialized names', () => {
            expect(processInitialisms('A. W. Tozer and C. S. Lewis')).toBe('Eigh W Tozer and C S Lewis');
        });
        it('handles A. B. C. D. chains', () => {
            expect(processInitialisms('A. B. C. D. Smith')).toBe('Eigh B C D Smith');
        });
        it('handles multiple spaces between initials', () => {
            expect(processInitialisms('A.  W. Tozer')).toBe('Eigh W Tozer');
        });
        it('returns empty string for empty input', () => {
            expect(processInitialisms('')).toBe('');
        });
    });

    describe('applier integration (the VISIBLE system rule, content D12)', () => {
        it('applyLexicon processes initialisms before lexicon rules (default ON)', () => {
            const rules: LexiconRule[] = [{ id: '1', original: 'Tozer', replacement: 'TOE-zer', created: 0 }];
            expect(lexiconApplier.applyLexicon('A. W. Tozer', rules)).toBe('Eigh W TOE-zer');
        });

        it('the initialisms pass is toggleable per call', () => {
            expect(lexiconApplier.applyLexicon('A. W. Tozer', [], { initialisms: false })).toBe('A. W. Tozer');
        });

        it('applyLexiconWithTrace shows the system rule as a visible trace entry', () => {
            const rules: LexiconRule[] = [{ id: '1', original: 'Tozer', replacement: 'TOE-zer', created: 0 }];
            const result = lexiconApplier.applyLexiconWithTrace('A. W. Tozer', rules);
            expect(result.final).toBe('Eigh W TOE-zer');
            expect(result.trace).toHaveLength(2);
            expect(result.trace[0].rule.id).toBe(INITIALISMS_SYSTEM_RULE.id);
            expect(result.trace[0].before).toBe('A. W. Tozer');
            expect(result.trace[0].after).toBe('Eigh W Tozer');
            expect(result.trace[1].rule.id).toBe('1');
        });

        it('emits no system trace entry when initialisms leave the text unchanged', () => {
            const result = lexiconApplier.applyLexiconWithTrace('plain text', []);
            expect(result.trace).toHaveLength(0);
        });
    });
});

describe('golden: audio-cache-key stability (default output byte-identical)', () => {
    // Audio cache keys are SHA-256 of the PROCESSED text — these literals pin
    // the default applyLexicon output so applier changes never invalidate a
    // user's synthesized-audio cache.
    const RULES: LexiconRule[] = [
        { id: '1', original: 'Hello', replacement: 'Hi', created: 0 },
        { id: '2', original: 'chapter (\\d+)', replacement: 'Section $1', isRegex: true, matchType: 'regex', created: 0 },
    ];

    const GOLDEN: Array<[string, string]> = [
        ['Hello world. Hello.', 'Hi world. Hi.'],
        ['Read Chapter 5 now.', 'Read Section 5 now.'],
        ['A. W. Tozer wrote Hello.', 'Eigh W Tozer wrote Hi.'],
        // NFKD: é decomposes (e + U+0301), ligature ﬁ expands
        ['café ﬁrst Hello', 'cafe\u0301 first Hi'],
        ['No rule matches here.', 'No rule matches here.'],
    ];

    it.each(GOLDEN)('applyLexicon(%j) === %j', (input, expected) => {
        expect(lexiconApplier.applyLexicon(input, RULES)).toBe(expected);
    });
});

describe('regression: LexiconService.test (applyLexicon semantics)', () => {
    it('replaces exact matches with word boundaries by default', () => {
        const rules: LexiconRule[] = [{ id: '1', original: 'Hello', replacement: 'Hi', created: 0 }];
        expect(lexiconApplier.applyLexicon('Hello world. Hello.', rules)).toBe('Hi world. Hi.');
    });

    it('does not replace substrings by default', () => {
        const rules: LexiconRule[] = [{ id: '1', original: 'cat', replacement: 'dog', created: 0 }];
        expect(lexiconApplier.applyLexicon('The caterpillar is a cat.', rules)).toBe('The caterpillar is a dog.');
    });

    it('handles regex rules when isRegex is true', () => {
        const rules: LexiconRule[] = [{ id: '1', original: 's\\/he', replacement: 'they', isRegex: true, created: 0 }];
        expect(lexiconApplier.applyLexicon('When s/he arrives.', rules)).toBe('When they arrives.');
    });

    it('handles invalid regex gracefully', () => {
        const rules: LexiconRule[] = [{ id: '1', original: '[invalid', replacement: 'valid', isRegex: true, created: 0 }];
        const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });
        expect(lexiconApplier.applyLexicon('Some [invalid text.', rules)).toBe('Some [invalid text.');
        expect(consoleSpy).toHaveBeenCalled();
        consoleSpy.mockRestore();
    });

    it('still escapes default rules even if they look like regex', () => {
        const rules: LexiconRule[] = [{ id: '1', original: 'C++', replacement: 'C Plus Plus', created: 0 }];
        expect(lexiconApplier.applyLexicon('I love C++.', rules)).toBe('I love C Plus Plus.');
    });
});

describe('regression: Chinese rule scopes match every Chinese language tag', () => {
    const zhRule = (language: string): LexiconRule =>
        ({ id: 'r', original: '重庆', replacement: '崇庆', language, created: 0 });

    it.each([
        ['zh', 'zh-CN'], ['zh', 'zh-TW'], ['zh', 'zh_HK'], ['zh', 'zho'], ['zh', 'chi'],
        ['zh-CN', 'zh'], ['zh-TW', 'zh'],
    ])('a %s rule applies to a %s book', async (ruleLanguage, bookLanguage) => {
        const h = makeAssembler({ rules: [zhRule(ruleLanguage)], systemProviders: NO_SYSTEM });
        expect((await h.assembler.getCompiled('b', bookLanguage)).rules.map(r => r.id)).toEqual(['r']);
    });

    it('does not leak into other languages', async () => {
        const h = makeAssembler({ rules: [zhRule('zh-CN')], systemProviders: NO_SYSTEM });
        expect((await h.assembler.getCompiled('b', 'en')).rules).toHaveLength(0);
        expect((await h.assembler.getCompiled('b', 'ja')).rules).toHaveLength(0);
    });

    it('ships the Chinese Bible rules to a book tagged chi', async () => {
        expect(await bibleLexiconProvider.load('chi')).toBe(await bibleLexiconProvider.load('zh'));
    });
});

describe('regression: a rule typed in one Chinese script applies to the other', () => {
    const scriptVariants = async (text: string) => [text.replace('庆', '慶'), text.replace('慶', '庆')];
    const speak = async (rule: Partial<LexiconRule>, text: string) => {
        const h = makeAssembler({
            rules: [{ id: 'r', original: '重庆', replacement: '崇庆', created: 0, ...rule }],
            systemProviders: NO_SYSTEM,
            scriptVariants,
        });
        return lexiconApplier.applyLexicon(text, (await h.assembler.getCompiled('b', 'zh')).rules);
    };

    it('matches Traditional text from a Simplified rule and the reverse', async () => {
        expect(await speak({}, '他在重慶')).toBe('他在崇庆');
        expect(await speak({ original: '重慶' }, '他在重庆')).toBe('他在崇庆');
        expect(await speak({}, '他在重庆')).toBe('他在崇庆');
    });

    it('does not convert a single character, which stands for several words', async () => {
        // 乾 and 干 share a Simplified form: a rule for 乾 must not reword 干部.
        const h = makeAssembler({
            rules: [{ id: 'r', original: '乾', replacement: '钱', created: 0 }],
            systemProviders: NO_SYSTEM,
            scriptVariants: async (t) => [t, t.replace('乾', '干')],
        });
        expect(lexiconApplier.applyLexicon('干部', (await h.assembler.getCompiled('b', 'zh')).rules)).toBe('干部');
    });

    it('leaves regex and Latin rules as written', async () => {
        expect(await speak({ matchType: 'regex' }, '他在重慶')).toBe('他在重慶');
        const h = makeAssembler({
            rules: [{ id: 'r', original: 'Tozer', replacement: 'x', created: 0 }],
            systemProviders: NO_SYSTEM,
            scriptVariants: async (t) => [`${t}!`],
        });
        expect((await h.assembler.getCompiled('b', 'en')).rules).toHaveLength(1);
    });
});

describe('regression: a failed script-converter load is retried, not memoized', () => {
    it('speaks with the rule as written, then picks the variants up on the next request', async () => {
        let online = false;
        const h = makeAssembler({
            rules: [{ id: 'r', original: '重庆', replacement: '崇庆', created: 0 }],
            systemProviders: NO_SYSTEM,
            scriptVariants: async (text) => {
                if (!online) throw new Error('chunk load failed');
                return [text.replace('庆', '慶')];
            },
        });

        // Offline: the user's own rule still applies (no rejection), minus the variant.
        const offline = await h.assembler.getCompiled('b', 'zh');
        expect(lexiconApplier.applyLexicon('他在重庆', offline.rules)).toBe('他在崇庆');
        expect(lexiconApplier.applyLexicon('他在重慶', offline.rules)).toBe('他在重慶');

        // Back online, with no lexicon-store change in between.
        online = true;
        const retried = await h.assembler.getCompiled('b', 'zh');
        expect(lexiconApplier.applyLexicon('他在重慶', retried.rules)).toBe('他在崇庆');
        expect(await h.assembler.getCompiled('b', 'zh')).toBe(retried);
    });
});

describe('regression: a longer Chinese term is not shadowed by a rule for part of it', () => {
    const rule = (original: string, replacement: string, over: Partial<LexiconRule> = {}): LexiconRule =>
        ({ id: original, original, replacement, created: 0, ...over });

    it('applies 长大 although the rule for 长 comes first', () => {
        const rules = [rule('长', '常'), rule('长大', '掌大')];
        expect(lexiconApplier.applyLexicon('他长大了，路很长。', rules, { initialisms: false })).toContain('他掌大了');
        expect(lexiconApplier.applyLexicon('路很长。', rules)).toBe('路很常。');
    });

    it('keeps the user order for unrelated, regex and Latin rules', () => {
        const chained = [rule('甲', '乙丙'), rule('乙丙', '丁')];
        expect(lexiconApplier.applyLexicon('甲', chained)).toBe('丁');
        const latin = [rule('New', 'Old'), rule('New York', 'NY')];
        expect(lexiconApplier.applyLexicon('New York', latin)).toBe('Old York');
    });
});

describe('regression: "$" in a plain-text replacement is spoken literally', () => {
    it.each(['US$$', 'A$AP', '$& and $1', "$'"])('keeps %j as typed', (replacement) => {
        const rules: LexiconRule[] = [{ id: '1', original: 'money', replacement, created: 0 }];
        expect(lexiconApplier.applyLexicon('the money here', rules)).toBe(`the ${replacement} here`);
    });

    it('still expands capture groups for regex rules', () => {
        const rules: LexiconRule[] = [{ id: '1', original: '(\\d+)km', replacement: '$1 kilometres', isRegex: true, created: 0 }];
        expect(lexiconApplier.applyLexicon('run 5km', rules)).toBe('run 5 kilometres');
    });
});

describe('regression: a failed Bible lexicon load is retried', () => {
    it('loads the rules on the next request after a failure', async () => {
        const spy = vi.spyOn(bibleLexicon, 'loadBibleLexicon').mockRejectedValueOnce(new Error('chunk load failed'));
        try {
            // A language key no other test has populated.
            await expect(bibleLexiconProvider.load('en-x-retry')).rejects.toThrow('chunk load failed');
            const rules = await bibleLexiconProvider.load('en-x-retry');
            expect(rules.length).toBeGreaterThan(0);
        } finally {
            spy.mockRestore();
        }
    });
});

describe('regression: the user rules apply when the Bible rules cannot load', () => {
    it('assembles without them, and with them once they load', async () => {
        const provider = fakeBibleProvider([{ original: 'Gen.', replacement: 'Genesis' }]);
        vi.spyOn(provider, 'load').mockRejectedValueOnce(new Error('chunk load failed'));
        const h = makeAssembler({
            rules: [{ id: '1', original: 'a', replacement: 'b', order: 0, created: 0 }],
            systemProviders: [provider],
            globalBible: true,
        });
        expect((await h.assembler.getCompiled('book1', 'en')).rules.map(r => r.id)).toEqual(['1']);
        expect((await h.assembler.getCompiled('book1', 'en')).rules.map(r => r.id)).toEqual(['1', 'bible-0']);
    });
});

describe('regression: word boundaries for non-ASCII letters', () => {
    const apply = (original: string, text: string) =>
        lexiconApplier.applyLexicon(text, [{ id: '1', original, replacement: 'X', created: 0 }]);

    it('does not rewrite the inside of a Cyrillic or Greek word', () => {
        expect(apply('он', 'он и она, балкон')).toBe('X и она, балкон');
        expect(apply('και', 'και καιρός')).toBe('X καιρός'.normalize('NFKD'));
    });

    it('does not match a prefix of an accented word', () => {
        expect(apply('Jose', 'Jose and José')).toBe('X and José'.normalize('NFKD'));
        expect(apply('José', 'José met Joséphine')).toBe('X met Joséphine'.normalize('NFKD'));
        expect(apply('tre', 'être tre')).toBe('être X'.normalize('NFKD'));
    });

    it('still matches inside unspaced scripts and next to them', () => {
        expect(apply('iPhone', '用iPhone手机')).toBe('用X手机'.normalize('NFKD'));
        expect(apply('行', '银行里')).toBe('银X里');
        expect(apply('cat', 'がcat')).toBe('がX'.normalize('NFKD'));
    });
});

describe('regression: straight and curly apostrophes match each other', () => {
    const apply = (original: string, text: string) =>
        lexiconApplier.applyLexicon(text, [{ id: '1', original, replacement: 'X', created: 0 }]);

    it('matches typographic book text with a typed straight apostrophe', () => {
        expect(apply("O'Brien", 'Ask O’Brien.')).toBe('Ask X.');
    });

    it('matches straight book text with a smart-punctuation apostrophe', () => {
        expect(apply('ma’am', "Yes, ma'am.")).toBe('Yes, X.');
    });
});

describe('regression: replacing a lexicon on import wrote the store once per deleted rule', () => {
    it('deletes the listed rules, and only those, in one store write', async () => {
        const rule = (id: string): LexiconRule => ({ id, original: id, replacement: 'x', created: 0, order: 0 });
        const ids = Array.from({ length: 50 }, (_, i) => `rule-${i}`);
        useLexiconStore.setState({ rules: Object.fromEntries([...ids, 'kept'].map((id) => [id, rule(id)])) });
        const service = LexiconService.getInstance();
        const versionBefore = service.assembler.getVersion();

        await service.deleteRules(ids);

        expect(Object.keys(useLexiconStore.getState().rules)).toEqual(['kept']);
        expect(service.assembler.getVersion()).toBe(versionBefore + 1);

        // Nothing left to delete: the store is not written.
        await service.deleteRules(ids);
        await service.deleteRules([]);
        expect(service.assembler.getVersion()).toBe(versionBefore + 1);
        useLexiconStore.setState({ rules: {} });
    });
});

describe('regression: a switched-off Bible lexicon still scanned the whole book for citations', () => {
    it('reads no book content while the global flag already settles an automatic book', async () => {
        const service = LexiconService.getInstance();
        const getManifest = vi.spyOn(bookContent, 'getManifest').mockResolvedValue(undefined);
        const listTtsPrep = vi.spyOn(bookContent, 'listTtsPrepForBook').mockResolvedValue([]);
        try {
            service.setGlobalBibleLexiconEnabled(false);
            expect(await service.getEffectiveBiblePreference('book-off')).toBe('default');
            expect(getManifest).not.toHaveBeenCalled();
            expect(listTtsPrep).not.toHaveBeenCalled();

            service.setGlobalBibleLexiconEnabled(true);
            await service.getEffectiveBiblePreference('book-off');
            expect(listTtsPrep).toHaveBeenCalledTimes(1);
        } finally {
            service.setGlobalBibleLexiconEnabled(true);
            getManifest.mockRestore();
            listTtsPrep.mockRestore();
        }
    });
});
