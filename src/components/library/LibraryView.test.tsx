import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { type ReactNode } from 'react';
import { LibraryView } from './LibraryView';
import { LIBRARY_PAGE_SIZE, resetLibraryPagingForTests } from './libraryPaging';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { useLibraryStore, useBookStore } from '@store/useLibraryStore';
import { useToastStore } from '@store/useToastStore';
import { MemoryRouter } from 'react-router-dom';
import type { BookMetadata } from '~types/book';
import type { UserInventoryItem } from '~types/user-data';
import type { UserProgress } from '~types/user-data';
import { AppError } from '~types/errors';

// Mock zustand/middleware to disable persistence
vi.mock('zustand/middleware', () => ({
    persist: (config: unknown) => (set: unknown, get: unknown, api: unknown) => (config as (set: unknown, get: unknown, api: unknown) => unknown)(set, get, api),
    createJSONStorage: () => ({
        getItem: vi.fn(),
        setItem: vi.fn(),
        removeItem: vi.fn(),
    }),
}));

// Mock BookCard
interface BookCardProps {
    book: BookMetadata;
    onRestore?: (book: BookMetadata) => void;
}
const { bookCardProps } = vi.hoisted(() => ({ bookCardProps: vi.fn() }));
vi.mock('./BookCard', () => ({
    BookCard: (props: BookCardProps) => {
        const { book, onRestore } = props;
        bookCardProps(props);
        return <button type="button" data-testid="book-card" onClick={() => onRestore?.(book)}>{book.title}</button>;
    }
}));

// Mock EmptyLibrary
vi.mock('./EmptyLibrary', () => ({
    EmptyLibrary: () => <div data-testid="empty-library">Empty Library</div>
}));

// Mock the lazy notes view: this suite renders the notes CONTEXT of the shell
// (regression block below) and only cares about what the shell itself builds.
const { notesRendered } = vi.hoisted(() => ({ notesRendered: vi.fn() }));
vi.mock('../notes/GlobalNotesView', () => ({
    GlobalNotesView: ({ onContentMissing }: { onContentMissing: (bookId: string) => void }) => {
        notesRendered();
        return <button type="button" data-testid="global-notes-view" onClick={() => onContentMissing('late')}>Notes</button>;
    }
}));

// Mock ReprocessingInterstitial
interface ReprocessingInterstitialProps {
    isOpen: boolean;
}
vi.mock('./ReprocessingInterstitial', () => ({
    ReprocessingInterstitial: ({ isOpen }: ReprocessingInterstitialProps) => isOpen ? <div data-testid="reprocessing-interstitial">Processing...</div> : null
}));

vi.mock('@store/useToastStore', () => ({
    useToastStore: vi.fn(),
}));

