/**
 * ImportJumpPrompt — the "Resume from Reading List?" flow.
 *
 * A book imported via the reading list carries a percentage but no CFI;
 * on first open the prompt offers to jump there. The check runs inside the
 * controller's onLocationChange (returning true suppresses progress
 * saving for that relocation); the dialog handles confirm/cancel, the
 * deferred jump once the location registry generates, and the 2-minute
 * safety timeout.
 */
import React, { useEffect, useRef, useState, useCallback } from 'react';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import type { BookMetadata } from '~types/book';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { useToastStore } from '@store/useToastStore';
import { BackButtonPriority } from '@store/useBackNavigationStore';
import { useNavigationGuard } from '@hooks/useNavigationGuard';
import { Dialog } from '../../ui/Dialog';
import { Button } from '../../ui/Button';
import { createLogger } from '@lib/logger';

const logger = createLogger('ImportJumpPrompt');

export interface ImportJumpApi {
  /**
   * The onLocationChange gate: prompts once per session when the book has
   * imported progress but no saved CFI and the position is effectively the
   * start. Returns true when the prompt took over (skip saving progress).
   */
  checkImportJump: (percentage: number) => boolean;
  /** The dialog element the shell mounts. */
  dialog: React.ReactNode;
}

export function useImportJumpPrompt(opts: {
  bookId: string | undefined;
  engine: ReaderEngine | null;
  areLocationsReady: boolean;
  bookMetadata: BookMetadata | null;
}): ImportJumpApi {
  const { bookId, engine, areLocationsReady, bookMetadata } = opts;

  const [showImportJumpDialog, setShowImportJumpDialog] = useState(false);
  // Tracks if we are waiting for the engine to finish generating locations to perform a jump
  const [isWaitingForJump, setIsWaitingForJump] = useState(false);
  const [importJumpTarget, setImportJumpTarget] = useState(0);
  const hasPromptedForImport = useRef(false);
  const metadataRef = useRef<BookMetadata | null>(null);
  useEffect(() => {
    metadataRef.current = bookMetadata;
  }, [bookMetadata]);

  // "Once per session" is once per BOOK: `/read/A` -> `/read/B` reuses the
  // reader's elements, and book A's answer must not stand for book B.
  useEffect(() => {
    hasPromptedForImport.current = false;
  }, [bookId]);

  const checkImportJump = useCallback((percentage: number): boolean => {
    // If we have metadata, no saved CFI (never opened), but have progress
    // (from import), and haven't prompted yet. And current position is
    // effectively start.
    const meta = metadataRef.current as { currentCfi?: string; progress?: number } | null | undefined;
    const importedProgress = meta?.progress ?? 0;
    if (meta && !meta.currentCfi && importedProgress > 0 && !hasPromptedForImport.current && bookId) {
      // We only trigger if we are at the start (percentage ~0)
      if (percentage < 0.01) {
        setImportJumpTarget(importedProgress);
        setShowImportJumpDialog(true);
        hasPromptedForImport.current = true;
        // SKIP SAVING PROGRESS this time to avoid overwriting the imported progress with 0
        return true;
      }
    }
    hasPromptedForImport.current = true; // Ensure we only check once per session
    return false;
  }, [bookId]);

  // Rounded for people: a book barely started is 1%, not 0%.
  const targetPercent = Math.max(1, Math.round(importJumpTarget * 100));

  /** Closes the dialog and lands on the target; a miss is always reported. */
  const performJump = useCallback(async (activeEngine: ReaderEngine) => {
    setIsWaitingForJump(false);
    setShowImportJumpDialog(false);
    try {
      const cfi = activeEngine.locations.cfiFromPercentage(importJumpTarget);
      if (!cfi) throw new Error('No location for the imported percentage');
      // Progress saving happens via the subsequent onLocationChange
      await activeEngine.display(cfi);
    } catch (e) {
      logger.error('Jump failed', e);
      useToastStore.getState().showToast(
        { key: 'reader.importJump.failed', params: { percent: targetPercent } },
        'error',
      );
    }
  }, [importJumpTarget, targetPercent]);

  const handleJumpConfirm = () => {
    if (areLocationsReady && engine) {
      void performJump(engine);
    } else {
      // Keep dialog open but change UI to loading
      setIsWaitingForJump(true);
    }
  };

  const handleJumpCancel = useCallback(() => {
    setShowImportJumpDialog(false);
    setIsWaitingForJump(false);
    // Explicitly save the position on screen (0) to mark as "started". The
    // prompt withheld the save of the relocation it opened on, so the store
    // has no place for this book yet: it has to come from the engine. Without
    // it, the same question returned on every later open.
    const location = engine?.currentLocation();
    if (bookId && location) {
      // updateLocation handles saving to Yjs
      useReadingStateStore.getState().updateLocation(bookId, location.startCfi, location.percentage);
    }
  }, [bookId, engine]);

  // Back answers the open prompt instead of leaving the book.
  useNavigationGuard(handleJumpCancel, BackButtonPriority.MODAL, showImportJumpDialog);

  // Watch for locations to become ready if waiting
  useEffect(() => {
    // If we are waiting, and the capability arrives... (deferred a
    // microtask so the jump + state transitions never run synchronously
    // inside the effect, avoiding a cascading render.)
    if (!(isWaitingForJump && areLocationsReady && engine)) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void performJump(engine);
    });
    return () => {
      cancelled = true;
    };
  }, [isWaitingForJump, areLocationsReady, engine, performJump]);

  // Timeout safety for jump wait
  useEffect(() => {
    let timeout: NodeJS.Timeout;
    if (isWaitingForJump) {
      timeout = setTimeout(() => {
        setIsWaitingForJump(false);
        setShowImportJumpDialog(false);
        useToastStore.getState().showToast(
          { key: 'reader.importJump.timeout', params: { percent: targetPercent } },
          'error',
        );
      }, 120000); // 2 minutes timeout
    }
    return () => clearTimeout(timeout);
  }, [isWaitingForJump, targetPercent]);

  const dialog = (
    <Dialog
      isOpen={showImportJumpDialog}
      onClose={handleJumpCancel}
      title={isWaitingForJump ? 'Locating...' : 'Resume from Reading List?'}
      description={
        isWaitingForJump
          ? 'Please wait while we calculate the page position...'
          : `This book has progress saved in your reading list (${targetPercent}%). Would you like to jump to this location?`
      }
      footer={
        <>
          <Button variant="ghost" onClick={handleJumpCancel}>
            {isWaitingForJump ? 'Cancel' : 'No, start from beginning'}
          </Button>
          <Button onClick={handleJumpConfirm} disabled={isWaitingForJump}>
            {isWaitingForJump ? 'Calculating...' : 'Yes, jump to location'}
          </Button>
        </>
      }
    />
  );

  return { checkImportJump, dialog };
}
