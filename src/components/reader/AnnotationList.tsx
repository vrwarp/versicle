import React from 'react';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { Trash2, StickyNote, PenLine } from 'lucide-react';
import type { Annotation } from '~types/user-data';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { formatDate } from '@kernel/locale/format';
import { useTraditionalDisplay } from './useTraditionalDisplay';
import { useBookStore } from '@store/useBookStore';

/** Stronger shades of the highlight colours, visible as a thin rule on any theme. */
const RULE_COLORS: Record<string, string> = {
  yellow: '#facc15',
  green: '#4ade80',
  blue: '#60a5fa',
  red: '#f87171',
};

const EXCERPT_LENGTH = 80;

/** The passage cut to a readable length, by whole characters. */
function excerptOf(text: string): string {
  const chars = Array.from(text.trim());
  return chars.length > EXCERPT_LENGTH ? `${chars.slice(0, EXCERPT_LENGTH).join('').trimEnd()}…` : chars.join('');
}

interface Props {
  /** Callback to navigate to the annotation's location. */
  onNavigate: (cfi: string) => void;
  /** The ID of the book to display annotations for. */
  bookId?: string;
}

interface OpenDraft {
  id: string;
  text: string;
  /** The stored note the draft started from. */
  saved: string;
}

interface AnnotationRowProps {
  annotation: Annotation;
  index: number;
  excerptLang?: string;
  /** Display-only script conversion; the annotation itself is never changed. */
  toDisplay: ((text: string) => string) | null;
  isEditing: boolean;
  onEdit: (annotation: Annotation) => void;
  onDraftChange: (text: string) => void;
  onSave: (id: string, text: string) => void;
  onCancel: (id: string) => void;
  onDelete: (annotation: Annotation, index: number) => void;
  onNavigate: (cfi: string) => void;
}

/**
 * One annotation. Memoized, and owner of its note draft, so a keystroke in the
 * inline editor re-renders this row and not the whole list.
 */
