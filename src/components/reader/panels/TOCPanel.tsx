import React, { memo, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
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
    /** Escape inside the panel closes it. */
    onClose?: () => void;
}

interface TocListProps extends Pick<TOCPanelProps, 'activeTocId' | 'deviceMarkers' | 'onNavigate' | 'contentLang'> {
    items: NavigationItem[];
    /** Shown when there are no items. */
    emptyHint: string;
}

/**
 * The chapter entries. Memoized: the panel's owner re-renders on every
 * relocation, and a long book lists hundreds or thousands of entries.
 */
const TocList = memo(function TocList({ items, emptyHint, activeTocId, deviceMarkers, contentLang, onNavigate }: TocListProps) {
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
        const label = toDisplay ? toDisplay(item.label.trim()) : item.label.trim();
        const readBy = markers?.length ? `Read by: ${markers.map(m => m.name).join(', ')}` : undefined;

        return (
            <li key={item.id}>
                <Button
                    variant="ghost"
                    data-testid={currentId}
                    data-unresolved={isBroken ? 'true' : undefined}
                    aria-current={isActive ? 'location' : undefined}
                    aria-disabled={isBroken || undefined}
                    title={isBroken ? BROKEN_TOC_LINK_MESSAGE : label}
                    className={cn(
                        "text-left w-full h-auto min-h-9 pointer-coarse:min-h-11 text-sm py-1.5 px-2 whitespace-normal transition-colors flex items-center justify-between group font-normal",
                        isBroken
                            ? "text-muted-foreground/50 italic cursor-not-allowed hover:bg-transparent hover:text-muted-foreground/50"
                            : isActive ? "text-primary font-medium bg-accent/50" : "text-muted-foreground hover:text-primary hover:bg-accent/30"
                    )}
                    style={{ paddingLeft: `${Math.min(level, MAX_TOC_INDENT_LEVEL) * 1.0 + 0.5}rem` }}
                    onClick={() => (isBroken ? showToast(BROKEN_TOC_LINK_MESSAGE, 'info') : onNavigate(item.href))}
                >
                    <span className="min-w-0 line-clamp-3 break-words" lang={displayLang}>{label}</span>
                    {readBy && (
                        <div className="flex -space-x-1 ml-2 flex-shrink-0" role="img" aria-label={readBy} title={readBy}>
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
            {items.length === 0 && (
                <li className="text-sm text-muted-foreground">{emptyHint}</li>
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
    contentLang,
    onClose
}) => {
    const panelRef = useRef<HTMLDivElement>(null);
    const clickedByPointer = useRef(false);

    // Keyboard and screen-reader users land in the panel when it opens and
    // go back to its button when it closes. Focus that already moved to some
    // other control (another header button) is left where it is, and so is
    // focus after a mouse or touch pick: Space must stay play/pause there.
    useEffect(() => {
        panelRef.current?.focus({ preventScroll: true });
        return () => {
            if (clickedByPointer.current) return;
            if (document.activeElement && document.activeElement !== document.body) return;
            document.querySelector<HTMLElement>('[data-testid="reader-toc-button"]')?.focus({ preventScroll: true });
        };
    }, []);

    // A stable handler for the memoized list: the owner passes a new
    // `onNavigate` on each of its renders.
    const onNavigateRef = useRef(onNavigate);
    useLayoutEffect(() => {
        onNavigateRef.current = onNavigate;
    });
    const navigateTo = useCallback((href: string) => onNavigateRef.current(href), []);

    const emptyHint = useSyntheticToc
        ? 'No generated titles available.'
        : engine
            ? 'This book has no table of contents. Turn the pages or use search to find your place.'
            : 'Loading chapters...';

    // Opens the list at the current chapter: in a long book it is far below
    // the first screen. Runs whenever the list mounts (panel opened, or back
    // from the History tab). Sets scrollTop directly because scrollIntoView
    // would also move the reader behind the panel.
    const revealedList = useRef<HTMLDivElement | null>(null);
    const revealActiveItem = useCallback((list: HTMLDivElement | null) => {
        // A repeated ref call for the same list must not undo the reader's own scrolling.
        if (!list || list === revealedList.current) return;
        revealedList.current = list;
        const active = list.querySelector('[aria-current]');
        if (!active) return;
        const listBox = list.getBoundingClientRect();
        const activeBox = active.getBoundingClientRect();
        if (activeBox.bottom > listBox.bottom) {
            list.scrollTop += activeBox.top - listBox.top - list.clientHeight / 2;
        }
    }, []);

    return (
        <div
            ref={panelRef}
            tabIndex={-1}
            // A click made with Enter or Space reports detail 0.
            onClickCapture={(event) => { clickedByPointer.current = event.detail > 0; }}
            role="region"
            aria-label="Table of contents and history"
            onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.defaultPrevented || !onClose) return;
                // Closing the panel is all this Escape does (not "stop audio" too).
                event.stopPropagation();
                onClose();
            }}
            data-testid="reader-toc-sidebar"
            className="w-64 shrink-0 bg-surface border-r border-border z-50 absolute inset-y-0 left-0 flex flex-col outline-none"
        >
            <Tabs defaultValue="chapters" className="w-full h-full flex flex-col">
                <div className="p-4 pb-0">
                    <TabsList className="grid w-full grid-cols-2">
                        <TabsTrigger value="chapters" data-testid="tab-chapters">Chapters</TabsTrigger>
                        <TabsTrigger value="history" data-testid="tab-history">History</TabsTrigger>
                    </TabsList>
                </div>

                <TabsContent ref={revealActiveItem} value="chapters" className="flex-1 overflow-y-auto mt-2 min-h-0">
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

                            {(useSyntheticToc || isEnhancing) && (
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
                            emptyHint={emptyHint}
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