// Import/restore/offload workflows live on the shared controller — mock it.
const { mockImportFile, mockImportFiles, mockRestoreBook } = vi.hoisted(() => ({
    mockImportFiles: vi.fn().mockResolvedValue({}),
    mockImportFile: vi.fn().mockResolvedValue({ status: 'imported', bookId: 'x' }),
    mockRestoreBook: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@app/library/useImportController', () => {
    const controller = {
        importFile: mockImportFile,
        replaceFile: vi.fn(),
        importFiles: mockImportFiles,
        restoreBook: mockRestoreBook,
        removeBook: vi.fn(),
        offloadBook: vi.fn(),
        reprocessBook: vi.fn(),
        updateBook: vi.fn(),
        hydrate: vi.fn(),
    };
    return { useImportController: () => controller, libraryController: controller };
});

// Mock Select components
interface SelectItemProps {
    value: string;
    children: ReactNode;
}
vi.mock('../ui/Select', () => ({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    Select: ({ value, onValueChange, children }: any) => {
        const isSortSelect = ['recent', 'last_read', 'author', 'title'].includes(value);
        return (
            <select
                data-testid={isSortSelect ? "sort-select" : "context-select"}
                value={value}
                onChange={(e) => onValueChange(e.target.value)}
            >
                {children}
            </select>
        );
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    SelectTrigger: ({ children }: any) => <>{children}</>,
    SelectValue: () => null,
    SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
    SelectItem: ({ value, children }: SelectItemProps) => (
        <option value={value}>{children}</option>
    ),
}));

vi.mock('@store/useReadingStateStore', () => {
     
    const getProgress = (_bookId: string) => {
        // This will be overridden in tests that need custom progress
        return null;
    };
    const mockStore = Object.assign(
        vi.fn((selector) => selector ? selector({ progress: {}, getProgress }) : { progress: {}, getProgress }),
        {
            getState: vi.fn().mockReturnValue({
                progress: {},
                 
                getProgress: (_bookId: string) => null
            }),
            setState: vi.fn(),
            subscribe: vi.fn(),
        }
    );
    return {
        useReadingStateStore: mockStore,
        isValidProgress: (p: UserProgress | null | undefined) => !!(p && p.percentage > 0.005),
        getMostRecentProgress: (bookProgress: Record<string, UserProgress> | undefined) => {
            if (!bookProgress) return null;
            let max: UserProgress | null = null;
            for (const k in bookProgress) {
                const p = bookProgress[k];
                if (p && p.percentage > 0.005) {
                    if (!max || p.lastRead > max.lastRead) max = p;
                }
            }
            return max;
        },
    };
});
import { useReadingStateStore } from '@store/useReadingStateStore';

describe('LibraryView', () => {
    const mockShowToast = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        resetLibraryPagingForTests();

        // Mock useToastStore
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (useToastStore as unknown as Mock).mockImplementation((selector: any) => {
            if (selector) return selector({ showToast: mockShowToast });
            return { showToast: mockShowToast };
        });

        useBookStore.setState({
            books: {}
        });

        useLibraryStore.setState({
            isLoading: false,
            error: null,
        });

        // Mock getBoundingClientRect and offsetWidth
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 1000 });
        Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
            configurable: true,
            value: () => ({ top: 100 })
        });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    });

    it('sorts books correctly', async () => {
        useBookStore.setState({
            books: {
                '1': { bookId: '1', title: 'B', author: 'Z', addedAt: 100, lastInteraction: 100, tags: [], status: 'unread' as const },
                '2': { bookId: '2', title: 'A', author: 'Y', addedAt: 300, lastInteraction: 300, tags: [], status: 'unread' as const },
                '3': { bookId: '3', title: 'C', author: 'X', addedAt: 200, lastInteraction: 200, tags: [], status: 'unread' as const }
            }
        });

        usePreferencesStore.setState({
            librarySortOrder: 'recent'
        });

        // Mock reading progress for sorting - using per-device structure
        // The real useAllBooks selector uses the hook to get state.progress
        const mockProgress: Record<string, Record<string, { percentage: number; lastRead: number }>> = {
            '1': { 'device-1': { percentage: 0.5, lastRead: 200 } },
            '2': { 'device-1': { percentage: 0.1, lastRead: 100 } },
            '3': { 'device-1': { percentage: 0.8, lastRead: 300 } }
        };

        // Mock the hook to return the progress map when selected
        (useReadingStateStore as unknown as Mock).mockImplementation((selector: (state: unknown) => unknown) => {
            if (selector) return selector({ progress: mockProgress });
            return { progress: mockProgress };
        });

        // Also mock getState for direct access if any (though LibraryView uses the hook via useAllBooks)
        (useReadingStateStore.getState as unknown as Mock).mockReturnValue({
            progress: mockProgress,
            getProgress: (bookId: string) => {
                // This mimics the real store's behavior roughly for tests that might call it
                const entries = Object.values(mockProgress[bookId] || {});
                return entries[0] || null;
            }
        });

        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>
        );

        // Default: Recently Added (Newest first) -> 2 (300), 3 (200), 1 (100)
        let cards = screen.getAllByTestId('book-card');
        expect(cards[0]).toHaveTextContent('A'); // 300
        expect(cards[1]).toHaveTextContent('C'); // 200
        expect(cards[2]).toHaveTextContent('B'); // 100

        // Sort by Title (A-Z) -> 2 (A), 1 (B), 3 (C)
        act(() => {
            usePreferencesStore.setState({ librarySortOrder: 'title' });
        });
        cards = screen.getAllByTestId('book-card');
        expect(cards[0]).toHaveTextContent('A');
        expect(cards[1]).toHaveTextContent('B');
        expect(cards[2]).toHaveTextContent('C');

        // Sort by Author (A-Z) -> 3 (X), 2 (Y), 1 (Z)
        act(() => {
            usePreferencesStore.setState({ librarySortOrder: 'author' });
        });
        cards = screen.getAllByTestId('book-card');
        expect(cards[0]).toHaveTextContent('C'); // Author X
        expect(cards[1]).toHaveTextContent('A'); // Author Y
        expect(cards[2]).toHaveTextContent('B'); // Author Z

        // Sort by Last Read (Most recent first) -> 3 (300), 1 (200), 2 (100)
        act(() => {
            usePreferencesStore.setState({ librarySortOrder: 'last_read' });
        });
        cards = screen.getAllByTestId('book-card');
        expect(cards[0]).toHaveTextContent('C'); // 300
        expect(cards[1]).toHaveTextContent('B'); // 200
        expect(cards[2]).toHaveTextContent('A'); // 100
    });

    it('shows no results message when search returns nothing', async () => {
        useBookStore.setState({
            books: {
                '1': { bookId: '1', title: 'The Great Gatsby', author: 'F. Scott Fitzgerald', addedAt: 100, lastInteraction: 100, tags: [], status: 'unread' as const }
            }
        });

        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>
        );

        const searchInput = screen.getByTestId('library-search-input');
        fireEvent.change(searchInput, { target: { value: 'Harry Potter' } });

        await waitFor(() => {
            expect(screen.queryByTestId('book-card')).not.toBeInTheDocument();
            expect(screen.getByText('No books found matching "Harry Potter"')).toBeInTheDocument();
        });
    });

    describe('regression: surrounding whitespace in the search query', () => {
        it('still matches when the query has leading/trailing spaces (mobile autocomplete appends one)', async () => {
            useBookStore.setState({
                books: {
                    '1': { bookId: '1', title: 'The Great Gatsby', author: 'F. Scott Fitzgerald', addedAt: 100, lastInteraction: 100, tags: [], status: 'unread' as const },
                    '2': { bookId: '2', title: 'Jane Eyre', author: 'Charlotte Brontë', addedAt: 100, lastInteraction: 100, tags: [], status: 'unread' as const }
                }
            });

            render(
                <MemoryRouter>
                    <LibraryView />
                </MemoryRouter>
            );

            fireEvent.change(screen.getByTestId('library-search-input'), { target: { value: '  gatsby ' } });

            await waitFor(() => {
                const cards = screen.getAllByTestId('book-card');
                expect(cards).toHaveLength(1);
                expect(cards[0]).toHaveTextContent('The Great Gatsby');
            });
        });
    });

    describe('regression: dropping several books imports all of them', () => {
        it('hands every supported file to the batch import, not just the first', async () => {
            mockImportFile.mockClear();
            mockImportFiles.mockClear();
            render(
                <MemoryRouter>
                    <LibraryView />
                </MemoryRouter>
            );
            const a = new File(['a'], 'a.epub');
            const b = new File(['b'], 'b.EPUB');
            const c = new File(['c'], 'notes.txt');

            fireEvent.drop(screen.getByTestId('library-view'), { dataTransfer: { files: [a, b, c] } });

            await waitFor(() => expect(mockImportFiles).toHaveBeenCalledWith([a, b]));
            expect(mockImportFile).not.toHaveBeenCalled();
        });
    });

    describe('regression: the file picker takes several books', () => {
        it('imports every picked file, as a drop does', async () => {
            render(
                <MemoryRouter>
                    <LibraryView />
                </MemoryRouter>
            );
            const input = screen.getByTestId('hidden-file-input');
            expect(input).toHaveAttribute('multiple');
            const files = [new File(['a'], 'a.epub'), new File(['b'], 'b.zip')];
            fireEvent.change(input, { target: { files } });

            await waitFor(() => expect(mockImportFiles).toHaveBeenCalledWith(files));
        });
    });

    describe('regression: the drop overlay', () => {
        const Shelf = () => (
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>
        );
        const overlay = () => screen.queryByText(/^Drop EPUB/);

        it('goes away when a drop zone inside the page takes the files', () => {
            render(<Shelf />);
            const inner = screen.getByTestId('empty-library');
            inner.addEventListener('drop', (e) => e.stopPropagation());
            fireEvent.dragEnter(inner, { dataTransfer: { types: ['Files'] } });
            expect(overlay()).toBeInTheDocument();

            fireEvent.drop(inner, { dataTransfer: { files: [] } });
            expect(overlay()).not.toBeInTheDocument();
        });

        it('stays away while text is dragged', () => {
            render(<Shelf />);
            fireEvent.dragEnter(screen.getByTestId('library-view'), { dataTransfer: { types: ['text/plain'] } });
            expect(overlay()).not.toBeInTheDocument();
        });
    });

    describe('regression: a single dropped ZIP is imported like any other archive', () => {
        it('goes through the batch import instead of being refused', async () => {
            mockImportFiles.mockClear();
            render(
                <MemoryRouter>
                    <LibraryView />
                </MemoryRouter>
            );
            const archive = new File(['z'], 'books.zip');

            fireEvent.drop(screen.getByTestId('library-view'), { dataTransfer: { files: [archive] } });

            await waitFor(() => expect(mockImportFiles).toHaveBeenCalledWith([archive]));
        });
    });

    it('handles drag and drop import', async () => {
        mockImportFile.mockResolvedValue({ status: 'imported', bookId: 'x' });

        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>
        );
        const dropZone = screen.getByTestId('library-view');

        const file = new File(['dummy'], 'test.epub', { type: 'application/epub+zip' });

        fireEvent.drop(dropZone, {
            dataTransfer: {
                files: [file],
            },
        });

        await waitFor(() => {
            expect(mockImportFile).toHaveBeenCalledWith(file);
            expect(mockShowToast).toHaveBeenCalledWith(
                'Imported "test"',
                'success',
                5000,
                { label: 'common.open', onAction: expect.any(Function), opensBookId: expect.any(String) },
            );
        });
    });

    it('handles drag and drop invalid file', async () => {
        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>
        );
        const dropZone = screen.getByTestId('library-view');

        const file = new File(['dummy'], 'test.pdf', { type: 'application/pdf' });

        fireEvent.drop(dropZone, {
            dataTransfer: {
                files: [file],
            },
        });

        await waitFor(() => {
            expect(mockImportFile).not.toHaveBeenCalled();
            expect(mockShowToast).toHaveBeenCalledWith(expect.stringContaining('Only .epub and .zip files'), 'error');
        });
    });

    it('triggers reprocessing workflow when redirect state is present', async () => {
        render(
            <MemoryRouter initialEntries={[{ pathname: '/', state: { reprocessBookId: 'book-123' } }]}>
                <LibraryView />
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(screen.getByTestId('reprocessing-interstitial')).toBeInTheDocument();
        });
    });

    it('clears reprocessing state after triggering', async () => {
        const replaceStateSpy = vi.spyOn(window.history, 'replaceState');

        render(
            <MemoryRouter initialEntries={[{ pathname: '/', state: { reprocessBookId: 'book-123' } }]}>
                <LibraryView />
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(replaceStateSpy).toHaveBeenCalledWith({}, expect.any(String));
        });
    });

    describe('regression: transitional library states (batch summary on populated shelf & restoreBookId redirect)', () => {
        it('renders BatchImportSummary on a populated library shelf when batchImportSummary is set', () => {
            useBookStore.setState({
                books: {
                    b1: {
                        bookId: 'b1',
                        title: 'Existing Book',
                        author: 'Author',
                        addedAt: 1,
                        lastInteraction: 1,
                        tags: [],
                        status: 'unread',
                    },
                },
            });
            useLibraryStore.setState({
                isLoading: false,
                isImporting: false,
                batchImportSummary: {
                    imported: 3,
                    skipped: ['dup.epub'],
                    failed: [],
                },
            });

            render(
                <MemoryRouter>
                    <LibraryView />
                </MemoryRouter>
            );

            expect(screen.getByTestId('batch-import-summary')).toHaveTextContent(
                'Import complete: 3 imported, 1 duplicate skipped, 0 failed',
            );
            useLibraryStore.setState({ batchImportSummary: null });
        });

        it('opens ContentMissingDialog when navigated with state.restoreBookId', async () => {
            useBookStore.setState({
                books: {
                    'ghost-1': {
                        bookId: 'ghost-1',
                        title: 'Lost Manuscript',
                        author: 'Ancient Author',
                        addedAt: 1,
                        lastInteraction: 1,
                        tags: [],
                        status: 'unread',
                    },
                },
            });
            useLibraryStore.setState({
                isLoading: false,
                staticMetadata: {},
                offloadedBookIds: new Set(['ghost-1']),
            });

            render(
                <MemoryRouter initialEntries={[{ pathname: '/', state: { restoreBookId: 'ghost-1' } }]}>
                    <LibraryView />
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByText('Offloaded Book')).toBeInTheDocument();
            });
        });
    });
});

