/**
 * SectionQueueBuilder suite. Carries the surviving assertions of the deleted
 * AudioContentPipeline loadSection/Bible suites as named regression blocks
 * (absorption ledger row 17) — written against the PURE builder: no ports,
 * no mocks.
 */
import { describe, it, expect, vi } from 'vitest';
import { buildSectionQueue, generatePreroll } from './SectionQueueBuilder';
import { beforeAll } from 'vitest';
import { emptySectionMessage } from './emptySectionMessages';
import { AbbreviationMerger } from './abbreviationMerge';
import { resolveBiblePreference } from './biblePreference';
import { loadBibleLexicon } from './bible-lexicon';
import { TextSegmenter } from './TextSegmenter';
import { resolveSectionTitle } from './sectionTitle';
import type { BookMetadata } from '~types/book';

const SETTINGS = {
    abbreviations: [] as string[],
    alwaysMerge: [] as string[],
    sentenceStarters: [] as string[],
    minSentenceLength: 0,
    language: 'en',
};

const OPTIONS = {
    sectionIndex: 0,
    prerollEnabled: false,
    speed: 1.0,
    characterCount: 500,
};

describe('regression: AudioContentPipeline.test (loadSection queue building)', () => {
    it('builds a queue from prepared sentences with the generic title fallback', () => {
        const { queue, title } = buildSectionQueue(
            [{ text: 'Hello world', cfi: 'cfi1' }],
            SETTINGS,
            OPTIONS,
        );

        expect(title).toBe('Section 1');
        expect(queue).toHaveLength(1);
        expect(queue[0].text).toBe('Hello world');
        expect(queue[0].title).toBe('Section 1');
        expect(queue[0].isSkipped).toBe(false);
    });

    it('handles empty chapters gracefully with one informational preroll item', () => {
        const { queue } = buildSectionQueue([], SETTINGS, OPTIONS);

        expect(queue).toHaveLength(1);
        expect(queue[0].isPreroll).toBe(true);
        expect(queue[0].cfi).toBeNull();
    });

    it('generates a preroll when enabled', () => {
        const { queue } = buildSectionQueue(
            [{ text: 'Hello', cfi: 'cfi1' }],
            SETTINGS,
            { ...OPTIONS, prerollEnabled: true },
        );

        expect(queue).toHaveLength(2);
        expect(queue[0].isPreroll).toBe(true);
        expect(queue[0].text).toContain('Estimated reading time');
        expect(queue[1].text).toBe('Hello');
    });

    it('drops refined sentences without a CFI from the queue', () => {
        const { queue } = buildSectionQueue(
            [{ text: 'Anchored sentence.', cfi: 'cfi1' }, { text: 'Unanchored sentence.', cfi: '' }],
            SETTINGS,
            OPTIONS,
        );
        expect(queue.map(q => q.text)).toEqual(['Anchored sentence.']);
    });

    it('uses the resolved section title when provided', () => {
        const { queue, title } = buildSectionQueue(
            [{ text: 'Hello', cfi: 'cfi1' }],
            SETTINGS,
            { ...OPTIONS, sectionTitle: 'Chapter One' },
        );
        expect(title).toBe('Chapter One');
        expect(queue[0].title).toBe('Chapter One');
    });

    it('generatePreroll estimates reading time from word count and speed', () => {
        expect(generatePreroll('Ch', 180, 1.0)).toContain('1 minute');
        expect(generatePreroll('Ch', 360, 1.0)).toContain('2 minutes');
        expect(generatePreroll('Ch', 360, 2.0)).toContain('1 minute');
    });
});

describe('regression: Skip URLs & Citations applies to books already imported', () => {
    const stored = [
        { text: 'See https://www.example.com/a/b?c=d for details [12].', cfi: 'cfi1' },
        { text: 'A plain sentence.', cfi: 'cfi2' },
    ];

    it('cleans stored sentences at play time when the setting is on', () => {
        const { queue } = buildSectionQueue(stored, { ...SETTINGS, sanitize: true }, OPTIONS);
        const text = queue.map((q) => q.text).join(' ');
        expect(text).not.toContain('https://');
        expect(text).not.toContain('[12]');
        expect(text).toContain('A plain sentence.');
    });

    it('leaves them as stored when it is off, and is idempotent when on', () => {
        const off = buildSectionQueue(stored, SETTINGS, OPTIONS).queue.map((q) => q.text).join(' ');
        expect(off).toContain('https://www.example.com/a/b?c=d');

        const once = buildSectionQueue(stored, { ...SETTINGS, sanitize: true }, OPTIONS).queue;
        const twice = buildSectionQueue(
            once.map((q) => ({ text: q.text, cfi: q.cfi as string })),
            { ...SETTINGS, sanitize: true },
            OPTIONS,
        ).queue;
        expect(twice.map((q) => q.text)).toEqual(once.map((q) => q.text));
    });
});

