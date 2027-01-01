import React, { useEffect, useState, useRef } from 'react';
import { useGenAIStore } from '@store/useGenAIStore';
import { useContentAnalysisStore } from '@store/useContentAnalysisStore';
import { useShallow } from 'zustand/react/shallow';
import { X, Copy, ChevronRight, ChevronDown, RotateCcw, Loader2, FileText } from 'lucide-react';
import { TYPE_COLORS } from '~types/content-analysis';
import type { ContentType } from '~types/content-analysis';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { useToastStore } from '@store/useToastStore';
import { bookContent } from '@data/repos/bookContent';
import type { TableImage } from '~types/cache';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useImportController } from '@app/library/useImportController';
import { ContentAnalysisReport } from './ContentAnalysisReport';
import { formatBytes } from '@kernel/locale/format';
import { useConfirm } from '../ui/ConfirmDialog';

const NO_SECTIONS: ReturnType<typeof useContentAnalysisStore.getState>['sections'] = {};

interface ContentAnalysisLegendProps {
    engine?: ReaderEngine | null;
}

export const ContentAnalysisLegend: React.FC<ContentAnalysisLegendProps> = ({ engine }) => {
    const { isDebugModeEnabled, setDebugModeEnabled } = useGenAIStore(
        useShallow((state) => ({
            isDebugModeEnabled: state.isDebugModeEnabled,
            setDebugModeEnabled: state.setDebugModeEnabled,
        }))
    );

    const [cfiInput, setCfiInput] = useState('');
    const [mergedContent, setMergedContent] = useState('');
    // Each typed CFI starts its own display(); only the latest may fill the text.
    const cfiRequest = useRef(0);
    const [isExpanded, setIsExpanded] = useState(true);
    const [isReportOpen, setIsReportOpen] = useState(false);
    const showToast = useToastStore(state => state.showToast);
    const importController = useImportController();
    const confirm = useConfirm();
    const [isReprocessing, setIsReprocessing] = useState(false);

    // Table Images Carousel State
    const [tableImages, setTableImages] = useState<TableImage[]>([]);

    // Use a ref to track generated URLs so we can clean them up without state updates on unmount
    const generatedUrls = useRef<Record<string, string>>({});
    // State for rendering
    const [imageUrls, setImageUrls] = useState<Record<string, string>>({});

    // Highlight state
    const [highlightedCfi, setHighlightedCfi] = useState<string | null>(null);

    const currentBookId = useReaderUIStore(state => state.currentBookId);
    // The legend is always mounted in the reader; it follows the analysis store
    // only while debug mode shows it.
    const sections = useContentAnalysisStore(state => isDebugModeEnabled ? state.sections : NO_SECTIONS);

    // OPTIMIZATION: Pre-compute table adaptations for the current book to O(1) map.
    // This prevents an O(N_sections * M_adaptations) nested loop on every render of the table images array.
    const tableAdaptationsMap = React.useMemo(() => {
        const map = new Map<string, string>();
        if (!currentBookId) return map;
        const prefix = `${currentBookId}/`;
        for (const [key, section] of Object.entries(sections)) {
            if (key.startsWith(prefix) && section.tableAdaptations) {
                for (const adaptation of section.tableAdaptations) {
                    map.set(adaptation.rootCfi, adaptation.text);
                }
            }
        }
        return map;
    }, [currentBookId, sections]);

    // Helper to clear URLs
    const clearUrls = () => {
        Object.values(generatedUrls.current).forEach(url => URL.revokeObjectURL(url));
        generatedUrls.current = {};
    };

    // Load Table Images and Manage Blob URLs
    useEffect(() => {
        if (!isDebugModeEnabled || !currentBookId) {
            // Clean up when disabled or switching books
            // We can't clear state synchronously if this effect was triggered by render,
            // but we can ensure we don't leak URLs.
            // Since the component returns null when !isDebugModeEnabled, the UI is hidden anyway.
            // But to be safe and avoid stale state if re-enabled:
            clearUrls();
            return;
        }

        let isMounted = true;

        const loadTables = async () => {
            // Clear previous URLs before loading new ones to avoid leaks during rapid switching
            clearUrls();
            // We can't easily reset tableImages here without causing a flash or extra render,
            // but since we just cleared URLs, the old images won't render anyway (or will break).
            // Ideally we would setTableImages([]) but we want to avoid the lint error.
            // Let's rely on the fact that we replace the state below.

            try {
                const images = await bookContent.getTableImages(currentBookId);
                if (isMounted && images) {
                    setTableImages(images);

                    // Generate new
                    const newUrls: Record<string, string> = {};
                    images.forEach(img => {
                        const url = URL.createObjectURL(img.imageBlob);
                        newUrls[img.id] = url;
                        generatedUrls.current[img.id] = url;
                    });

                    setImageUrls(newUrls);
                }
            } catch (e) {
                console.error("Failed to load table images for debug", e);
            }
        };
        loadTables();

        return () => {
            isMounted = false;
            // We don't clear URLs on unmount of the effect immediately if we want to keep them while mounted.
            // But if bookId changes, we DO want to clear.
            // The cleanup function runs before the next effect run.
            // So if bookId changes, this runs, then the new effect run calls loadTables which calls clearUrls again.
            // Duplicate clear is fine.
        };
    }, [isDebugModeEnabled, currentBookId]);

    // Cleanup URLs on final unmount
    useEffect(() => {
        return () => {
            clearUrls();
        };
    }, []);


    // Listen for selection changes in the reader (engine event bus)
    useEffect(() => {
        if (!engine || !isDebugModeEnabled) return;

        return engine.subscribe((event) => {
            if (event.type !== 'selected') return;
            cfiRequest.current++;
            setCfiInput(event.cfiRange);
            setMergedContent(event.range.toString());
        });
    }, [engine, isDebugModeEnabled]);

    const handleCfiChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const newCfi = e.target.value;
        setCfiInput(newCfi);
        const request = ++cfiRequest.current;

        if (!engine || !newCfi) return;

        try {
            // Display the location
            await engine.display(newCfi);
            // A newer CFI (or a selection) has replaced this one meanwhile.
            if (request !== cfiRequest.current) return;

            // Try to select it visually
            const range = engine.getRenderedRange(newCfi);
            if (range) {
                setMergedContent(range.toString());

                // The reader renders inside iframes, so the selection has to be
                // set on a content view's own window, not the main window's.
                const contents = engine.getContentViews();
                if (contents && contents.length > 0) {
                    // Try every content view rather than working out which one owns the range
                    contents.forEach((content) => {
                        const contentDoc = content.document;
                        const contentWin = content.window;
                        if (contentDoc && contentWin) {
                            try {
                                const sel = contentWin.getSelection();
                                sel?.removeAllRanges();
                                sel?.addRange(range);
                            } catch {
                                // Ignore mismatch errors
                            }
                        }
                    });
                }
            }
        } catch (error) {
            // Invalid CFI or other error
            console.warn("Invalid CFI entered", error);
        }
    };

    const copyContent = () => {
        if (!mergedContent) return;
        navigator.clipboard.writeText(mergedContent).then(() => {
            showToast('Content copied to clipboard', 'success');
        }).catch(() => showToast('reader.debug.copyFailed', 'error'));
    };

    const copyCfi = () => {
        if (!cfiInput) return;
        navigator.clipboard.writeText(cfiInput).then(() => {
            showToast('CFI copied to clipboard', 'success');
        }).catch(() => showToast('reader.debug.copyFailed', 'error'));
    };

    const jumpToTable = (cfi: string) => {
        engine?.display(cfi);
        setCfiInput(cfi);
        setHighlightedCfi(cfi);
    };

    // Manage highlight lifecycle (manager 'debug' layer, temp class)
    useEffect(() => {
        if (!engine || !highlightedCfi) return;
        const highlights = engine.highlights;

        highlights.add('debug', highlightedCfi, {
            className: 'temp-table-highlight',
            onClick: null,
            styles: {
                fill: 'yellow',
                backgroundColor: 'rgba(255, 255, 0, 0.3)',
                fillOpacity: '0.3',
                mixBlendMode: 'multiply'
            },
        });

        return () => {
            highlights.remove('debug', highlightedCfi);
        };
    }, [engine, highlightedCfi]);

    const handleReprocess = async () => {
        if (!currentBookId) return;
        if (!(await confirm({ titleKey: 'reader.reprocess.title', bodyKey: 'reader.reprocess.body', confirmKey: 'common.continue' }))) {
            return;
        }

        setIsReprocessing(true);
        try {
            // Through the ImportOrchestrator queue (mutex-guarded).
            await importController.reprocessBook(currentBookId);
            window.location.reload();
        } catch (e) {
            console.error("Reprocessing failed", e);
            showToast("Reprocessing failed. Try again.", 'error');
            setIsReprocessing(false);
        }
    };

    if (!isDebugModeEnabled) return null;

    return (
        <div className="fixed bottom-[calc(5rem+var(--safe-area-inset-bottom))] left-[calc(1rem+var(--safe-area-inset-left))] z-50 bg-background/95 backdrop-blur-sm border rounded-lg shadow-lg p-3 text-xs w-72 max-h-[80vh] overflow-y-auto flex flex-col gap-3 transition-all duration-300">
            <div className="flex items-center justify-between border-b pb-2">
                <button
                    onClick={() => setIsExpanded(!isExpanded)}
                    className="flex items-center gap-1 font-semibold hover:text-primary"
                    aria-expanded={isExpanded}
                    aria-label="GenAI Debug Panel"
                >
                    {isExpanded ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                    GenAI Debug Panel
                </button>
                <button
                    onClick={() => setDebugModeEnabled(false)}
                    className="flex items-center justify-center hover:bg-muted rounded p-0.5 [@media(hover:none)]:h-11 [@media(hover:none)]:w-11"
                    aria-label="Close debug legend"
                >
                    <X className="h-4 w-4" />
                </button>
            </div>

            {isExpanded && (
                <div className="space-y-4">
                    {/* Reprocess Action */}
                    <div className="flex items-center justify-between bg-muted/50 p-2 rounded">
                        <span className="font-semibold text-muted-foreground">Actions</span>
                        <div className="flex gap-1">
                            <button
                                onClick={() => setIsReportOpen(true)}
                                className="flex items-center gap-1 px-2 py-1 bg-secondary text-secondary-foreground rounded hover:bg-secondary/80 text-[10px]"
                                title="View Content Analysis Report"
                                aria-label="View Content Analysis Report"
                            >
                                <FileText className="h-3 w-3" aria-hidden="true" />
                                Report
                            </button>
                            <button
                                onClick={handleReprocess}
                                disabled={isReprocessing}
                                className="flex items-center gap-1 px-2 py-1 bg-primary text-primary-foreground rounded hover:bg-primary/90 disabled:opacity-50 text-[10px]"
                                aria-label={isReprocessing ? "Reprocessing Book..." : "Reprocess Book"}
                            >
                                {isReprocessing ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-3 w-3" aria-hidden="true" />}
                                Reprocess
                            </button>
                        </div>
                    </div>

                    {/* CFI Debugger */}
                    <div className="space-y-2">
                        <div className="flex flex-col gap-1">
                            <label htmlFor="debug-cfi" className="text-[10px] uppercase text-muted-foreground font-bold">Current CFI</label>
                            <div className="flex gap-1">
                                <input
                                    id="debug-cfi"
                                    autoCapitalize="none"
                                    autoComplete="off"
                                    spellCheck={false}
                                    type="text"
                                    value={cfiInput}
                                    onChange={handleCfiChange}
                                    placeholder="epubcfi(...)"
                                    className="flex-1 min-w-0 bg-muted p-1 rounded border border-input text-[10px] font-mono"
                                />
                                <button onClick={copyCfi} disabled={!cfiInput} className="p-1 hover:bg-accent rounded disabled:opacity-50" title="Copy CFI" aria-label="Copy CFI">
                                    <Copy className="h-3 w-3" aria-hidden="true" />
                                </button>
                            </div>
                        </div>

                        <div className="flex flex-col gap-1">
                            <label htmlFor="debug-selection" className="text-[10px] uppercase text-muted-foreground font-bold">Selected Text</label>
                            <div className="relative">
                                <textarea
                                    id="debug-selection"
                                    readOnly
                                    value={mergedContent}
                                    className="w-full h-20 bg-muted p-1 rounded border border-input text-[10px] resize-none"
                                />
                                <button
                                    onClick={copyContent}
                                    disabled={!mergedContent}
                                    className="absolute top-1 right-1 p-1 bg-background/80 hover:bg-accent rounded shadow-sm"
                                    title="Copy Content"
                                    aria-label="Copy Content"
                                >
                                    <Copy className="h-3 w-3" aria-hidden="true" />
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Table Images Carousel */}
                    {tableImages.length > 0 && (
                        <div className="space-y-1.5 pt-2 border-t">
                            <div className="text-[10px] uppercase text-muted-foreground font-bold mb-1">
                                Table Images ({tableImages.length})
                            </div>
                            <div className="flex gap-2 overflow-x-auto pb-2 snap-x">
                                {tableImages.map((img) => {
                                    if (!imageUrls[img.id]) return null;

                                    // Fetch pre-computed adaptation text in O(1)
                                    const adaptationText = tableAdaptationsMap.get(img.cfi) || '';

                                    return (
                                        <div key={img.id} className="snap-start shrink-0 w-32 flex flex-col gap-1">
                                            <div className="aspect-video bg-muted rounded overflow-hidden relative group">
                                                <img
                                                    src={imageUrls[img.id]}
                                                    alt="Table snapshot"
                                                    className="w-full h-full object-cover"
                                                />
                                                {/* Hover-only on purpose, touch included: this overlay
                                                    covers the WHOLE snapshot, so showing it wherever
                                                    hover is unavailable would hide every picture. It
                                                    stays tappable while transparent. */}
                                                <button
                                                    onClick={() => jumpToTable(img.cfi)}
                                                    className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 flex items-center justify-center text-white font-bold transition-opacity"
                                                    aria-label={`Jump to table at ${img.cfi}`}
                                                >
                                                    JUMP
                                                </button>
                                            </div>
                                            <div className="text-[9px] font-mono truncate text-muted-foreground" title={img.cfi}>
                                                {img.cfi}
                                            </div>
                                            <div className="flex justify-between items-center text-[9px] text-muted-foreground">
                                                <span>{formatBytes(img.imageBlob.size)}</span>
                                            </div>
                                            {adaptationText && (
                                                <div className="mt-1 p-1 bg-muted/50 rounded border border-border/50 text-[8px] max-h-16 overflow-y-auto leading-tight" title={adaptationText}>
                                                    {adaptationText}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Legend */}
                    <div className="space-y-1.5 pt-2 border-t">
                        <div className="text-[10px] uppercase text-muted-foreground font-bold mb-1">Content Types</div>
                        {(Object.entries(TYPE_COLORS) as [ContentType, string][]).map(([type, color]) => (
                            <div key={type} className="flex items-center gap-2">
                                <div
                                    className="w-3 h-3 rounded-sm border border-foreground/20"
                                    style={{ backgroundColor: color }}
                                />
                                <span className="capitalize">{type}</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            <ContentAnalysisReport
                isOpen={isReportOpen}
                onClose={() => setIsReportOpen(false)}
                engine={engine}
            />
        </div>
    );
};
