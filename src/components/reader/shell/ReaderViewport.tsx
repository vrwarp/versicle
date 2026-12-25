/**
 * ReaderViewport — the epub.js mount point + reader-area navigation.
 * Wheel/touch handling lives in useReaderNavigation; page-turn KEYS are
 * KeyboardShortcutService registrations (scope 'reader', yielding to
 * 'tts-active'), and the engine's iframe keydown stream feeds the same
 * service through the ONE bridge.
 */
import React, { memo } from 'react';
import { useReaderNavigation } from '@hooks/useReaderNavigation';
import { useReaderCommands, useReaderEngine } from '@domains/reader/ui/ReaderCommands';
import {
  useReaderPageTurnShortcuts,
  useReaderEngineKeyBridge,
} from '@app/shortcuts/readerShortcuts';
import { PageTurnRails } from './PageTurnRails';

export interface ReaderViewportProps {
  viewerRef: React.RefObject<HTMLDivElement | null>;
  scrollWrapperRef: React.RefObject<HTMLDivElement | null>;
  readerViewMode: 'paginated' | 'scrolled';
  /** Reading direction — mirrors the paginated page-turn rails for RTL books. */
  direction?: 'ltr' | 'rtl';
}

/**
 * Memoized: every prop is a stable ref or a string, while the shell above
 * re-renders on every page turn.
 */
export const ReaderViewport = memo<ReaderViewportProps>(function ReaderViewport({
  viewerRef,
  scrollWrapperRef,
  readerViewMode,
  direction = 'ltr',
}) {
  const commands = useReaderCommands();
  const engine = useReaderEngine();

  // Navigation handling (Touch, Wheel — scrolled mode)
  useReaderNavigation({
    readerViewMode,
    scrollWrapperRef,
    viewerRef,
  });

  // Keyboard: ArrowLeft/ArrowRight page turns (scope 'reader') + the
  // iframe keydown bridge (keys work with focus inside the book text).
  useReaderPageTurnShortcuts({
    handlePrev: commands.prevPage,
    handleNext: commands.nextPage,
    direction,
  });
  useReaderEngineKeyBridge(engine);

  return (
    <div ref={scrollWrapperRef} className="flex-1 relative min-w-0 flex flex-col items-center">
      <div
        data-testid="reader-iframe-container"
        ref={viewerRef}
        className="w-full max-w-2xl overflow-hidden px-6 md:px-8 transition-opacity duration-300 opacity-100"
        style={{ height: readerViewMode === 'paginated' ? 'calc(100% - 100px)' : '100%' }}
      />
      {/* Paginated page-turn affordance: scrolled mode turns pages by
          wheel/touch (useReaderNavigation), so the rails are paginated-only. */}
      {readerViewMode === 'paginated' && (
        <PageTurnRails
          onPrev={commands.prevPage}
          onNext={commands.nextPage}
          direction={direction}
        />
      )}
    </div>
  );
});
