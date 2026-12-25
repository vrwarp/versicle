import React from 'react';
import type { BookAnnotationGroup } from '@hooks/useGroupedAnnotations';
import { useBook } from '@store/libraryViewStore';
import { AnnotationCard } from './AnnotationCard';
import { Download, BookOpen, Link } from 'lucide-react';
import { Button } from '../ui/Button';
import { exportNotesToMarkdown } from '@lib/export-notes';
import { isExportCancelled } from '@lib/export';
import { useToastStore } from '@store/useToastStore';
import { BookCover } from '../library/BookCover';
import { ReassignBookDialog } from './ReassignBookDialog';
import { useAnnotationStore } from '@store/useAnnotationStore';

interface BookNotesBlockProps {
    group: BookAnnotationGroup;
    onNavigate: (bookId: string, cfiRange: string) => void;
    onOpenBook: (bookId: string) => void;
}

const BookNotesBlockView: React.FC<BookNotesBlockProps> = ({ group, onNavigate, onOpenBook }) => {
    const book = useBook(group.bookId);
    // Scoped selector: one block per book in the Notes view — a bare
    // useAnnotationStore() call would re-render every block on any
    // annotation-store change.
    const update = useAnnotationStore(state => state.update);
    const [isReassignDialogOpen, setIsReassignDialogOpen] = React.useState(false);
    const [isExporting, setIsExporting] = React.useState(false);

    // Fallback metadata if the book was deleted from inventory
    const title = book?.title || 'Unknown Book';
    const author = book?.author || 'Unknown Author';
    const isUnknown = !book;

    const navigateToAnnotation = React.useCallback(
        (cfi: string) => onNavigate(group.bookId, cfi),
        [onNavigate, group.bookId],
    );

    const handleExport = (e: React.MouseEvent) => {
        e.stopPropagation();
        setIsExporting(true);
        exportNotesToMarkdown(title, group.annotations)
            .catch((error) => {
                // Closing the share sheet is a choice, not a failure.
                if (isExportCancelled(error)) return;
                useToastStore.getState().showToast('notes.export.failed', 'error');
            })
            .finally(() => setIsExporting(false));
    };

    const handleCoverClick = (e: React.MouseEvent | React.KeyboardEvent) => {
        e.stopPropagation();
        onOpenBook(group.bookId);
    }

    const handleReassign = (newBookId: string, newTitle: string) => {
        // The group only holds what the current search matches; move everything
        // filed under this book so none is left behind.
        useAnnotationStore.getState().getByBook(group.bookId).forEach(ann => {
            update(ann.id, { bookId: newBookId });
        });
        useToastStore.getState().showToast({ key: 'notes.reassign.done', params: { title: newTitle } }, 'success');
    };

    return (
        <div className="bg-card text-card-foreground rounded-xl border shadow-sm overflow-hidden mb-6 flex flex-col" data-testid="book-notes-block">
            {/* Header */}
            <div
                role="presentation"
                className="bg-muted/30 px-4 py-3 border-b flex items-center justify-between gap-4 cursor-pointer hover:bg-muted/50 transition-colors"
                onClick={handleCoverClick}
            >
                {/* The keyboard target excludes the action buttons, so no button
                    nests inside another. Its click bubbles to the header. */}
                <div
                    className="flex flex-1 items-center gap-3 min-w-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    role="button"
                    tabIndex={0}
                    aria-label={`Open book: ${title}`}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleCoverClick(e);
                        }
                    }}
                >
                    <div aria-hidden="true" className="w-10 h-14 shrink-0 shadow-sm rounded overflow-hidden relative border border-border/50 bg-muted flex items-center justify-center">
                        {book ? <BookCover book={book} onDelete={() => { }} onOffload={() => { }} onRestore={() => { }} showActions={false} /> : <BookOpen className="w-6 h-6 text-muted-foreground/30" />}
                        <div className="absolute inset-0 bg-black/10 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity">
                            <BookOpen className="text-white w-4 h-4" />
                        </div>
                    </div>
                    {/* lang: book-sourced text carries the CONTENT language (i18n ADR §3) */}
                    <div className="min-w-0" lang={book?.language}>
                        <h3 className="font-bold text-base line-clamp-2 break-words" title={title}>{title}</h3>
                        <p className="text-sm text-muted-foreground truncate" title={author}>{author}</p>
                    </div>
                </div>
                <div className="flex gap-2 shrink-0">
                    {isUnknown && (
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={(e) => { e.stopPropagation(); setIsReassignDialogOpen(true); }}
                            className="gap-2 h-8 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
                            title="Reassign to known book"
                        >
                            <Link className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Reassign</span>
                        </Button>
                    )}
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={handleExport}
                        disabled={isExporting}
                        aria-busy={isExporting}
                        className="gap-2 h-8 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
                        title="Export as Markdown"
                    >
                        <Download className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Export</span>
                    </Button>
                </div>
            </div>

            {/* Annotations */}
            <div className="flex flex-col">
                {group.annotations.map(ann => (
                    <AnnotationCard
                        key={ann.id}
                        annotation={ann}
                        contentLang={book?.language}
                        onNavigate={navigateToAnnotation}
                    />
                ))}
            </div>

            {isReassignDialogOpen && (
                <ReassignBookDialog
                    isOpen={isReassignDialogOpen}
                    onClose={() => setIsReassignDialogOpen(false)}
                    onConfirm={handleReassign}
                />
            )}
        </div>
    );
};

/**
 * Grouping yields new group objects on every annotation write and every query
 * change, so blocks compare what they show: the book and its annotations.
 */
export const BookNotesBlock = React.memo(BookNotesBlockView, (prev, next) =>
    prev.onNavigate === next.onNavigate &&
    prev.onOpenBook === next.onOpenBook &&
    prev.group.bookId === next.group.bookId &&
    prev.group.annotations.length === next.group.annotations.length &&
    prev.group.annotations.every((annotation, i) => annotation === next.group.annotations[i]),
);
