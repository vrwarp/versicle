/**
 * ReaderSidebars — the reader's sidebar mounts: TOC (with the
 * TocController and TOCPanel-local device markers), the annotation list,
 * and the search panel.
 */
import React, { memo, useCallback, useEffect, useRef } from 'react';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { useReaderCommands } from '@domains/reader/ui/ReaderCommands';
import type { SearchSession } from '@domains/search';
import type { BookMetadata } from '~types/book';
import type { DetailedSearchResult } from '~types/search';
import { useSidebarState } from '@hooks/useSidebarState';
import { TOCPanel, SearchPanel } from '../panels';
import { AnnotationList } from '../AnnotationList';
import { useTocController } from './useTocController';
import { useDeviceMarkers } from './useDeviceMarkers';

/**
 * An open panel stays mounted while pages turn (desktop layout), and the shell
 * re-renders on every one of them. Memoized with stable callbacks, a panel
 * re-renders its rows only when its own inputs change.
 */
const TocSidebar = memo(TOCPanel);
const AnnotationSidebarList = memo(AnnotationList);
const SearchSidebar = memo(SearchPanel);

export interface ReaderSidebarsProps {
  bookId: string | undefined;
  engine: ReaderEngine | null;
  bookMetadata: BookMetadata | null;
  /** The controller's reader-session search surface. */
  searchSession: SearchSession;
  /** Exact-occurrence navigation (app/reader/searchNavigation via the controller). */
  onSearchNavigate: (result: DetailedSearchResult) => void;
}

export const ReaderSidebars: React.FC<ReaderSidebarsProps> = ({
  bookId,
  engine,
  bookMetadata,
  searchSession,
  onSearchNavigate,
}) => {
  const { activeSidebar, setSidebar } = useSidebarState();
  const commands = useReaderCommands();
  const tocController = useTocController({
    bookId,
    engine,
    bookMetadata,
    isTocOpen: activeSidebar === 'toc',
  });
  const deviceMarkers = useDeviceMarkers(
    activeSidebar === 'toc' ? bookId : undefined,
    engine,
  );

  const handleTocNavigate = useCallback((href: string) => {
    // Dragnet invalidation lives INSIDE the TTS engine: the
    // DragnetGesture unit disarms on the engine's own section-index
    // change, so the TOC handler does not poke the engine.
    commands.jumpTo(href);
    setSidebar('none');
  }, [commands, setSidebar]);

  const handleHistoryNavigate = useCallback((cfi: string, endCfi?: string) => {
    if (endCfi) {
      commands.jumpToEnd(endCfi);
    } else {
      commands.jumpTo(cfi);
    }
  }, [commands]);

  const handleAnnotationNavigate = useCallback((cfi: string) => {
    commands.jumpTo(cfi);
    if (window.innerWidth < 768) setSidebar('none');
  }, [commands, setSidebar]);

  // The shell passes a new closure per render; the panel gets one identity.
  const onSearchNavigateRef = useRef(onSearchNavigate);
  useEffect(() => {
    onSearchNavigateRef.current = onSearchNavigate;
  }, [onSearchNavigate]);
  const handleSearchNavigate = useCallback((result: DetailedSearchResult) => {
    onSearchNavigateRef.current(result);
    // On a phone the panel covers the match it just navigated to.
    // Reopening it returns to the same results.
    if (window.innerWidth < 768) setSidebar('none');
  }, [setSidebar]);

  return (
    <>
      {/* TOC Sidebar (includes History) */}
      {activeSidebar === 'toc' && (
        <TocSidebar
          toc={tocController.toc}
          syntheticToc={tocController.syntheticToc}
          useSyntheticToc={tocController.useSyntheticToc}
          onUseSyntheticTocChange={tocController.onUseSyntheticTocChange}
          activeTocId={tocController.activeTocId ?? undefined}
          deviceMarkers={deviceMarkers}
          onNavigate={handleTocNavigate}
          isEnhancing={tocController.isEnhancing}
          tocProgress={tocController.tocProgress}
          onEnhanceTOC={tocController.enhanceTOC}
          bookId={bookId || ''}
          engine={engine ?? undefined}
          onHistoryNavigate={handleHistoryNavigate}
          contentLang={bookMetadata?.language}
          onClose={() => setSidebar('none')}
        />
      )}

      {/* Annotation List Overlay */}
      {activeSidebar === 'annotations' && (
        <div data-testid="reader-annotations-sidebar" className="w-64 shrink-0 bg-surface border-r border-border overflow-y-auto z-50 absolute inset-y-0 left-0 flex flex-col">
          <div className="p-4 border-b border-border">
            <h2 className="text-lg font-bold text-foreground">Annotations</h2>
          </div>
          <AnnotationSidebarList
            bookId={bookId}
            onNavigate={handleAnnotationNavigate}
          />
        </div>
      )}

      {/* Search Sidebar — exact-occurrence navigation: results carry
          charOffset/occurrence and land by CFI. */}
      {activeSidebar === 'search' && (
        <SearchSidebar
          bookId={bookId}
          session={searchSession}
          onNavigate={handleSearchNavigate}
        />
      )}
    </>
  );
};