/**
 * The grid/list element arrays and the filter+sort pass are consumed ONLY
 * under `context === 'library'`; computing them for /notes, /search and
 * /drive would allocate an N-element BookCard tree plus an O(N log N)
 * collator sort and throw it away on every `books` identity change.
 *
 * The probe is the real store value both per-book passes touch: the filter
 * reads `staticMetadata[id]` once per book (under the "On Device" filter) and
 * each built item reads it again for its ghost check, so ANY of the three
 * memos running shows up as ≥ 50 reads. A warm-up render settles the
 * libraryViewStore projection — which reads the same map off-render — so the
 * counter that follows can only be the view's own per-book work.
 */
describe('regression: the On Device filter hides offloaded books', () => {
    it('drops a book whose file was offloaded even though its metadata row remains', async () => {
        const item = (id: string, title: string): UserInventoryItem => ({
            bookId: id, title, author: 'A', addedAt: 1, lastInteraction: 1, tags: [], status: 'unread' as const,
        });
        useBookStore.setState({ books: { kept: item('kept', 'Kept Book'), gone: item('gone', 'Offloaded Book') } });
        useLibraryStore.setState({
            staticMetadata: {
                kept: { id: 'kept', title: 'Kept Book', author: 'A', addedAt: 1 },
                gone: { id: 'gone', title: 'Offloaded Book', author: 'A', addedAt: 1 },
            },
            offloadedBookIds: new Set(['gone']),
        });
        usePreferencesStore.setState({ libraryFilterMode: 'downloaded', librarySortOrder: 'title' });

        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>
        );

        await waitFor(() => {
            const cards = screen.getAllByTestId('book-card');
            expect(cards).toHaveLength(1);
            expect(cards[0]).toHaveTextContent('Kept Book');
        });
        usePreferencesStore.setState({ libraryFilterMode: 'all' });
        useLibraryStore.setState({ staticMetadata: {}, offloadedBookIds: new Set<string>() });
    });
});

