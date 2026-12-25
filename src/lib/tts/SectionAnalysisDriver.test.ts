/**
 * SectionAnalysisDriver suite. Carries the surviving assertions of the
 * deleted AudioContentPipeline trigger/filtering suites as named regression
 * blocks (absorption ledger row 17), driven through FakeEngineContext (no
 * module mocks).
 *
 * The `{sentences, citationMarkers}` block pins that they always travel
 * together, and that marker hints reach the detection prompt from the
 * PRIMARY (loadSection) path.
 */
import { describe, it, expect, vi } from 'vitest';
import { SectionAnalysisDriver } from './SectionAnalysisDriver';
import { FakeEngineContext } from './engine/FakeEngineContext';
import { groupSegmentsByRoot } from '@kernel/cfi';
import type { CitationMarker } from '~types/cache';
import type { SectionMetadata } from '~types/book';

const GENAI_ALL_ON = {
    isEnabled: true,
    isContentAnalysisEnabled: true,
    isTableAdaptationEnabled: true,
    contentFilterSkipTypes: ['reference'],
    apiKey: 'test-key',
} as const;

function makeDriver(genAISettings: Record<string, unknown> = { ...GENAI_ALL_ON }) {
    const ctx = new FakeEngineContext();
    ctx.genAISettings = genAISettings as never;
    const driver = new SectionAnalysisDriver(ctx);
    return { ctx, driver };
}

const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));

describe('regression: AudioContentPipeline_TriggerAnalysis', () => {
    describe('Vulnerability 2 Regression: Callbacks are optional', () => {
        it('runs skip-mask detection even without an onMaskFound callback', async () => {
            const { driver } = makeDriver();
            const detectSpy = vi.spyOn(driver, 'detectContentSkipMask').mockResolvedValue(new Set([1]));

            await driver.triggerAnalysis('book1', 'section1', {
                sentences: [{ text: 'test', cfi: 'cfi1' }],
                citationMarkers: [],
            });
            await settle();

            expect(detectSpy).toHaveBeenCalledWith('book1', 'section1', ['reference'], expect.anything());
        });

        it('runs processTableAdaptations even without an onAdaptationsFound callback', async () => {
            const { driver } = makeDriver();
            const processSpy = vi.spyOn(driver.tableProcessor, 'processTableAdaptations').mockResolvedValue(undefined);

            await driver.triggerAnalysis('book1', 'section1', {
                sentences: [{ text: 'test', cfi: 'cfi1' }],
                citationMarkers: [],
            });
            await settle();

            expect(processSpy).toHaveBeenCalledWith('book1', 'section1', expect.anything(), expect.any(Function));
        });

        it('invokes onMaskFound when provided and the mask is non-empty', async () => {
            const { driver } = makeDriver();
            vi.spyOn(driver, 'detectContentSkipMask').mockResolvedValue(new Set([1, 2]));
            const onMaskFound = vi.fn();

            await driver.triggerAnalysis('book1', 'section1',
                { sentences: [{ text: 'test', cfi: 'cfi1' }], citationMarkers: [] }, onMaskFound);
            await settle();

            expect(onMaskFound).toHaveBeenCalledWith(new Set([1, 2]));
        });

        it('does NOT invoke onMaskFound when the mask is empty', async () => {
            const { driver } = makeDriver();
            vi.spyOn(driver, 'detectContentSkipMask').mockResolvedValue(new Set());
            const onMaskFound = vi.fn();

            await driver.triggerAnalysis('book1', 'section1',
                { sentences: [{ text: 'test', cfi: 'cfi1' }], citationMarkers: [] }, onMaskFound);
            await settle();

            expect(onMaskFound).not.toHaveBeenCalled();
        });
    });

    describe('Vulnerability 1: prewarmNextSection pre-warming', () => {
        it('runs both reference detection and table adaptations for the next chapter', async () => {
            const { ctx, driver } = makeDriver();
            const sentences = [{ text: 'Next chapter', cfi: 'epubcfi(/6/4!/4/2/1:0)' }];
            ctx.ttsContent['book1/next'] = { sentences };
            // Force the deterministic strategy so detection persists without a model call.
            ctx.genAISettings = { ...GENAI_ALL_ON, referenceDetectionStrategy: 'deterministic' } as never;

            const tableSpy = vi.spyOn(driver.tableProcessor, 'processTableAdaptations').mockResolvedValue(undefined);

            const playlist = [
                { sectionId: 'current', characterCount: 100 },
                { sectionId: 'next', characterCount: 200 },
            ];

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await driver.prewarmNextSection('book1', 0, playlist as any);
            await settle(50);

            // Deterministic detection persisted a result for the NEXT section…
            expect(ctx.savedReferenceCfis.some(s => s.sectionId === 'next')).toBe(true);
            // …and table adaptation pre-warming ran with the same sentences.
            expect(tableSpy).toHaveBeenCalledWith('book1', 'next', sentences, expect.any(Function));
        });

        it('does not crash when already at the last chapter', async () => {
            const { driver } = makeDriver();
            const playlist = [{ sectionId: 'only', characterCount: 100 }];
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await driver.prewarmNextSection('book1', 0, playlist as any);
            // No assertions needed — just verifying no exception is thrown
        });

        it('does not fire analysis when GenAI is disabled', async () => {
            const { ctx, driver } = makeDriver({ ...GENAI_ALL_ON, isEnabled: false });
            ctx.ttsContent['book1/next'] = { sentences: [{ text: 'x', cfi: 'epubcfi(/6/4!/4/2/1:0)' }] };

            const tableSpy = vi.spyOn(driver.tableProcessor, 'processTableAdaptations');

            const playlist = [
                { sectionId: 'current', characterCount: 100 },
                { sectionId: 'next', characterCount: 200 },
            ];

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await driver.prewarmNextSection('book1', 0, playlist as any);
            await settle(50);

            expect(ctx.savedReferenceCfis).toHaveLength(0);
            expect(tableSpy).not.toHaveBeenCalled();
        });
    });
});

