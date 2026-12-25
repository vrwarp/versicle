import React, { useState, useMemo } from 'react';
import { Search, X } from 'lucide-react';
import { Dialog } from '../ui/Dialog';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { ScrollArea } from '../ui/ScrollArea';
import { useAllBooks } from '@store/libraryViewStore';
import { useDebounce } from '@hooks/useDebounce';
import { foldForSearch } from '@hooks/useGroupedAnnotations';
import { cn } from '@lib/utils';
import { compareTitles } from '@kernel/locale/format';

interface ReassignBookDialogProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: (newBookId: string) => void;
}

const ReassignBookRow = React.memo(({ id, title, author, isSelected, onSelect }: {
    id: string;
    title?: string;
    author?: string;
    isSelected: boolean;
    onSelect: (id: string) => void;
}) => (
    <Button
        variant={isSelected ? "secondary" : "ghost"}
        aria-pressed={isSelected}
        className="w-full h-auto font-normal justify-start text-left flex-col items-start py-2 px-3"
        onClick={() => onSelect(id)}
    >
        <span className="font-medium line-clamp-1">{title || 'Untitled'}</span>
        {author && (
            <span className="text-xs text-muted-foreground line-clamp-1">{author}</span>
        )}
    </Button>
));
ReassignBookRow.displayName = 'ReassignBookRow';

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

    if (isOpen !== prevIsOpen) {
        setPrevIsOpen(isOpen);
        if (isOpen) {
            setSelectedBookId('');
            setSearchQuery('');
        }
    }

    // Sorted once per library change, so typing only filters.
    const sortedBooks = useMemo(
        () => [...books].sort((a, b) => compareTitles(a.title || 'Untitled', b.title || 'Untitled')),
        [books],
    );

    const filteredBooks = useMemo(() => {
        const query = foldForSearch(debouncedSearchQuery);
        return sortedBooks.filter((book) => {
            const titleMatch = foldForSearch(book.title || 'Untitled').includes(query);
            const authorMatch = foldForSearch(book.author || '').includes(query);
            return titleMatch || authorMatch;
        });
    }, [sortedBooks, debouncedSearchQuery]);

    // A pick the search has since filtered out is no longer on screen, so it
    // must not be what the button acts on.
    const canConfirm = filteredBooks.some((book) => book.id === selectedBookId);

    const handleConfirm = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (canConfirm) {
            onConfirm(selectedBookId);
            onClose();
        }
    };

    // Rows are memoised, so a selection re-renders only the two rows it changes.
    const renderedBooks = useMemo(() => {
        return filteredBooks.map((book) => (
            <ReassignBookRow
                key={book.id}
                id={book.id}
                title={book.title}
                author={book.author}
                isSelected={selectedBookId === book.id}
                onSelect={setSelectedBookId}
            />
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
                        disabled={!canConfirm}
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
                        type="search"
                        placeholder="Search books..."
                        aria-label="Search books"
                        className={cn("pl-9", searchQuery && "pr-9")}
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                    />
                    {searchQuery && (
                        <Button
                            variant="ghost"
                            size="icon"
                            className="absolute right-1 top-1/2 -translate-y-1/2 h-7 w-7 text-muted-foreground hover:text-foreground"
                            onClick={() => setSearchQuery('')}
                            aria-label="Clear search"
                        >
                            <X className="h-4 w-4" />
                        </Button>
                    )}
                </div>
                <ScrollArea className="h-[200px] border rounded-md p-2">
                    <div className="flex flex-col gap-1">
                        {filteredBooks.length === 0 ? (
                            <p className="text-sm text-muted-foreground text-center py-4">
                                {books.length === 0
                                    ? 'Your library is empty. Import a book first.'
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
