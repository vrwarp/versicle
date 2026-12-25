/**
 * DriveLibraryView — the Google Drive shelf, rendered by the `/drive` route
 * inside the same LibraryView shell as My Library / Notes / Search (the header
 * dropdown switches between them).
 *
 * It offers index-backed instant search, a manual re-scan and a pre-import
 * preview sheet, with the room a page affords. Two things the page treatment
 * brings:
 *
 *  - **Infinite scroll.** The whole index is reachable, paged in as the
 *    sentinel scrolls into range so a multi-thousand-file Drive folder never
 *    mounts at once.
 *  - **The library's own grid/list views.** Cover art and verified
 *    title/author come from the Drive preview cache (R4/R7), which is what
 *    makes a cover grid worth rendering at all — rows without a cached preview
 *    degrade to filename + size, never to a broken tile.
 *
 * The view is read-only over the PERSISTED index: nothing here triggers a Drive
 * scan except the explicit Refresh control.
 *
 * Importing a file the library already holds is a QUESTION, not a failure: the
 * shelf raises the library's own ReplaceBookDialog and, on confirmation,
 * re-imports with `{ overwrite: true }` (the orchestrator's Replace path, which
 * keeps the existing book's progress, notes and tags). Reporting that case as
 * "Failed to import" would name no cause and leave the user no way through.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';
import { Cloud, FolderSearch, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '../ui/Button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { LibrarySearchBar, type LibrarySearchBarRef } from '../library/LibrarySearchBar';
import { ReplaceBookDialog } from '../library/ReplaceBookDialog';
import { foldForSearch } from '../library/librarySearch';
import { useDriveStore, type DriveFileIndex } from '@store/useDriveStore';
import { useBookStore } from '@store/useBookStore';
import { useToastStore } from '@store/useToastStore';
import { BackButtonPriority } from '@store/useBackNavigationStore';
import { useNavigationGuard } from '@hooks/useNavigationGuard';
import { getDriveLibrarySync, getGoogleAuthClient, GoogleAuthRequiredError } from '@domains/google';
import { DuplicateBookError } from '~types/errors';
import { compareTitles, formatNumber, formatRelativeTime } from '@kernel/locale/format';
import { createLogger } from '@lib/logger';
import { formatToastBookTitle } from '@lib/utils';
import { DriveBookCard } from './DriveBookCard';
import { DriveBookListItem } from './DriveBookListItem';
import { DrivePreviewSheet } from './DrivePreviewSheet';
import { describeDriveError, DRIVE_RECONNECT_MESSAGE } from './driveErrors';

const logger = createLogger('DriveLibraryView');

/**
 * Files added per infinite-scroll page. Sized so one page reliably overshoots
 * a viewport in both layouts — an undersized page would leave the sentinel
 * parked inside the observer's root margin, which stalls paging until the next
 * intersection transition.
 */
const PAGE_SIZE = 24;

type DriveSortOrder = 'recent' | 'name' | 'size';
type DriveFilterMode = 'all' | 'new';

interface DriveLibraryViewProps {
  /** The shared library layout preference — the shelf honours the same toggle. */
  viewMode: 'grid' | 'list';
}

