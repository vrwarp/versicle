/**
 * AudioTriagePill — the "Review Bookmark" pill for dragnet audio bookmarks.
 * Confirms or discards the pending dragnet annotation; selection refinement
 * goes through the ReaderCommands registry (reachable from this out-of-tree
 * mount).
 */
import React from 'react';
import { X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useToastStore } from '@store/useToastStore';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { readerCommandsRegistry } from '@domains/reader/ui/ReaderCommands';
import { withBookText } from '../bookTextOf';
import { PillShell } from '../../ui/PillShell';
import { Button } from '../../ui/Button';

export const AudioTriagePill: React.FC = () => {
  const compass = useReaderUIStore(state => state.compass);
  const dispatchCompass = useReaderUIStore(state => state.dispatchCompass);
  const { addAnnotation, removeAnnotation } = useAnnotationStore(useShallow(state => ({
    addAnnotation: state.add,
    removeAnnotation: state.remove
  })));

  const showToast = useToastStore(state => state.showToast);

  // The machine guarantees audio-triage mode carries its annotation; this
  // guard only covers morph frames where the mode has already moved on.
  if (compass.mode !== 'audio-triage') return null;
  const target = compass.annotation;

  const onConfirmTriage = () => {
    // If the user adjusted the selection, use the new bounds.
    // Otherwise, fall back to the original annotation data.
    const refined = readerCommandsRegistry.get()?.refineSelection();

    // Mutate CRDT Store: Delete dirty dragnet, insert precise highlight
    const replace = (cfiRange: string, text: string) => {
      removeAnnotation(target.id);
      addAnnotation({
        ...target,
        cfiRange,
        text,
        type: 'highlight' // Elevate status
      });
      showToast('reader.bookmark.saved', 'success');
    };
    if (refined) withBookText(refined.cfiRange, refined.text, (text) => replace(refined.cfiRange, text));
    else replace(target.cfiRange, target.text);

    dispatchCompass({ type: 'ACTION_COMMITTED' });
  };

  const onDiscardTriage = () => {
    removeAnnotation(target.id);
    showToast('reader.bookmark.discarded', 'success', 5000, {
      label: 'common.undo',
      onAction: () => { addAnnotation(target); },
    });
    dispatchCompass({ type: 'ACTION_COMMITTED' });
  };

  return (
    <PillShell
      emphasis="strong"
      data-testid="compass-pill-triage"
      className="z-50 flex items-center justify-between w-full max-w-sm h-14 pl-4 pr-2 sm:pr-4 border-orange-500/50 animate-in fade-in slide-in-from-bottom-2"
    >
      <span className="min-w-0 text-sm leading-tight font-bold text-foreground">Review Bookmark</span>
      <div className="flex items-center shrink-0 sm:gap-2">
        <div className="flex gap-1">
          <Button variant="ghost" size="sm" className="h-11 sm:h-9" onClick={onDiscardTriage}>Discard</Button>
          <Button variant="default" size="sm" className="h-11 sm:h-9" onClick={onConfirmTriage}>Confirm</Button>
        </div>
        <div className="hidden sm:block w-px h-6 bg-border mx-1" />
        <Button
          variant="ghost"
          size="icon"
          className="rounded-full w-11 h-11 sm:w-8 sm:h-8 text-muted-foreground sm:-mr-1"
          onClick={() => dispatchCompass({ type: 'DISMISSED' })}
          aria-label="Dismiss review"
        >
          <X size={16} />
        </Button>
      </div>
    </PillShell>
  );
};