describe('regression: AudioContentPipeline.test (content filtering)', () => {
    it('reports skipped raw indices through onMaskFound when a reference start is cached', async () => {
        const { ctx, driver } = makeDriver();
        // Two sentences in distinct groups (/2/2/2 vs /2/2/4).
        const s1 = { text: 'Keep me', cfi: 'epubcfi(/2/2/2:0)', sourceIndices: [0] };
        const s2 = { text: 'Skip me', cfi: 'epubcfi(/2/2/4:0)', sourceIndices: [1] };
        // Persisted analysis classifies s2's group as the reference start.
        ctx.contentAnalyses['book1/s1'] = { referenceStartCfi: 'epubcfi(/2/2/4:0,,)' } as never;

        const onMaskFound = vi.fn();
        await driver.triggerAnalysis('book1', 's1', { sentences: [s1, s2], citationMarkers: [] }, onMaskFound);
        await settle();

        expect(onMaskFound).toHaveBeenCalled();
        const mask: Set<number> = onMaskFound.mock.calls[0][0];
        expect(mask.has(1)).toBe(true);
        expect(mask.has(0)).toBe(false);
    });
});

describe('D4: {sentences, citationMarkers} always travel together (5c-PR2)', () => {
    // Six body groups + the marked entry: sections of five groups or fewer are
    // answered deterministically without a model call (MAX_GROUPS_FOR_DETERMINISTIC_ONLY).
    const MARKED_SENTENCES = [
        ...Array.from({ length: 6 }, (_, i) => ({
            text: `Body text with a citation, paragraph ${i}.`,
            cfi: `epubcfi(/6/4!/4/${2 * i + 2}/1:0)`,
            sourceIndices: [i],
        })),
        { text: '1 Smith, The Source. More of the entry text here.', cfi: 'epubcfi(/6/4!/4/14/1:0)', sourceIndices: [6] },
    ];
    // A leading marker INSIDE the last group's bounds.
    const MARKERS: CitationMarker[] = [{
        cfi: 'epubcfi(/6/4!/4/14/1:0)',
        markerText: '1', super: true, numeric: true, glued: false, leading: true,
    }];

    function gemini(ctx: FakeEngineContext) {
        ctx.genAIConfigured = true;
        ctx.contentTypeDetections = {
            classifications: [{ id: '1', type: 'reference' }],
            justification: 'test', agreedWithHeuristic: true,
        };
    }

    it('marker hints reach the detection prompt from the PRIMARY (loadSection) path', async () => {
        const { ctx, driver } = makeDriver();
        gemini(ctx);

        // The primary path: triggerAnalysis with already-fetched content — markers included.
        const onMaskFound = vi.fn();
        await driver.triggerAnalysis('book1', 's1',
            { sentences: MARKED_SENTENCES, citationMarkers: MARKERS }, onMaskFound);
        await vi.waitFor(() => expect(ctx.detectContentTypesCalls.length).toBeGreaterThan(0));

        // The leadsWithMarker flag (derived from the markers) reached the prompt nodes.
        const nodes = ctx.detectContentTypesCalls[0].nodes as Array<{ id: string; leadsWithMarker?: boolean }>;
        expect(nodes.some(n => n.leadsWithMarker === true)).toBe(true);
    });

    it('fetching content (no caller-provided sentences) also carries the markers', async () => {
        const { ctx, driver } = makeDriver();
        gemini(ctx);
        ctx.ttsContent['book1/s1'] = {
            sentences: MARKED_SENTENCES,
            citationMarkers: MARKERS as never,
        };

        await driver.detectContentSkipMask('book1', 's1', ['reference']);

        expect(ctx.detectContentTypesCalls.length).toBeGreaterThan(0);
        const nodes = ctx.detectContentTypesCalls[0].nodes as Array<{ id: string; leadsWithMarker?: boolean }>;
        expect(nodes.some(n => n.leadsWithMarker === true)).toBe(true);
    });

    it('a successful GenAI detection emits the telemetry log through the injected observer', async () => {
        const { ctx, driver } = makeDriver();
        gemini(ctx);

        await driver.detectContentSkipMask('book1', 's1', ['reference'],
            { sentences: MARKED_SENTENCES, citationMarkers: MARKERS });

        expect(ctx.genAILogs.some(l => l.method === 'detectReferenceStart')).toBe(true);
    });
});

