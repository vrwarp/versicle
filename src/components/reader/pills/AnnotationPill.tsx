/**
 * AnnotationPill — the selection/annotation toolbar + note editor. Owns the
 * note-editing state machine (including the note-recall sync-on-render —
 * see the regression block in pills/AnnotationPill.test.tsx) and
 * the smart Chinese-selection vocab entry point.
 */
import React, { useState, useEffect, useRef } from 'react';
import { StickyNote, Mic, Copy, X, Check, Play, Trash2, GraduationCap } from 'lucide-react';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useBookStore } from '@store/useBookStore';
import { HAN_RE } from '@domains/chinese';
import { PillShell } from '../../ui/PillShell';
import { Button } from '../../ui/Button';
import { cn } from '@lib/utils';
import { normalizeLanguageCode } from '@lib/language-utils';

export type ActionType =
  | 'vocab'      // Payload: null
  | 'color'      // Payload: 'yellow' | 'green' | 'blue' | 'red'
  | 'note'       // Payload: string (the note text)
  | 'copy'       // Payload: null
  | 'pronounce'  // Payload: null
  | 'play'       // Payload: null
  | 'delete'     // Payload: null
  | 'dismiss';   // Payload: null

export interface AnnotationPillProps {
  /** 'copy' resolves to whether the text reached the clipboard. */
  onAction?: (action: ActionType, payload?: string) => void | Promise<boolean>;
  availableActions?: {
    play?: boolean;
    pronounce?: boolean;
    delete?: boolean;
  };
}

/**
 * The unsaved note being typed. A tap outside the pill closes the editor and
 * unmounts this component, so the text is held here and offered again when the
 * same passage is reopened. Saving or cancelling discards it.
 */
let noteDraft: { key: string; text: string } | null = null;

const readDraft = (key: string) => (noteDraft?.key === key ? noteDraft.text : undefined);

/** Row buttons share the width on phones and are fixed-size from `sm` up. */
const ACTION_BUTTON = 'rounded-full flex-1 min-w-0 h-11 sm:flex-none sm:w-9 sm:h-9 touch-manipulation';