describe('regression: the empty On Device shelf blames a search nobody made', () => {
    const item = (id: string, title: string, author: string, lastInteraction = 1): UserInventoryItem => ({
        bookId: id, title, author, addedAt: 1, lastInteraction, tags: [], status: 'unread' as const,
    });
    const renderShelf = () =>
        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>,
        );

    beforeEach(() => {
        useBookStore.setState({ books: { gone: item('gone', 'Offloaded Book', 'A') } });
        useLibraryStore.setState({
            staticMetadata: { gone: { id: 'gone', title: 'Offloaded Book', author: 'A', addedAt: 1 } },
            offloadedBookIds: new Set(['gone']),
            isLoading: false,
            error: null,
        });
        usePreferencesStore.setState({ libraryFilterMode: 'downloaded', librarySortOrder: 'title', libraryLayout: 'grid' });
    });
    afterEach(() => {
        resetLibraryPagingForTests();
        usePreferencesStore.setState({ libraryFilterMode: 'all' });
        useLibraryStore.setState({ staticMetadata: {}, offloadedBookIds: new Set<string>() });
    });

    it('names the filter as the reason and turns it off, without a dead "Clear search"', () => {
        renderShelf();

        const empty = screen.getByTestId('library-no-matches');
        expect(empty).toHaveTextContent('No books on this device');
        expect(empty).not.toHaveTextContent('matching');
        expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Show all books' }));

        expect(screen.getByTestId('book-card')).toHaveTextContent('Offloaded Book');
        expect(screen.getByTestId('filter-all-books')).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByTestId('filter-all-books')).toHaveFocus();
    });

    it('says the filter is on when a search matches only books it hides', async () => {
        renderShelf();
        fireEvent.change(screen.getByTestId('library-search-input'), { target: { value: 'offloaded' } });

        expect(await screen.findByText('Only books on this device were searched.')).toBeInTheDocument();
        // The empty state's own link, next to the field's clear button.
        expect(screen.getAllByRole('button', { name: 'Clear search' })).toHaveLength(2);
        expect(screen.getByRole('button', { name: 'Search all books' })).toBeInTheDocument();
    });
});

