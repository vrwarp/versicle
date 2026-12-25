import React, { useState, useEffect, useRef } from 'react';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { useReadingListStore } from '@store/useReadingListStore';
import { useBookStore } from '@store/useBookStore';
import { getGenAIClient } from '@domains/google';
import { Loader2, Link2, Unlink } from 'lucide-react';
import { useGenAIStore } from '@store/useGenAIStore';
import { useToastStore } from '@store/useToastStore';
import { presentError } from '@app/errors/presentError';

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

    // Only the latest request may show its result: closing the dialog or
    // starting over makes an answer still on its way obsolete.
    const latestRequest = useRef(0);

    const runMapping = async () => {
        if (unmappedEntries.length === 0 || unmappedBooks.length === 0) {
            setMappings([]);
            return;
        }

        const request = ++latestRequest.current;
        setIsLoading(true);
        setError(null);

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
            if (request !== latestRequest.current) return;

            // Keep valid pairs only, and each entry and book once: linking a
            // second entry to the same book would overwrite the first.
            const usedEntries = new Set<string>();
            const usedBooks = new Set<string>();
            const validMappings = generatedMappings.filter(m => {
                if (!unmappedEntriesMap.has(m.readingListFilename) || !unmappedBooksMap.has(m.libraryBookId)) return false;
                if (usedEntries.has(m.readingListFilename) || usedBooks.has(m.libraryBookId)) return false;
                usedEntries.add(m.readingListFilename);
                usedBooks.add(m.libraryBookId);
                return true;
            });

            setMappings(validMappings);
            setSelectedMappings(new Set(validMappings.map(m => m.readingListFilename)));
        } catch (err) {
            if (request !== latestRequest.current) return;
            console.error("Failed to generate mappings:", err);
            setError(presentError(err));
        } finally {
            if (request === latestRequest.current) setIsLoading(false);
        }
    };

    useEffect(() => {
        if (!open) {
            // Reset state when closed
            latestRequest.current++;
            setMappings([]);
            setSelectedMappings(new Set());
            setError(null);
            setIsLoading(false);
            return;
        }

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
        let linked = 0;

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
                    linked++;
                }
            }
        });

        if (linked > 0) {
            useToastStore.getState().showToast(
                linked === 1 ? 'readingList.linked.one' : { key: 'readingList.linked.many', params: { count: linked } },
                'success'
            );
        }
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
            <div className="flex-1 overflow-auto sm:p-4 flex flex-col h-[60dvh]">
                <p className="text-sm text-muted-foreground mb-4">
                    AI can suggest links between reading list entries and books in your library that might not have matched exactly by filename.
                </p>

                {isLoading ? (
                    <div role="status" className="flex-1 flex flex-col items-center justify-center text-center">
                        <Loader2 className="w-8 h-8 animate-spin text-primary mb-4" />
                        <p className="text-sm text-muted-foreground">Analyzing your library...</p>
                    </div>
                ) : error ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center">
                        <Unlink className="w-8 h-8 mb-4 text-destructive opacity-50" />
                        <p role="alert" className="text-sm text-destructive">{error}</p>
                        <Button variant="outline" size="sm" className="mt-4 pointer-coarse:h-11" onClick={runMapping}>
                            Try again
                        </Button>
                    </div>
                ) : mappings.length === 0 ? (
                    <div role="status" className="flex-1 flex flex-col items-center justify-center text-center text-muted-foreground">
                        <Link2 className="w-8 h-8 mb-4 opacity-50" />
                        <p className="text-sm">No suggested mappings found.</p>
                        {open && unmappedEntries.length === 0 && <p className="text-xs mt-2 opacity-80">
                            {Object.keys(readingListEntries || {}).length === 0 ? 'Your reading list is empty.' : 'All reading list entries are already linked.'}
                        </p>}
                        {open && unmappedBooks.length === 0 && <p className="text-xs mt-2 opacity-80">
                            {Object.keys(libraryBooks || {}).length === 0 ? 'Your library is empty. Import some books first.' : 'All library books are already linked.'}
                        </p>}
                    </div>
                ) : (
                    <div className="flex-1 overflow-auto">
                        <div className="space-y-3">
                            {mappings.map((mapping) => {
                                const entry = unmappedEntriesMap.get(mapping.readingListFilename);
                                const book = unmappedBooksMap.get(mapping.libraryBookId);
                                if (!entry || !book) return null;

                                return (
                                    <label key={mapping.readingListFilename} htmlFor={`smart-link-${mapping.readingListFilename}`} className="flex items-start gap-3 p-3 border rounded-lg cursor-pointer hover:bg-muted/5 transition-colors">
                                        <Checkbox
                                            id={`smart-link-${mapping.readingListFilename}`}
                                            className="mt-1"
                                            checked={selectedMappings.has(mapping.readingListFilename)}
                                            onCheckedChange={() => handleToggleSelection(mapping.readingListFilename)}
                                            aria-label={`Link ${entry.title} to ${book.title}`}
                                        />
                                        <span className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] gap-2 sm:gap-4 items-center [overflow-wrap:anywhere]">
                                            <span className="text-sm min-w-0">
                                                <span className="block font-medium">{entry.title}</span>
                                                <span className="block text-muted-foreground">{entry.author}</span>
                                                <span className="block text-xs text-muted-foreground mt-1">Reading List</span>
                                            </span>
                                            <Link2 className="w-4 h-4 shrink-0 text-muted-foreground" />
                                            <span className="text-sm min-w-0">
                                                <span className="block font-medium">{book.title}</span>
                                                <span className="block text-muted-foreground">{book.author}</span>
                                                <span className="block text-xs text-muted-foreground mt-1">Library</span>
                                            </span>
                                        </span>
                                    </label>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>
        </Dialog>
    );
};