export const DriveLibraryView: React.FC<DriveLibraryViewProps> = ({ viewMode }) => {
  const navigate = useNavigate();
  const index = useDriveStore((s) => s.index);
  const lastScanTime = useDriveStore((s) => s.lastScanTime);
  const isScanning = useDriveStore((s) => s.isScanning);
  const linkedFolderId = useDriveStore((s) => s.linkedFolderId);
  const linkedFolderName = useDriveStore((s) => s.linkedFolderName);
  // Only the source filenames, compared shallowly: a progress or metadata
  // write to the library must not re-filter the shelf or re-render its rows.
  const sourceFilenames = useBookStore(
    useShallow((s) => Object.values(s.books).map((b) => b.sourceFilename)),
  );
  const showToast = useToastStore((state) => state.showToast);

  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [filterMode, setFilterMode] = useState<DriveFilterMode>('all');
  const [sortOrder, setSortOrder] = useState<DriveSortOrder>('recent');
  const [importingId, setImportingId] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<DriveFileIndex | null>(null);
  const [duplicateFile, setDuplicateFile] = useState<DriveFileIndex | null>(null);
  const searchBarRef = useRef<LibrarySearchBarRef>(null);

  /** Filenames the library already holds — the "already imported" signal. */
  const libraryFilenames = useMemo(() => new Set(sourceFilenames), [sourceFilenames]);

  // Sorted once per index/sort change, so typing only filters.
  const sortedIndex = useMemo(
    () =>
      [...index].sort((a, b) => {
        switch (sortOrder) {
          case 'name':
            return compareTitles(a.name, b.name);
          case 'size':
            return b.size - a.size;
          case 'recent':
          default:
            // ISO-8601 stamps compare lexicographically; newest first.
            return (b.modifiedTime || '').localeCompare(a.modifiedTime || '');
        }
      }),
    [index, sortOrder],
  );

  const filteredFiles = useMemo(() => {
    const query = foldForSearch(debouncedQuery);
    // Single-pass filter (no intermediate arrays): the index can hold
    // thousands of entries and this runs on every query change.
    const filtered: DriveFileIndex[] = [];
    for (const file of sortedIndex) {
      if (query && !foldForSearch(file.name).includes(query)) continue;
      if (filterMode === 'new' && libraryFilenames.has(file.name)) continue;
      filtered.push(file);
    }
    return filtered;
  }, [sortedIndex, debouncedQuery, filterMode, libraryFilenames]);

  // Paging state, keyed to the active query/filter/sort so a changed list
  // starts back at page one. Adjusted DURING RENDER (React's "reset state on
  // prop change" pattern, as in useDrivePreview) rather than in an effect.
  const listKey = `${debouncedQuery}\u0000${filterMode}\u0000${sortOrder}`;
  const [pager, setPager] = useState({ key: listKey, count: PAGE_SIZE });
  if (pager.key !== listKey) setPager({ key: listKey, count: PAGE_SIZE });
  const visibleCount = pager.key === listKey ? pager.count : PAGE_SIZE;

  const total = filteredFiles.length;
  const visibleFiles = useMemo(
    () => filteredFiles.slice(0, visibleCount),
    [filteredFiles, visibleCount],
  );

  // Infinite scroll. The observer is rebuilt on every page because a fresh
  // observe() re-reports the sentinel's current state: if the new page still
  // didn't push it out of range the next page loads immediately, and once it
  // does the callback simply stops firing.
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || visibleCount >= total) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setPager((p) => (p.key === listKey ? { ...p, count: p.count + PAGE_SIZE } : p));
        }
      },
      { rootMargin: '600px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visibleCount, total, listKey]);

  /** Download + import one Drive file; `overwrite` takes the Replace path. */
  const runImport = useCallback(async (file: DriveFileIndex, options?: { overwrite?: boolean }) => {
    setImportingId(file.id);
    try {
      // User gesture: interactive token acquisition.
      const bookId = await getDriveLibrarySync().importFile(file.id, file.name, options, { interactive: true });
      const storedBook = bookId ? useBookStore.getState().books[bookId] : undefined;
      const label = formatToastBookTitle(file.name, storedBook?.customTitle || storedBook?.title);
      showToast(
        options?.overwrite ? `Replaced "${label}"` : `Imported "${label}"`,
        'success',
        bookId ? 5000 : undefined,
        bookId ? { label: 'common.open', onAction: () => navigate(`/read/${bookId}`), opensBookId: bookId } : undefined,
      );
    } finally {
      setImportingId(null);
    }
  }, [navigate, showToast]);

  /** Offer sign-in, and say how it went: the popup alone leaves no trace here. */
  const promptReconnect = useCallback(() => {
    showToast(DRIVE_RECONNECT_MESSAGE, 'error', 5000, {
      label: 'common.reconnect',
      onAction: () => {
        getGoogleAuthClient().connect('drive').then(
          () => showToast('Google Drive reconnected. You can carry on.', 'success'),
          (error: unknown) => {
            logger.error('Drive reconnect failed', error);
            showToast('Google Drive was not reconnected. Try again.', 'error');
          },
        );
      },
    });
  }, [showToast]);

  /** Toast for a genuinely failed import/replace (never for a duplicate). */
  const reportFailure = useCallback((verb: 'import' | 'replace', file: DriveFileIndex, error: unknown) => {
    logger.error(`Drive ${verb} failed`, error);
    if (error instanceof GoogleAuthRequiredError) {
      promptReconnect();
    } else {
      // Mapped from error.code — the UI never relays raw service prose.
      showToast(`Failed to ${verb} "${file.name}": ${describeDriveError(error, 'file')}`, 'error');
    }
  }, [promptReconnect, showToast]);

  const handleImport = useCallback(async (file: DriveFileIndex) => {
    if (importingId) return; // One import at a time.

    // Ask BEFORE downloading. `libraryFilenames` reads the same inventory the
    // orchestrator's filename gate does, so this is the identical verdict —
    // just reached without first pulling the whole EPUB over the wire only to
    // hand back a question the user may answer with "cancel".
    if (libraryFilenames.has(file.name)) {
      setPreviewFile(null);
      setDuplicateFile(file);
      return;
    }

    try {
      await runImport(file);
      setPreviewFile((cur) => (cur?.id === file.id ? null : cur));
    } catch (error) {
      // Backstop for the gate's other half: the orchestrator also consults the
      // DB filename index, which can hold a book the inventory projection has
      // not caught up with. A duplicate is a PROMPT, not a failure — the
      // Replace path preserves the existing book's progress, notes and tags.
      if (error instanceof DuplicateBookError) {
        setPreviewFile(null);
        setDuplicateFile(file);
        return;
      }
      reportFailure('import', file, error);
    }
  }, [importingId, libraryFilenames, runImport, reportFailure]);

  // Back button (Android hardware / browser) closes the shelf's sheets rather
  // than leaving /drive under them — the same MODAL-priority contract the
  // library's own dialogs register (LibraryView).
  useNavigationGuard(
    useCallback(() => {
      // Only the sheet whose own import is running refuses to close.
      if (importingId && importingId === previewFile?.id) return;
      setPreviewFile(null);
    }, [importingId, previewFile]),
    BackButtonPriority.MODAL,
    !!previewFile,
  );
  useNavigationGuard(
    // Mid-replace this is deliberately inert: ReplaceBookDialog refuses its own
    // close while the import is in flight, and back must not undercut that by
    // unmounting the dialog — or, with no handler registered, the whole shelf.
    useCallback(() => {
      if (importingId) return;
      setDuplicateFile(null);
    }, [importingId]),
    BackButtonPriority.MODAL,
    !!duplicateFile,
  );

  const handleConfirmReplace = useCallback(async () => {
    const file = duplicateFile;
    if (!file) return;
    try {
      await runImport(file, { overwrite: true });
    } catch (error) {
      reportFailure('replace', file, error);
      // Rethrow: ReplaceBookDialog keeps itself open so the user can retry.
      throw error;
    }
  }, [duplicateFile, runImport, reportFailure]);

  const handleRefresh = useCallback(async () => {
    try {
      // User gesture: interactive token acquisition — after a reload or token
      // expiry the silent path can only fail, so Refresh must be allowed to
      // reprompt for sign-in instead of failing behind a generic toast.
      await getDriveLibrarySync().scanAndIndex({ interactive: true });
      const known = new Set(index.map((f) => f.id));
      const added = (useDriveStore.getState?.()?.index ?? []).filter((f) => !known.has(f.id)).length;
      showToast(
        added > 0
          ? `Found ${formatNumber(added)} new file${added === 1 ? '' : 's'} in Google Drive`
          : 'No new files in Google Drive',
        'success',
      );
    } catch (error) {
      logger.error('Drive index refresh failed', error);
      if (error instanceof GoogleAuthRequiredError) {
        promptReconnect();
      } else {
        showToast(`Could not refresh the list. ${describeDriveError(error, 'folder')}`, 'error');
      }
    }
  }, [index, promptReconnect, showToast]);

  const trimmedQuery = debouncedQuery.trim();
  const importingName = importingId ? index.find((f) => f.id === importingId)?.name : undefined;

  const refreshButton = (
    <Button
      variant="secondary"
      size="sm"
      onClick={handleRefresh}
      disabled={isScanning}
      data-testid="drive-refresh-button"
      className="gap-2 shrink-0 pointer-coarse:h-11"
    >
      {isScanning ? (
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
      ) : (
        <RefreshCw className="w-4 h-4" aria-hidden="true" />
      )}
      {isScanning ? 'Scanning...' : 'Refresh'}
    </Button>
  );

  // No folder linked: the shelf has nothing to show and a scan cannot help —
  // send the user to the Drive settings that own the link.
  if (!linkedFolderId) {
    return (
      <section
        className="flex-1 w-full flex flex-col items-center justify-center py-16 text-center"
        data-testid="drive-view"
      >
        <div className="p-4 rounded-full bg-primary/10 text-primary mb-4">
          <Cloud className="w-10 h-10" aria-hidden="true" />
        </div>
        <h2 className="text-lg font-semibold text-foreground">No Drive folder linked</h2>
        <p className="text-sm text-muted-foreground mt-1 max-w-sm">
          Link a Google Drive folder to browse and import the EPUBs it holds.
        </p>
        <Button className="mt-6 gap-2" onClick={() => navigate('/settings/sync')}>
          <FolderSearch className="w-4 h-4" aria-hidden="true" />
          Link a folder
        </Button>
      </section>
    );
  }

  return (
    <div className="flex-1 w-full flex flex-col" data-testid="drive-view">
      {/* Controls row — mirrors the library's search/filter/sort row. */}
      <div className="flex flex-col gap-4 md:flex-row-reverse md:items-center md:justify-between mb-4">
        <div className="w-full md:w-72">
          <LibrarySearchBar
            ref={searchBarRef}
            onQueryChange={setDebouncedQuery}
            filteredCount={total}
            isFilteredEmpty={total === 0}
            placeholder="Search Drive files..."
            label="Search Drive files by filename"
            itemNoun="files"
            testId="drive-search-input"
          />
        </div>

        <div className="flex flex-row items-center justify-between gap-2 w-full md:w-auto">
          {/* Filter toggle */}
          <div
            role="group"
            aria-label="Filter Drive files"
            className="flex items-center bg-muted/50 p-1 rounded-lg border shrink-0"
          >
            <Button
              variant={filterMode === 'all' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setFilterMode('all')}
              aria-pressed={filterMode === 'all'}
              className="h-7 pointer-coarse:h-10 px-2 sm:px-3 text-xs"
              data-testid="drive-filter-all"
            >
              All Files
            </Button>
            <Button
              variant={filterMode === 'new' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setFilterMode('new')}
              aria-pressed={filterMode === 'new'}
              className="h-7 pointer-coarse:h-10 px-2 sm:px-3 text-xs"
              data-testid="drive-filter-new"
            >
              Not Imported
            </Button>
          </div>

          {/* Sort By */}
          <div className="flex items-center gap-2 text-sm text-muted-foreground shrink-0">
            <span className="whitespace-nowrap hidden sm:inline">Sort by:</span>
            <Select value={sortOrder} onValueChange={(val) => setSortOrder(val as DriveSortOrder)}>
              <SelectTrigger
                className="w-[130px] sm:w-[180px] text-foreground text-xs sm:text-sm h-8 sm:h-10 pointer-coarse:h-11"
                data-testid="drive-sort-select"
                aria-label="Sort Drive files by"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="recent">Recently Modified</SelectItem>
                <SelectItem value="name">Name</SelectItem>
                <SelectItem value="size">Size</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      {/* Index status */}
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground mb-4 px-1">
        <span className="min-w-0 break-words">
          {formatNumber(index.length)} file{index.length === 1 ? '' : 's'} indexed
          {linkedFolderName ? ` in ${linkedFolderName}` : ''} •{' '}
          {lastScanTime ? `Last scan ${formatRelativeTime(lastScanTime)}` : 'Not scanned yet'}
        </span>
        {refreshButton}
      </div>
      <div role="status" aria-live="polite" className="sr-only">
        {isScanning ? 'Scanning Google Drive' : importingName ? `Importing ${importingName}` : ''}
      </div>

      {index.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-muted-foreground text-center">
          {isScanning ? (
            <>
              <p className="text-lg">Looking for EPUB files...</p>
              <p className="text-sm mt-1">A large folder can take a while.</p>
            </>
          ) : lastScanTime ? (
            <>
              <p className="text-lg max-w-full break-words">
                No EPUB files found in {linkedFolderName ? `"${linkedFolderName}"` : 'the linked folder'}
              </p>
              <p className="text-sm mt-1">Add books to it in Google Drive and refresh, or link another folder.</p>
              <Button variant="link" onClick={() => navigate('/settings/sync')} className="mt-2">
                Choose another folder
              </Button>
            </>
          ) : (
            <>
              <p className="text-lg">No indexed files yet</p>
              <p className="text-sm mt-1">Refresh the index to scan the linked folder.</p>
            </>
          )}
        </div>
      ) : total === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-muted-foreground text-center">
          <p className="text-lg max-w-full break-words">
            {!trimmedQuery
              ? 'Every indexed file is already in your library'
              : filterMode === 'new'
                ? `No files left to import match "${trimmedQuery}"`
                : `No files found matching "${trimmedQuery}"`}
          </p>
          {trimmedQuery && (
            <Button variant="link" onClick={() => searchBarRef.current?.clearSearch()} className="mt-2">
              Clear search
            </Button>
          )}
          {filterMode === 'new' ? (
            <Button variant="link" onClick={() => setFilterMode('all')} className="mt-2">
              Show all files
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          {viewMode === 'grid' ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-6 w-full">
              {visibleFiles.map((file) => (
                <div key={file.id} className="flex justify-center">
                  <DriveBookCard
                    file={file}
                    inLibrary={libraryFilenames.has(file.name)}
                    importing={importingId === file.id}
                    disabled={!!importingId}
                    onImport={handleImport}
                    onOpenPreview={setPreviewFile}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-col gap-2 w-full">
              {visibleFiles.map((file) => (
                <DriveBookListItem
                  key={file.id}
                  file={file}
                  inLibrary={libraryFilenames.has(file.name)}
                  importing={importingId === file.id}
                  disabled={!!importingId}
                  onImport={handleImport}
                  onOpenPreview={setPreviewFile}
                />
              ))}
            </div>
          )}

          {/* Infinite-scroll sentinel */}
          {visibleCount < total && (
            <div
              ref={sentinelRef}
              data-testid="drive-scroll-sentinel"
              className="flex items-center justify-center py-8 text-sm text-muted-foreground"
              role="status"
              aria-live="polite"
            >
              Showing {formatNumber(visibleCount)} of {formatNumber(total)} files
            </div>
          )}

          {/* Spacer for bottom navigation or just breathing room */}
          <div className="h-24" />
        </>
      )}

      <DrivePreviewSheet
        file={previewFile}
        importing={!!previewFile && importingId === previewFile.id}
        busy={!!importingId}
        onClose={() => setPreviewFile(null)}
        onImport={(file) => { void handleImport(file); }}
        onOpenBook={(bookId) => {
          setPreviewFile(null);
          navigate(`/read/${bookId}`);
        }}
      />

      <ReplaceBookDialog
        isOpen={!!duplicateFile}
        onClose={() => setDuplicateFile(null)}
        onConfirm={handleConfirmReplace}
        fileName={duplicateFile?.name || ''}
      />
    </div>
  );
};