const AnnotationRow = React.memo(({ annotation, index, excerptLang, toDisplay, isEditing, onEdit, onDraftChange, onSave, onCancel, onDelete, onNavigate }: AnnotationRowProps) => {
  const [editNoteText, setEditNoteText] = React.useState('');
  const shownText = toDisplay ? toDisplay(annotation.text) : annotation.text;
  const isAudioBookmark = annotation.type === 'audio-bookmark';
  const ruleColor = RULE_COLORS[annotation.color] ?? annotation.color;
  const excerpt = excerptOf(shownText);
  const editLabel = annotation.note ? 'Edit note' : 'Add note';

  const startEditing = () => {
    setEditNoteText(annotation.note || '');
    onEdit(annotation);
  };

  return (
    <li
      data-testid={`annotation-item-${annotation.id}`}
      className="p-3 hover:bg-accent/50 group"
    >
      <div className="flex justify-between items-start gap-2">
        <div className="flex-1 min-w-0">
          {isEditing ? (
            <>
              <label htmlFor={`edit-annotation-${annotation.id}`} className="sr-only">Annotation note</label>
              <textarea
                id={`edit-annotation-${annotation.id}`}
                data-testid="annotation-note-input"
                rows={3}
                value={editNoteText}
                onChange={(e) => {
                  setEditNoteText(e.target.value);
                  onDraftChange(e.target.value);
                }}
                // 16px on touch: iOS zooms the page into smaller fields.
                className="block w-full text-sm [@media(hover:none)]:text-base p-2 border rounded bg-background text-foreground border-input mb-2 resize-y"
                autoFocus
                onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
                placeholder="Add a note..."
                enterKeyHint="done"
                onKeyDown={(e) => {
                  // An IME uses Enter/Escape to commit or cancel its candidates
                  // (pinyin, zhuyin). Safari ends composition before the keydown,
                  // which then only carries keyCode 229.
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    onSave(annotation.id, editNoteText);
                  }
                  if (e.key === 'Escape') {
                    // Close the editor only, not whatever else listens.
                    e.stopPropagation();
                    onCancel(annotation.id);
                  }
                }}
              />
              <div className="flex gap-2 mb-2">
                <Button data-testid="annotation-save-button" onClick={() => onSave(annotation.id, editNoteText)} size="sm" className="h-8 [@media(hover:none)]:h-11">Save</Button>
                <Button data-testid="annotation-cancel-button" onClick={() => onCancel(annotation.id)} variant="secondary" size="sm" className="h-8 [@media(hover:none)]:h-11">Cancel</Button>
              </div>
              {/* The passage stays in view: it is what the note is about. */}
              <p lang={excerptLang} className="text-sm text-muted-foreground line-clamp-3 [overflow-wrap:anywhere] border-l-2 pl-2" style={{ borderColor: ruleColor }}>
                {shownText}
              </p>
            </>
          ) : (
            <div
              data-annotation-row
              className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded"
              onClick={() => onNavigate(annotation.cfiRange)}
              role="button"
              tabIndex={0}
              aria-label={`Go to ${isAudioBookmark ? 'audio bookmark' : 'annotation'}: ${excerpt}${annotation.note ? `. Note: ${annotation.note}` : ''}`}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  if (e.target !== e.currentTarget) return;
                  e.preventDefault();
                  onNavigate(annotation.cfiRange);
                }
              }}
            >
              {annotation.note && (
                <div className="text-xs text-foreground mb-1 flex items-start gap-1">
                  <StickyNote className="w-3 h-3 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span data-testid="annotation-note-text" className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{annotation.note}</span>
                </div>
              )}
              <p data-testid="annotation-text" lang={excerptLang} className="text-sm text-foreground line-clamp-3 [overflow-wrap:anywhere] border-l-2 pl-2" style={{ borderColor: ruleColor }}>
                {shownText}
              </p>
              <p className="text-xs text-muted-foreground mt-1">
                {isAudioBookmark && 'Audio bookmark · '}
                {formatDate(annotation.created)}
              </p>
            </div>
          )}
        </div>
        {!isEditing && (
          <div className="flex flex-col gap-1 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-within:opacity-100 transition-opacity">
            <Button
              data-testid="annotation-edit-button"
              data-edit-for={annotation.id}
              variant="ghost"
              size="icon"
              onClick={startEditing}
              className="h-8 w-8 [@media(hover:none)]:h-11 [@media(hover:none)]:w-11 text-muted-foreground hover:text-foreground"
              title={editLabel}
              aria-label={`${editLabel}: ${excerpt}`}
            >
              <PenLine className="w-4 h-4" aria-hidden="true" />
            </Button>
            <Button
              data-testid="annotation-delete-button"
              variant="ghost"
              size="icon"
              onClick={() => onDelete(annotation, index)}
              className="h-8 w-8 [@media(hover:none)]:h-11 [@media(hover:none)]:w-11 text-destructive hover:bg-destructive/10 hover:text-destructive"
              title="Delete"
              aria-label={`Delete annotation: ${excerpt}`}
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
    </li>
  );
});
AnnotationRow.displayName = 'AnnotationRow';

/**
 * Component to display a list of annotations (highlights and notes).
 * Allows editing notes and deleting annotations.
 *
 * @param props - Component props.
 * @returns A React component rendering the annotation list.
 */
