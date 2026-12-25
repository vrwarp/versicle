import React, { useMemo, useState } from 'react';
import { useContentAnalysisStore } from '@store/useContentAnalysisStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useBook } from '@store/libraryViewStore';
import { useTraditionalDisplay } from './useTraditionalDisplay';
import { Dialog } from '../ui/Dialog';
import { Button } from '../ui/Button';
import { TYPE_COLORS, type ContentType } from '~types/content-analysis';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { ChevronRight, ChevronDown } from 'lucide-react';
import type { NavigationItem } from '~types/book';

interface ContentAnalysisReportProps {
    isOpen: boolean;
    onClose: () => void;
    engine?: ReaderEngine | null;
}

interface ReportBodyProps extends Pick<ContentAnalysisReportProps, 'onClose' | 'engine'> {
    filterType: ContentType | 'all';
    setFilterType: (type: ContentType | 'all') => void;
    expandedSections: Set<string>;
    setExpandedSections: (sections: Set<string>) => void;
}

/**
 * Mounted only while the dialog shows, so a closed report neither follows the
 * analysis store nor rebuilds its section list.
 */
const ReportBody: React.FC<ReportBodyProps> = ({ onClose, engine, filterType, setFilterType, expandedSections, setExpandedSections }) => {
    const sections = useContentAnalysisStore(state => state.sections);
    // Scoped selectors: a bare useReaderUIStore() call would re-render this
    // panel on every UI-store change (compass, immersive mode, section title
    // churn) while mounted.
    const currentBookId = useReaderUIStore(state => state.currentBookId);
    const toc = useReaderUIStore(state => state.toc);
    // Section titles are book text, so they carry the content language.
    const contentLang = useBook(currentBookId)?.language;
    // Under "Force Traditional" they follow the page, with a Traditional `lang`.
    const toDisplay = useTraditionalDisplay(contentLang);
    const displayLang = toDisplay && !/^zh[-_](tw|hk|mo|hant)/i.test(contentLang ?? '')
        ? 'zh-Hant'
        : contentLang;

    const analysisData = useMemo(() => {
        if (!currentBookId) return [];

        const prefix = `${currentBookId}/`;
        const result = Object.entries(sections)
            .filter(([key]) => key.startsWith(prefix))
            .map(([key, analysis]) => {
                const sectionId = key.substring(prefix.length);
                return {
                    sectionId,
                    ...analysis
                };
            });

        // Insert order is not meaningful; sortedSections below orders by TOC position.
        return result;
    }, [sections, currentBookId]);

    // Resolve titles and sort
    const sortedSections = useMemo(() => {
        // The position counts nested entries too: the chapters of one part share
        // their parent's index, and sorting them by file name puts 第三章 before
        // 第二章.
        const flatten = (items: NavigationItem[]): NavigationItem[] =>
            items.flatMap(item => [item, ...flatten(item.subitems ?? [])]);
        const entries = flatten(toc);
        const findTitleAndOrder = (id: string): { title: string, order: number } | null => {
            // Check if href matches id (ignoring hash if id has none, or exact match)
            const sectionPath = id.split('#')[0];
            const order = entries.findIndex(item => item.href === id || item.href.split('#')[0] === sectionPath);
            return order === -1 ? null : { title: entries[order].label, order };
        };

        const enriched = analysisData.map(section => {
             const found = findTitleAndOrder(section.sectionId);
             const title = section.title || found?.title;
             return {
                 ...section,
                 displayTitle: title ? (toDisplay?.(title) ?? title) : section.sectionId,
                 order: found?.order ?? Infinity
             };
        });

        // Sort by order, then by ID
        return enriched.sort((a, b) => {
            if (a.order !== b.order) return a.order - b.order;
            return a.sectionId.localeCompare(b.sectionId);
        });
    }, [analysisData, toc, toDisplay]);

    const filteredSections = useMemo(() => {
        return sortedSections.map(section => {
            const hasReference = !!section.referenceStartCfi;

            return {
                ...section,
                hasMatches: filterType === 'all' || (filterType === 'reference' && hasReference)
            };
        }).filter(s => s.hasMatches && s.referenceStartCfi);
    }, [sortedSections, filterType]);

    const totalCount = useMemo(() => {
        return filteredSections.length;
    }, [filteredSections]);

    const toggleSection = (sectionId: string) => {
        const newSet = new Set(expandedSections);
        if (newSet.has(sectionId)) {
            newSet.delete(sectionId);
        } else {
            newSet.add(sectionId);
        }
        setExpandedSections(newSet);
    };

    const handleJump = (cfi: string) => {
        if (engine) {
            engine.display(cfi);
            onClose();
        }
    };

    return (
        <div className="flex flex-col h-full gap-4 overflow-hidden">
            {/* Header Stats & Filters */}
            <div className="flex flex-col gap-2 shrink-0">
                <div className="text-sm text-muted-foreground">
                    Found <span className="font-bold text-foreground">{totalCount}</span> {totalCount === 1 ? 'item' : 'items'} in <span className="font-bold text-foreground">{filteredSections.length}</span> {filteredSections.length === 1 ? 'section' : 'sections'}.
                </div>
                <div className="flex flex-wrap gap-2">
                    <Button
                        variant={filterType === 'all' ? "default" : "outline"}
                        size="sm"
                        onClick={() => setFilterType('all')}
                        aria-pressed={filterType === 'all'}
                    >
                        All
                    </Button>
                    {(Object.keys(TYPE_COLORS) as ContentType[]).map(type => (
                         <Button
                            key={type}
                            variant={filterType === type ? "default" : "outline"}
                            size="sm"
                            onClick={() => setFilterType(type)}
                            aria-pressed={filterType === type}
                            className="capitalize"
                            style={filterType === type ? { backgroundColor: TYPE_COLORS[type], color: '#000' } : { borderColor: TYPE_COLORS[type] }}
                        >
                            {type}
                        </Button>
                    ))}
                </div>
            </div>
            {/* Content List */}
            <div className="flex-1 overflow-y-auto border rounded-md bg-muted/20 p-2 space-y-2">
                {filteredSections.length === 0 ? (
                    <div className="flex items-center justify-center h-full text-center p-4 text-muted-foreground">
                        {analysisData.length === 0
                            ? 'This book has not been analyzed yet. Analysis runs as you listen with AI features on.'
                            : 'No reference sections were detected in this book.'}
                    </div>
                ) : (
                    filteredSections.map(section => (
                        <div key={section.sectionId} className="border rounded bg-card overflow-hidden">
                            <button
                                onClick={() => toggleSection(section.sectionId)}
                                className="w-full flex items-center justify-between p-3 hover:bg-accent/50 transition-colors text-left"
                                aria-expanded={expandedSections.has(section.sectionId)}
                                aria-label={`Section ${section.displayTitle}`}
                            >
                                <div className="flex items-center gap-2 font-medium min-w-0">
                                    {expandedSections.has(section.sectionId) ? <ChevronDown className="w-4 h-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="w-4 h-4 shrink-0" aria-hidden="true" />}
                                    <span className="truncate" lang={displayLang} title={section.displayTitle}>{section.displayTitle}</span>
                                </div>
                                <span className="text-xs bg-muted px-2 py-1 rounded-full text-muted-foreground shrink-0">
                                    1 item
                                </span>
                            </button>
                            {expandedSections.has(section.sectionId) && section.referenceStartCfi && (
                                <div className="border-t divide-y bg-background/50">
                                    <button
                                        onClick={() => handleJump(section.referenceStartCfi!)}
                                        className="w-full flex items-center justify-between p-2 pl-8 hover:bg-accent transition-colors text-xs group"
                                        aria-label={`Jump to reference start for ${section.displayTitle}`}
                                    >
                                        <div className="flex items-center gap-2 shrink-0">
                                            <div
                                                className="w-2 h-2 rounded-full shrink-0"
                                                style={{ backgroundColor: TYPE_COLORS['reference'] }}
                                            />
                                            <span className="capitalize font-mono text-muted-foreground">reference start</span>
                                        </div>
                                        <span className="font-mono text-[10px] text-muted-foreground/50 truncate min-w-0 max-w-[200px] group-hover:text-foreground">
                                            {section.referenceStartCfi}
                                        </span>
                                    </button>
                                </div>
                            )}
                        </div>
                    ))
                )}
            </div>
        </div>
    );
};

export const ContentAnalysisReport: React.FC<ContentAnalysisReportProps> = ({ isOpen, onClose, engine }) => {
    // Held here so both survive closing and reopening the dialog.
    const [filterType, setFilterType] = useState<ContentType | 'all'>('all');
    const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set());

    return (
        <Dialog
            isOpen={isOpen}
            onClose={onClose}
            title="Content Analysis Report"
            className="max-w-3xl h-[80vh] flex flex-col"
            contentClassName="flex-1 overflow-hidden flex flex-col mb-0"
            description="Overview of detected content types for the entire book."
        >
            <ReportBody
                onClose={onClose}
                engine={engine}
                filterType={filterType}
                setFilterType={setFilterType}
                expandedSections={expandedSections}
                setExpandedSections={setExpandedSections}
            />
        </Dialog>
    );
};