describe('regression: chapter announcement speaks the book language', () => {
    it('is Chinese, with a character-based estimate, in a Chinese book', () => {
        const { queue } = buildSectionQueue(
            [{ text: '你好。', cfi: 'cfi1' }],
            { ...SETTINGS, language: 'zh-TW' },
            { ...OPTIONS, prerollEnabled: true, sectionTitle: '第一回', characterCount: 3000, speed: 1 },
        );

        expect(queue[0].isPreroll).toBe(true);
        expect(queue[0].text).toBe('第一回。預計朗讀時間：10 分鐘。');
    });

    it('is in Simplified characters in a Simplified book, whose stored language has no region', () => {
        const { queue } = buildSectionQueue(
            [{ text: '他们走进了山谷。', cfi: 'cfi1' }],
            { ...SETTINGS, language: 'zh' },
            { ...OPTIONS, prerollEnabled: true, sectionTitle: '第一章', characterCount: 3000, speed: 1 },
        );
        expect(queue[0].text).toBe('第一章。预计朗读时间：10 分钟。');
    });

    it('is unchanged for an English book (audio cache keys are content-addressed)', () => {
        const { queue } = buildSectionQueue(
            [{ text: 'Hello', cfi: 'cfi1' }],
            { ...SETTINGS, language: 'en' },
            { ...OPTIONS, prerollEnabled: true, sectionTitle: 'One', characterCount: 900, speed: 1 },
        );
        expect(queue[0].text).toBe('One. Estimated reading time: 1 minute.');
    });
});

describe('regression: stand-in section names are Chinese in a Chinese book', () => {
    const titleOf = (sectionTitle: string | undefined, text: string, language = 'zh') =>
        buildSectionQueue([{ text, cfi: 'cfi1' }], { ...SETTINGS, language }, { ...OPTIONS, sectionIndex: 3, sectionTitle }).title;

    it('names an untitled file in the script of the book', () => {
        expect(titleOf(undefined, '他们走进了山谷。')).toBe('第4节');
        expect(titleOf(undefined, '他們走進了山谷。')).toBe('第4節');
        expect(titleOf('Chapter 12', '他们走进了山谷。')).toBe('第12章');
    });

    it('names an untitled first page the cover', () => {
        expect(titleOf('Cover', '他们走进了山谷。')).toBe('封面');
        expect(titleOf('Cover', 'They walked on.', 'en')).toBe('Cover');
    });

    it('announces it without English', () => {
        const { queue } = buildSectionQueue(
            [{ text: '他们走进了山谷。', cfi: 'cfi1' }],
            { ...SETTINGS, language: 'zh' },
            { ...OPTIONS, prerollEnabled: true, sectionTitle: 'Chapter 2', characterCount: 300 },
        );
        expect(queue[0].text).toBe('第2章。预计朗读时间：1 分钟。');
    });

    it('leaves the publisher titles and other languages alone', () => {
        expect(titleOf('Chapter One', '他们走进了山谷。')).toBe('Chapter One');
        expect(titleOf('Section 3: 风', '他们走进了山谷。')).toBe('Section 3: 风');
        expect(titleOf(undefined, 'They walked on.', 'en')).toBe('Section 4');
    });
});

describe('regression: the Chinese estimate counts Latin text at the Latin rate', () => {
    it('for a chapter of a language textbook that is mostly English', () => {
        const { queue } = buildSectionQueue(
            [{ text: '你'.repeat(300), cfi: 'cfi1' }, { text: 'a'.repeat(2700), cfi: 'cfi2' }],
            { ...SETTINGS, language: 'zh' },
            { ...OPTIONS, prerollEnabled: true, sectionTitle: '第一課', characterCount: 3000 },
        );
        expect(queue[0].text).toBe('第一課。預計朗讀時間：4 分鐘。');
    });
});

describe('regression: a Chinese title that ends in a stop is announced with one stop', () => {
    it.each([
        ['他是誰？', '他是誰？預計朗讀時間：1 分鐘。'],
        ['「你是誰？」', '「你是誰？」預計朗讀時間：1 分鐘。'],
        ['第一回', '第一回。預計朗讀時間：1 分鐘。'],
    ])('%s', (sectionTitle, expected) => {
        const { queue } = buildSectionQueue(
            [{ text: '你好。', cfi: 'cfi1' }],
            { ...SETTINGS, language: 'zh' },
            { ...OPTIONS, prerollEnabled: true, sectionTitle, characterCount: 300 },
        );
        expect(queue[0].text).toBe(expected);
    });
});

