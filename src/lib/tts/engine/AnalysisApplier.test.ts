/**
 * AnalysisApplier unit suite — fake-driven, ZERO vi.mock. The regression
 * block pins the reactive contentAnalysis subscription: it applies
 * masks/adaptations on success rows for the ACTIVE section only,
 * deduplicated on the analysis timestamp; parity P14/P15/P16 pin the same
 * behavior end-to-end on both transports.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AnalysisApplier } from './AnalysisApplier';
import { FakeEngineContext } from './FakeEngineContext';
import { QueueModel } from '../QueueModel';
import { TaskSequencer } from '../TaskSequencer';
import type { SectionAnalysisDriver } from '../SectionAnalysisDriver';
import type { SectionAnalysis } from './EngineContext';
import type { SectionMetadata } from '~types/book';

function makeApplier() {
    const ctx = new FakeEngineContext();
    const queue = new QueueModel();
    const sequencer = new TaskSequencer();
    const detectContentSkipMask = vi.fn(async () => new Set<number>());
    const mapSentencesToAdaptations = vi.fn(() => [] as { indices: number[]; text: string }[]);
    const driver = {
        detectContentSkipMask,
        tableProcessor: { mapSentencesToAdaptations },
    } as unknown as SectionAnalysisDriver;

    let bookId: string | null = 'book-1';
    const playlist: SectionMetadata[] = [
        { sectionId: 'section-1', characterCount: 100 } as SectionMetadata,
    ];

    const applier = new AnalysisApplier({
        ctx,
        driver,
        queue,
        enqueue: (label, task) => sequencer.enqueue(label, task),
        getBookId: () => bookId,
        getSection: (i) => playlist[i],
    });
    applier.start();

    return {
        ctx, queue, sequencer, applier,
        detectContentSkipMask, mapSentencesToAdaptations,
        setBookId: (id: string | null) => { bookId = id; },
        seedActiveSection: () => {
            queue.setQueue([{ text: 'foo', cfi: 'cfi1', sourceIndices: [0] }], 0, 0);
        },
        pushAnalysis: (analysis: Partial<SectionAnalysis>) => {
            ctx.analyses['book-1/section-1'] = analysis as SectionAnalysis;
            ctx.emitAnalysisChange();
        },
        settle: () => new Promise((r) => setTimeout(r, 25)),
    };
}

const GENAI_ON = {
    isEnabled: true,
    isContentAnalysisEnabled: true,
    isTableAdaptationEnabled: true,
    contentFilterSkipTypes: ['reference'],
};

describe('AnalysisApplier', () => {
    describe('regression: AudioPlayerService_ReactiveSubscription', () => {
        let h: ReturnType<typeof makeApplier>;

        beforeEach(() => {
            h = makeApplier();
            h.ctx.genAISettings = GENAI_ON as never;
            h.ctx.ttsContent['book-1/section-1'] = { sentences: [{ text: 'foo', cfi: 'cfi1', sourceIndices: [0] }] };
            h.seedActiveSection();
        });

        it('applies skip mask and table adaptations when the store updates with success', async () => {
            const applyMaskSpy = vi.spyOn(h.queue, 'applySkippedMask');
            const applyAdaptSpy = vi.spyOn(h.queue, 'applyTableAdaptations');
            h.detectContentSkipMask.mockResolvedValue(new Set([0]));
            h.mapSentencesToAdaptations.mockReturnValue([{ indices: [0], text: 'Adapted table' }]);

            h.pushAnalysis({
                status: 'success',
                generatedAt: Date.now(),
                tableAdaptations: [{ rootCfi: 'cfi1', text: 'Adapted table' }],
            });
            await h.settle();

            expect(h.detectContentSkipMask).toHaveBeenCalledWith(
                'book-1', 'section-1', ['reference'], expect.objectContaining({ sentences: expect.any(Array) }));
            expect(applyMaskSpy).toHaveBeenCalled();
            expect(h.mapSentencesToAdaptations).toHaveBeenCalled();
            expect(applyAdaptSpy).toHaveBeenCalled();
        });

        it('does NOT process when the analysis status is not success', async () => {
            h.pushAnalysis({ status: 'loading', generatedAt: Date.now() });
            await h.settle();
            expect(h.detectContentSkipMask).not.toHaveBeenCalled();
        });

        it('applies saved tables while reference detection has no result yet', async () => {
            const applyAdaptSpy = vi.spyOn(h.queue, 'applyTableAdaptations');
            h.mapSentencesToAdaptations.mockReturnValue([{ indices: [0], text: 'Adapted table' }]);

            h.pushAnalysis({ generatedAt: Date.now(), tableAdaptations: [{ rootCfi: 'cfi1', text: 'Adapted table' }] });
            await h.settle();

            expect(applyAdaptSpy).toHaveBeenCalledWith([{ indices: [0], text: 'Adapted table' }]);
        });

        it('does NOT process when the analysis is for a different section', async () => {
            h.ctx.analyses['book-1/section-DIFFERENT'] = {
                status: 'success',
                generatedAt: Date.now(),
                tableAdaptations: [{ rootCfi: 'cfi1', text: 'X' }],
            } as SectionAnalysis;
            h.ctx.emitAnalysisChange();
            await h.settle();
            expect(h.detectContentSkipMask).not.toHaveBeenCalled();
        });

        it('deduplicates updates with the same timestamp; a newer timestamp re-applies', async () => {
            const timestamp = Date.now();
            const analysis = {
                status: 'success' as const,
                generatedAt: timestamp,
                tableAdaptations: [{ rootCfi: 'cfi1', text: 'Adapted' }],
            };

            h.pushAnalysis(analysis);
            await h.settle();
            expect(h.detectContentSkipMask).toHaveBeenCalledTimes(1);

            // Same timestamp — dropped synchronously, before any enqueue.
            h.pushAnalysis(analysis);
            await h.settle();
            expect(h.detectContentSkipMask).toHaveBeenCalledTimes(1);

            // Newer timestamp — processed.
            h.pushAnalysis({ ...analysis, generatedAt: timestamp + 1000 });
            await h.settle();
            expect(h.detectContentSkipMask).toHaveBeenCalledTimes(2);
        });

        it('does NOT process when no book is set', async () => {
            h.setBookId(null);
            h.pushAnalysis({ status: 'success', generatedAt: Date.now(), tableAdaptations: [] });
            await h.settle();
            expect(h.detectContentSkipMask).not.toHaveBeenCalled();
        });

        it('a genAI settings change resets the dedup and re-applies the cached analysis', async () => {
            const timestamp = Date.now();
            h.pushAnalysis({ status: 'success', generatedAt: timestamp, tableAdaptations: [] });
            await h.settle();
            expect(h.detectContentSkipMask).toHaveBeenCalledTimes(1);

            // Same timestamp, but a settings change must force re-application.
            h.ctx.emitGenAIChange();
            await h.settle();
            expect(h.detectContentSkipMask).toHaveBeenCalledTimes(2);
        });
    });

    describe('regression: re-applying analysis stalls the transport', () => {
        it('keeps other commands running while skip-mask detection is still in flight', async () => {
            const h = makeApplier();
            h.ctx.genAISettings = GENAI_ON as never;
            h.seedActiveSection();
            let finishDetection: (mask: Set<number>) => void = () => {};
            h.detectContentSkipMask.mockReturnValue(new Promise((r) => { finishDetection = r; }));

            h.pushAnalysis({ status: 'success', generatedAt: 1 });
            await h.settle();

            const pause = vi.fn(async () => {});
            void h.sequencer.enqueue('pause', pause);
            await h.settle();
            expect(pause).toHaveBeenCalled();

            finishDetection(new Set([0]));
            await h.settle();
            expect(h.queue.queue[0].isSkipped).toBe(true);
        });

        it('drops a slow result that a newer update has overtaken', async () => {
            const h = makeApplier();
            h.ctx.genAISettings = GENAI_ON as never;
            h.seedActiveSection();
            let finishOld: (mask: Set<number>) => void = () => {};
            h.detectContentSkipMask.mockReturnValueOnce(new Promise((r) => { finishOld = r; }));

            h.pushAnalysis({ status: 'success', generatedAt: 1 });
            h.ctx.genAISettings = { ...GENAI_ON, isContentAnalysisEnabled: false } as never;
            h.pushAnalysis({ status: 'success', generatedAt: 2 });
            await h.settle();
            finishOld(new Set([0]));
            await h.settle();

            expect(h.queue.queue[0].isSkipped).not.toBe(true);
        });
    });

    describe('regression: a late skip mask un-skips adapted table rows', () => {
        function seedTable() {
            const h = makeApplier();
            h.ctx.genAISettings = GENAI_ON as never;
            h.queue.setQueue([
                { text: 'row one', cfi: 'cfi1', sourceIndices: [0] },
                { text: 'row two', cfi: 'cfi2', sourceIndices: [1] },
                { text: 'a reference', cfi: 'cfi3', sourceIndices: [2] },
            ], 0, 0);
            return h;
        }
        const table = [{ indices: [0, 1], text: 'Adapted table' }];

        it('keeps the narrated table rows skipped when the mask arrives second', async () => {
            const h = seedTable();
            h.applier.adaptationsCallback('book-1', 0)(table);
            h.applier.maskCallback('book-1', 0, 'section-1')(new Set([2]));
            await h.settle();

            expect(h.queue.queue.map((i) => !!i.isSkipped)).toEqual([false, true, true]);
            expect(h.queue.queue[0].text).toBe('Adapted table');
        });

        it('leaves a table inside the skipped references unread, in either order', async () => {
            const h = seedTable();
            const inTail = new Set([0, 1, 2]);
            h.applier.adaptationsCallback('book-1', 0)(table);
            h.applier.maskCallback('book-1', 0, 'section-1')(inTail);
            await h.settle();
            expect(h.queue.queue.every((i) => i.isSkipped)).toBe(true);

            h.applier.adaptationsCallback('book-1', 0)(table);
            await h.settle();
            expect(h.queue.queue.every((i) => i.isSkipped)).toBe(true);
        });
    });

    describe('regression: one prepared-content read per applied analysis', () => {
        const analysis = {
            status: 'success' as const,
            generatedAt: 1,
            tableAdaptations: [{ rootCfi: 'cfi1', text: 'Adapted' }],
        };

        function setup() {
            const h = makeApplier();
            h.ctx.genAISettings = GENAI_ON as never;
            h.ctx.ttsContent['book-1/section-1'] = { sentences: [{ text: 'foo', cfi: 'cfi1', sourceIndices: [0] }] };
            h.seedActiveSection();
            return { ...h, reads: vi.spyOn(h.ctx.content, 'getTTSPreparation') };
        }

        it('shares one read between the mask and the table adaptations', async () => {
            const h = setup();
            h.pushAnalysis(analysis);
            await h.settle();

            expect(h.detectContentSkipMask).toHaveBeenCalledTimes(1);
            expect(h.mapSentencesToAdaptations).toHaveBeenCalledTimes(1);
            expect(h.reads).toHaveBeenCalledTimes(1);
        });

        it('reads nothing when the caller hands over the section content', async () => {
            const h = setup();
            h.ctx.analyses['book-1/section-1'] = analysis as SectionAnalysis;
            const content = { sentences: [{ text: 'foo', cfi: 'cfi1' }], citationMarkers: [] };
            h.applier.applyCachedAnalysis('book-1', 'section-1', content);
            await h.settle();

            expect(h.detectContentSkipMask).toHaveBeenCalledWith('book-1', 'section-1', ['reference'], content);
            expect(h.mapSentencesToAdaptations).toHaveBeenCalledWith(content.sentences, expect.any(Map));
            expect(h.reads).not.toHaveBeenCalled();
        });
    });

    describe('regression: a failed application leaves the analysis deduplicated forever', () => {
        it('re-applies the same analysis on the next push after a failed content read', async () => {
            const h = makeApplier();
            h.ctx.genAISettings = GENAI_ON as never;
            h.ctx.ttsContent['book-1/section-1'] = { sentences: [{ text: 'foo', cfi: 'cfi1', sourceIndices: [0] }] };
            h.seedActiveSection();
            h.mapSentencesToAdaptations.mockReturnValue([{ indices: [0], text: 'Adapted table' }]);
            const applyAdaptSpy = vi.spyOn(h.queue, 'applyTableAdaptations');
            const analysis = {
                status: 'success' as const,
                generatedAt: 1,
                tableAdaptations: [{ rootCfi: 'cfi1', text: 'Adapted table' }],
            };

            // A transient storage failure: both the shared read and the fallback reject.
            const reads = vi.spyOn(h.ctx.content, 'getTTSPreparation');
            reads.mockRejectedValueOnce(new Error('read failed')).mockRejectedValueOnce(new Error('read failed'));
            h.pushAnalysis(analysis);
            await h.settle();
            expect(applyAdaptSpy).not.toHaveBeenCalled();

            // The store emits again (same analysis, same timestamp); storage is back.
            h.pushAnalysis(analysis);
            await h.settle();
            expect(applyAdaptSpy).toHaveBeenCalledWith([{ indices: [0], text: 'Adapted table' }]);
        });
    });
});
