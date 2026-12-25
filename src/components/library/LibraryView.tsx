import React, { useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo, Suspense } from 'react';
import { useLibraryStore } from '@store/useLibraryStore';
import { useBookStore } from '@store/useBookStore';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { useAllBooks } from '@store/libraryViewStore';
import { createLogger } from '@lib/logger';
import { measureSince } from '@lib/perf';
import { importWithChunkReload } from '@lib/chunkReload';
import { formatToastBookTitle } from '@lib/utils';
import { useToastStore } from '@store/useToastStore';
import { BookCard } from './BookCard';
import { BookListItem } from './BookListItem';
import { EmptyLibrary } from './EmptyLibrary';
import { ImportProgressUI } from './ImportProgressUI';
import { SyncPulseIndicator } from '../sync/SyncPulseIndicator';
import { Upload, Settings, LayoutGrid, List as ListIcon, FilePlus, Loader2, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { ImportSourceDialog } from './ImportSourceDialog';
import { ContentMissingDialog } from './ContentMissingDialog';
import { RestoreMismatchDialog } from './RestoreMismatchDialog';
import { getGoogleAuthClient } from '@domains/google';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { useShallow } from 'zustand/react/shallow';
import { DeleteBookDialog } from './DeleteBookDialog';
import { OffloadBookDialog } from './OffloadBookDialog';
import type { BookMetadata } from '~types/book';
import { ReprocessingInterstitial } from './ReprocessingInterstitial';
import { CURRENT_BOOK_VERSION } from '@lib/constants';
import { useNavigate, useLocation } from 'react-router-dom';
import { AppError, DuplicateBookError } from '~types/errors';
import { ReplaceBookDialog } from './ReplaceBookDialog';
import { useNavigationGuard } from '@hooks/useNavigationGuard';
import { BackButtonPriority } from '@store/useBackNavigationStore';
import { useImportController } from '@app/library/useImportController';
import { presentError } from '@app/errors/presentError';
import { LibrarySearchBar, type LibrarySearchBarRef } from './LibrarySearchBar';
import { collationRanks } from './libraryOrder';
import {
  LIBRARY_PAGE_SIZE,
  recallLibraryPager,
  recallLibraryQuery,
  recallLibraryScroll,
  rememberLibraryPager,
  rememberLibraryQuery,
  rememberLibraryScroll,
} from './libraryPaging';

const logger = createLogger('LibraryView');

/** Header dropdown value → route. The shell renders every one of these. */
const CONTEXT_ROUTES: Record<string, string> = {
  library: '/',
  notes: '/notes',
  search: '/search',
  drive: '/drive',
};

/** Names the page for heading navigation; the visible title is a select. */
const CONTEXT_HEADINGS: Record<string, string> = {
  library: 'Library',
  notes: 'Notes',
  search: 'Search',
  drive: 'Google Drive',
};

/**
 * Folds text for the shelf search, so that what is typed on a plain keyboard
 * finds what the metadata spells differently: accents ("bronte" finds Brontë,
 * composed or decomposed) and typographic quotes and dashes ("ender's" finds
 * Ender’s). The sort already collates accented letters with their base letter.
 */
function foldForSearch(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[\u2018\u2019\u02BC\u2032]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2010-\u2015]/g, '-')
    .toLowerCase();
}

let libraryMountedMeasured = false;
function measureLibraryMountedOnce(): void {
  if (libraryMountedMeasured) return;
  libraryMountedMeasured = true;
  measureSince('app:library-mounted', 0);
}

// Wrapped in importWithChunkReload: a chunk fetch aborted mid-flight is
// cached as rejected for the document's lifetime, permanently breaking the
// view until a reload refreshes the module map (see chunkReload.ts).
const GlobalNotesViewLazy = React.lazy(
  importWithChunkReload(
    () => import('../notes/GlobalNotesView').then((m) => ({ default: m.GlobalNotesView })),
    'global-notes',
  ),
);
const GlobalSemanticSearchViewLazy = React.lazy(
  importWithChunkReload(
    () => import('../search/GlobalSemanticSearchView').then((m) => ({ default: m.GlobalSemanticSearchView })),
    'global-search',
  ),
);
// The Drive shelf (`/drive`) — lazy for the same reason as the other
// contexts: the boot surface is the library, and the Drive preview stack
// should not ride in its chunk.
const DriveLibraryViewLazy = React.lazy(
  importWithChunkReload(
    () => import('../drive/DriveLibraryView').then((m) => ({ default: m.DriveLibraryView })),
    'drive-shelf',
  ),
);

interface LibraryViewProps {
  /** Which context this route renders: the library grid, notes, search, or the Drive shelf. */
  context?: 'library' | 'notes' | 'search' | 'drive';
}