describe('empty-section filler is deterministic and language-keyed (5c-PR2; i18n ADR)', () => {
    it('same inputs → same message (no randomization, no cache fragmentation)', () => {
        const a = buildSectionQueue([], SETTINGS, OPTIONS).queue[0].text;
        const b = buildSectionQueue([], SETTINGS, OPTIONS).queue[0].text;
        expect(a).toBe(b);
        expect(a).toBe(emptySectionMessage('en'));
    });

    it('keys the filler by the book language (zh book never speaks English filler)', () => {
        const zh = buildSectionQueue([], { ...SETTINGS, language: 'zh-TW' }, OPTIONS).queue[0].text;
        expect(zh).toBe(emptySectionMessage('zh'));
        expect(zh).not.toBe(emptySectionMessage('en'));
    });

    it('falls back to English for unknown languages', () => {
        expect(emptySectionMessage('tlh')).toBe(emptySectionMessage('en'));
        expect(emptySectionMessage(undefined)).toBe(emptySectionMessage('en'));
    });
});

describe('regression: AudioContentPipeline_Bible', () => {
    // Which abbreviation set reaches TextSegmenter.refineSegments is the
    // composition of resolveBiblePreference (per-book pref vs global flag) and
    // the async AbbreviationMerger (lazy Bible JSON); the builder hands
    // settings.abbreviations through verbatim (pinned via a refineSegments spy).
    let BIBLE_ABBREVIATIONS: string[] = [];
    beforeAll(async () => {
        BIBLE_ABBREVIATIONS = (await loadBibleLexicon()).abbreviations;
    });

    it('injects bible abbreviations when enabled globally (book pref = default)', async () => {
        const merger = new AbbreviationMerger();
        const merged = await merger.merge(['Dr.'], resolveBiblePreference('default', true));
        expect(merged).toEqual(expect.arrayContaining([...BIBLE_ABBREVIATIONS, 'Dr.']));
    });

    it('does NOT inject bible abbreviations when disabled globally', async () => {
        const merger = new AbbreviationMerger();
        const merged = await merger.merge(['Dr.'], resolveBiblePreference('default', false));
        expect(merged).toEqual(['Dr.']);
    });

    it('injects bible abbreviations when disabled globally but enabled for the book', async () => {
        const merger = new AbbreviationMerger();
        const merged = await merger.merge(['Dr.'], resolveBiblePreference('on', false));
        expect(merged).toEqual(expect.arrayContaining([...BIBLE_ABBREVIATIONS, 'Dr.']));
    });

    it('omits bible abbreviations when the book pref is off even with the global flag on', async () => {
        const merger = new AbbreviationMerger();
        expect(await merger.merge(['Dr.'], resolveBiblePreference('off', true))).toEqual(['Dr.']);
    });

    it('memoizes the merged array reference for identical inputs (segmenter cache stability)', async () => {
        const merger = new AbbreviationMerger();
        const custom = ['Dr.'];
        expect(await merger.merge(custom, true)).toBe(await merger.merge(custom, true));
    });

    it('the merged set reaches TextSegmenter.refineSegments through the builder', async () => {
        const spy = vi.spyOn(TextSegmenter, 'refineSegments');
        try {
            const merger = new AbbreviationMerger();
            const abbreviations = await merger.merge(['Dr.'], true);
            buildSectionQueue([{ text: 'Test.', cfi: 'cfi' }], { ...SETTINGS, abbreviations }, OPTIONS);

            expect(spy).toHaveBeenCalledWith(
                expect.anything(),
                expect.arrayContaining([...BIBLE_ABBREVIATIONS, 'Dr.']),
                expect.anything(), // alwaysMerge
                expect.anything(), // sentenceStarters
                expect.anything(), // minSentenceLength
                'en',              // locale
            );
        } finally {
            spy.mockRestore();
        }
    });
});

