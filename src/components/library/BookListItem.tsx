import React from 'react';
import type { BookMetadata } from '~types/book';
import { BookOpen, Cloud, MoreVertical, CloudDownload } from 'lucide-react';
import { cn } from '@lib/utils';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { Progress } from '../ui/Progress';
import { BookActionMenu } from './BookActionMenu';
import { unpackColorToRGB } from '@lib/cover-palette';
import { coverUrl } from '@data/covers';
import { useCoverUrl } from '@hooks/useCoverUrl';
import { formatBytes } from '@kernel/locale/format';
import { formatReadingTime } from './readingTime';

function unpackColor(packed: number): string {
    const { r, g, b } = unpackColorToRGB(packed);
    return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Props for the BookListItem component.
 */
interface BookListItemProps {
    /** The metadata of the book to display. */
    book: BookMetadata;
    /** Whether the book is a "Ghost Book" (synced metadata but no content on device). */
    isGhostBook?: boolean;
    onOpen: (book: BookMetadata) => void;
    onDelete: (book: BookMetadata) => void;
    onOffload: (book: BookMetadata) => void;
    onRestore: (book: BookMetadata) => void;
}

/**
 * Displays a book item in a list view format.
 * Includes thumbnail, title, author, progress, and action menu.
 *
 * @param props - Component props.
 * @returns The rendered list item.
 */
export const BookListItem = React.memo(({ book, isGhostBook, onOpen, onDelete, onOffload, onRestore }: BookListItemProps) => {
    const setBookId = useReaderUIStore(state => state.setCurrentBookId);

    // OPTIMIZATION: Use book.progress passed from parent (computed by useAllBooks selector)
    // instead of subscribing individually to useBookProgress.
    // This prevents ~1000 selectors running on every store update.
    const progressPercent = book.progress ? Math.round(book.progress * 100) : 0;

    const swCoverUrl = book.coverUrl || (book.coverBlob ? coverUrl(book.id) : undefined);
    const displayUrl = useCoverUrl(book.id, book.coverBlob || undefined, swCoverUrl);

    // A cover that fails to load falls back to the palette or book icon.
    const [failedCoverUrl, setFailedCoverUrl] = React.useState<string>();
    const showImage = displayUrl && displayUrl !== failedCoverUrl;

    const isFileMissing = book.isOffloaded || isGhostBook;
    const statusId = React.useId();

    const gradientStyle = React.useMemo(() => {
        if (!book.coverPalette || book.coverPalette.length !== 5) return undefined;

        const colors = book.coverPalette.map(unpackColor);

        // We use oklab interpolation for perceptually smooth transitions and to avoid muddy colors in the middle
        // 5th color is the Center color, used as a central radial boost.
        // Base layer is linear gradient between TL and BR.
        return {
            backgroundImage: `
                radial-gradient(at top left in oklab, ${colors[0]}, transparent),
                radial-gradient(at top right in oklab, ${colors[1]}, transparent),
                radial-gradient(at bottom left in oklab, ${colors[2]}, transparent),
                radial-gradient(at bottom right in oklab, ${colors[3]}, transparent),
                radial-gradient(circle at center in oklab, ${colors[4]} 0%, transparent 125%),
                /* Base layer is white to ensure contrast and prevent transparency */
                linear-gradient(white, white)
            `
        };
    }, [book.coverPalette]);

    const handleOpen = () => {
        if (isFileMissing) {
            onRestore(book);
            return;
        }
        setBookId(book.id); // Set the active book ID in the store
        onOpen(book);
    };

    const durationString = formatReadingTime(book.totalChars, book.language);
    const sizeString = book.fileSize === undefined ? '' : formatBytes(book.fileSize);

    return (
        <div className="sm:px-4 py-1 sm:py-2" data-testid={`book-list-item-${book.id}`}>
            <div
                className="relative isolate flex items-center gap-4 p-2 rounded-lg hover:bg-muted/50 transition-colors group h-full border border-transparent hover:border-border has-[h3_button:focus-visible]:ring-2 has-[h3_button:focus-visible]:ring-ring"
            >
                {/* Thumbnail */}
                <div
                    className="flex-none w-10 h-14 bg-muted rounded overflow-hidden shadow-sm relative flex flex-col"
                    style={!showImage && gradientStyle ? gradientStyle : undefined}
                >
                    {showImage ? (
                        <img
                            // Every row down to the deepest page visited stays
                            // mounted; only the ones near the viewport fetch and decode.
                            loading="lazy"
                            decoding="async"
                            src={displayUrl}
                            alt=""
                            onError={() => setFailedCoverUrl(displayUrl)}
                            className={cn(
                                "w-full h-full object-cover",
                                isFileMissing && "opacity-60"
                            )}
                        />
                    ) : !gradientStyle && (
                        <div className="w-full h-full flex items-center justify-center bg-secondary text-muted-foreground">
                            <BookOpen className="w-5 h-5" aria-hidden="true" />
                        </div>
                    )}

                    {/* Offloaded overlay - file was removed to save space */}
                    {book.isOffloaded && !isGhostBook && (
                        <div
                            className="absolute inset-0 bg-black/40 flex items-center justify-center"
                            data-testid="offloaded-overlay"
                        >
                            <Cloud className="w-5 h-5 text-white drop-shadow-md" aria-hidden="true" />
                        </div>
                    )}

                    {/* Ghost Book overlay - content not on this device */}
                    {isGhostBook && !book.isOffloaded && (
                        <div
                            className="absolute inset-0 bg-black/40 flex items-center justify-center"
                            data-testid="ghost-book-overlay"
                        >
                            <CloudDownload className="w-5 h-5 text-white drop-shadow-md" aria-hidden="true" />
                        </div>
                    )}
                </div>

                {/* Info */}
                <div className="flex-1 min-w-0 flex flex-col justify-center">
                    {/* lang: book-sourced text carries the CONTENT language (i18n ADR §3) */}
                    <h3 lang={book.language} className="text-sm font-semibold text-foreground pr-2" title={book.title}>
                        {/* The button's ::after covers the whole row, so a click anywhere opens
                            the book while the menu stays a separate control. */}
                        <button
                            type="button"
                            onClick={handleOpen}
                            aria-describedby={isFileMissing ? statusId : undefined}
                            className="block w-full text-left cursor-pointer focus-visible:outline-none after:absolute after:inset-0 after:z-10"
                        >
                            <span className="line-clamp-2 break-words">{book.title}</span>
                        </button>
                    </h3>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground mt-0.5">
                        <span
                            lang={book.author ? book.language : undefined}
                            className="truncate basis-full sm:basis-auto sm:max-w-xs"
                            title={book.author}
                        >
                            {book.author || 'Unknown Author'}
                        </span>

                        {progressPercent > 0 && (
                            <>
                                <span aria-hidden="true" className="hidden sm:inline">•</span>
                                <div className="flex items-center gap-1.5">
                                    <Progress value={progressPercent} className="w-12 h-1.5" aria-label="Reading progress" />
                                    <span aria-hidden="true">{progressPercent}%</span>
                                </div>
                            </>
                        )}
                        {progressPercent === 0 && (
                            <>
                                <span aria-hidden="true" className="hidden sm:inline">•</span>
                                <span>0%</span>
                            </>
                        )}

                        {durationString ? (
                            <>
                                <span aria-hidden="true">•</span>
                                <span>{durationString} read</span>
                            </>
                        ) : (
                            book.fileSize !== undefined && (
                                <>
                                    <span aria-hidden="true">•</span>
                                    <span>{sizeString}</span>
                                </>
                            )
                        )}

                        {isFileMissing && (
                            <>
                                <span aria-hidden="true">•</span>
                                <span id={statusId} className="font-medium">Not on this device</span>
                            </>
                        )}
                    </div>
                </div>

                {/* Actions */}
                <div className="relative z-20 flex-none">
                    <BookActionMenu
                        book={book}
                        isGhostBook={isGhostBook}
                        onDelete={() => onDelete(book)}
                        onOffload={() => onOffload(book)}
                        onRestore={() => onRestore(book)}
                    >
                        <span
                            className={cn(
                                "flex h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11 items-center justify-center rounded-md hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors touch-manipulation",
                                // With a mouse it appears on hover, focus, or while the menu is open; touch always shows it
                                "md:pointer-fine:opacity-0 md:pointer-fine:group-hover:opacity-100 md:pointer-fine:group-focus-visible/trigger:opacity-100 md:pointer-fine:group-data-[state=open]/trigger:opacity-100"
                            )}
                            data-testid={`book-actions-${book.id}`}
                        >
                            <MoreVertical className="w-4 h-4" aria-hidden="true" />
                        </span>
                    </BookActionMenu>
                </div>
            </div>
        </div>
    );
});