describe('regression: one author\'s books reshuffle when one of them is opened', () => {
    it('orders them by title, whichever was touched last', () => {
        const item = (id: string, title: string, lastInteraction: number): UserInventoryItem => ({
            bookId: id, title, author: 'Same Author', addedAt: 1, lastInteraction, tags: [], status: 'unread' as const,
        });
        useBookStore.setState({ books: { a: item('a', 'Part 10', 300), b: item('b', 'Part 2', 200), c: item('c', 'Part 1', 100) } });
        useLibraryStore.setState({ staticMetadata: {}, offloadedBookIds: new Set<string>(), isLoading: false, error: null });
        usePreferencesStore.setState({ libraryFilterMode: 'all', librarySortOrder: 'author', libraryLayout: 'grid' });

        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>,
        );

        expect(screen.getAllByTestId('book-card').map((card) => card.textContent)).toEqual(['Part 1', 'Part 2', 'Part 10']);
    });
});

describe('regression: does not build book items outside the library context', () => {
    const BOOK_COUNT = 50;

    const seedFiftyBooks = () => {
        let metadataReads = 0;

        const books: Record<string, UserInventoryItem> = {};
        const metadata: Record<string, BookMetadata> = {};
        for (let i = 0; i < BOOK_COUNT; i++) {
            const id = `book-${i}`;
            books[id] = {
                bookId: id,
                title: `Title ${i}`,
                author: `Author ${i}`,
                addedAt: 1000 + i,
                lastInteraction: 1000 + i,
                tags: [],
                status: 'unread' as const,
            };
            metadata[id] = { id, title: `Title ${i}`, author: `Author ${i}`, addedAt: 1000 + i };
        }

        const staticMetadata = new Proxy(metadata, {
            get(target, prop, receiver) {
                if (typeof prop === 'string') metadataReads++;
                return Reflect.get(target, prop, receiver);
            },
        });

        useBookStore.setState({ books });
        useLibraryStore.setState({ staticMetadata, offloadedBookIds: new Set<string>() });
        // "On Device" makes the filter pass read staticMetadata per book.
        usePreferencesStore.setState({ libraryFilterMode: 'downloaded', librarySortOrder: 'title' });

        return {
            reads: () => metadataReads,
            reset: () => {
                metadataReads = 0;
            },
        };
    };

    /** Settle the derived projection so its own reads are not counted below. */
    const warmProjection = (context: 'library' | 'notes') => {
        const view = render(
            <MemoryRouter>
                <LibraryView context={context} />
            </MemoryRouter>
        );
        view.unmount();
    };

    it('renders the notes context without filtering, sorting or building a single card', () => {
        const probe = seedFiftyBooks();
        warmProjection('notes');
        probe.reset();

        render(
            <MemoryRouter>
                <LibraryView context="notes" />
            </MemoryRouter>
        );

        expect(screen.queryAllByTestId('book-card')).toHaveLength(0);
        expect(probe.reads()).toBe(0);
    });

    it('still filters, sorts and builds them in the library context', () => {
        const probe = seedFiftyBooks();
        warmProjection('library');
        probe.reset();

        render(
            <MemoryRouter>
                <LibraryView context="library" />
            </MemoryRouter>
        );

        expect(screen.getAllByTestId('book-card')).toHaveLength(BOOK_COUNT);
        // One read per book in the filter pass + one per built grid item.
        expect(probe.reads()).toBeGreaterThanOrEqual(BOOK_COUNT * 2);
    });
});

