/**
 * SectionAnalysisDriver — background content-analysis orchestration. Queue
 * building is the pure SectionQueueBuilder's job (the host orchestrates it);
 * this class drives detection/adaptation:
 *
 *  - {@link triggerAnalysis}: skip-mask detection + table adaptations for the
 *    current section (background, callback-reported);
 *  - {@link prewarmNextSection}: fire-and-forget pre-warming for section N+1;
 *  - {@link detectContentSkipMask}: groups → ReferenceSectionDetector →
 *    raw-index skip mask (the AnalysisApplier's reapplication read).
 *
 * Section content is fetched as ONE `{sentences, citationMarkers}` unit (see
 * {@link SectionContent}), so a path that carries sentences but drops the
 * markers is unrepresentable.
 */
import type { EngineContext } from './engine/EngineContext';
import type { SectionMetadata } from '~types/book';
import type { CitationMarker } from '~types/cache';
import type { ContentType } from '~types/content-analysis';
import type { SentenceNode } from '~types/tts-content';
import { preprocessBlockRoots, groupSegmentsByRoot, type CfiGroup } from '@kernel/cfi';
import { TableAdaptationProcessor } from './TableAdaptationProcessor';
import { ReferenceSectionDetector, collectReferenceTailIndices } from './ReferenceSectionDetector';
import { createGenAILogTelemetry } from './detectionTelemetry';

/** Prepared section content: sentences and citation markers ALWAYS together. */
export interface SectionContent {
    sentences: SentenceNode[];
    citationMarkers: CitationMarker[];
}

export class SectionAnalysisDriver {
    private readonly ctx: EngineContext;
    public readonly tableProcessor: TableAdaptationProcessor;
    private readonly detector: ReferenceSectionDetector;

    constructor(ctx: EngineContext) {
        this.ctx = ctx;
        this.tableProcessor = new TableAdaptationProcessor(ctx);
        this.detector = new ReferenceSectionDetector(
            { genAI: ctx.genAI, contentAnalysis: ctx.contentAnalysis, book: ctx.book, content: ctx.content },
            createGenAILogTelemetry(ctx.genAI),
        );
    }

    /**
     * Triggers background content analysis (skip-mask detection and table
     * adaptations) for a section. `content` is the already-fetched prepared
     * content when the caller has it (the loadSection path); when absent it is
     * fetched once — sentences and markers together.
     */
    async triggerAnalysis(
        bookId: string,
        sectionId: string,
        content?: SectionContent,
        onMaskFound?: (mask: Set<number>) => void,
        onAdaptationsFound?: (adaptations: { indices: number[], text: string }[]) => void
    ): Promise<void> {
        const genAISettings = this.ctx.genAI.getSettings();
        const skipTypes = genAISettings.contentFilterSkipTypes;
        const isContentAnalysisEnabled = genAISettings.isContentAnalysisEnabled && genAISettings.isEnabled;

        if (isContentAnalysisEnabled && skipTypes.length > 0) {
            // Trigger background detection
            this.detectContentSkipMask(bookId, sectionId, skipTypes, content)
                .then(mask => {
                    if (mask && mask.size > 0 && onMaskFound) {
                        onMaskFound(mask);
                    }
                })
                .catch(err => console.warn("Background mask detection failed", err));
        }

        if (genAISettings.isTableAdaptationEnabled && genAISettings.isEnabled) {
            void (async () => {
                try {
                    // Fetch content if not provided, as processTableAdaptations needs sentences
                    const target = content ?? await this.fetchContent(bookId, sectionId);

                    // The callback is optional — results are persisted to the contentAnalysis
                    // port by processTableAdaptations, and the engine's AnalysisApplier
                    // reactively subscribes.
                    await this.tableProcessor.processTableAdaptations(
                        bookId, sectionId, target.sentences,
                        onAdaptationsFound || (() => { })
                    );
                } catch (err) {
                    console.warn("Background table adaptation failed", err);
                }
            })();
        }
    }

