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
    };
    if (refined) withBookText(refined.cfiRange, refined.text, (text) => replace(refined.cfiRange, text));
    else replace(target.cfiRange, target.text);

    dispatchCompass({ type: 'ACTION_COMMITTED' });
  };

  const onDiscardTriage = () => {
    removeAnnotation(target.id);
    dispatchCompass({ type: 'ACTION_COMMITTED' });
  };

  return (
    <PillShell
      emphasis="strong"
      data-testid="compass-pill-triage"
      className="z-50 flex items-center justify-between w-full max-w-sm h-14 px-4 border-orange-500/50 animate-in fade-in slide-in-from-bottom-2"
    >
      <span className="text-sm font-bold text-orange-500">Review Bookmark</span>
      <div className="flex items-center gap-2">
        <div className="flex gap-1">
          <Button variant="ghost" size="sm" onClick={onDiscardTriage}>Discard</Button>
          <Button variant="default" size="sm" onClick={onConfirmTriage}>Confirm</Button>
        </div>
        <div className="w-px h-6 bg-border mx-1" />
        <Button
          variant="ghost"
          size="icon"
          className="rounded-full w-8 h-8 text-muted-foreground mr-[-4px]"
          onClick={() => dispatchCompass({ type: 'DISMISSED' })}
          aria-label="Dismiss review"
        >
          <X size={16} />
        </Button>
      </div>
    </PillShell>
  );
};