describe('regression: single import/restore progress indicators and non-overlapping dialogs', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useBookStore.setState({ books: {} });
        useLibraryStore.setState({
            isLoading: false,
            error: null,
            isImporting: false,
            importProgress: 0,
            importStatus: '',
            uploadProgress: 0,
            uploadStatus: '',
            batchImportSummary: null,
            staticMetadata: {},
            offloadedBookIds: new Set<string>(),
        });
        usePreferencesStore.setState({ libraryFilterMode: 'all', librarySortOrder: 'recent' });
    });

    it('keeps header-add-button non-icon-sized and suppresses its spinner when EmptyLibrary owns the view', () => {
        useLibraryStore.setState({ isImporting: true });

        render(
            <MemoryRouter>
                <LibraryView context="library" />
            </MemoryRouter>,
        );

        const headerBtn = screen.getByTestId('header-add-button');
        expect(headerBtn).toBeDisabled();
        // Must not switch to 40x40 icon sizing (w-10) when "Importing..." label is shown on sm+
        expect(headerBtn).not.toHaveClass('w-10');
        // EmptyLibrary owns the active import feedback when books.length === 0
        expect(headerBtn.querySelectorAll('.animate-spin')).toHaveLength(0);
    });

    it('spins header-add-button and renders ImportProgressUI on non-empty libraries without extra spinners', () => {
        useBookStore.setState({
            books: {
                b1: {
                    bookId: 'b1',
                    title: 'Existing Book',
                    author: 'Author',
                    addedAt: 100,
                    lastInteraction: 100,
                    tags: [],
                    status: 'unread' as const,
                },
            },
        });
        useLibraryStore.setState({
            isImporting: true,
            importProgress: 50,
            importStatus: 'Importing 2 of 4...',
        });

        const { container } = render(
            <MemoryRouter>
                <LibraryView context="library" />
            </MemoryRouter>,
        );

        const headerBtn = screen.getByTestId('header-add-button');
        expect(headerBtn.querySelectorAll('.animate-spin')).toHaveLength(1);
        expect(screen.getByRole('progressbar', { name: 'Import progress' })).toBeInTheDocument();
        expect(screen.getByText('Importing 2 of 4...')).toBeInTheDocument();
        // Only the single header button spinner is present across the entire view
        expect(container.querySelectorAll('.animate-spin')).toHaveLength(1);
    });

    it('hides ContentMissingDialog while RestoreMismatchDialog is open and restores it on Cancel', async () => {
        useBookStore.setState({
            books: {
                b1: {
                    bookId: 'b1',
                    title: 'Offloaded Book',
                    author: 'Author',
                    addedAt: 100,
                    lastInteraction: 100,
                    tags: [],
                    status: 'unread' as const,
                },
            },
        });
        useLibraryStore.setState({
            offloadedBookIds: new Set(['b1']),
        });
        mockRestoreBook.mockRejectedValueOnce(
            new AppError('Hash mismatch', { code: 'INGEST_FILE_MISMATCH' }),
        );

        render(
            <MemoryRouter>
                <LibraryView context="library" />
            </MemoryRouter>,
        );

        // Open ContentMissingDialog via BookCard.onRestore
        fireEvent.click(screen.getByTestId('book-card'));
        expect(await screen.findByText('Content Missing')).toBeInTheDocument();

        // Pick a mismatched local EPUB file
        const restoreInput = screen.getByTestId('restore-file-input');
        const badFile = new File(['different'], 'updated.epub', { type: 'application/epub+zip' });
        fireEvent.change(restoreInput, { target: { files: [badFile] } });

        // RestoreMismatchDialog opens AND ContentMissingDialog unmounts so modals never stack
        expect(await screen.findByText("Content Doesn't Match")).toBeInTheDocument();
        expect(screen.queryByText('Content Missing')).not.toBeInTheDocument();

        // Cancelling RestoreMismatchDialog returns cleanly to ContentMissingDialog
        fireEvent.click(screen.getByTestId('restore-mismatch-cancel'));
        expect(await screen.findByText('Content Missing')).toBeInTheDocument();
        expect(screen.queryByText("Content Doesn't Match")).not.toBeInTheDocument();
    });
});

/**
 * perf: the shelf used to mount one BookCard (cover, dropdown menu, resume
 * badge) per book on the first library render — the tail of every launch. For
 * a 3,000-book library that was several seconds of main-thread work, plus the
 * layout of ~120k DOM nodes, before the first card painted, all of it still
 * behind the boot screen. Only one page is mounted now; the rest page in as
 * the sentinel scrolls into range (the Drive shelf's pattern).
 */
