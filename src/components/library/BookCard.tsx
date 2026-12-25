import React, { useCallback, useId } from 'react';
import { MoreVertical, Play, Trash2, CloudOff, RotateCcw } from 'lucide-react';
import type { BookMetadata } from '~types/book';
import type { LibraryBook } from '@store/libraryViewStore';
import { BookCover } from './BookCover';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { Button } from '../ui/Button';
import { ResumeBadge } from './ResumeBadge';
import { BookMenuTitle } from './BookActionMenu';
import { RemoteSessionsSubMenu } from './RemoteSessionsSubMenu';
import { formatReadingTime } from './readingTime';
import { formatPercent } from '@kernel/locale/format';

/**
 * Props for the BookCard component.
 */
interface BookCardProps {
  /** The book to display — a library view row; `allProgress` is the typed per-device map. */
  book: BookMetadata & Pick<Partial<LibraryBook>, 'allProgress'>;
  /** Whether this is a Ghost Book (synced metadata but no local file) */
  isGhostBook?: boolean;
  onOpen: (book: BookMetadata) => void;
  onDelete: (book: BookMetadata) => void;
  onOffload: (book: BookMetadata) => void;
  onRestore: (book: BookMetadata) => void;
  /**
   * Optional callback when another device's place is chosen. `cfi` is given
   * when that device was picked by name ("Resume from..."), and is where the
   * book should open. The resume badge leaves it out: the reader asks first.
   */
  onResume?: (book: BookMetadata, deviceId: string, cfi?: string) => void;
}

/**
 * Displays a summary card for a book, including its cover, title, and author.
 * Clicking the card opens the book, or starts a restore for an offloaded or
 * ghost book.
 *
 * @param props - Component props containing the book metadata.
 * @returns A React component rendering the book card.
 */
export const BookCard: React.FC<BookCardProps> = React.memo(({
  book,
  isGhostBook = false,
  onOpen,
  onDelete,
  onOffload,
  onRestore,
  onResume
}) => {
  // OPTIMIZATION: Use book.progress passed from parent (computed by useAllBooks selector)
  // instead of subscribing individually to useBookProgress.
  // This prevents ~1000 selectors running on every store update.
  const progressPercent = book.progress || 0;
  const statusId = useId();

  const isFileMissing = book.isOffloaded || isGhostBook;

  const handleCardClick = () => {
    if (isFileMissing) {
      onRestore(book);
    } else {
      onOpen(book);
    }
  };

  const handleResumeClick = useCallback((deviceId: string, cfi: string) => {
    if (onResume) {
      onResume(book, deviceId, cfi);
    }
  }, [book, onResume]);

  const handleBadgeClick = useCallback((deviceId: string) => onResume?.(book, deviceId), [book, onResume]);

  const durationString = formatReadingTime(book.totalChars, book.language);

  return (
    <div
      data-testid={`book-card-${book.id}`}
      className="group flex flex-col bg-card text-card-foreground rounded-lg shadow-sm hover:shadow-md transition-shadow overflow-hidden border border-border h-full relative isolate has-[h3_button:focus-visible]:ring-2 has-[h3_button:focus-visible]:ring-ring w-full max-w-[240px]"
    >
      <div className="relative">
        <BookCover
          book={book}
          isGhostBook={isGhostBook}
          onDelete={() => onDelete(book)}
          onOffload={() => onOffload(book)}
          onRestore={() => onRestore(book)}
          showActions={false}
        />

        {/* Resume Badge - shows when remote device has further progress */}
        {/* Separated to prevent re-renders of the main card on device updates */}
        {onResume && (
          <ResumeBadge
            bookId={book.id}
            allProgress={book.allProgress}
            onResumeClick={handleBadgeClick}
          />
        )}

        {/* Always visible on touch screens of any size; with a mouse it appears on hover, focus, or while the menu is open */}
        <div className="absolute top-2 right-2 z-20 transition-opacity md:pointer-fine:opacity-0 md:pointer-fine:group-hover:opacity-100 md:pointer-fine:focus-within:opacity-100 md:pointer-fine:has-data-[state=open]:opacity-100">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="secondary"
                size="icon"
                className="h-8 w-8 pointer-coarse:h-11 pointer-coarse:w-11 rounded-full shadow-md bg-background/80 backdrop-blur-sm"
                data-testid="book-context-menu-trigger"
                aria-label={`Options for ${book.title}`}
              >
                <MoreVertical className="h-4 w-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <BookMenuTitle title={book.title} lang={book.language} />
              {!isFileMissing && (
                <DropdownMenuItem onClick={() => onOpen(book)}>
                  <Play className="mr-2 h-4 w-4" />
                  <span>Open</span>
                </DropdownMenuItem>
              )}

              {/* Submenu separated to prevent re-renders of the main card on device updates */}
              {onResume && (
                <RemoteSessionsSubMenu
                  bookId={book.id}
                  allProgress={book.allProgress}
                  onResumeClick={handleResumeClick}
                />
              )}

              <DropdownMenuSeparator />

              {isFileMissing ? (
                <DropdownMenuItem onClick={() => onRestore(book)} data-testid="menu-restore">
                  <RotateCcw className="mr-2 h-4 w-4" />
                  <span>Restore download</span>
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onClick={() => onOffload(book)} data-testid="menu-offload">
                  <CloudOff className="mr-2 h-4 w-4" />
                  <span>Remove download</span>
                </DropdownMenuItem>
              )}

              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => onDelete(book)}
                className="text-destructive focus:text-destructive"
                data-testid="menu-delete"
              >
                <Trash2 className="mr-2 h-4 w-4" />
                <span>Delete from library</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="p-3 flex flex-col flex-1">
        {/* lang: book-sourced text carries the CONTENT language (i18n ADR §3
            — Han-unification glyph selection + screen-reader voice choice) */}
        <h3 data-testid="book-title" lang={book.language} className="font-semibold text-foreground mb-1" title={book.title}>
          {/* The button's ::after covers the whole card, so a click anywhere opens
              the book while the menu and resume buttons stay separate controls. */}
          <button
            type="button"
            onClick={handleCardClick}
            aria-describedby={isFileMissing ? statusId : undefined}
            className="block w-full text-left cursor-pointer focus-visible:outline-none after:absolute after:inset-0 after:z-10"
          >
            <span className="line-clamp-2 break-words">{book.title}</span>
          </button>
        </h3>
        <p lang={book.author ? book.language : undefined} className="text-sm text-muted-foreground line-clamp-1" title={book.author}>
          {book.author || 'Unknown Author'}
        </p>

        {isFileMissing && (
          <p id={statusId} className="text-xs font-medium text-muted-foreground mt-1">
            Not on this device
          </p>
        )}

        {(durationString || progressPercent > 0) && (
          <p className="flex justify-between gap-2 text-xs text-muted-foreground mt-1">
            <span>{durationString && `${durationString} read`}</span>
            {progressPercent > 0 && <span aria-hidden="true">{formatPercent(Math.min(1, progressPercent))}</span>}
          </p>
        )}

        {progressPercent > 0 && (
          <div
            className="w-full h-1.5 bg-secondary rounded-full mt-3 overflow-hidden"
            data-testid="progress-container"
            role="progressbar"
            aria-valuenow={Math.round(progressPercent * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Reading progress: ${Math.round(progressPercent * 100)}%`}
          >
            <div
              className="h-full bg-primary transition-all duration-300 ease-out"
              style={{ width: `${Math.min(100, Math.max(0, progressPercent * 100))}%` }}
              data-testid="progress-bar"
            />
          </div>
        )}
      </div>
    </div>
  );
});
