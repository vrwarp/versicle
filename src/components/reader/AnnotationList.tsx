import React from 'react';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { Trash2, StickyNote, PenLine } from 'lucide-react';
import type { Annotation } from '~types/user-data';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { formatDate } from '@kernel/locale/format';
import { useBook } from '@store/libraryViewStore';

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

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (await confirmDelete({ titleKey: 'reader.annotation.delete.title', bodyKey: 'reader.annotation.delete.body', danger: true })) {
      remove(id);
    }
  };

  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editNoteText, setEditNoteText] = React.useState('');
  // The Edit button that opened the editor: closing the editor removes the
  // focused field, so focus goes back there instead of falling to <body>.
  const editTriggerRef = React.useRef<HTMLButtonElement | null>(null);

  const handleEditNote = (e: React.MouseEvent<HTMLButtonElement>, annotation: Annotation) => {
    e.stopPropagation();
    editTriggerRef.current = e.currentTarget;
    setEditingId(annotation.id);
    setEditNoteText(annotation.note || '');
  };

  const closeEditor = () => {
    setEditingId(null);
    editTriggerRef.current?.focus();
  };

  const saveEdit = (id: string) => {
    // A note of nothing but spaces is no note: storing it drew a marker with
    // no text on the page and an empty line in this list.
    update(id, { note: editNoteText.trim() ? editNoteText : '' });
    closeEditor();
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

  if (annotationList.length === 0) {
    return <div className="p-4 text-sm text-gray-500 text-center">No annotations yet. Select text to highlight.</div>;
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <ul className="divide-y divide-border">
        {annotationList.map((annotation) => (
          <li
            key={annotation.id}
            data-testid={`annotation-item-${annotation.id}`}
            className="p-3 hover:bg-accent/50 group"
          >
            <div className="flex justify-between items-start gap-2">
              <div className="flex-1 min-w-0">
                {editingId === annotation.id ? (
                  <div className="mb-2">
                    <label htmlFor={`edit-annotation-${annotation.id}`} className="sr-only">Edit annotation note</label>
                    {/* A textarea, not a one-line input: notes written in the
                        reader's toolbar can hold line breaks, and an input
                        strips them the moment the text is edited. */}
                    <textarea
                      id={`edit-annotation-${annotation.id}`}
                      data-testid="annotation-note-input"
                      rows={Math.min(6, Math.max(2, editNoteText.split('\n').length))}
                      value={editNoteText}
                      onChange={(e) => setEditNoteText(e.target.value)}
                      className="w-full text-xs p-1 border rounded bg-background text-foreground border-input mb-1 resize-none"
                      autoFocus
                      onFocus={(e) => {
                        const end = e.currentTarget.value.length;
                        e.currentTarget.setSelectionRange(end, end);
                      }}
                      placeholder="Add a note..."
                      aria-label="Edit annotation note"
                      onKeyDown={(e) => {
                        // Enter / Escape that only settle an input-method
                        // candidate (pinyin, kana) belong to the input method.
                        if (e.nativeEvent.isComposing) return;
                        // Enter saves; Shift+Enter starts a new line.
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          saveEdit(annotation.id);
                        }
                        if (e.key === 'Escape') closeEditor();
                      }}
                    />
                    <div className="flex gap-1">
                      <Button data-testid="annotation-save-button" onClick={() => saveEdit(annotation.id)} size="sm" className="h-6 text-xs px-2 py-1">Save</Button>
                      <Button data-testid="annotation-cancel-button" onClick={closeEditor} variant="secondary" size="sm" className="h-6 text-xs px-2 py-1">Cancel</Button>
                    </div>
                  </div>
                ) : (
                  <div
                    className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded"
                    onClick={() => onNavigate(annotation.cfiRange)}
                    role="button"
                    tabIndex={0}
                    aria-label={`Navigate to annotation: ${annotation.text.substring(0, 50)}${annotation.text.length > 50 ? '...' : ''}`}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        if (e.target !== e.currentTarget) return;
                        e.preventDefault();
                        onNavigate(annotation.cfiRange);
                      }
                    }}
                  >
                    {annotation.note && (
                      <div className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
                        <StickyNote className="w-3 h-3" />
                        <span data-testid="annotation-note-text" className="truncate">{annotation.note}</span>
                      </div>
                    )}
                    <p data-testid="annotation-text" lang={contentLang} className="text-sm text-foreground line-clamp-3 border-l-2 pl-2" style={{ borderColor: annotation.color }}>
                      {annotation.text}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      {formatDate(annotation.created)}
                    </p>
                  </div>
                )}
              </div>
              <div className="flex flex-col gap-1 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-within:opacity-100 transition-opacity">
                <Button
                  data-testid="annotation-edit-button"
                  variant="ghost"
                  size="icon"
                  onClick={(e) => handleEditNote(e, annotation)}
                  className="h-6 w-6 text-muted-foreground hover:text-foreground"
                  title="Edit Note"
                  aria-label="Edit Note"
                >
                  <PenLine className="w-3 h-3" />
                </Button>
                <Button
                  data-testid="annotation-delete-button"
                  variant="ghost"
                  size="icon"
                  onClick={(e) => handleDelete(e, annotation.id)}
                  className="h-6 w-6 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  title="Delete"
                  aria-label="Delete Annotation"
                >
                  <Trash2 className="w-3 h-3" />
                </Button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
};