describe('regression: the shelf mounts one page of books, not the whole library', () => {
    interface FakeObserver {
        callback: IntersectionObserverCallback;
        targets: Element[];
    }
    /** Live fake observers, so a test decides exactly what "scrolls into view". */
    const observers: FakeObserver[] = [];

    class FakeIntersectionObserver implements IntersectionObserver {
        readonly root = null;
        readonly rootMargin = '';
        readonly thresholds: readonly number[] = [];
        private readonly entry: FakeObserver;

        constructor(callback: IntersectionObserverCallback) {
            this.entry = { callback, targets: [] };
            observers.push(this.entry);
        }
        observe(el: Element): void {
            this.entry.targets.push(el);
        }
        unobserve(el: Element): void {
            this.entry.targets = this.entry.targets.filter((t) => t !== el);
        }
        disconnect(): void {
            const i = observers.indexOf(this.entry);
            if (i >= 0) observers.splice(i, 1);
        }
        takeRecords(): IntersectionObserverEntry[] {
            return [];
        }
    }

    /** Report the sentinel as intersecting to whoever is observing it. */
    const scrollSentinelIntoView = () => {
        act(() => {
            for (const observer of observers.slice()) {
                const hits = observer.targets.filter(
                    (el) => el.getAttribute('data-testid') === 'library-scroll-sentinel',
                );
                if (hits.length === 0) continue;
                observer.callback(
                    hits.map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry),
                    null as unknown as IntersectionObserver,
                );
            }
        });
    };

    const seedBooks = (count: number) => {
        const books: Record<string, UserInventoryItem> = {};
        for (let i = 0; i < count; i++) {
            const id = `book-${String(i).padStart(4, '0')}`;
            books[id] = {
                bookId: id,
                title: `Title ${String(i).padStart(4, '0')}`,
                author: `Author ${i}`,
                addedAt: 1000 + i,
                lastInteraction: 1000 + i,
                tags: [],
                status: 'unread' as const,
            };
        }
        useBookStore.setState({ books });
        useLibraryStore.setState({ staticMetadata: {}, offloadedBookIds: new Set<string>(), isLoading: false, error: null });
        usePreferencesStore.setState({ libraryFilterMode: 'all', librarySortOrder: 'title', libraryLayout: 'grid' });
    };

    const renderShelf = () =>
        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>,
        );

    const cards = () => screen.queryAllByTestId('book-card');

    beforeEach(() => {
        vi.clearAllMocks();
        observers.length = 0;
        resetLibraryPagingForTests();
        vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
        const toasts = { showToast: vi.fn() };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (useToastStore as unknown as Mock).mockImplementation((selector: any) => (selector ? selector(toasts) : toasts));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('mounts one page of a large library and says how much is showing', () => {
        seedBooks(100);
        renderShelf();

        expect(cards()).toHaveLength(LIBRARY_PAGE_SIZE);
        // The page is the HEAD of the sorted list.
        expect(cards()[0]).toHaveTextContent('Title 0000');
        expect(cards()[LIBRARY_PAGE_SIZE - 1]).toHaveTextContent(`Title ${String(LIBRARY_PAGE_SIZE - 1).padStart(4, '0')}`);
        expect(screen.getByTestId('library-scroll-sentinel')).toHaveTextContent(
            `Showing ${LIBRARY_PAGE_SIZE} of 100 books`,
        );
    });

    it('pages the rest in as the sentinel scrolls into range, then retires the sentinel', () => {
        seedBooks(60);
        renderShelf();

        scrollSentinelIntoView();
        expect(cards()).toHaveLength(LIBRARY_PAGE_SIZE * 2);
        expect(screen.getByTestId('library-scroll-sentinel')).toHaveTextContent(
            `Showing ${LIBRARY_PAGE_SIZE * 2} of 60 books`,
        );

        scrollSentinelIntoView();
        expect(cards()).toHaveLength(60);
        expect(screen.queryByTestId('library-scroll-sentinel')).not.toBeInTheDocument();
    });

    it('shows no sentinel for a library that fits on one page', () => {
        seedBooks(LIBRARY_PAGE_SIZE);
        renderShelf();

        expect(cards()).toHaveLength(LIBRARY_PAGE_SIZE);
        expect(screen.queryByTestId('library-scroll-sentinel')).not.toBeInTheDocument();
    });

    it('still counts, filters and sorts over the WHOLE library', () => {
        seedBooks(100);
        usePreferencesStore.setState({ librarySortOrder: 'recent' });
        renderShelf();

        // 'recent' = addedAt descending, so the page starts at the LAST book
        // seeded — one that is far outside the first page in title order.
        expect(cards()[0]).toHaveTextContent('Title 0099');
        expect(screen.getByTestId('library-scroll-sentinel')).toHaveTextContent('of 100 books');
    });

    it('starts back at page one when the sort order changes', () => {
        seedBooks(100);
        renderShelf();
        scrollSentinelIntoView();
        expect(cards()).toHaveLength(LIBRARY_PAGE_SIZE * 2);

        fireEvent.change(screen.getByTestId('sort-select'), { target: { value: 'recent' } });

        expect(cards()).toHaveLength(LIBRARY_PAGE_SIZE);
        expect(cards()[0]).toHaveTextContent('Title 0099');
    });

    it('comes back from the reader as deep as it was left', () => {
        seedBooks(100);
        const first = renderShelf();
        scrollSentinelIntoView();
        scrollSentinelIntoView();
        expect(cards()).toHaveLength(LIBRARY_PAGE_SIZE * 3);

        // Opening a book unmounts the shelf; back navigation remounts it, and
        // the browser restores a scroll position the rows must exist for.
        first.unmount();
        renderShelf();

        expect(cards()).toHaveLength(LIBRARY_PAGE_SIZE * 3);
    });

    describe('regression: the shelf reopened at the top after the reader\'s back button', () => {
        const scrollTo = vi.fn();
        const leaveShelfAt = (scrollY: number, renderAt: () => ReturnType<typeof render>) => {
            const shelf = renderAt();
            vi.stubGlobal('scrollY', scrollY);
            shelf.unmount();
            vi.stubGlobal('scrollY', 0);
        };

        beforeEach(() => {
            scrollTo.mockClear();
            vi.stubGlobal('scrollTo', scrollTo);
            seedBooks(100);
        });

        it('returns to the offset it was left at', () => {
            leaveShelfAt(1234, renderShelf);
            expect(scrollTo).not.toHaveBeenCalled();

            renderShelf();
            expect(scrollTo).toHaveBeenCalledTimes(1);
            expect(scrollTo).toHaveBeenCalledWith({ top: 1234, behavior: 'instant' });
        });

        it('starts at the top when the list is a different one, or the offset is another view\'s', () => {
            leaveShelfAt(1234, renderShelf);
            act(() => usePreferencesStore.setState({ librarySortOrder: 'recent' }));
            leaveShelfAt(0, renderShelf);
            leaveShelfAt(777, () =>
                render(
                    <MemoryRouter>
                        <LibraryView context="notes" />
                    </MemoryRouter>,
                ),
            );

            renderShelf();
            expect(scrollTo).not.toHaveBeenCalled();
        });
    });

    it('pages the list layout too', () => {
        seedBooks(60);
        usePreferencesStore.setState({ libraryLayout: 'list' });
        const { container } = renderShelf();
        const rows = () => container.querySelectorAll('[data-testid^="book-list-item-"]');

        expect(rows()).toHaveLength(LIBRARY_PAGE_SIZE);
        scrollSentinelIntoView();
        expect(rows()).toHaveLength(LIBRARY_PAGE_SIZE * 2);
    });

    it('mounts everything where IntersectionObserver does not exist (nothing could page the rest in)', () => {
        vi.unstubAllGlobals();
        expect(typeof IntersectionObserver).toBe('undefined');
        seedBooks(60);
        renderShelf();

        expect(cards()).toHaveLength(60);
        expect(screen.queryByTestId('library-scroll-sentinel')).not.toBeInTheDocument();
    });
});

