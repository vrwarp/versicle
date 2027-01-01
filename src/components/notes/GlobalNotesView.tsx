import React, { useState, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { NotesSearchBar } from './NotesSearchBar';
import { BookNotesBlock } from './BookNotesBlock';
import { useGroupedAnnotations, type BookAnnotationGroup } from '@hooks/useGroupedAnnotations';
import { foldForSearch } from '../library/librarySearch';
import { useDebounce } from '@hooks/useDebounce';
import { BookOpen, Mic, Check, Trash2 } from 'lucide-react';
import { useBookStore } from '@store/useBookStore';
import { useLibraryStore } from '@store/useLibraryStore';
import { useAnnotationStore, selectPendingAudioBookmarks } from '@store/useAnnotationStore';
import { useToastStore } from '@store/useToastStore';
import { useBook } from '@store/libraryViewStore';
import type { UserAnnotation, UserInventoryItem } from '~types/user-data';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '../ui/Button';

interface GlobalNotesViewProps {
    onContentMissing: (bookId: string) => void;
}

/**
 * True when the book's file is not readable on this device: either a ghost
 * (no local metadata at all) or an offloaded book.
 */
function isContentMissing(bookId: string): boolean {
    const { staticMetadata, offloadedBookIds } = useLibraryStore.getState();
    return !staticMetadata[bookId] || offloadedBookIds.has(bookId);
}

/**
 * Keeps the annotations whose text, note or book holds the folded query. Folding
 * matters because a highlight made under forced Traditional display stores
 * Traditional text while the reader may type Simplified (or the reverse), and
 * IMEs and books disagree on fullwidth forms.
 */
function filterGroups(
    groups: BookAnnotationGroup[],
    foldedQuery: string,
    books: Record<string, UserInventoryItem>,
): BookAnnotationGroup[] {
    const matches = (text?: string) => !!text && foldForSearch(text).includes(foldedQuery);
    return groups
        .map(group => {
            const book = books[group.bookId];
            // Searching for a book by its title or author finds every note made in it.
            if (matches(book?.customTitle || book?.title) || matches(book?.customAuthor || book?.author)) return group;
            const annotations = group.annotations.filter(ann => matches(ann.text) || matches(ann.note));
            return { ...group, annotations, latestActivity: annotations.at(-1)?.created ?? 0 };
        })
        .filter(group => group.annotations.length > 0)
        .sort((a, b) => b.latestActivity - a.latestActivity);
}

function discardBookmark(bookmark: UserAnnotation) {
    useAnnotationStore.getState().remove(bookmark.id);
    useToastStore.getState().showToast('notes.bookmark.discarded', 'info', 8000, {
        label: 'notes.bookmark.undo',
        onAction: () => { useAnnotationStore.getState().add(bookmark); },
    });
}

function keepBookmark(bookmark: UserAnnotation) {
    const store = useAnnotationStore.getState();
    store.remove(bookmark.id);
    store.add({ ...bookmark, type: 'highlight' });
    useToastStore.getState().showToast('notes.bookmark.kept', 'success');
}

/** Keep and Discard remove their own row; move keyboard focus to a neighbouring one first. */
function focusNeighbourRow(button: HTMLElement) {
    const row = button.closest('[data-bookmark-row]');
    (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector('button')?.focus();
}

// useBook also knows synced books whose file is not on this device.
const BookmarkBookTitle: React.FC<{ bookId: string }> = ({ bookId }) => {
    const book = useBook(bookId);
    return (
        <span lang={book?.language} className="block text-sm italic text-muted-foreground mb-1 line-clamp-1 break-words">
            {book?.title || 'Unknown Book'}
        </span>
    );
};

export const GlobalNotesView: React.FC<GlobalNotesViewProps> = ({ onContentMissing }) => {
    const [rawQuery, setRawQuery] = useState('');
    const debouncedQuery = useDebounce(rawQuery, 300).trim();
    const foldedQuery = useMemo(() => foldForSearch(debouncedQuery), [debouncedQuery]);
    const books = useBookStore(state => state.books);
    // A query that folds to nothing (a lone 「) still searches literally.
    const matchedGroups = useGroupedAnnotations(foldedQuery ? '' : debouncedQuery);
    // Without a search, pending audio bookmarks are listed in the inbox only.
    const groups = useMemo(() => {
        if (foldedQuery) return filterGroups(matchedGroups, foldedQuery, books);
        if (debouncedQuery) return matchedGroups;
        // A hidden bookmark must not decide where its book sorts: the order
        // follows the newest note that is actually listed (they are oldest first).
        let trimmed = false;
        const visible = matchedGroups.flatMap(group => {
            const annotations = group.annotations.filter(a => a.type !== 'audio-bookmark');
            if (annotations.length === group.annotations.length) return [group];
            trimmed = true;
            return annotations.length > 0 ? [{ ...group, annotations, latestActivity: annotations[annotations.length - 1].created }] : [];
        });
        return trimmed ? visible.sort((a, b) => b.latestActivity - a.latestActivity) : visible;
    }, [matchedGroups, debouncedQuery, foldedQuery, books]);
    const matchCount = groups.reduce((total, g) => total + g.annotations.length, 0);
    const navigate = useNavigate();

    const pendingBookmarks = useAnnotationStore(useShallow(selectPendingAudioBookmarks));

    const handleNavigate = useCallback((bookId: string, cfiRange: string) => {
        if (isContentMissing(bookId)) {
            onContentMissing(bookId);
            return;
        }
        navigate(`/read/${bookId}?cfi=${encodeURIComponent(cfiRange)}`);
    }, [navigate, onContentMissing]);

    const handleOpenBook = useCallback((bookId: string) => {
        if (isContentMissing(bookId)) {
            onContentMissing(bookId);
            return;
        }
        navigate(`/read/${bookId}`);
    }, [navigate, onContentMissing]);

    // OPTIMIZATION: Memoize mapped output to prevent O(N) mapping on every search input keystroke
    const renderedGroups = useMemo(() => {
        return groups.map(group => (
            <BookNotesBlock
                key={group.bookId}
                group={group}
                onNavigate={handleNavigate}
                onOpenBook={handleOpenBook}
            />
        ));
    }, [groups, handleNavigate, handleOpenBook]);

    return (
        <div className="flex-1 w-full max-w-4xl mx-auto flex flex-col gap-6" data-testid="global-notes-view">
            <div className="sticky top-0 z-10 bg-background/95 backdrop-blur py-4 -mx-4 px-4 sm:mx-0 sm:px-0">
                <NotesSearchBar
                    value={rawQuery}
                    onChange={setRawQuery}
                />
                {/* Live region for accessibility */}
                <div role="status" aria-live="polite" className="sr-only">
                    {debouncedQuery ? (
                        groups.length === 0 ? 'No annotations found' : `${matchCount} ${matchCount === 1 ? 'annotation' : 'annotations'} found in ${groups.length} ${groups.length === 1 ? 'book' : 'books'}`
                    ) : ''}
                </div>
            </div>

            <div className="flex flex-col gap-2 pb-24">
                {pendingBookmarks.length > 0 && !debouncedQuery && (
                    <div className="mb-6">
                        <h2 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-2">
                            <Mic size={16} aria-hidden="true" className="text-orange-500" /> Audio Bookmarks Inbox ({pendingBookmarks.length})
                        </h2>
                        <div className="flex flex-col gap-3">
                            {pendingBookmarks.map(bookmark => {
                                return (
                                    <div key={bookmark.id} data-bookmark-row className="rounded-xl border border-orange-500/30 bg-orange-500/5">
                                        <div className="p-4 flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
                                            <button
                                                type="button"
                                                className="flex-1 min-w-0 w-full text-left rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                onClick={() => handleNavigate(bookmark.bookId, bookmark.cfiRange)}
                                            >
                                                <BookmarkBookTitle bookId={bookmark.bookId} />
                                                <span lang={books[bookmark.bookId]?.language} className="block text-sm text-foreground line-clamp-3 break-words">
                                                    "{bookmark.text}"
                                                </span>
                                            </button>
                                            <div className="flex gap-2 w-full sm:w-auto">
                                                <Button
                                                    variant="outline"
                                                    size="sm"
                                                    className="flex-1 sm:flex-none [@media(pointer:coarse)]:h-11 text-destructive hover:bg-destructive/10 border-destructive/20"
                                                    onClick={(e) => { focusNeighbourRow(e.currentTarget); discardBookmark(bookmark); }}
                                                >
                                                    <Trash2 size={16} aria-hidden="true" className="mr-2" /> Discard
                                                </Button>
                                                <Button
                                                    variant="default"
                                                    size="sm"
                                                    className="flex-1 sm:flex-none [@media(pointer:coarse)]:h-11 bg-orange-700 hover:bg-orange-800 text-white"
                                                    onClick={(e) => { focusNeighbourRow(e.currentTarget); keepBookmark(bookmark); }}
                                                >
                                                    <Check size={16} aria-hidden="true" className="mr-2" /> Keep
                                                </Button>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}

                {groups.length === 0 && !debouncedQuery && pendingBookmarks.length > 0 ? null : groups.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 text-center px-4">
                        {debouncedQuery ? (
                            <>
                                <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
                                    <BookOpen className="w-8 h-8 text-muted-foreground" />
                                </div>
                                <h3 className="text-xl font-bold mb-2">No results found</h3>
                                <p className="text-muted-foreground text-center max-w-md [overflow-wrap:anywhere]">
                                    No annotations or notes matching "{debouncedQuery}" were found in your library.
                                </p>
                                <Button
                                    variant="secondary"
                                    onClick={(e) => {
                                        setRawQuery('');
                                        // This button disappears with the empty result.
                                        e.currentTarget.closest('[data-testid="global-notes-view"]')
                                            ?.querySelector('input')?.focus();
                                    }}
                                    className="mt-6"
                                    aria-label="Clear search query"
                                >
                                    Clear search
                                </Button>
                            </>
                        ) : (
                            <>
                                <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
                                    <BookOpen className="w-8 h-8 text-muted-foreground" />
                                </div>
                                <h3 className="text-xl font-bold mb-2">No annotations yet</h3>
                                <p className="text-muted-foreground text-center max-w-md text-balance mb-6">
                                    Read a book and highlight text to create your first annotation.
                                    Your highlights and notes will appear here across all your devices.
                                </p>
                            </>
                        )}
                    </div>
                ) : (
                    renderedGroups
                )}
            </div>
        </div>
    );
};
