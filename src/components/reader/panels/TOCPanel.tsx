import React, { memo, useCallback, useLayoutEffect, useRef } from 'react';
import type { NavigationItem } from '~types/book';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/Tabs';
import { Switch } from '../../ui/Switch';
import { Label } from '../../ui/Label';
import { Button } from '../../ui/Button';
import { Wand2 } from 'lucide-react';
import { cn } from '@lib/utils';
import { ReadingHistoryPanel } from '../ReadingHistoryPanel';
import { DeviceIcon } from '../DeviceIcon';
import { useTraditionalDisplay } from '../useTraditionalDisplay';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { useToastStore } from '@store/useToastStore';

/** Shown for a TOC entry whose link does not land in the book (greyed out). */
export const BROKEN_TOC_LINK_MESSAGE = 'This chapter link is broken in the book file.';

/**
 * A translated title shows the Chinese after the English, "Forgotten Ruins
 * (被遺忘的廢墟)", and one line of the sidebar ends before it. Labels with Han
 * text wrap onto a second line instead.
 */
const HAN_TEXT = /\p{Script=Han}/u;

/** Deeper TOC levels still render, flush with this level's indentation. */
const MAX_TOC_INDENT_LEVEL = 4;

export interface DeviceMarker {
    id: string;
    name: string;
    platform: string;
}

export interface TOCPanelProps {
    toc: NavigationItem[];
    syntheticToc: NavigationItem[];
    useSyntheticToc: boolean;
    onUseSyntheticTocChange: (value: boolean) => void;
    activeTocId: string | undefined;
    deviceMarkers: Record<string, DeviceMarker[]>;
    onNavigate: (href: string) => void;
    // Smart TOC enhancement
    isEnhancing: boolean;
    tocProgress: { current: number; total: number } | null;
    onEnhanceTOC: () => void;
    // History tab
    bookId: string;
    engine?: ReaderEngine;
    onHistoryNavigate: (cfi: string, endCfi?: string) => void;
    /**
     * Content language of the book (`book.language`) — applied as `lang=`
     * on TOC labels (i18n ADR §3: book-sourced text in the top document
     * carries the content language, never the UI locale).
     */
    contentLang?: string;
}

interface TocListProps extends Pick<TOCPanelProps, 'activeTocId' | 'deviceMarkers' | 'onNavigate' | 'contentLang'> {
    items: NavigationItem[];
    showEmptyHint: boolean;
}

/**
 * The chapter entries. Memoized: the panel's owner re-renders on every
 * relocation, and a long book lists hundreds or thousands of entries.
 */
const TocList = memo(function TocList({ items, showEmptyHint, activeTocId, deviceMarkers, contentLang, onNavigate }: TocListProps) {
    const showToast = useToastStore(state => state.showToast);
    // Labels follow the page into Traditional under "Force Traditional";
    // converted text needs a Traditional `lang` for matching glyph forms.
    const toDisplay = useTraditionalDisplay(contentLang);
    const displayLang = toDisplay && !/^zh[-_](tw|hk|mo|hant)/i.test(contentLang ?? '')
        ? 'zh-Hant'
        : contentLang;

    const renderTOCItem = (item: NavigationItem, index: number, level: number = 0, parentId: string = 'toc-item') => {
        // Every level renders: a five-level book (part › chapter › section ›
        // subsection) hid its sections — and the active sub-section entry —
        // behind a three-level cap. Indentation stops growing past
        // MAX_TOC_INDENT_LEVEL so deep entries keep room for their label.
        const showSubitems = !!item.subitems && item.subitems.length > 0;

        const currentId = `${parentId}-${index}`;
        const isActive = item.id === activeTocId;
        // Kept visible (the book's structure stays readable) but greyed: the
        // link points at nothing displayable. A click explains instead of
        // silently closing the sidebar on a failed jump.
        const isBroken = !!item.unresolved;

        const itemHref = item.href.split('#')[0];
        const markers = deviceMarkers[itemHref] || deviceMarkers[item.href];

        return (
            <li key={item.id}>
                <Button
                    variant="ghost"
                    data-testid={currentId}
                    data-unresolved={isBroken ? 'true' : undefined}
                    aria-disabled={isBroken || undefined}
                    title={isBroken ? BROKEN_TOC_LINK_MESSAGE : undefined}
                    className={cn(
                        "text-left w-full h-auto text-sm py-1.5 px-2 block truncate transition-colors flex items-center justify-between group font-normal",
                        isBroken
                            ? "text-muted-foreground/50 italic cursor-not-allowed hover:bg-transparent hover:text-muted-foreground/50"
                            : isActive ? "text-primary font-medium bg-accent/50" : "text-muted-foreground hover:text-primary hover:bg-accent/30"
                    )}
                    style={{ paddingLeft: `${Math.min(level, MAX_TOC_INDENT_LEVEL) * 1.0 + 0.5}rem` }}
                    onClick={() => (isBroken ? showToast(BROKEN_TOC_LINK_MESSAGE, 'info') : onNavigate(item.href))}
                >
                    <span
                        className={HAN_TEXT.test(item.label) ? 'line-clamp-2 whitespace-normal break-words' : 'truncate'}
                        lang={displayLang}
                    >
                        {toDisplay ? toDisplay(item.label.trim()) : item.label.trim()}
                    </span>
                    {markers && markers.length > 0 && (
                        <div className="flex -space-x-1 ml-2 flex-shrink-0" title={`Read by: ${markers.map(m => m.name).join(', ')}`}>
                            {markers.map(m => (
                                <div key={m.id} className="bg-background rounded-full p-0.5 border border-border shadow-sm ring-1 ring-background z-10">
                                    <DeviceIcon platform={m.platform} className="w-3 h-3 text-primary/70" />
                                </div>
                            ))}
                        </div>
                    )}
                </Button>
                {showSubitems && (
                    <ul className="space-y-1 mt-1">
                        {item.subitems!.map((subitem, subIndex) => renderTOCItem(subitem, subIndex, level + 1, currentId))}
                    </ul>
                )}
            </li>
        );
    };

    return (
        <ul className="space-y-2">
            {items.map((item, index) => renderTOCItem(item, index))}
            {showEmptyHint && (
                <li className="text-sm text-muted-foreground">No generated titles available.</li>
            )}
        </ul>
    );
});