describe('regression: a metadata write leaves the other cards with the props they had', () => {
    it('hands an untouched card the same book and callbacks', async () => {
        const inventory = (id: string, addedAt: number): UserInventoryItem => ({
            bookId: id, title: `Title ${id}`, author: 'A', addedAt, lastInteraction: addedAt, tags: [], status: 'unread' as const,
        });
        const meta = (id: string) => ({ id, title: `Static ${id}`, author: 'A', addedAt: 1, version: 1 }) as BookMetadata;
        useBookStore.setState({ books: { a: inventory('a', 2), b: inventory('b', 1) } });
        useLibraryStore.setState({ staticMetadata: { a: meta('a') }, offloadedBookIds: new Set<string>(), isLoading: false, error: null });
        usePreferencesStore.setState({ libraryFilterMode: 'all', librarySortOrder: 'recent', libraryLayout: 'grid' });
        const propsOf = (id: string) =>
            bookCardProps.mock.calls.map(([props]) => props).filter((props) => props.book.id === id).at(-1);

        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>,
        );
        const before = propsOf('a');

        await act(async () => useLibraryStore.getState().setStaticMetadata('b', meta('b')));

        expect(propsOf('b').book.title).toBe('Static b');
        expect(propsOf('a')).toEqual(before);
        for (const key of Object.keys(before)) expect(propsOf('a')[key]).toBe(before[key]);
    });
});

describe('regression: a library delta does not re-render the notes context', () => {
    it('renders the notes once, and still restores a book that arrived later', async () => {
        useBookStore.setState({ books: {} });
        useLibraryStore.setState({ staticMetadata: {}, offloadedBookIds: new Set<string>(), isLoading: false, error: null });
        render(
            <MemoryRouter>
                <LibraryView context="notes" />
            </MemoryRouter>,
        );
        const notes = await screen.findByTestId('global-notes-view');
        notesRendered.mockClear();

        await act(async () =>
            useBookStore.setState({
                books: {
                    late: { bookId: 'late', title: 'Late', author: 'A', addedAt: 1, lastInteraction: 1, tags: [], status: 'unread' as const },
                },
            }),
        );
        expect(notesRendered).not.toHaveBeenCalled();

        fireEvent.click(notes);
        expect(await screen.findByText('Content Missing')).toBeInTheDocument();
    });
});

// Absorbed from LibraryView_Accessibility.test.tsx (program rule 1).
describe('regression: LibraryView accessibility (loading status, error dismiss, heading)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('displays an accessible loading state when loading', () => {
        // Set loading state
        useLibraryStore.setState({
            isLoading: true,
            error: null,
            addBook: vi.fn(),
            restoreBook: vi.fn(),
            isImporting: false,
            sortOrder: 'recent',
            hydrateStaticMetadata: vi.fn()
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any);

        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>
        );

        // This check ensures we find the specific loading spinner with the correct accessible name
        const loadingSpinner = screen.getByRole('status', { name: 'Loading library' });
        expect(loadingSpinner).toBeInTheDocument();
    });

    it('regression: the error banner can be dismissed', () => {
        useLibraryStore.setState({ isLoading: false, error: 'Failed to import book.' });
        render(<MemoryRouter><LibraryView /></MemoryRouter>);

        fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
        expect(screen.queryByText('Failed to import book.')).not.toBeInTheDocument();
    });

    it('regression: the page has a heading and the import button keeps its name', () => {
        useLibraryStore.setState({ isLoading: false, error: null, isImporting: true });
        render(<MemoryRouter><LibraryView /></MemoryRouter>);

        expect(screen.getByRole('heading', { level: 1, name: 'Library' })).toBeInTheDocument();
        expect(screen.getByTestId('header-add-button')).toHaveAccessibleName('Importing...');
        useLibraryStore.setState({ isImporting: false });
    });
});