/**
 * The main library view component.
 * Displays the user's collection of books in a responsive grid or list and allows importing new books.
 * Handles fetching books from the store.
 *
 * The view context is ROUTE state, not a synced preference — `/` renders
 * the library, `/notes` renders this same shell in notes context (the
 * header Select navigates). The notes view itself is lazy so it stays out
 * of the boot-surface chunk.
 *
 * @returns A React component rendering the library interface.
 */
export const LibraryView: React.FC<LibraryViewProps> = ({ context = 'library' }) => {
  // OPTIMIZATION: Use useShallow to prevent re-renders when importProgress/uploadProgress changes
  const books = useAllBooks();
  const {
    isLoading,
    error,
    isImporting,
    setError
  } = useLibraryStore(useShallow(state => ({
    isLoading: state.isLoading,
    error: state.error,
    isImporting: state.isImporting,
    setError: state.setError
  })));
  const controller = useImportController();


  const { libraryLayout, setLibraryLayout, libraryFilterMode, setLibraryFilterMode, librarySortOrder, setLibrarySortOrder } = usePreferencesStore(useShallow(state => ({
    libraryLayout: state.libraryLayout,
    setLibraryLayout: state.setLibraryLayout,
    libraryFilterMode: state.libraryFilterMode,
    setLibraryFilterMode: state.setLibraryFilterMode,
    librarySortOrder: state.librarySortOrder,
    setLibrarySortOrder: state.setLibrarySortOrder
  })));

  // Local aliases for the persisted layout preference (grid by default)
  const viewMode = libraryLayout || 'grid';
  const setViewMode = setLibraryLayout;
  const showToast = useToastStore(state => state.showToast);
  const searchBarRef = useRef<LibrarySearchBarRef>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const allBooksFilterRef = useRef<HTMLButtonElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(recallLibraryQuery);
  const navigate = useNavigate();
  const location = useLocation();

  // Modal State Coordination
  const [activeModal, setActiveModal] = useState<{
    type: 'delete' | 'offload';
    book: BookMetadata;
  } | null>(null);

  const [duplicateQueue, setDuplicateQueue] = useState<File[]>([]);
  const currentDuplicate = duplicateQueue[0];
  const [bookToRestore, setBookToRestore] = useState<BookMetadata | null>(null);
  const [reprocessingBookId, setReprocessingBookId] = useState<string | null>(null);

  useNavigationGuard(() => {
    setActiveModal(null);
  }, BackButtonPriority.MODAL, !!activeModal);

  useNavigationGuard(() => {
    setDuplicateQueue(prev => prev.slice(1));
  }, BackButtonPriority.MODAL, duplicateQueue.length > 0);

  // Boot milestone: first LibraryView commit (duration = time from the
  // navigation timeOrigin; emitted once per page load).
  useEffect(() => {
    measureLibraryMountedOnce();
  }, []);

  const { staticMetadata, offloadedBookIds } = useLibraryStore(useShallow(state => ({
    staticMetadata: state.staticMetadata,
    offloadedBookIds: state.offloadedBookIds
  })));

  // Static-metadata hydration has ONE owner — the LibraryService
  // inventory-delta subscription started by the boot task
  // (src/app/boot/whenHydrated.ts); this view does not hydrate it.

  const [isImportSourceOpen, setIsImportSourceOpen] = useState(false);
  const [isContentMissingOpen, setIsContentMissingOpen] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  // The file that failed the content-hash gate on restore, held so the user
  // can proceed anyway from the mismatch warning.
  const [restoreMismatchFile, setRestoreMismatchFile] = useState<File | null>(null);

  // The import dialog's "Google Drive" choice switches to the Drive shelf
  // route (no dialog). The token is acquired here, from the user's gesture,
  // so the shelf can hydrate previews without a popup of its own (a popup
  // outside a gesture is what gets a user force-disconnected).
  const handleBrowseDrive = async () => {
    try {
      // User gesture: silent token when cached, interactive connect otherwise.
      await getGoogleAuthClient().getTokenInteractive('drive');
      navigate('/drive');
    } catch (error) {
      logger.error("Failed to access Drive", error);
      showToast("Couldn't open Google Drive. Check the connection in Settings.", 'error', undefined, {
        label: 'Open settings',
        onAction: () => navigate('/settings/sync'),
      });
    }
  };

  const handleRestore = useCallback((book: BookMetadata) => {
    setBookToRestore(book);
    setIsContentMissingOpen(true);
  }, []);

  const booksRef = useRef(books);
  useEffect(() => {
    booksRef.current = books;
  }, [books]);
  const handleNotesContentMissing = useCallback((bookId: string) => {
    const book = booksRef.current.find((b) => b.id === bookId);
    // Notes outlive their book. A deleted one has no row to restore, so
    // say why nothing opens instead of ignoring the click.
    if (book) handleRestore(book);
    else showToast('This book is no longer in your library. Reassign its notes to another book to open them.', 'info');
  }, [handleRestore, showToast]);

  // The other contexts take nothing from the library rows. Their elements are
  // held so that a library delta (one progress write per spoken sentence while
  // read-aloud runs in the background) re-renders this shell, not every note
  // or Drive card.
  const contextView = useMemo(() => {
    switch (context) {
      case 'notes':
        return <GlobalNotesViewLazy onContentMissing={handleNotesContentMissing} />;
      case 'search':
        return <GlobalSemanticSearchViewLazy />;
      case 'drive':
        return <DriveLibraryViewLazy viewMode={viewMode} />;
      default:
        return null;
    }
  }, [context, viewMode, handleNotesContentMissing]);

  const handledLocationStateRef = useRef<unknown>(null);

  // Check for reprocessing or missing-file restore request from navigation state
  useEffect(() => {
    const state = location.state as { reprocessBookId?: string; restoreBookId?: string } | null;
    if (!state || handledLocationStateRef.current === state) return;
    const { reprocessBookId, restoreBookId } = state;
    if (!reprocessBookId && !restoreBookId) return;
    if (restoreBookId && isLoading) return;

    handledLocationStateRef.current = state;
    // Clear state to prevent reopening on reload/navigation
    window.history.replaceState({}, document.title);
    // Defer state update to avoid triggering cascading renders
    setTimeout(() => {
      if (reprocessBookId) {
        setReprocessingBookId(reprocessBookId);
      }
      if (restoreBookId) {
        const targetBook = books.find((b) => b.id === restoreBookId);
        if (targetBook) {
          handleRestore(targetBook);
        } else {
          showToast('Book not found in library', 'error');
        }
      }
    }, 0);
  }, [location.state, isLoading, books, handleRestore, showToast]);

  const handlePerformRestore = async (file: File, allowContentMismatch = false) => {
    if (!bookToRestore) return;

    const restoredId = bookToRestore.id;
    const restoredTitle = bookToRestore.title;

    setIsRestoring(true);
    try {
      await controller.restoreBook(restoredId, file, { allowContentMismatch });
      showToast(
        `Restored "${restoredTitle}"`,
        'success',
        5000,
        { label: 'common.open', onAction: () => navigate(`/read/${restoredId}`), opensBookId: restoredId },
      );
      setRestoreMismatchFile(null);
      setIsContentMissingOpen(false);
      setBookToRestore(null);
    } catch (err) {
      // The toast or the warning below reports it; the page banner would repeat
      // it and stay behind after the reader has moved on.
      setError(null);
      // A content-hash mismatch is recoverable: the user may have deliberately
      // updated the EPUB. Offer a "proceed anyway" warning instead of failing.
      if (!allowContentMismatch && err instanceof AppError && err.code === 'INGEST_FILE_MISMATCH') {
        setRestoreMismatchFile(file);
        return;
      }
      logger.error("Restore failed", err);
      showToast(`Couldn't restore "${restoredTitle}": ${presentError(err)}`, "error");
    } finally {
      setIsRestoring(false);
    }
  };

  // Reads the maps at click time: as dependencies they would hand every
  // mounted card a new callback, and so a re-render, on each metadata write.
  const handleBookOpen = useCallback((book: BookMetadata, cfi?: string) => {
    const { staticMetadata, offloadedBookIds } = useLibraryStore.getState();
    // Check if file is missing (Ghost or Offloaded)
    const isGhost = !staticMetadata[book.id] && !offloadedBookIds.has(book.id);
    const isOffloaded = book.isOffloaded || offloadedBookIds.has(book.id);

    if (isGhost || isOffloaded) {
      handleRestore(book);
      return;
    }

    const effectiveVersion = book.version ?? 0;
    if (effectiveVersion < CURRENT_BOOK_VERSION) {
      setReprocessingBookId(book.id);
    } else {
      navigate(cfi ? `/read/${book.id}?cfi=${encodeURIComponent(cfi)}` : `/read/${book.id}`);
    }
  }, [navigate, handleRestore]);

  // Missing-file (ghost / offloaded) books are routed to the restore flow by
  // handleBookOpen itself.
  // Resume badge (no cfi): do NOT auto-update location. Let the Reader View's Smart Resume Toast handle the prompt.
  // A device picked by name in "Resume from..." has already been chosen, and
  // that prompt only offers one that is ahead: open the book at its place.
  const handleResumeReading = useCallback((book: BookMetadata, _deviceId: string, cfi?: string) => {
    handleBookOpen(book, cfi);
  }, [handleBookOpen]);

  /** Imports files from the picker or a drop: one book, several, or ZIP archives. */
  const importPickedFiles = useCallback((picked: File[]) => {
    const supported = picked.filter((f) => /\.(epub|zip)$/i.test(f.name));
    if (supported.length === 0) {
      if (picked.length > 0) showToast("Only .epub and .zip files are supported", "error");
      return;
    }
    const skipped = picked.length - supported.length;
    if (skipped > 0) {
      showToast(`Skipped ${skipped} unsupported ${skipped === 1 ? 'file' : 'files'}`, "error");
    }

    const [file] = supported;
    if (supported.length > 1 || /\.zip$/i.test(file.name)) {
      controller.importFiles(supported).catch((err) => {
        showToast(`Import failed: ${presentError(err)}`, "error");
      });
      return;
    }

    controller.importFile(file).then((result) => {
      const bookId = 'bookId' in result ? result.bookId : undefined;
      const storedBook = bookId ? useBookStore.getState()?.books?.[bookId] : undefined;
      const label = formatToastBookTitle(file.name, storedBook?.customTitle || storedBook?.title);
      showToast(
        `Imported "${label}"`,
        "success",
        5000,
        bookId ? { label: 'common.open', onAction: () => navigate(`/read/${bookId}`), opensBookId: bookId } : undefined,
      );
    }).catch((err) => {
      if (err instanceof DuplicateBookError) {
        setDuplicateQueue(prev => [...prev, file]);
      } else {
        showToast(`Import failed: ${presentError(err)}`, "error");
      }
    });
  }, [controller, navigate, showToast]);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    importPickedFiles(Array.from(e.target.files ?? []));
    // Reset input so same file can be selected again if needed
    if (e.target.value) {
      e.target.value = '';
    }
  };

  const handleConfirmReplace = async () => {
    if (!currentDuplicate) return;
    try {
      const result = await controller.replaceFile(currentDuplicate);
      const bookId = 'bookId' in result ? result.bookId : undefined;
      const storedBook = bookId ? useBookStore.getState()?.books?.[bookId] : undefined;
      const label = formatToastBookTitle(currentDuplicate.name, storedBook?.customTitle || storedBook?.title);
      showToast(
        `Replaced "${label}"`,
        "success",
        bookId ? 5000 : undefined,
        bookId ? { label: 'common.open', onAction: () => navigate(`/read/${bookId}`), opensBookId: bookId } : undefined,
      );
    } catch (e) {
      showToast(`Replace failed: ${presentError(e)}`, "error");
      throw e;
    }
  };


  // Dragged text and links are not importable, so only files raise the overlay.
  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types?.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    if (!dragActive) setDragActive(true);
  }, [dragActive]);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setDragActive(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    importPickedFiles(Array.from(e.dataTransfer.files ?? []));
  }, [importPickedFiles]);

  const triggerFileUpload = () => {
    fileInputRef.current?.click();
  };

  // Action Handlers
  const handleDelete = useCallback((book: BookMetadata) => {
    setActiveModal({ type: 'delete', book });
  }, []);

  const handleOffload = useCallback((book: BookMetadata) => {
    setActiveModal({ type: 'offload', book });
  }, []);



  // OPTIMIZATION: Memoize filtered and sorted books
  // Only the LIBRARY context consumes this (the search bar's counts and the
  // grid/list bodies below are both inside `context === 'library'` branches).
  // /notes, /search and /drive render their own lazy views, so filtering and
  // the O(N log N) collator sort are pure waste there — return `books`
  // untouched instead (identity-stable, so nothing downstream churns).
  const filteredAndSortedBooks = useMemo(() => {
    if (context !== 'library') return books;
    // BOLT OPTIMIZATION: Use debounced search query to prevent filtering/sorting on every keystroke
    const words = foldForSearch(debouncedSearchQuery).split(/\s+/).filter(Boolean);
    const isDownloadedFilter = libraryFilterMode === 'downloaded';

    // 1 & 2. Mapless single-pass filter to prevent intermediate array allocations and GC thrashing
    const filtered: typeof books = [];
    for (let i = 0; i < books.length; i++) {
      const book = books[i];

      let isMatch = true;
      if (words.length > 0) {
        // Every word must appear, in the title or the author, so "orwell 1984"
        // finds the book. Folding runs only while a query is active, which
        // spares it on the frequent lastRead updates.
        const haystack = foldForSearch(`${book.title || ''} ${book.author || ''}`);
        isMatch = words.every((word) => haystack.includes(word));
      }

      if (isMatch) {
        // The "On Device" filter keeps only books whose file is present, i.e.
        // that have a staticMetadata entry; ghost and offloaded books are dropped.
        // (An offloaded book KEEPS its staticMetadata row — only the file
        // is gone — so it needs its own check.)
        if (
          isDownloadedFilter &&
          (!staticMetadata[book.id] || book.isOffloaded || offloadedBookIds.has(book.id))
        ) {
          continue;
        }
        filtered.push(book);
      }
    }

    // 3. Sort the filtered results. The alphabetical orders compare
    // precomputed collation ranks (see libraryOrder.ts), taken over the whole
    // library so a query or filter change finds them ready.
    const ranks =
      librarySortOrder === 'title' || librarySortOrder === 'author'
        ? collationRanks(books, librarySortOrder)
        : undefined;
    const titleRanks = librarySortOrder === 'author' ? collationRanks(books, 'title') : undefined;
    const rankOf = (text: string | undefined) => ranks?.get(text || '') ?? 0;
    const titleRankOf = (text: string | undefined) => titleRanks?.get(text || '') ?? 0;
    return filtered.sort((a, b) => {
      switch (librarySortOrder) {
        case 'recent':
          // Sort by addedAt descending (newest first)
          return (b.addedAt || 0) - (a.addedAt || 0);
        case 'last_read': {
          // Sort by lastRead from reading state descending (most recently read first)
          // OPTIMIZATION: Use pre-computed lastRead from useAllBooks
          // Books never opened follow, newest first.
          return (b.lastRead || 0) - (a.lastRead || 0) || (b.addedAt || 0) - (a.addedAt || 0);
        }
        case 'author':
          // Sort by author ascending (A-Z) — numeric collation (I18N-10).
          // Books without an author go last; one author's books are in title order.
          return (
            Number(!a.author) - Number(!b.author) ||
            rankOf(a.author) - rankOf(b.author) ||
            titleRankOf(a.title) - titleRankOf(b.title)
          );
        case 'title':
          // Sort by title ascending (A-Z) — numeric collation (I18N-10)
          return rankOf(a.title) - rankOf(b.title);
        default:
          return 0;
      }
    });
  }, [context, books, debouncedSearchQuery, librarySortOrder, libraryFilterMode, staticMetadata, offloadedBookIds]);

  // Paging: only `visibleCount` books are mounted; the rest page in as the
  // sentinel scrolls into range (the Drive shelf's pattern). The state is
  // keyed to the active query/filter/sort so a changed list starts back at
  // page one, and adjusted DURING RENDER (React's "reset state on prop change"
  // pattern) rather than in an effect.
  //
  // Without IntersectionObserver there is nothing to drive the paging, so the
  // whole list is mounted, as it always was.
  const canPage = typeof IntersectionObserver !== 'undefined';
  const listKey = `${debouncedSearchQuery}\u0000${libraryFilterMode ?? ''}\u0000${librarySortOrder ?? ''}`;
  // Seeded from the depth last reached (see libraryPaging.ts): a return from
  // the reader finds the shelf as deep as it was left.
  const [pager, setPager] = useState(() => recallLibraryPager(listKey));
  if (pager.key !== listKey) setPager({ key: listKey, count: LIBRARY_PAGE_SIZE });
  const total = filteredAndSortedBooks.length;
  const visibleCount = !canPage ? total : pager.key === listKey ? pager.count : LIBRARY_PAGE_SIZE;
  useEffect(() => {
    rememberLibraryPager(pager);
  }, [pager]);
  useEffect(() => {
    rememberLibraryQuery(debouncedSearchQuery);
  }, [debouncedSearchQuery]);

  // Scroll offset across a trip to the reader. The reader's back button PUSHES
  // `/` instead of stepping back in history, so the browser restores nothing;
  // without this the shelf reopens at the top however deep it was left. Layout
  // effects, so the offset is read while the shelf is still in the document
  // and written before the first paint.
  const listKeyRef = useRef(listKey);
  useLayoutEffect(() => {
    listKeyRef.current = listKey;
  }, [listKey]);
  useLayoutEffect(() => {
    if (context !== 'library') return;
    const top = recallLibraryScroll(listKeyRef.current);
    if (top > 0) window.scrollTo({ top, behavior: 'instant' });
    return () => rememberLibraryScroll(listKeyRef.current, window.scrollY);
  }, [context]);

  const visibleBooks = useMemo(
    () => (visibleCount >= total ? filteredAndSortedBooks : filteredAndSortedBooks.slice(0, visibleCount)),
    [filteredAndSortedBooks, visibleCount, total],
  );

  // Infinite scroll. The observer is rebuilt on every page because a fresh
  // observe() re-reports the sentinel's current state: if the new page still
  // didn't push it out of range the next page loads immediately, and once it
  // does the callback simply stops firing.
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!canPage || !el || visibleCount >= total) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setPager((p) => (p.key === listKey ? { ...p, count: p.count + LIBRARY_PAGE_SIZE } : p));
        }
      },
      { rootMargin: '600px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [canPage, visibleCount, total, listKey]);

  // OPTIMIZATION: Memoize rendered VDOM items to prevent O(N) allocation on every keystroke in the search bar.
  // When `searchQuery` updates (keystroke), LibraryView re-renders immediately, but `debouncedSearchQuery`
  // (and thus `filteredAndSortedBooks`) stays the same until the debounce delay elapses.
  // Only the ACTIVE layout's item array is built: computing both on every
  // library change would allocate two full element trees for an N-book
  // library when exactly one of them is ever rendered.
  // Both are consumed ONLY under `context === 'library'`, so the other three
  // contexts skip the whole element tree too (the Drive shelf is a separate
  // lazy component and builds its own rows).
  const renderedGridItems = useMemo(() => {
    if (context !== 'library' || viewMode !== 'grid') return null;
    return visibleBooks.map((book) => {
      const isGhostBook = !staticMetadata[book.id] && !offloadedBookIds.has(book.id);
      return (
        <div key={book.id} className="flex justify-center">
          <BookCard
            book={book}
            isGhostBook={isGhostBook}
            onOpen={handleBookOpen}
            onDelete={handleDelete}
            onOffload={handleOffload}
            onRestore={handleRestore}
            onResume={handleResumeReading}
          />
        </div>
      );
    });
  }, [context, viewMode, visibleBooks, staticMetadata, offloadedBookIds, handleBookOpen, handleDelete, handleOffload, handleRestore, handleResumeReading]);

  const renderedListItems = useMemo(() => {
    if (context !== 'library' || viewMode !== 'list') return null;
    return visibleBooks.map((book) => {
      const isGhostBook = !staticMetadata[book.id] && !offloadedBookIds.has(book.id);
      return (
        <BookListItem
          key={book.id}
          book={book}
          isGhostBook={isGhostBook}
          onOpen={handleBookOpen}
          onDelete={handleDelete}
          onOffload={handleOffload}
          onRestore={handleRestore}
        />
      );
    });
  }, [context, viewMode, visibleBooks, staticMetadata, offloadedBookIds, handleBookOpen, handleDelete, handleOffload, handleRestore]);


  const isSearching = debouncedSearchQuery.trim() !== '';

  return (
    <div
      data-testid="library-view"
      className="container mx-auto px-4 py-8 max-w-7xl min-h-screen flex flex-col bg-background text-foreground relative"
      onDragEnter={handleDragOver}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      // Capture: a nested drop zone stops the event, and the overlay must still go.
      onDropCapture={() => setDragActive(false)}
      onDrop={handleDrop}
    >
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileSelect}
        accept=".epub,.zip"
        multiple
        className="hidden"
        data-testid="hidden-file-input"
        aria-label="Upload EPUB file"
      />


      {/* Drag Overlay */}
      {dragActive && (
        <div className="fixed inset-4 z-50 bg-background/90 backdrop-blur-sm flex items-center justify-center border-4 border-primary border-dashed rounded-xl transition-all duration-200 pointer-events-none">
          <div className="flex flex-col items-center gap-4 text-primary animate-in zoom-in-95 duration-200">
            <FilePlus className="w-20 h-20" />
            <p className="text-3xl font-bold text-center px-4">Drop EPUB or ZIP files to import</p>
          </div>
        </div>
      )}

      {/* Shared Modals */}
      <DeleteBookDialog
        isOpen={activeModal?.type === 'delete'}
        book={activeModal?.book || null}
        onClose={() => setActiveModal(null)}
      />
      <OffloadBookDialog
        isOpen={activeModal?.type === 'offload'}
        book={activeModal?.book || null}
        onClose={() => setActiveModal(null)}
      />
      <ReprocessingInterstitial
        isOpen={!!reprocessingBookId}
        bookId={reprocessingBookId}
        onComplete={() => {
          const id = reprocessingBookId;
          setReprocessingBookId(null);
          if (id) navigate(`/read/${id}`);
        }}
        onClose={() => setReprocessingBookId(null)}
      />

      <ReplaceBookDialog
        isOpen={!!currentDuplicate}
        onClose={() => setDuplicateQueue(prev => prev.slice(1))}
        onConfirm={handleConfirmReplace}
        fileName={currentDuplicate?.name || ''}
      />

      <ImportSourceDialog
        open={isImportSourceOpen}
        onOpenChange={setIsImportSourceOpen}
        onImportFromDevice={triggerFileUpload}
        onImportFromDrive={handleBrowseDrive}
      />

      {bookToRestore && !restoreMismatchFile && (
        <ContentMissingDialog
          open={isContentMissingOpen}
          onOpenChange={(open) => {
            setIsContentMissingOpen(open);
            if (!open) setBookToRestore(null);
          }}
          book={bookToRestore}
          onRestore={handlePerformRestore}
          isRestoring={isRestoring}
        />
      )}

      {bookToRestore && restoreMismatchFile && (
        <RestoreMismatchDialog
          isOpen={!!restoreMismatchFile}
          bookTitle={bookToRestore.title}
          onCancel={() => setRestoreMismatchFile(null)}
          onProceed={() => handlePerformRestore(restoreMismatchFile, true)}
        />
      )}

      <header className="mb-6 flex flex-col gap-4">
        <h1 className="sr-only">{CONTEXT_HEADINGS[context]}</h1>
        {/* Top Row: Title and Actions */}
        <div className="flex justify-between items-center">
          <div className="flex items-center gap-3">
            <Select value={context} onValueChange={(val) => navigate(CONTEXT_ROUTES[val] ?? '/')}>
              <SelectTrigger className="w-auto text-2xl sm:text-3xl font-bold border-0 shadow-none p-0 h-auto min-h-11 flex-shrink-0" aria-label="Select view context">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="library">My Library</SelectItem>
                <SelectItem value="notes">Notes</SelectItem>
                <SelectItem value="search">Search</SelectItem>
                <SelectItem value="drive">Google Drive</SelectItem>
              </SelectContent>
            </Select>
            <SyncPulseIndicator />
          </div>

          <div className="flex gap-2">
            {/* The Drive shelf renders the same grid/list layouts, so it shares
                the toggle (and the persisted preference behind it). */}
            {(context === 'library' || context === 'drive') && (
              <Button
                variant="secondary"
                size="icon"
                onClick={() => setViewMode(viewMode === 'grid' ? 'list' : 'grid')}
                className="shadow-sm"
                aria-label={viewMode === 'grid' ? "Switch to list view" : "Switch to grid view"}
                title={viewMode === 'grid' ? "Switch to list view" : "Switch to grid view"}
                data-testid="view-toggle-button"
              >
                {viewMode === 'grid' ? <ListIcon className="w-4 h-4" /> : <LayoutGrid className="w-4 h-4" />}
              </Button>
            )}
            {context === 'library' && (
              <Button
                onClick={() => setIsImportSourceOpen(true)}
                disabled={isImporting}
                className="gap-2 shadow-sm max-sm:px-3"
                // The text label is hidden below `sm`, leaving only a decorative icon.
                aria-label={isImporting ? 'Importing...' : 'Import Book'}
                data-testid="header-add-button"
              >
                {isImporting && books.length > 0 && !currentDuplicate ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="w-4 h-4" aria-hidden="true" />
                )}
                <span className="font-medium max-sm:sr-only">
                  {isImporting ? "Importing..." : "Import Book"}
                </span>
              </Button>
            )}
            <Button
              variant="secondary"
              size="icon"
              onClick={() => navigate('/settings')}
              className="shadow-sm"
              aria-label="Settings"
              title="Settings"
              data-testid="header-settings-button"
            >
              <Settings className="w-4 h-4" />
            </Button>
          </div>
        </div>

        {/* Combined Row: Search and Sort */}
        {context === 'library' && (
          <div className="flex flex-col gap-4 md:flex-row-reverse md:items-center md:justify-between">
            {/* Search Bar */}
            <div className="w-full md:w-72">
              <LibrarySearchBar
                ref={searchBarRef}
                initialQuery={debouncedSearchQuery}
                onQueryChange={setDebouncedSearchQuery}
                filteredCount={filteredAndSortedBooks.length}
                isFilteredEmpty={filteredAndSortedBooks.length === 0}
              />
            </div>

            <div className="flex flex-row items-center justify-between gap-2 w-full md:w-auto">
              {/* Filter Toggle */}
              <div role="group" aria-label="Filter books" className="flex items-center bg-muted/50 p-1 rounded-lg border shrink-0">
                <Button
                  ref={allBooksFilterRef}
                  aria-pressed={!libraryFilterMode || libraryFilterMode === 'all'}
                  variant={(!libraryFilterMode || libraryFilterMode === 'all') ? 'secondary' : 'ghost'}
                  size="sm"
                  onClick={() => setLibraryFilterMode('all')}
                  className="h-9 md:h-7 px-2 sm:px-3 text-xs"
                  data-testid="filter-all-books"
                >
                  All Books
                </Button>
                <Button
                  aria-pressed={libraryFilterMode === 'downloaded'}
                  variant={libraryFilterMode === 'downloaded' ? 'secondary' : 'ghost'}
                  size="sm"
                  onClick={() => setLibraryFilterMode('downloaded')}
                  className="h-9 md:h-7 px-2 sm:px-3 text-xs"
                  data-testid="filter-downloaded-books"
                >
                  On Device
                </Button>
              </div>

              {/* Sort By */}
              <div className="flex items-center gap-2 text-sm text-muted-foreground shrink-0">
                <span className="whitespace-nowrap hidden sm:inline" id="sort-by-label">Sort by:</span>
                <Select
                  value={librarySortOrder}
                  onValueChange={(val) => setLibrarySortOrder(val as 'recent' | 'last_read' | 'author' | 'title')}
                >
                  <SelectTrigger
                    className="w-[130px] sm:w-[180px] text-foreground text-xs sm:text-sm h-11 md:h-10"
                    data-testid="sort-select"
                    aria-label="Sort library by"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="recent">Recently Added</SelectItem>
                    <SelectItem value="last_read">Last Read</SelectItem>
                    <SelectItem value="author">Author</SelectItem>
                    <SelectItem value="title">Title</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        )}
      </header>

      {error && (
        <section className="mb-6 flex-none">
          <div className="p-4 bg-destructive/10 text-destructive rounded-lg flex items-center justify-between gap-2">
            <span className="min-w-0 break-words">{error}</span>
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 -my-2"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </section>
      )}

      {isLoading ? (
        <div
          className="flex justify-center items-center py-12 flex-1"
          role="status"
          aria-label="Loading library"
        >
          <Loader2 className="h-12 w-12 animate-spin text-primary" aria-hidden="true" />
          <span className="sr-only" aria-live="polite">Loading library...</span>
        </div>
      ) : context === 'notes' ? (
        <Suspense
          fallback={
            <div className="flex justify-center items-center py-12 flex-1" role="status" aria-label="Loading notes">
              <Loader2 className="h-12 w-12 animate-spin text-primary" aria-hidden="true" />
            </div>
          }
        >
          {contextView}
        </Suspense>
      ) : context === 'search' ? (
        <Suspense
          fallback={
            <div className="flex justify-center items-center py-12 flex-1" role="status" aria-label="Loading search">
              <Loader2 className="h-12 w-12 animate-spin text-primary" aria-hidden="true" />
            </div>
          }
        >
          {contextView}
        </Suspense>
      ) : context === 'drive' ? (
        <Suspense
          fallback={
            <div className="flex justify-center items-center py-12 flex-1" role="status" aria-label="Loading Google Drive">
              <Loader2 className="h-12 w-12 animate-spin text-primary" aria-hidden="true" />
            </div>
          }
        >
          {contextView}
        </Suspense>
      ) : (
        <section className="flex-1 w-full">
          {books.length === 0 ? (
            <EmptyLibrary onImport={triggerFileUpload} />
          ) : (
            <>
              <div className="mb-6 empty:hidden">
                <ImportProgressUI />
              </div>
              {filteredAndSortedBooks.length === 0 ? (
                <div
                  className="flex flex-col items-center justify-center py-12 text-center text-muted-foreground"
                  data-testid="library-no-matches"
                >
                  <p className="text-lg max-w-full break-words">
                    {isSearching ? `No books found matching "${debouncedSearchQuery}"` : 'No books on this device'}
                  </p>
                  {libraryFilterMode === 'downloaded' && (
                    <>
                      <p className="mt-1 text-sm">
                        {isSearching
                          ? 'Only books on this device were searched.'
                          : 'The files for your books are not stored here.'}
                      </p>
                      <Button
                        variant="link"
                        onClick={() => {
                          setLibraryFilterMode('all');
                          // This button is about to unmount; keep keyboard focus on the
                          // control that now says what is shown.
                          allBooksFilterRef.current?.focus();
                        }}
                        className="mt-2"
                      >
                        {isSearching ? 'Search all books' : 'Show all books'}
                      </Button>
                    </>
                  )}
                  {isSearching && (
                    <Button
                      variant="link"
                      onClick={(e) => {
                        searchBarRef.current?.clearSearch();
                        // This button is about to go. Keep the keyboard user's
                        // place, without raising a phone's on-screen keyboard.
                        if (e.detail === 0) searchBarRef.current?.focus();
                      }}
                      className="mt-2"
                    >
                      Clear search
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  {viewMode === 'grid' ? (
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-6 w-full">
                      {renderedGridItems}
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2 w-full">
                      {renderedListItems}
                    </div>
                  )}
                  {/* Infinite-scroll sentinel */}
                  {visibleCount < total && (
                    <div
                      ref={sentinelRef}
                      data-testid="library-scroll-sentinel"
                      className="flex items-center justify-center py-8 text-sm text-muted-foreground"
                      role="status"
                      aria-live="polite"
                    >
                      Showing {visibleCount} of {total} books
                    </div>
                  )}
                  {/* Spacer for bottom navigation or just breathing room */}
                  <div className="h-24" />
                </>
              )}
            </>
          )}
        </section>
      )}


    </div>
  );
};