export const AnnotationList: React.FC<Props> = ({ onNavigate, bookId }) => {
  // Scoped selectors: a bare useAnnotationStore() call would re-render this
  // list on every annotation-store change, selected or not.
  const annotations = useAnnotationStore(state => state.annotations);
  const remove = useAnnotationStore(state => state.remove);
  const confirmDelete = useConfirm();
  // Content-language attribution for book excerpts (i18n ADR §3). Selects the
  // string alone: the full useBook join also changes on every progress write.
  const contentLang = useBookStore(state => bookId ? state.books?.[bookId]?.language : undefined);
  // A highlight keeps the script it was made in; show it in the page's.
  const toDisplay = useTraditionalDisplay(contentLang);
  // Converted text needs a Traditional `lang` for matching glyph forms.
  const excerptLang = toDisplay && !/^zh[-_](tw|hk|mo|hant)/i.test(contentLang ?? '')
    ? 'zh-Hant'
    : contentLang;

  const update = useAnnotationStore(state => state.update);

  const rootRef = React.useRef<HTMLDivElement>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  // The text typed so far. A ref: the row renders it, the list only saves it.
  const openDraftRef = React.useRef<OpenDraft | null>(null);
  // The note whose editor just closed; its edit button gets focus back.
  const refocusEditRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    const id = refocusEditRef.current;
    if (editingId || !id) return;
    refocusEditRef.current = null;
    rootRef.current?.querySelector<HTMLElement>(`[data-edit-for="${id}"]`)?.focus();
  }, [editingId]);

  const closeEditor = React.useCallback((id: string) => {
    openDraftRef.current = null;
    refocusEditRef.current = id;
    setEditingId(null);
  }, []);

  const saveEdit = React.useCallback((id: string, text: string) => {
    update(id, { note: text.trim() });
    closeEditor(id);
  }, [update, closeEditor]);

  /** Keep a half-written note when the reader moves to another annotation. */
  const keepOpenDraft = React.useCallback(() => {
    const draft = openDraftRef.current;
    openDraftRef.current = null;
    if (draft && draft.text.trim() !== draft.saved) update(draft.id, { note: draft.text.trim() });
    setEditingId(null);
  }, [update]);

  const handleEditNote = React.useCallback((annotation: Annotation) => {
    keepOpenDraft();
    const saved = annotation.note ?? '';
    openDraftRef.current = { id: annotation.id, text: saved, saved };
    setEditingId(annotation.id);
  }, [keepOpenDraft]);

  const handleDraftChange = React.useCallback((text: string) => {
    if (openDraftRef.current) openDraftRef.current.text = text;
  }, []);

  // Callers pass an inline onNavigate; the rows get a stable wrapper so a
  // parent render (every page turn while the sidebar is open) stops here.
  const onNavigateRef = React.useRef(onNavigate);
  React.useLayoutEffect(() => {
    onNavigateRef.current = onNavigate;
  });
  const handleNavigate = React.useCallback((cfi: string) => {
    keepOpenDraft();
    onNavigateRef.current(cfi);
  }, [keepOpenDraft]);

  // Memoized: running this filter+sort in the render body would re-sort the
  // whole library's annotations on every parent render.
  const annotationList = React.useMemo(
    () =>
      Object.values(annotations)
        .filter(a => !bookId || a.bookId === bookId)
        .sort((a, b) => a.created - b.created),
    [annotations, bookId],
  );

  const handleDelete = React.useCallback(async (annotation: Annotation, index: number) => {
    const confirmed = await confirmDelete({
      titleKey: 'reader.annotation.delete.title',
      bodyKey: annotation.note ? 'reader.annotation.delete.withNoteBody' : 'reader.annotation.delete.excerptBody',
      params: { excerpt: excerptOf(toDisplay ? toDisplay(annotation.text) : annotation.text) },
      danger: true,
    });
    if (!confirmed) return;
    remove(annotation.id);
    // The deleted row held focus. Once the dialog is gone, move to the row
    // that took its place (or the one above, or the empty message).
    setTimeout(() => {
      const rows = rootRef.current?.querySelectorAll<HTMLElement>('[data-annotation-row]');
      const target = rows?.length ? rows[Math.min(index, rows.length - 1)] : rootRef.current;
      target?.focus();
    }, 0);
  }, [confirmDelete, remove, toDisplay]);

  if (annotationList.length === 0) {
    return (
      <div ref={rootRef} tabIndex={-1} className="p-4 text-sm text-muted-foreground text-center focus:outline-none">
        No annotations yet. Select text in the book to highlight it or add a note.
      </div>
    );
  }

  return (
    <div ref={rootRef} className="flex-1 overflow-y-auto">
      <ul className="divide-y divide-border">
        {annotationList.map((annotation, index) => (
          <AnnotationRow
            key={annotation.id}
            annotation={annotation}
            index={index}
            excerptLang={excerptLang}
            toDisplay={toDisplay}
            isEditing={editingId === annotation.id}
            onEdit={handleEditNote}
            onDraftChange={handleDraftChange}
            onSave={saveEdit}
            onCancel={closeEditor}
            onDelete={handleDelete}
            onNavigate={handleNavigate}
          />
        ))}
      </ul>
    </div>
  );
};
