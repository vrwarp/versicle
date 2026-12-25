import React, { useState, useRef, useEffect } from 'react';
import type { UserAnnotation } from '~types/user-data';
import { StickyNote, PenLine, Trash2, Copy, Check } from 'lucide-react';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { copyAnnotationAsMarkdown } from '@lib/export-notes';
import { useToastStore } from '@store/useToastStore';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { formatDate } from '@kernel/locale/format';
import { cn } from '@lib/utils';

interface AnnotationCardProps {
    annotation: UserAnnotation;
    onNavigate: (cfiRange: string) => void;
    /** Content language of the source book — `lang=` on the excerpt (i18n ADR §3). */
    contentLang?: string;
}

// Memoised: one note edit or one library write must not re-render every card.
export const AnnotationCard: React.FC<AnnotationCardProps> = React.memo(({ annotation, onNavigate, contentLang }) => {
    // Scoped selectors: one card per annotation renders in the Notes view,
    // and a bare useAnnotationStore() call would re-render EVERY card
    // whenever any annotation changed (e.g. editing one note).
    const remove = useAnnotationStore(state => state.remove);
    const update = useAnnotationStore(state => state.update);
    const showToast = useToastStore(state => state.showToast);
    const confirmDelete = useConfirm();
    const [isEditing, setIsEditing] = useState(false);
    const [editNoteText, setEditNoteText] = useState(annotation.note || '');
    const [isCopied, setIsCopied] = useState(false);
    const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    // Don't let the "Copied" reset fire after the card unmounts.
    useEffect(() => () => clearTimeout(copiedTimerRef.current), []);

    const handleDelete = async (e: React.MouseEvent) => {
        e.stopPropagation();
        if (await confirmDelete({ titleKey: 'reader.annotation.delete.title', bodyKey: 'reader.annotation.delete.body', danger: true })) {
            remove(annotation.id);
        }
    };

    const handleCopy = async (e: React.MouseEvent) => {
        e.stopPropagation();
        try {
            await copyAnnotationAsMarkdown(annotation);
            setIsCopied(true);
            // Restart the window so a second copy isn't cut short by the first timer.
            clearTimeout(copiedTimerRef.current);
            copiedTimerRef.current = setTimeout(() => setIsCopied(false), 2000);
            showToast('Copied to clipboard', 'success');
        } catch {
            showToast('Failed to copy', 'error');
        }
    };

    const handleEditClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        // Already editing: starting over would discard what was typed.
        if (isEditing) return;
        setIsEditing(true);
        setEditNoteText(annotation.note || '');
    };

    const handleSaveEdit = (e?: React.MouseEvent) => {
        e?.stopPropagation();
        update(annotation.id, { note: editNoteText.trim() });
        setIsEditing(false);
    };

    const handleCancelEdit = (e: React.MouseEvent) => {
        e.stopPropagation();
        setIsEditing(false);
    };

    return (
        <div
            className={cn(
                "p-4 hover:bg-accent/50 group transition-colors flex justify-between items-start gap-4 border-b border-border last:border-0",
                !isEditing && "cursor-pointer",
            )}
            // A click that just misses the note editor must not leave the page
            // and take the half-written note with it.
            onClick={() => { if (!isEditing) onNavigate(annotation.cfiRange); }}
            role="button"
            tabIndex={0}
            data-testid={`annotation-card-${annotation.id}`}
            onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    if (e.target !== e.currentTarget) return;
                    e.preventDefault();
                    onNavigate(annotation.cfiRange);
                }
            }}
        >
            <div className="flex-1 min-w-0">
                {isEditing ? (
                    <div className="mb-2" onClick={(e) => e.stopPropagation()}>
                        <label htmlFor={`edit-note-${annotation.id}`} className="sr-only">Edit note</label>
                        {/* A textarea, like the reader's note editor: a single-line input strips
                            the line breaks out of a note on the first keystroke. Enter saves,
                            Shift+Enter starts a new line. */}
                        <textarea
                            id={`edit-note-${annotation.id}`}
                            value={editNoteText}
                            onChange={(e) => setEditNoteText(e.target.value)}
                            rows={Math.min(8, editNoteText.split('\n').length + 1)}
                            className="w-full text-sm p-2 border rounded bg-background text-foreground border-input mb-2 resize-y"
                            autoFocus
                            onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
                            placeholder="Add a note..."
                            aria-label="Edit note"
                            onKeyDown={(e) => {
                                // These keys belong to the input method while it is composing.
                                if (e.nativeEvent.isComposing) return;
                                if (e.key === 'Enter' && !e.shiftKey) {
                                    e.preventDefault();
                                    handleSaveEdit();
                                }
                                if (e.key === 'Escape') {
                                    e.stopPropagation();
                                    setIsEditing(false);
                                }
                            }}
                        />
                        <div className="flex gap-2">
                            <Button onClick={handleSaveEdit} size="sm" className="h-7 text-xs px-3 py-1.5 font-medium">Save</Button>
                            <Button onClick={handleCancelEdit} variant="secondary" size="sm" className="h-7 text-xs px-3 py-1.5 font-medium">Cancel</Button>
                        </div>
                    </div>
                ) : (
                    <>
                        <p
                            lang={contentLang}
                            className="text-sm text-muted-foreground italic line-clamp-4 border-l-4 pl-3"
                            style={{ borderColor: annotation.color === 'yellow' ? '#facc15' : annotation.color === 'green' ? '#4ade80' : annotation.color === 'blue' ? '#60a5fa' : annotation.color === 'red' ? '#f87171' : annotation.color }}
                        >
                            {annotation.text}
                        </p>
                        {annotation.note && (
                            <div className="mt-2 text-sm text-foreground flex items-start gap-1.5">
                                <StickyNote className="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 whitespace-pre-wrap break-words">{annotation.note}</span>
                            </div>
                        )}
                        <p className="text-xs text-muted-foreground mt-2">
                            {formatDate(annotation.created)}
                        </p>
                    </>
                )}
            </div>

            <div className="flex flex-col gap-1 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                <Button
                    variant="ghost"
                    size="icon"
                    onClick={handleCopy}
                    className="h-7 w-7 text-muted-foreground hover:text-foreground"
                    title={isCopied ? "Copied" : "Copy as Markdown"}
                    aria-label={isCopied ? "Copied" : "Copy as Markdown"}
                >
                    {isCopied ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                </Button>
                <Button
                    variant="ghost"
                    size="icon"
                    onClick={handleEditClick}
                    className="h-7 w-7 text-muted-foreground hover:text-foreground"
                    title="Edit Note"
                    aria-label="Edit Note"
                >
                    <PenLine className="w-4 h-4" />
                </Button>
                <Button
                    variant="ghost"
                    size="icon"
                    onClick={handleDelete}
                    className="h-7 w-7 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    title="Delete"
                    aria-label="Delete Annotation"
                >
                    <Trash2 className="w-4 h-4" />
                </Button>
            </div>
        </div>
    );
});
AnnotationCard.displayName = 'AnnotationCard';
