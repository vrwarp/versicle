/**
 * AnalysisApplier — GenAI content-analysis application for the playback engine.
 *
 * Owns:
 *  - the contentAnalysis snapshot subscription (reactive injection) and the
 *    synchronous timestamp dedup that keeps rapid duplicate pushes from
 *    enqueueing more than one reapplication task (P16);
 *  - the genAI settings subscription (hot-swap / late hydration): a settings
 *    change resets the dedup and re-applies the cached analysis;
 *  - the three mask/adaptation callback sites (loadSection, restore, and the
 *    reactive update), all submitting queue mutations as SEQUENCED commands
 *    with the book/section guard evaluated inside the task.
 *
 * The applier only writes the controller-owned QueueModel inside sequenced
 * tasks.
 */
import type { SectionAnalysisDriver, SectionContent } from '../SectionAnalysisDriver';
import type { QueueModel } from '../QueueModel';
import type { TaskContext } from '../TaskSequencer';
import type {
    EngineContext,
    SectionAnalysis,
    TableAdaptation,
} from './EngineContext';
import type { SectionMetadata } from '~types/book';
import { createLogger } from '../../logger';

const logger = createLogger('AnalysisApplier');

type TableAdaptations = { indices: number[], text: string }[];

export interface AnalysisApplierDeps {
    ctx: EngineContext;
    driver: SectionAnalysisDriver;
    queue: QueueModel;
    enqueue: <T>(label: string, task: (taskCtx: TaskContext) => Promise<T>) => Promise<T | void>;
    getBookId: () => string | null;
    getSection: (sectionIndex: number) => SectionMetadata | undefined;
}

/** Tables count on their own: the status only tells how reference detection went. */
function hasResults(analysis: SectionAnalysis | undefined): analysis is SectionAnalysis {
    return analysis?.status === 'success' || !!analysis?.tableAdaptations?.length;
}

export class AnalysisApplier {
    private lastAppliedAnalysisSectionId: string | null = null;
    private lastAppliedAnalysisTimestamp: number = 0;
    private generation = 0;
    /** What was last applied per section: each write has to respect the other. */
    private applied: { key: string, mask: Set<number>, adaptations: TableAdaptations } | null = null;

    constructor(private readonly deps: AnalysisApplierDeps) {}

    /** Wire the contentAnalysis + genAI subscriptions. Call once at engine construction. */
    start(): void {
        const { ctx } = this.deps;

        // Subscribe to content analysis changes (Reactive Injection)
        ctx.contentAnalysis.subscribe((state) => {
            this.handleContentAnalysisUpdate(state);
        });

        // Subscribe to GenAI settings changes for hot-swapping behavior and
        // late-hydration support.
        ctx.genAI.subscribe(() => {
            const bookId = this.deps.getBookId();
            if (!bookId) return;

            const sectionIndex = this.deps.queue.currentSectionIndex;
            if (sectionIndex === -1) return;

            const section = this.deps.getSection(sectionIndex);
            if (!section) return;

            // Reset timestamp to force re-application or clearing of mask
            this.reset();
            this.applyCachedAnalysis(bookId, section.sectionId);
        });
    }

    /** Forget the dedup state (book switch / section navigation). */
    reset(): void {
        this.lastAppliedAnalysisSectionId = null;
        this.lastAppliedAnalysisTimestamp = 0;
        this.applied = null;
    }

    /**
     * Re-run the handler against the cached snapshot when it has results for the
     * section. `content` is the section's prepared content when the caller already
     * read it, or the {@link readContent} still in flight.
     */
    applyCachedAnalysis(
        bookId: string,
        sectionId: string,
        content?: SectionContent | Promise<SectionContent | undefined>,
    ): void {
        const analysis = this.deps.ctx.contentAnalysis.getAnalysis(bookId, sectionId);
        if (hasResults(analysis)) {
            this.handleContentAnalysisUpdate(this.deps.ctx.contentAnalysis.getSnapshot(), content);
        }
    }

    /**
     * One prepared-content read for both the mask and the adaptations. A failed
     * read resolves to undefined: each consumer then falls back to its own read
     * and keeps its own error handling.
     */
    async readContent(bookId: string, sectionId: string): Promise<SectionContent | undefined> {
        try {
            const row = await this.deps.ctx.content.getTTSPreparation(bookId, sectionId);
            return row && { sentences: row.sentences || [], citationMarkers: row.citationMarkers || [] };
        } catch {
            return undefined;
        }
    }

