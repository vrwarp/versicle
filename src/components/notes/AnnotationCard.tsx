import React, { useState, useRef, useEffect } from 'react';
import type { UserAnnotation } from '~types/user-data';
import { StickyNote, PenLine, Trash2, Copy, Check } from 'lucide-react';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { copyAnnotationAsMarkdown } from '@lib/export-notes';
import { useToastStore } from '@store/useToastStore';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { formatDate } from '@kernel/locale/format';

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
    const editButtonRef = useRef<HTMLButtonElement>(null);
    const cardRef = useRef<HTMLDivElement>(null);
    const restoreFocusRef = useRef(false);

    // Closing the editor removes the focused field; hand focus back to the
    // button that opened it.
    useEffect(() => {
        if (!isEditing && restoreFocusRef.current) {
            restoreFocusRef.current = false;
            editButtonRef.current?.focus();
        }
    }, [isEditing]);

    const closeEditor = () => {
        restoreFocusRef.current = true;
        setIsEditing(false);
    };

    // Don't let the "Copied" reset fire after the card unmounts.
    useEffect(() => () => clearTimeout(copiedTimerRef.current), []);

    const handleDelete = async (e: React.MouseEvent) => {
        e.stopPropagation();
        const { text, note } = annotation;
        if (await confirmDelete({
            titleKey: 'reader.annotation.delete.title',
            bodyKey: note ? 'reader.annotation.delete.withNoteBody' : 'reader.annotation.delete.excerptBody',
            params: { excerpt: text.length > 80 ? `${text.slice(0, 80).trimEnd()}…` : text },
            danger: true,
        })) {
            // Removing the card drops keyboard focus; move on to a neighbour.
            const card = cardRef.current;
            const neighbour = (card?.nextElementSibling ?? card?.previousElementSibling)
                ?.querySelector<HTMLElement>('[role="button"]');
            remove(annotation.id);
            // Wait for the confirm dialog to release its focus trap.
            setTimeout(() => neighbour?.focus(), 0);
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
        closeEditor();
    };

    const handleCancelEdit = (e: React.MouseEvent) => {
        e.stopPropagation();
        closeEditor();
    };

    return (
        <div
            ref={cardRef}
            role="presentation"
            className="p-4 hover:bg-accent/50 cursor-pointer group transition-colors flex justify-between items-start gap-4 border-b border-border last:border-0"
            // A stray click while editing must not leave the view and drop the draft.
            onClick={() => { if (!isEditing) onNavigate(annotation.cfiRange); }}
            data-testid={`annotation-card-${annotation.id}`}
        >
            {/* The keyboard target is the text alone, so the action buttons are
                never nested inside another button. Its click bubbles to the card. */}
            <div
                className="flex-1 min-w-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                {...(isEditing ? {} : {
                    role: 'button',
                    tabIndex: 0,
                    onKeyDown: (e: React.KeyboardEvent) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onNavigate(annotation.cfiRange);
                        }
                    },
                })}
            >
                {isEditing ? (
                    <div role="presentation" className="mb-2" onClick={(e) => e.stopPropagation()}>
                        <label htmlFor={`edit-note-${annotation.id}`} className="sr-only">Edit note</label>
                        <textarea
                            id={`edit-note-${annotation.id}`}
                            rows={3}
                            enterKeyHint="done"
                            value={editNoteText}
                            onChange={(e) => setEditNoteText(e.target.value)}
                            className="w-full text-base sm:text-sm p-2 border rounded bg-background text-foreground border-input mb-2"
                            autoFocus
                            // Carry on after the existing text, not in front of it.
                            onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
                            placeholder="Add a note..."
                            aria-label="Edit note"
                            onKeyDown={(e) => {
                                // An IME uses Enter/Escape to commit or cancel its candidates
                                // (pinyin, zhuyin); those presses belong to the composition.
                                // Safari ends composition before the keydown, which then
                                // only carries keyCode 229.
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                // Shift+Enter keeps its newline.
                                if (e.key === 'Enter' && !e.shiftKey) {
                                    e.preventDefault();
                                    handleSaveEdit();
                                }
                                if (e.key === 'Escape') {
                                    e.stopPropagation();
                                    closeEditor();
                                }
                            }}
                        />
                        <div className="flex gap-2">
                            <Button onClick={handleSaveEdit} size="sm" className="h-7 [@media(pointer:coarse)]:h-11 text-xs px-3 py-1.5 font-medium">Save</Button>
                            <Button onClick={handleCancelEdit} variant="secondary" size="sm" className="h-7 [@media(pointer:coarse)]:h-11 text-xs px-3 py-1.5 font-medium">Cancel</Button>
                        </div>
                    </div>
                ) : (
                    <>
                        <p
                            lang={contentLang}
                            className="text-sm text-muted-foreground italic line-clamp-4 break-words border-l-4 pl-3"
                            style={{ borderColor: annotation.color === 'yellow' ? '#facc15' : annotation.color === 'green' ? '#4ade80' : annotation.color === 'blue' ? '#60a5fa' : annotation.color === 'red' ? '#f87171' : annotation.color }}
                        >
                            {annotation.text}
                        </p>
                        {annotation.note && (
                            <div className="mt-2 text-sm text-foreground flex items-start gap-1.5">
                                <StickyNote aria-hidden="true" className="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" />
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
                    className="h-7 w-7 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 text-muted-foreground hover:text-foreground"
                    title={isCopied ? "Copied" : "Copy as Markdown"}
                    aria-label={isCopied ? "Copied" : "Copy as Markdown"}
                >
                    {isCopied ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                </Button>
                <Button
                    ref={editButtonRef}
                    variant="ghost"
                    size="icon"
                    onClick={handleEditClick}
                    // Pressing it again would reset the draft in progress.
                    disabled={isEditing}
                    className="h-7 w-7 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 text-muted-foreground hover:text-foreground"
                    title="Edit Note"
                    aria-label="Edit Note"
                >
                    <PenLine className="w-4 h-4" />
                </Button>
                <Button
                    variant="ghost"
                    size="icon"
                    onClick={handleDelete}
                    className="h-7 w-7 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 text-destructive hover:bg-destructive/10 hover:text-destructive"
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
