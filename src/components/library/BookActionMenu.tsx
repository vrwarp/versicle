import React, { forwardRef, useImperativeHandle } from 'react';
import { Trash2, CloudOff, RotateCcw } from 'lucide-react';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '../ui/DropdownMenu';
import { cn } from '@lib/utils';

/**
 * The structural slice of a book row the cover/action surfaces read: both the
 * `~types/book` BookMetadata row and the libraryViewStore LibraryBook
 * projection satisfy it, so callers pass either without casts.
 */
export interface CoverBook {
    id: string;
    title: string;
    language?: string;
    author?: string;
    coverUrl?: string;
    coverBlob?: Blob | null;
    coverPalette?: number[];
    isOffloaded?: boolean;
}

/**
 * The full title at the top of a book's menu: rows and cards cut long titles
 * short, and touch has no hover tooltip to reveal the rest. Hidden from screen
 * readers because the menu is already named by its trigger.
 */
export const BookMenuTitle: React.FC<{ title: string; lang?: string }> = ({ title, lang }) => (
    <div lang={lang} aria-hidden="true" className="px-2 py-1.5 text-xs font-medium text-muted-foreground break-words line-clamp-6">
        {title}
    </div>
);

interface BookActionMenuProps {
    book: CoverBook;
    /** Whether the book is known from sync but its file was never on this device. */
    isGhostBook?: boolean;
    /** The trigger element to be wrapped by the menu trigger (usually an icon button). */
    children: React.ReactNode;
    onDelete: () => void;
    onOffload: () => void;
    onRestore: () => void;
}

/**
 * Handle interface for accessing component methods via ref.
 * Primarily used to trigger the restore action from parent components (e.g., BookCard click).
 */
export interface BookActionMenuHandle {
    /** Triggers the restore action. */
    triggerRestore: () => void;
}

/**
 * BookActionMenu encapsulates the "More Options" dropdown logic for book items.
 *
 * It is a lightweight stateless trigger that delegates actions to the parent coordinator.
 */
export const BookActionMenu = forwardRef<BookActionMenuHandle, BookActionMenuProps>(({ book, isGhostBook = false, children, onDelete, onOffload, onRestore }, ref) => {
    // Expose triggerRestore to allow parents (like BookCard) to initiate restore on card click
    useImperativeHandle(ref, () => ({
        triggerRestore: () => {
            onRestore();
        }
    }));

    const handleDeleteClick = () => {
        onDelete();
    };

    const handleOffloadClick = () => {
        onOffload();
    };

    const handleRestoreClick = () => {
        onRestore();
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        // Prevent key events from bubbling to parent (e.g. BookCard opening on Enter)
        if (e.key === 'Enter' || e.key === ' ') {
            e.stopPropagation();
        }
    };

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    onClick={(e) => {
                        // Prevent click from bubbling to parent (e.g. opening the book)
                        e.stopPropagation();
                    }}
                    onPointerDown={(e) => {
                        // Stop propagation to prevent scrolling/swiping interference in list views.
                        // Default Radix DropdownMenuTrigger pointer-down behavior can capture scroll events.
                        e.stopPropagation();
                    }}
                    onKeyDown={handleKeyDown}
                    aria-label={`Options for ${book.title}`}
                    className={cn(
                        "group/trigger inline-block rounded-md cursor-pointer",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    )}
                >
                    {children}
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
                <BookMenuTitle title={book.title} lang={book.language} />
                {!book.isOffloaded && !isGhostBook ? (
                    <DropdownMenuItem onSelect={handleOffloadClick} data-testid="menu-offload" className="cursor-pointer gap-2">
                        <CloudOff className="w-4 h-4" />
                        <span>Remove download</span>
                    </DropdownMenuItem>
                ) : (
                    <DropdownMenuItem onSelect={handleRestoreClick} data-testid="menu-restore" className="cursor-pointer gap-2">
                        <RotateCcw className="w-4 h-4" />
                        <span>Restore download</span>
                    </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={handleDeleteClick} className="text-destructive focus:text-destructive cursor-pointer gap-2" data-testid="menu-delete">
                    <Trash2 className="w-4 h-4" />
                    <span>Delete from library</span>
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
});

BookActionMenu.displayName = "BookActionMenu";