    private handleContentAnalysisUpdate(
        state: { sections: Record<string, SectionAnalysis> },
        knownContent?: SectionContent | Promise<SectionContent | undefined>,
    ) {
        const bookId = this.deps.getBookId();
        if (!bookId) return;

        const sectionIndex = this.deps.queue.currentSectionIndex;
        if (sectionIndex === -1) return;

        const section = this.deps.getSection(sectionIndex);
        if (!section) return;

        const key = `${bookId}/${section.sectionId}`;
        const analysis = state.sections[key];

        if (hasResults(analysis)) {
            // Skip if we've already processed this exact analysis update for this specific section
            if (this.lastAppliedAnalysisSectionId === section.sectionId && analysis.generatedAt <= this.lastAppliedAnalysisTimestamp) return;

            // Update timestamp synchronously to prevent concurrent duplicate enqueueing
            this.lastAppliedAnalysisSectionId = section.sectionId;
            this.lastAppliedAnalysisTimestamp = analysis.generatedAt;

            const generation = ++this.generation;
            void this.reapply(bookId, sectionIndex, section.sectionId, analysis, generation, knownContent)
                .catch((e) => {
                    logger.warn('Failed to apply content analysis', e);
                    // Nothing was applied: forget the dedup, or every later push
                    // of this same analysis is dropped and it never lands.
                    if (generation === this.generation
                        && this.lastAppliedAnalysisSectionId === section.sectionId
                        && this.lastAppliedAnalysisTimestamp === analysis.generatedAt) {
                        this.lastAppliedAnalysisSectionId = null;
                        this.lastAppliedAnalysisTimestamp = 0;
                    }
                });
        }
    }

    /**
     * Detection can wait on a model call already in flight, so it is awaited
     * OUTSIDE the sequencer and only the queue writes are sequenced. A task
     * that awaited it would leave pause and skip unresponsive meanwhile.
     */
    private async reapply(
        bookId: string,
        sectionIndex: number,
        sectionId: string,
        analysis: SectionAnalysis,
        generation: number,
        knownContent?: SectionContent | Promise<SectionContent | undefined>,
    ): Promise<void> {
        const genAISettings = this.deps.ctx.genAI.getSettings();
        let content = await knownContent;

        // 1. Compute the Skip Mask (null = filtering is off: clear it)
        let mask: Set<number> | null = null;
        if (genAISettings.isEnabled && genAISettings.isContentAnalysisEnabled && genAISettings.contentFilterSkipTypes.length > 0) {
            content ??= await this.readContent(bookId, sectionId);
            mask = await this.deps.driver.detectContentSkipMask(bookId, sectionId, genAISettings.contentFilterSkipTypes, content);
        }

        // 2. Compute the Table Adaptations
        let adaptations: TableAdaptations = [];
        if (genAISettings.isEnabled && genAISettings.isTableAdaptationEnabled && analysis.tableAdaptations) {
            const ttsContent = content ?? await this.deps.ctx.content.getTTSPreparation(bookId, sectionId);
            if (ttsContent) {
                adaptations = this.deps.driver.tableProcessor.mapSentencesToAdaptations(
                    ttsContent.sentences,
                    new Map(analysis.tableAdaptations.map((a: TableAdaptation) => [a.rootCfi, a.text]))
                );
            }
        }

        await this.deps.enqueue('analysis.apply', async () => {
            // A newer update owns the queue now.
            if (generation !== this.generation) return;
            // Validate current context
            if (this.deps.getBookId() !== bookId) return;
            if (this.deps.queue.currentSectionIndex !== sectionIndex) return;

            const applied = this.appliedFor(bookId, sectionIndex);
            applied.adaptations = adaptations;
            if (!mask) {
                applied.mask = new Set();
                this.deps.queue.applySkippedMask(applied.mask, sectionId);
            } else if (mask.size > 0) {
                applied.mask = mask;
                this.deps.queue.applySkippedMask(mask, sectionId);
            }
            this.writeAdaptations(applied);
        });
    }

    private appliedFor(bookId: string, sectionIndex: number) {
        const key = `${bookId}/${sectionIndex}`;
        if (this.applied?.key !== key) {
            this.applied = { key, mask: new Set(), adaptations: [] };
        }
        return this.applied;
    }

    /** A table wholly inside the skipped references stays unread. */
    private writeAdaptations({ mask, adaptations }: { mask: Set<number>, adaptations: TableAdaptations }) {
        this.deps.queue.applyTableAdaptations(adaptations.filter(a => !a.indices.every(i => mask.has(i))));
    }

    /**
     * The pipeline reports skip masks through detached async callbacks
     * (triggerAnalysis runs in the background); the mutation is enqueued with
     * the book/section guard evaluated inside the task.
     */
    maskCallback(bookId: string, sectionIndex: number, sectionId: string) {
        return (mask: Set<number>) => {
            void this.deps.enqueue('analysis.maskCallback', async () => {
                if (this.deps.getBookId() === bookId && this.deps.queue.currentSectionIndex === sectionIndex) {
                    const applied = this.appliedFor(bookId, sectionIndex);
                    applied.mask = mask;
                    this.deps.queue.applySkippedMask(mask, sectionId);
                    // The mask rewrites every skip flag, including the ones
                    // that hide rows an adaptation already narrates.
                    const settings = this.deps.ctx.genAI.getSettings();
                    if (settings.isEnabled && settings.isTableAdaptationEnabled) {
                        this.writeAdaptations(applied);
                    }
                }
            });
        };
    }

    /** Table-adaptation companion of {@link maskCallback}. */
    adaptationsCallback(bookId: string, sectionIndex: number) {
        return (adaptations: TableAdaptations) => {
            void this.deps.enqueue('analysis.adaptationsCallback', async () => {
                if (this.deps.getBookId() === bookId && this.deps.queue.currentSectionIndex === sectionIndex) {
                    const applied = this.appliedFor(bookId, sectionIndex);
                    applied.adaptations = adaptations;
                    this.writeAdaptations(applied);
                }
            });
        };
    }
}