describe('resolveSectionTitle (host-side priority chain)', () => {
    const ports = (overrides: {
        analysisTitle?: string;
        toc?: Array<{ id: string; href: string; label: string; subitems?: never[] }>;
    } = {}) => ({
        contentAnalysis: {
            getContentAnalysis: vi.fn(async () =>
                overrides.analysisTitle
                    ? ({ structure: { title: overrides.analysisTitle } } as never)
                    : undefined),
        },
        content: {
            getBookStructure: vi.fn(async () =>
                overrides.toc ? ({ toc: overrides.toc } as never) : undefined),
        },
    });

    it('prefers the AI-extracted title when the synthetic TOC is in use', async () => {
        const title = await resolveSectionTitle(ports({ analysisTitle: 'AI Title' }), {
            bookId: 'b',
            sectionId: 's1',
            metadata: { useSyntheticToc: true } as BookMetadata,
            spineTitle: 'Spine',
        });
        expect(title).toBe('AI Title');
    });

    it('falls back to the stored TOC label', async () => {
        const title = await resolveSectionTitle(
            ports({ toc: [{ id: 's1', href: 's1', label: 'TOC Label' }] }),
            { bookId: 'b', sectionId: 's1', metadata: undefined, spineTitle: 'Spine' },
        );
        expect(title).toBe('TOC Label');
    });

    it('falls back to the spine title, then undefined (builder supplies Section N)', async () => {
        expect(await resolveSectionTitle(ports(), {
            bookId: 'b', sectionId: 's1', metadata: undefined, spineTitle: 'Spine',
        })).toBe('Spine');
        expect(await resolveSectionTitle(ports(), {
            bookId: 'b', sectionId: 's1', metadata: undefined,
        })).toBeUndefined();
    });

    it('names a file the TOC does not list after the chapter it continues', async () => {
        const spineItems = ['c2', 'c1b', 'cover', 'c1'].map((id) => ({ id, characterCount: 1, index: ['cover', 'c1', 'c1b', 'c2'].indexOf(id) }));
        const toc = [{ id: '1', href: 'c1', label: 'Salt' }, { id: '2', href: 'c2', label: 'Sand' }];
        const p = ports();
        p.content.getBookStructure.mockResolvedValue({ toc, spineItems } as never);
        const titleOf = (sectionId: string, spineTitle?: string) =>
            resolveSectionTitle(p, { bookId: 'b', sectionId, metadata: undefined, spineTitle });

        expect(await titleOf('c1b')).toBe('Salt');
        expect(await titleOf('c1b', 'Spine')).toBe('Spine');
        expect(await titleOf('cover')).toBeUndefined();
        expect(await titleOf('not-in-the-spine')).toBeUndefined();
    });

    it('does not consult content analysis when the synthetic TOC is not preferred', async () => {
        const p = ports({ analysisTitle: 'AI Title' });
        await resolveSectionTitle(p, { bookId: 'b', sectionId: 's1', metadata: undefined });
        expect(p.contentAnalysis.getContentAnalysis).not.toHaveBeenCalled();
    });
});

describe('regression: sentences with nothing to say are not queued', () => {
    const node = (text: string, i: number) => ({
        text,
        cfi: `epubcfi(/6/2!/4/${(i + 1) * 2}/1,:0,:${text.length})`,
        sourceIndices: [i],
    });

    it('drops scene breaks and stray punctuation, and keeps the other source indices', () => {
        const sentences = ['He slept.', '* * *', '—', '”', 'Morning came.', '1984', '我来了。', '😀', '√'].map(node);
        const { queue } = buildSectionQueue(sentences, SETTINGS, OPTIONS);
        expect(queue.map((q) => q.text)).toEqual(['He slept.', 'Morning came.', '1984', '我来了。', '😀', '√']);
        expect(queue.map((q) => q.sourceIndices)).toEqual([[0], [4], [5], [6], [7], [8]]);
    });

    it('drops a sentence that was only a citation', () => {
        const { queue } = buildSectionQueue(
            ['It is known.', '[1].', 'It works.'].map(node), { ...SETTINGS, sanitize: true }, OPTIONS);
        expect(queue.map((q) => q.text)).toEqual(['It is known.', 'It works.']);
    });

    it('announces a section of nothing but ornaments as empty', () => {
        const { queue } = buildSectionQueue(['***'].map(node), SETTINGS, OPTIONS);
        expect(queue).toEqual([expect.objectContaining({ text: emptySectionMessage('en'), isPreroll: true })]);
    });
});

describe('regression: preroll after a title that has its own end punctuation', () => {
    it('adds no second full stop', () => {
        expect(generatePreroll('Who Goes There?', 180)).toBe('Who Goes There? Estimated reading time: 1 minute.');
        expect(generatePreroll('“Halt!”', 180)).toBe('“Halt!” Estimated reading time: 1 minute.');
        expect(generatePreroll('Chapter 1.', 180)).toBe('Chapter 1. Estimated reading time: 1 minute.');
        expect(generatePreroll('Chapter 1', 180)).toBe('Chapter 1. Estimated reading time: 1 minute.');
    });

    it('does the same for the Chinese announcement', () => {
        const { queue } = buildSectionQueue(
            [{ text: '我来了。', cfi: 'cfi1' }],
            { ...SETTINGS, language: 'zh' },
            { ...OPTIONS, sectionTitle: '你是誰？', prerollEnabled: true, characterCount: 300 },
        );
        expect(queue[0].text).toBe('你是誰？預計朗讀時間：1 分鐘。');
    });
});
