import React from 'react';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { Trash2, StickyNote, PenLine } from 'lucide-react';
import type { Annotation } from '~types/user-data';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { formatDate } from '@kernel/locale/format';
import { useBook } from '@store/libraryViewStore';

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
  const update = useAnnotationStore(state => state.update);
  const confirmDelete = useConfirm();
  // Content-language attribution for book excerpts (i18n ADR §3).
  const contentLang = useBook(bookId ?? null)?.language;

  const rootRef = React.useRef<HTMLDivElement>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editNoteText, setEditNoteText] = React.useState('');
  // The note whose editor just closed; its edit button gets focus back.
  const refocusEditRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    const id = refocusEditRef.current;
    if (editingId || !id) return;
    refocusEditRef.current = null;
    rootRef.current?.querySelector<HTMLElement>(`[data-edit-for="${id}"]`)?.focus();
  }, [editingId]);

  const saveEdit = (id: string) => {
    update(id, { note: editNoteText.trim() });
    refocusEditRef.current = id;
    setEditingId(null);
  };

  const cancelEdit = (id: string) => {
    refocusEditRef.current = id;
    setEditingId(null);
  };

  /** Keep a half-written note when the reader moves to another annotation. */
  const keepOpenDraft = () => {
    if (editingId && editNoteText.trim() !== (annotations[editingId]?.note ?? '')) {
      update(editingId, { note: editNoteText.trim() });
    }
    setEditingId(null);
  };

  const handleEditNote = (annotation: Annotation) => {
    keepOpenDraft();
    setEditingId(annotation.id);
    setEditNoteText(annotation.note || '');
  };

  const handleNavigate = (cfi: string) => {
    keepOpenDraft();
    onNavigate(cfi);
  };

  // Memoized: running this filter+sort in the render body would re-sort the
  // whole library's annotations on every keystroke in the inline note editor
  // below.
  const annotationList = React.useMemo(
    () =>
      Object.values(annotations)
        .filter(a => !bookId || a.bookId === bookId)
        .sort((a, b) => a.created - b.created),
    [annotations, bookId],
  );

  const handleDelete = async (annotation: Annotation, index: number) => {
    const confirmed = await confirmDelete({
      titleKey: 'reader.annotation.delete.title',
      bodyKey: annotation.note ? 'reader.annotation.delete.withNoteBody' : 'reader.annotation.delete.excerptBody',
      params: { excerpt: excerptOf(annotation.text) },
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
  };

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
        {annotationList.map((annotation, index) => {
          const isAudioBookmark = annotation.type === 'audio-bookmark';
          const ruleColor = RULE_COLORS[annotation.color] ?? annotation.color;
          const excerpt = excerptOf(annotation.text);
          const editLabel = annotation.note ? 'Edit note' : 'Add note';
          return (
          <li
            key={annotation.id}
            data-testid={`annotation-item-${annotation.id}`}
            className="p-3 hover:bg-accent/50 group"
          >
            <div className="flex justify-between items-start gap-2">
              <div className="flex-1 min-w-0">
                {editingId === annotation.id ? (
                  <>
                    <label htmlFor={`edit-annotation-${annotation.id}`} className="sr-only">Annotation note</label>
                    <textarea
                      id={`edit-annotation-${annotation.id}`}
                      data-testid="annotation-note-input"
                      rows={3}
                      value={editNoteText}
                      onChange={(e) => setEditNoteText(e.target.value)}
                      // 16px on touch: iOS zooms the page into smaller fields.
                      className="block w-full text-sm [@media(hover:none)]:text-base p-2 border rounded bg-background text-foreground border-input mb-2 resize-y"
                      autoFocus
                      onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
                      placeholder="Add a note..."
                      enterKeyHint="done"
                      onKeyDown={(e) => {
                        // Enter while composing picks a Chinese/Japanese candidate.
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          saveEdit(annotation.id);
                        }
                        if (e.key === 'Escape') {
                          // Close the editor only, not whatever else listens.
                          e.stopPropagation();
                          cancelEdit(annotation.id);
                        }
                      }}
                    />
                    <div className="flex gap-2 mb-2">
                      <Button data-testid="annotation-save-button" onClick={() => saveEdit(annotation.id)} size="sm" className="h-8 [@media(hover:none)]:h-11">Save</Button>
                      <Button data-testid="annotation-cancel-button" onClick={() => cancelEdit(annotation.id)} variant="secondary" size="sm" className="h-8 [@media(hover:none)]:h-11">Cancel</Button>
                    </div>
                    {/* The passage stays in view: it is what the note is about. */}
                    <p lang={contentLang} className="text-sm text-muted-foreground line-clamp-3 [overflow-wrap:anywhere] border-l-2 pl-2" style={{ borderColor: ruleColor }}>
                      {annotation.text}
                    </p>
                  </>
                ) : (
                  <div
                    data-annotation-row
                    className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded"
                    onClick={() => handleNavigate(annotation.cfiRange)}
                    role="button"
                    tabIndex={0}
                    aria-label={`Go to ${isAudioBookmark ? 'audio bookmark' : 'annotation'}: ${excerpt}${annotation.note ? `. Note: ${annotation.note}` : ''}`}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        if (e.target !== e.currentTarget) return;
                        e.preventDefault();
                        handleNavigate(annotation.cfiRange);
                      }
                    }}
                  >
                    {annotation.note && (
                      <div className="text-xs text-foreground mb-1 flex items-start gap-1">
                        <StickyNote className="w-3 h-3 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span data-testid="annotation-note-text" className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{annotation.note}</span>
                      </div>
                    )}
                    <p data-testid="annotation-text" lang={contentLang} className="text-sm text-foreground line-clamp-3 [overflow-wrap:anywhere] border-l-2 pl-2" style={{ borderColor: ruleColor }}>
                      {annotation.text}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      {isAudioBookmark && 'Audio bookmark · '}
                      {formatDate(annotation.created)}
                    </p>
                  </div>
                )}
              </div>
              {editingId !== annotation.id && (
                <div className="flex flex-col gap-1 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-within:opacity-100 transition-opacity">
                  <Button
                    data-testid="annotation-edit-button"
                    data-edit-for={annotation.id}
                    variant="ghost"
                    size="icon"
                    onClick={() => handleEditNote(annotation)}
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
                    onClick={() => void handleDelete(annotation, index)}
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
        })}
      </ul>
    </div>
  );
};