export const TOCPanel: React.FC<TOCPanelProps> = ({
    toc,
    syntheticToc,
    useSyntheticToc,
    onUseSyntheticTocChange,
    activeTocId,
    deviceMarkers,
    onNavigate,
    isEnhancing,
    tocProgress,
    onEnhanceTOC,
    bookId,
    engine,
    onHistoryNavigate,
    contentLang
}) => {
    // A stable handler for the memoized list: the owner passes a new
    // `onNavigate` on each of its renders.
    const onNavigateRef = useRef(onNavigate);
    useLayoutEffect(() => {
        onNavigateRef.current = onNavigate;
    });
    const navigateTo = useCallback((href: string) => onNavigateRef.current(href), []);

    return (
        <div data-testid="reader-toc-sidebar" className="w-64 shrink-0 bg-surface border-r border-border z-50 absolute inset-y-0 left-0 flex flex-col">
            <Tabs defaultValue="chapters" className="w-full h-full flex flex-col">
                <div className="p-4 pb-0">
                    <TabsList className="grid w-full grid-cols-2">
                        <TabsTrigger value="chapters" data-testid="tab-chapters">Chapters</TabsTrigger>
                        <TabsTrigger value="history" data-testid="tab-history">History</TabsTrigger>
                    </TabsList>
                </div>

                <TabsContent value="chapters" className="flex-1 overflow-y-auto mt-2 min-h-0">
                    <div className="p-4 pt-0">
                        <div className="flex flex-col gap-3 mb-4 mt-2">
                            <div className="flex items-center space-x-2">
                                <Switch
                                    id="synthetic-toc-mode"
                                    checked={useSyntheticToc}
                                    onCheckedChange={onUseSyntheticTocChange}
                                />
                                <Label htmlFor="synthetic-toc-mode" className="text-sm font-medium">Generated Titles</Label>
                            </div>

                            {useSyntheticToc && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="w-full text-xs"
                                    onClick={onEnhanceTOC}
                                    disabled={isEnhancing}
                                >
                                    {isEnhancing ? (
                                        <span>Enhancing... {tocProgress ? `(${tocProgress.current}/${tocProgress.total})` : ''}</span>
                                    ) : (
                                        <>
                                            <Wand2 className="w-3 h-3 mr-2" />
                                            Enhance Titles with AI
                                        </>
                                    )}
                                </Button>
                            )}
                        </div>

                        <TocList
                            items={useSyntheticToc ? syntheticToc : toc}
                            showEmptyHint={useSyntheticToc && syntheticToc.length === 0}
                            activeTocId={activeTocId}
                            deviceMarkers={deviceMarkers}
                            contentLang={contentLang}
                            onNavigate={navigateTo}
                        />
                    </div>
                </TabsContent>

                <TabsContent value="history" className="flex-1 overflow-y-auto mt-0 min-h-0 data-[state=active]:flex data-[state=active]:flex-col">
                    <ReadingHistoryPanel
                        bookId={bookId}
                        engine={engine ?? null}
                        onNavigate={onHistoryNavigate}
                    />
                </TabsContent>
            </Tabs>
        </div>
    );
};
