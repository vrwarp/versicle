import React, { useState, useEffect, useRef } from 'react';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { useReadingListStore } from '@store/useReadingListStore';
import { useBookStore } from '@store/useBookStore';
import { getGenAIClient } from '@domains/google';
import { Loader2, Link2, Unlink } from 'lucide-react';
import { useGenAIStore } from '@store/useGenAIStore';

interface SmartLinkDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

interface MappingResult {
    readingListFilename: string;
    libraryBookId: string;
}

export const SmartLinkDialog: React.FC<SmartLinkDialogProps> = ({ open, onOpenChange }) => {
    const [isLoading, setIsLoading] = useState(false);
    const [mappings, setMappings] = useState<MappingResult[]>([]);
    const [selectedMappings, setSelectedMappings] = useState<Set<string>>(new Set());
    const [error, setError] = useState<string | null>(null);

    // Bumped on close, so a response that lands afterwards is dropped.
    const runRef = useRef(0);

    // The dialog stays mounted under the reading list: closed, it ignores
    // store writes so no matching runs for them.
    const readingListEntries = useReadingListStore(state => (open ? state.entries : null));
    const libraryBooks = useBookStore(state => (open ? state.books : null));
    const isGenAIEnabled = useGenAIStore(state => state.isEnabled);

    // BOLT OPTIMIZATION: Pre-compute sets of filenames for O(1) lookups
    // This eliminates O(N*M) nested Object.values().some() during component render
    const unmappedEntries = React.useMemo(() => {
        const librarySourceFilenames = new Set(Object.values(libraryBooks || {}).map(b => b.sourceFilename));
        return Object.values(readingListEntries || {}).filter(entry => {
            return !librarySourceFilenames.has(entry.filename);
        });
    }, [libraryBooks, readingListEntries]);

    const unmappedBooks = React.useMemo(() => {
        const readingListFilenames = new Set(Object.values(readingListEntries || {}).map(e => e.filename));
        return Object.values(libraryBooks || {}).filter(book => {
            return book.sourceFilename && !readingListFilenames.has(book.sourceFilename);
        });
    }, [libraryBooks, readingListEntries]);

    // Pre-compute lookups to prevent O(N * M) inside render loops
    const unmappedEntriesMap = React.useMemo(() => {
        return new Map(unmappedEntries.map(e => [e.filename, e]));
    }, [unmappedEntries]);

    const unmappedBooksMap = React.useMemo(() => {
        return new Map(unmappedBooks.map(b => [b.bookId, b]));
    }, [unmappedBooks]);

    useEffect(() => {
        if (!open) {
            // Reset state when closed
            runRef.current += 1;
            setMappings([]);
            setSelectedMappings(new Set());
            setError(null);
            setIsLoading(false);
            return;
        }

        const runMapping = async () => {
            if (unmappedEntries.length === 0 || unmappedBooks.length === 0) {
                setMappings([]);
                return;
            }

            setIsLoading(true);
            setError(null);
            const run = runRef.current;

            try {
                // Deep feature import: loaded on first use.
                const { mapReadingListToLibrary } = await import(
                    '@domains/google/genai/features/libraryMapping'
                );
                const generatedMappings = await mapReadingListToLibrary(
                    getGenAIClient(),
                    unmappedEntries,
                    unmappedBooks
                );

                if (run !== runRef.current) return;

                // Filter mappings to ensure they are valid, and one-to-one: two
                // entries linked to one book would share its filename (the
                // store's key), so applying both would overwrite one of them.
                const usedEntries = new Set<string>();
                const usedBooks = new Set<string>();
                const validMappings = generatedMappings.filter(m => {
                    const entryExists = unmappedEntriesMap.has(m.readingListFilename);
                    const bookExists = unmappedBooksMap.has(m.libraryBookId);
                    if (!entryExists || !bookExists) return false;
                    if (usedEntries.has(m.readingListFilename) || usedBooks.has(m.libraryBookId)) return false;
                    usedEntries.add(m.readingListFilename);
                    usedBooks.add(m.libraryBookId);
                    return true;
                });

                setMappings(validMappings);
                setSelectedMappings(new Set(validMappings.map(m => m.readingListFilename)));
            } catch (err) {
                console.error("Failed to generate mappings:", err);
                if (run !== runRef.current) return;
                setError(err instanceof Error && err.message ? err.message : "An error occurred while matching books.");
            } finally {
                if (run === runRef.current) setIsLoading(false);
            }
        };

        if (isGenAIEnabled && open && mappings.length === 0 && !isLoading && !error) {
            runMapping();
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const handleToggleSelection = (filename: string) => {
        const newSet = new Set(selectedMappings);
        if (newSet.has(filename)) {
            newSet.delete(filename);
        } else {
            newSet.add(filename);
        }
        setSelectedMappings(newSet);
    };

    const handleApply = () => {
        const store = useReadingListStore.getState();
        const books = useBookStore.getState().books;

        mappings.forEach(mapping => {
            if (selectedMappings.has(mapping.readingListFilename)) {
                const oldEntry = store.entries[mapping.readingListFilename];
                const libraryBook = books[mapping.libraryBookId];

                if (oldEntry && libraryBook && libraryBook.sourceFilename) {
                    // Add new entry with updated filename
                    store.addEntry({
                        ...oldEntry,
                        filename: libraryBook.sourceFilename,
                        bookId: mapping.libraryBookId
                    });
                    // Remove old entry
                    store.removeEntry(oldEntry.filename);
                }
            }
        });

        onOpenChange(false);
    };

    return (
        <Dialog
            isOpen={open}
            onClose={() => onOpenChange(false)}
            title="Smart Link Books"
            className="sm:max-w-2xl"
            footer={
                <>
                    <Button variant="outline" onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button
                        disabled={isLoading || mappings.length === 0 || selectedMappings.size === 0}
                        onClick={handleApply}
                    >
                        Apply Selected ({selectedMappings.size})
                    </Button>
                </>
            }
        >
            <div className="flex-1 overflow-auto p-4 flex flex-col h-[60vh]">
                <p className="text-sm text-muted-foreground mb-4">
                    GenAI can suggest links between reading list entries and books in your library that might not have matched exactly by filename.
                </p>

                {isLoading ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center">
                        <Loader2 className="w-8 h-8 animate-spin text-primary mb-4" />
                        <p className="text-sm text-muted-foreground">Analyzing your library...</p>
                    </div>
                ) : error ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center text-destructive">
                        <Unlink className="w-8 h-8 mb-4 opacity-50" />
                        <p className="text-sm">{error}</p>
                    </div>
                ) : mappings.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center text-muted-foreground">
                        <Link2 className="w-8 h-8 mb-4 opacity-50" />
                        <p className="text-sm">No suggested mappings found.</p>
                        {open && unmappedEntries.length === 0 && <p className="text-xs mt-2 opacity-80">All reading list entries are already linked.</p>}
                        {open && unmappedBooks.length === 0 && <p className="text-xs mt-2 opacity-80">All library books are already linked.</p>}
                    </div>
                ) : (
                    <div className="flex-1 overflow-auto">
                        <div className="space-y-3">
                            {mappings.map((mapping) => {
                                const entry = unmappedEntriesMap.get(mapping.readingListFilename);
                                const book = unmappedBooksMap.get(mapping.libraryBookId);
                                if (!entry || !book) return null;

                                return (
                                    <div key={mapping.readingListFilename} className="flex items-start gap-3 p-3 border rounded-lg hover:bg-muted/5 transition-colors">
                                        <div className="mt-1">
                                            <Checkbox
                                                checked={selectedMappings.has(mapping.readingListFilename)}
                                                onCheckedChange={() => handleToggleSelection(mapping.readingListFilename)}
                                                aria-label={`Select mapping for ${entry.title}`}
                                            />
                                        </div>
                                        <div className="flex-1 grid grid-cols-[1fr_auto_1fr] gap-4 items-center">
                                            <div className="text-sm min-w-0">
                                                <p className="font-medium truncate" title={entry.title}>{entry.title}</p>
                                                <p className="text-muted-foreground truncate" title={entry.author}>{entry.author}</p>
                                                <p className="text-xs text-muted-foreground/70 mt-1">Reading List</p>
                                            </div>
                                            <Link2 className="w-4 h-4 shrink-0 text-muted-foreground" />
                                            <div className="text-sm min-w-0">
                                                <p className="font-medium truncate" title={book.title}>{book.title}</p>
                                                <p className="text-muted-foreground truncate" title={book.author}>{book.author}</p>
                                                <p className="text-xs text-muted-foreground/70 mt-1">Library</p>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>
        </Dialog>
    );
};