export const AnnotationPill: React.FC<AnnotationPillProps> = ({ onAction, availableActions }) => {
  // Compass interaction state is ephemeral UI state (never synced via Yjs) —
  // it lives in useReaderUIStore behind the compassMachine transition table.
  // The router only mounts this pill in annotation mode; the payload guards
  // below cover morph frames where the mode has already moved on.
  const compass = useReaderUIStore(state => state.compass);
  const selectionText = compass.mode === 'annotation' ? compass.selection.text : '';
  const targetAnnotation = compass.mode === 'annotation' ? compass.annotation : undefined;
  const annotationId = compass.mode === 'annotation' ? compass.selection.annotationId ?? targetAnnotation?.id : undefined;
  const dispatchCompass = useReaderUIStore(state => state.dispatchCompass);
  // Two books can hold the same CFI, so the book is part of the identity.
  const currentBookId = useReaderUIStore(state => state.currentBookId);
  const passageKey = `${currentBookId}:${annotationId ?? (compass.mode === 'annotation' ? compass.selection.cfiRange : '')}`;

  // Full-script Han test (astral Han selections count too). The dictionary
  // itself loads only when the triage card opens, not on selection. Kanji and
  // hanja are Han too, but the card teaches Mandarin readings, so a book
  // declared Japanese or Korean gets no entry point.
  const bookLanguage = useBookStore(state => currentBookId ? state.books[currentBookId]?.language : undefined);
  const isChineseSelection = HAN_RE.test(selectionText)
    && !['ja', 'ko'].includes(normalizeLanguageCode(bookLanguage));

  // Internal state for note editing - initialize based on target annotation if present
  const [isEditingNote, setIsEditingNote] = useState(!!targetAnnotation?.note);
  const [noteText, setNoteText] = useState(() => readDraft(passageKey) ?? targetAnnotation?.note ?? '');
  const [isCopied, setIsCopied] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const noteButtonRef = useRef<HTMLButtonElement>(null);
  const refocusNoteButtonRef = useRef(false);

  // Keep track of the previous annotation to sync state during render
  // instead of using an effect, which prevents cascading renders.
  const [prevAnnotationId, setPrevAnnotationId] = useState(targetAnnotation?.id);

  if (targetAnnotation?.id !== prevAnnotationId) {
    setPrevAnnotationId(targetAnnotation?.id);
    if (targetAnnotation?.note) {
      setIsEditingNote(true);
      setNoteText(readDraft(passageKey) ?? targetAnnotation.note);
    } else {
      setIsEditingNote(false);
      setNoteText('');
    }
  }

  // A new selection is not the one that was copied.
  const [prevPassageKey, setPrevPassageKey] = useState(passageKey);
  if (passageKey !== prevPassageKey) {
    setPrevPassageKey(passageKey);
    setIsCopied(false);
  }

  // The live state, for a copy that finishes after the reader moved on.
  const copyTarget = useRef<string | null>(null);
  useEffect(() => {
    copyTarget.current = isEditingNote ? null : passageKey;
  }, [isEditingNote, passageKey]);

  // Focus the textarea (caret after any existing text) on entering edit mode;
  // hand focus back to the note button when the editor closes in place.
  useEffect(() => {
    if (isEditingNote) {
      const textarea = textareaRef.current;
      textarea?.focus();
      textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    } else if (refocusNoteButtonRef.current) {
      refocusNoteButtonRef.current = false;
      noteButtonRef.current?.focus();
    }
  }, [isEditingNote]);

  // Keep the toolbar up briefly after a copy so the check is seen. Opening the
  // note editor or selecting other text in the meantime cancels the close.
  useEffect(() => {
    if (!isCopied) return;
    const timeoutId = setTimeout(() => dispatchCompass({ type: 'ACTION_COMMITTED' }), 1000);
    return () => clearTimeout(timeoutId);
  }, [isCopied, dispatchCompass]);

  // Clearing the text of an existing note removes it; a blank NEW note has
  // nothing to save.
  const canSaveNote = !!noteText.trim() || (!!annotationId && (!targetAnnotation || !!targetAnnotation.note));

  const handleSaveNote = () => {
    if (!canSaveNote) return;
    noteDraft = null;
    onAction?.('note', noteText);
    setIsEditingNote(false);
    setNoteText('');
  };

  const closeNoteEditor = () => {
    refocusNoteButtonRef.current = true;
    setIsEditingNote(false);
    setNoteText('');
  };

  const handleCancelNote = () => {
    noteDraft = null;
    closeNoteEditor();
  };

  if (isEditingNote) {
    return (
      <PillShell
        shape="card"
        emphasis="strong"
        data-testid="compass-pill-annotation-edit"
        className="z-50 flex flex-col justify-between w-full max-w-md duration-300 shadow-2xl p-3 min-h-[140px]"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') {
            // Not a Cancel: the draft survives a stray Escape.
            e.stopPropagation();
            closeNoteEditor();
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            handleSaveNote();
          }
        }}
      >
        <textarea
          ref={textareaRef}
          value={noteText}
          onChange={(e) => {
            setNoteText(e.target.value);
            noteDraft = e.target.value.trim() ? { key: passageKey, text: e.target.value } : null;
          }}
          aria-label="Note"
          placeholder="Add a note..."
          className="w-full h-24 p-2 bg-transparent resize-none focus-visible:outline-none text-base sm:text-sm"
        />
        <div className="flex justify-end gap-2 mt-2">
          <Button variant="ghost" size="sm" className="h-11 sm:h-9" onClick={handleCancelNote}>
            Cancel
          </Button>
          <Button variant="default" size="sm" className="h-11 sm:h-9" onClick={handleSaveNote} disabled={!canSaveNote}>
            Save
          </Button>
        </div>
      </PillShell>
    );
  }

  return (
    <PillShell
      shape="card"
      emphasis="strong"
      data-testid="compass-pill-annotation"
      role="group"
      aria-label="Selected text"
      className="z-50 flex flex-col sm:flex-row sm:items-center justify-between w-full max-w-md sm:h-14 p-2 sm:py-0 sm:px-4 sm:rounded-full duration-300 shadow-2xl"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onAction?.('dismiss');
      }}
    >
      {/* Left: Color Swatches */}
      <div className="flex items-center justify-around h-11 sm:h-auto sm:justify-start sm:gap-2">
        {(['yellow', 'green', 'blue', 'red'] as const).map((color) => (
          <button
            key={color}
            data-testid={`popover-color-${color}`}
            className={cn(
              "relative flex items-center justify-center w-7 h-7 sm:w-6 sm:h-6 rounded-full border border-border hover:scale-125 transition-transform touch-manipulation",
              // Invisible halo: a 44px touch target around the small swatch.
              "before:absolute before:-inset-2 sm:before:-inset-1",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ring-offset-background"
            )}
            style={{ backgroundColor: color === 'yellow' ? '#fde047' : color === 'green' ? '#86efac' : color === 'blue' ? '#93c5fd' : '#fca5a5' }}
            onClick={() => onAction?.('color', color)}
            aria-label={`Highlight ${color}`}
            title={`Highlight ${color}`}
            aria-pressed={targetAnnotation ? targetAnnotation.color === color : undefined}
          >
            {/* The swatches keep their pastel colours in every theme, so the check is always dark. */}
            {targetAnnotation?.color === color && <Check size={14} className="text-black" aria-hidden="true" />}
          </button>
        ))}
      </div>

      {/* Right: Action Buttons */}
      <div className="flex items-center sm:gap-1">
        <Button
          variant="ghost"
          size="icon"
          ref={noteButtonRef}
          className={ACTION_BUTTON}
          onClick={() => {
            setIsCopied(false);
            setNoteText(readDraft(passageKey) ?? targetAnnotation?.note ?? '');
            setIsEditingNote(true);
          }}
          data-testid="popover-add-note-button"
          aria-label={targetAnnotation?.note ? "Edit note" : "Add note"}
          title={targetAnnotation?.note ? "Edit note" : "Add note"}
        >
          <StickyNote size={18} />
        </Button>

        {/* Smart Pinyin Filtering Action */}
        {isChineseSelection && (
          <Button
            variant="ghost"
            size="icon"
            className={cn(ACTION_BUTTON, "text-primary hover:bg-primary/10")}
            onClick={() => {
              useReaderUIStore.getState().dispatchCompass({ type: 'VOCAB_TRIAGE_REQUESTED' });
            }}
            data-testid="popover-vocab-button"
            aria-label="Manage pinyin annotations"
            title="Manage pinyin annotations"
          >
            <GraduationCap size={18} />
          </Button>
        )}

        {availableActions?.pronounce && (
          <Button
            variant="ghost"
            size="icon"
            className={ACTION_BUTTON}
            onClick={() => onAction?.('pronounce')}
            data-testid="popover-fix-pronunciation-button"
            aria-label="Fix pronunciation"
            title="Fix pronunciation"
          >
            <Mic size={18} />
          </Button>
        )}

        {availableActions?.play && (
          <Button
            variant="ghost"
            size="icon"
            className={ACTION_BUTTON}
            onClick={() => onAction?.('play')}
            data-testid="popover-play-button"
            aria-label="Play from here"
            title="Play from here"
          >
            <Play size={18} />
          </Button>
        )}

        <Button
          variant="ghost"
          size="icon"
          className={ACTION_BUTTON}
          onClick={async () => {
            const copied = await onAction?.('copy');
            if (copied && copyTarget.current === passageKey) setIsCopied(true);
          }}
          data-testid="popover-copy-button"
          aria-label={isCopied ? "Copied" : "Copy text"}
          title={isCopied ? "Copied" : "Copy text"}
        >
          {isCopied ? <Check size={18} className="text-success" /> : <Copy size={18} />}
        </Button>

        {availableActions?.delete && (
          <Button
            variant="ghost"
            size="icon"
            className={cn(ACTION_BUTTON, "text-muted-foreground hover:text-destructive")}
            onClick={() => onAction?.('delete')}
            data-testid="popover-delete-button"
            aria-label={targetAnnotation?.note ? "Delete highlight and note" : "Delete highlight"}
            title={targetAnnotation?.note ? "Delete highlight and note" : "Delete highlight"}
          >
            <Trash2 size={18} />
          </Button>
        )}

        <div className="hidden sm:block w-px h-6 bg-border mx-1" />

        <Button
          variant="ghost"
          size="icon"
          className={cn(ACTION_BUTTON, "text-muted-foreground hover:text-destructive")}
          onClick={() => onAction?.('dismiss')}
          data-testid="popover-close-button"
          aria-label="Dismiss"
          title="Dismiss"
        >
          <X size={18} />
        </Button>
      </div>
    </PillShell>
  );
};