/**
 * buildGroups reads table locations only, once per book — not
 * `content.getTableImages(bookId)`, a getAll over every table row of the
 * WHOLE book with each stored ArrayBuffer re-wrapped in a fresh Blob, on
 * every section load and again on every prewarm, to read nothing but
 * `cfi`/`sectionId`.
 */
describe('regression: table locations are read once per book', () => {
    it('hits the content port once across several sections and prewarms', async () => {
        const { ctx, driver } = makeDriver();
        ctx.tableLocations['book1'] = [
            { id: 'book1-t1', cfi: 'epubcfi(/6/4!/4/2)', sectionId: 's1' },
            { id: 'book1-t2', cfi: 'epubcfi(/6/6!/4/2)', sectionId: 'next' },
        ];
        ctx.ttsContent['book1/s1'] = { sentences: [{ text: 'One.', cfi: 'epubcfi(/6/4!/4/2/1:0)' }] };
        ctx.ttsContent['book1/next'] = { sentences: [{ text: 'Two.', cfi: 'epubcfi(/6/6!/4/2/1:0)' }] };

        await driver.detectContentSkipMask('book1', 's1', ['reference']);
        await driver.detectContentSkipMask('book1', 'next', ['reference']);
        const playlist: SectionMetadata[] = [
            { id: 'book1-s1', bookId: 'book1', sectionId: 's1', characterCount: 100, playOrder: 0 },
            { id: 'book1-next', bookId: 'book1', sectionId: 'next', characterCount: 200, playOrder: 1 },
        ];
        await driver.prewarmNextSection('book1', 0, playlist);
        await settle(50);

        expect(ctx.tableLocationReads).toEqual(['book1']);
    });

    it('re-reads when the open book changes', async () => {
        const { ctx, driver } = makeDriver();
        ctx.ttsContent['book1/s1'] = { sentences: [{ text: 'One.', cfi: 'epubcfi(/6/4!/4/2/1:0)' }] };
        ctx.ttsContent['book2/s1'] = { sentences: [{ text: 'Two.', cfi: 'epubcfi(/6/4!/4/2/1:0)' }] };

        await driver.detectContentSkipMask('book1', 's1', ['reference']);
        await driver.detectContentSkipMask('book2', 's1', ['reference']);
        await driver.detectContentSkipMask('book1', 's1', ['reference']);

        expect(ctx.tableLocationReads).toEqual(['book1', 'book2', 'book1']);
    });
});

describe('regression: no prewarm when only table adaptation is on', () => {
    it('adapts the next section tables without running reference detection', async () => {
        const { ctx, driver } = makeDriver({ ...GENAI_ALL_ON, isContentAnalysisEnabled: false });
        ctx.ttsContent['book1/section2'] = { sentences: [{ text: 'cell', cfi: 'epubcfi(/6/4!/4/2/1:0)' }] };
        const processSpy = vi.spyOn(driver.tableProcessor, 'processTableAdaptations').mockResolvedValue(undefined);

        await driver.prewarmNextSection('book1', 0, [
            { sectionId: 'section1' } as SectionMetadata,
            { sectionId: 'section2' } as SectionMetadata,
        ]);
        await settle();

        expect(processSpy).toHaveBeenCalledWith('book1', 'section2', expect.anything(), expect.any(Function));
        expect(ctx.contentAnalysisFetchLog).toEqual([]);
    });
});