    /**
     * Fire-and-forget pre-warming of GenAI analysis for the NEXT section so
     * filtering data is ready by the time auto-advance reaches it.
     */
    async prewarmNextSection(bookId: string, currentSectionIndex: number, playlist: SectionMetadata[]): Promise<void> {
        const genAISettings = this.ctx.genAI.getSettings();
        // The two analyses are toggled independently, as in triggerAnalysis.
        const detectReferences = genAISettings.isContentAnalysisEnabled && genAISettings.contentFilterSkipTypes.length > 0;
        if (!genAISettings.isEnabled || !(detectReferences || genAISettings.isTableAdaptationEnabled)) {
            return;
        }

        if (!bookId || currentSectionIndex === -1) return;

        const nextIndex = currentSectionIndex + 1;
        if (nextIndex >= playlist.length) return;

        const nextSection = playlist[nextIndex];

        // Fire and forget, but handle errors
        void (async () => {
            try {
                // A section whose references are already settled needs its text
                // for table adaptation work only.
                const needsDetection = detectReferences
                    && !await this.detector.recordedAnswer(bookId, nextSection.sectionId);
                if (!needsDetection && !(genAISettings.isTableAdaptationEnabled
                    && await this.tableProcessor.mayHaveTableWork(bookId, nextSection.sectionId))) return;

                const content = await this.fetchContent(bookId, nextSection.sectionId);
                if (content.sentences.length === 0) return;

                const analysisTasks: Promise<unknown>[] = [];

                // 1. Reference Detection Analysis
                if (needsDetection) {
                    const groups = await this.buildGroups(bookId, nextSection.sectionId, content.sentences);
                    analysisTasks.push(
                        this.detector.detect(bookId, nextSection.sectionId, {
                            groups,
                            citationMarkers: content.citationMarkers,
                        })
                    );
                }

                // 2. Table Adaptation Analysis
                if (genAISettings.isTableAdaptationEnabled) {
                    analysisTasks.push(
                        this.tableProcessor.processTableAdaptations(
                            bookId,
                            nextSection.sectionId,
                            content.sentences,
                            () => { } // Background pre-warming doesn't need immediate callback
                        )
                    );
                }

                if (analysisTasks.length > 0) {
                    await Promise.allSettled(analysisTasks);
                }
            } catch (e) {
                console.warn('Background analysis failed', e);
            }
        })();
    }

    /**
     * Analyzes content for skipping based on current settings and returns the set
     * of raw sentence indices to skip.
     */
    async detectContentSkipMask(
        bookId: string,
        sectionId: string,
        skipTypes: ContentType[],
        content?: SectionContent
    ): Promise<Set<number>> {
        try {
            // Most sections are answered "no references" once and for all; that
            // answer needs neither the section's text nor its groups.
            const recorded = await this.detector.recordedAnswer(bookId, sectionId);
            if (recorded && !(recorded.startCfi && skipTypes.includes('reference'))) return new Set<number>();

            const target = content ?? await this.fetchContent(bookId, sectionId);
            if (target.sentences.length === 0) return new Set<number>();

            const groups = await this.buildGroups(bookId, sectionId, target.sentences);
            const referenceStartCfi = recorded ? recorded.startCfi : await this.detector.detect(bookId, sectionId, {
                groups,
                citationMarkers: target.citationMarkers,
            });

            if (referenceStartCfi && skipTypes.includes('reference')) {
                return collectReferenceTailIndices(groups, referenceStartCfi, target.citationMarkers);
            }
        } catch (e) {
            console.warn("Error detecting content skip mask", e);
        }

        return new Set<number>();
    }

    /** Fetch prepared section content — sentences AND markers, one read. */
    private async fetchContent(bookId: string, sectionId: string): Promise<SectionContent> {
        const ttsContent = await this.ctx.content.getTTSPreparation(bookId, sectionId);
        return {
            sentences: ttsContent?.sentences || [],
            citationMarkers: ttsContent?.citationMarkers || [],
        };
    }

    /** Group raw sentences by structural root, snapped to this section's table roots. */
    private async buildGroups(bookId: string, sectionId: string, sentences: SentenceNode[]): Promise<CfiGroup[]> {
        // Table CFIs for grouping — LOCATIONS only (this needs no pixels), and
        // through the table processor's per-book memo: buildGroups runs on
        // every section load AND every prewarm, and getTableImages would
        // re-read and re-wrap every table image of the whole book each time.
        // Filtered by section to keep getParentCfi complexity at
        // O(N_sentences * N_section_tables).
        const tables = await this.tableProcessor.getTableLocations(bookId);
        const sectionTables = tables.filter(t => t.sectionId === sectionId);
        const preprocessedTableRoots = preprocessBlockRoots(sectionTables.map(t => t.cfi));
        return groupSegmentsByRoot(sentences, preprocessedTableRoots);
    }
}
