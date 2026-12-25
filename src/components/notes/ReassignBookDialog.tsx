import React, { useState, useMemo, useRef } from 'react';
import { Search, X } from 'lucide-react';
import { Dialog } from '../ui/Dialog';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { ScrollArea } from '../ui/ScrollArea';
import { useAllBooks } from '@store/libraryViewStore';
import { useDebounce } from '@hooks/useDebounce';
import { cn } from '@lib/utils';
import { compareTitles } from '@kernel/locale/format';

interface ReassignBookDialogProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: (newBookId: string, newTitle: string) => void;
}

export const ReassignBookDialog: React.FC<ReassignBookDialogProps> = ({
    isOpen,
    onClose,
    onConfirm
}) => {
    const books = useAllBooks();
    const [selectedBookId, setSelectedBookId] = useState<string>('');
    const [searchQuery, setSearchQuery] = useState('');
    const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
    const debouncedSearchQuery = useDebounce(searchQuery, 300);
    const searchRef = useRef<HTMLInputElement>(null);

    if (isOpen !== prevIsOpen) {
        setPrevIsOpen(isOpen);
        if (isOpen) {
            setSelectedBookId('');
            setSearchQuery('');
        }
    }

    const filteredBooks = useMemo(() => {
        const query = debouncedSearchQuery.trim().toLowerCase();
        return books
            .filter((book) => {
                const titleMatch = (book.title || 'Untitled').toLowerCase().includes(query);
                const authorMatch = (book.author || '').toLowerCase().includes(query);
                return titleMatch || authorMatch;
            })
            .sort((a, b) => compareTitles(a.title || 'Untitled', b.title || 'Untitled'));
    }, [books, debouncedSearchQuery]);

    // A book the search has filtered out of sight must not stay confirmable.
    const selectedBook = filteredBooks.find((book) => book.id === selectedBookId);

    const handleConfirm = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (selectedBook) {
            onConfirm(selectedBook.id, selectedBook.title || 'Untitled');
            onClose();
        }
    };

    // OPTIMIZATION: Memoize rendered VDOM items to prevent O(N) allocation on every keystroke in the search bar.
    const renderedBooks = useMemo(() => {
        return filteredBooks.map((book) => (
            <Button
                key={book.id}
                variant={selectedBookId === book.id ? "secondary" : "ghost"}
                className="w-full h-auto min-h-11 whitespace-normal [overflow-wrap:anywhere] font-normal justify-start text-left flex-col items-start py-2 px-3"
                aria-pressed={selectedBookId === book.id}
                onClick={() => setSelectedBookId(book.id)}
            >
                <span className="font-medium line-clamp-2">{book.title || 'Untitled'}</span>
                {book.author && (
                    <span className="text-xs text-muted-foreground line-clamp-1">{book.author}</span>
                )}
            </Button>
        ));
    }, [filteredBooks, selectedBookId]);

    return (
        <Dialog
            isOpen={isOpen}
            onClose={onClose}
            title="Reassign to Book"
            description="Select a book from your library to associate with these annotations."
            footer={
                <>
                    <Button
                        variant="ghost"
                        onClick={(e) => { e.stopPropagation(); onClose(); }}
                    >
                        Cancel
                    </Button>
                    <Button
                        onClick={handleConfirm}
                        disabled={!selectedBook}
                    >
                        Reassign
                    </Button>
                </>
            }
        >
            <div className="py-4 flex flex-col gap-4">
                <div className="relative">
                    <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input
                        ref={searchRef}
                        type="search"
                        enterKeyHint="search"
                        autoComplete="off"
                        placeholder="Search books..."
                        aria-label="Search books"
                        className={cn("pl-9 text-base sm:text-sm [&::-webkit-search-cancel-button]:hidden", searchQuery && "pr-10")}
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                    />
                    {searchQuery && (
                        <Button
                            variant="ghost"
                            size="icon"
                            className="absolute right-0 top-1/2 -translate-y-1/2 h-9 w-9 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 text-muted-foreground hover:text-foreground"
                            onClick={() => {
                                setSearchQuery('');
                                searchRef.current?.focus();
                            }}
                            aria-label="Clear search"
                        >
                            <X className="h-4 w-4" />
                        </Button>
                    )}
                </div>
                <ScrollArea className="h-[200px] border rounded-md p-2">
                    <div className="flex flex-col gap-1">
                        {filteredBooks.length === 0 ? (
                            <p className="text-sm text-muted-foreground text-center py-4 [overflow-wrap:anywhere]">
                                {books.length === 0
                                    ? 'Your library has no books yet. Import the book first, then reassign.'
                                    : `No books found matching "${debouncedSearchQuery}"`}
                            </p>
                        ) : (
                            renderedBooks
                        )}
                    </div>
                </ScrollArea>
            </div>
        </Dialog>
    );
};