describe('regression: a settled section is answered without reading its text', () => {
    const playlist: SectionMetadata[] = [
        { id: 'book1-s1', bookId: 'book1', sectionId: 's1', characterCount: 100, playOrder: 0 },
        { id: 'book1-next', bookId: 'book1', sectionId: 'next', characterCount: 200, playOrder: 1 },
    ];

    function makeCountingDriver(genAISettings: Record<string, unknown> = { ...GENAI_ALL_ON }) {
        const made = makeDriver(genAISettings);
        made.ctx.ttsContent['book1/next'] = { sentences: [{ text: 'Two.', cfi: 'epubcfi(/6/6!/4/2/1:0)' }] };
        return { ...made, reads: vi.spyOn(made.ctx.content, 'getTTSPreparation') };
    }

    it('neither the skip mask nor the prewarm reads a section known to hold no references', async () => {
        const { ctx, driver, reads } = makeCountingDriver({ ...GENAI_ALL_ON, isTableAdaptationEnabled: false });
        ctx.contentAnalyses['book1/next'] = { status: 'success' } as never;

        expect((await driver.detectContentSkipMask('book1', 'next', ['reference'])).size).toBe(0);
        await driver.prewarmNextSection('book1', 0, playlist);
        await settle();

        expect(reads).not.toHaveBeenCalled();
        expect(ctx.tableLocationReads).toEqual([]);
    });

    it('with table adaptation on, the prewarm reads a tableless section only for the once-per-book check', async () => {
        const { ctx, driver, reads } = makeCountingDriver();
        ctx.contentAnalyses['book1/next'] = { status: 'success' } as never;

        await driver.prewarmNextSection('book1', 0, playlist);
        await settle();
        expect(reads).toHaveBeenCalledTimes(1);

        await driver.prewarmNextSection('book1', 0, playlist);
        await settle();
        expect(reads).toHaveBeenCalledTimes(1);
    });

    it('still maps a stored reference start onto the sentences', async () => {
        const { ctx, driver, reads } = makeCountingDriver();
        ctx.ttsContent['book1/next'] = {
            sentences: [
                { text: 'Body.', cfi: 'epubcfi(/6/6!/4/2/1:0)', sourceIndices: [0] },
                { text: 'Note.', cfi: 'epubcfi(/6/6!/4/4/1:0)', sourceIndices: [1] },
            ],
        };
        ctx.genAISettings = { ...GENAI_ALL_ON, referenceDetectionStrategy: 'deterministic' } as never;
        const groups = groupSegmentsByRoot(ctx.ttsContent['book1/next'].sentences);
        ctx.contentAnalyses['book1/next'] = { status: 'success', referenceStartCfi: groups[1].rootCfi } as never;

        expect(await driver.detectContentSkipMask('book1', 'next', ['reference'])).toEqual(new Set([1]));
        expect(reads).toHaveBeenCalledTimes(1);
    });

    it('joins a detection in flight although its row already says loading', async () => {
        const { ctx, driver } = makeCountingDriver();
        ctx.ttsContent['book1/next'] = {
            sentences: Array.from({ length: 8 }, (_, i) => ({
                text: i < 6 ? 'Text' : `[${i - 5}] Hale, Quay Press, 1931`, cfi: `epubcfi(/6/6!/4/${2 * i + 2}/1:0)`, sourceIndices: [i],
            })),
        };
        let fail: (e: Error) => void = () => {};
        vi.spyOn(ctx.genAI, 'isConfigured').mockResolvedValue(true);
        const model = vi.spyOn(ctx.genAI, 'detectContentTypes').mockImplementation(() => new Promise((_, reject) => { fail = reject; }));

        const first = driver.detectContentSkipMask('book1', 'next', ['reference']);
        await vi.waitFor(() => expect(model).toHaveBeenCalled());
        ctx.contentAnalyses['book1/next'] = { status: 'loading', lastAttempt: Date.now() } as never;
        const second = driver.detectContentSkipMask('book1', 'next', ['reference']);
        await settle();
        fail(new Error('503'));

        // The failed call's local answer is not persisted; only joining delivers it.
        expect(await first).toEqual(new Set([6, 7]));
        expect(await second).toEqual(new Set([6, 7]));
        expect(model).toHaveBeenCalledTimes(1);
    });
});
