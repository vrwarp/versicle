import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { LibraryView } from './LibraryView';
import { useLibraryStore, useBookStore } from '@store/useLibraryStore';
import { MemoryRouter } from 'react-router-dom';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { resetLibraryPagingForTests } from './libraryPaging';
import type { BookMetadata } from '~types/book';

// Mock zustand persistence
vi.mock('zustand/middleware', async (importOriginal) => {
    const actual = await importOriginal<typeof import('zustand/middleware')>();
    return {
        ...actual,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        persist: (config: any) => (set: any, get: any, api: any) => config(set, get, api),
    };
});

// Mock child components
vi.mock('./BookCard', () => ({
    BookCard: ({ book }: { book: BookMetadata }) => <div data-testid={`book-card-${book.id}`}>{book.title}</div>
}));
vi.mock('./BookListItem', () => ({
    BookListItem: ({ book }: { book: BookMetadata }) => <div data-testid={`book-item-${book.id}`}>{book.title}</div>
}));
vi.mock('./EmptyLibrary', () => ({ EmptyLibrary: () => <div>EmptyLibrary</div> }));

describe('LibraryView Search', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetLibraryPagingForTests();

        // Mock dimensions for potential virtualization
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 800 });
        Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
            configurable: true,
            value: () => ({ top: 0, width: 800, height: 600, left: 0, bottom: 600, right: 800 })
        });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });

        useBookStore.setState({
            books: {
                '1': { id: '1', bookId: '1', title: 'The Great Gatsby', author: 'F. Scott Fitzgerald', addedAt: 100, lastInteraction: 100 },
                '2': { id: '2', bookId: '2', title: '1984', author: 'George Orwell', addedAt: 200, lastInteraction: 200 },
                '3': { id: '3', bookId: '3', title: 'Brave New World', author: 'Aldous Huxley', addedAt: 150, lastInteraction: 150 }
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
            } as unknown as any
        });

        useLibraryStore.setState({
            isLoading: false,
            error: null,
            isImporting: false,
        });
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('filters books by title case-insensitively', () => {
        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>
        );

        const searchInput = screen.getByTestId('library-search-input');

        // Initial state: all books visible
        expect(screen.getByTestId('book-card-1')).toBeInTheDocument();
        expect(screen.getByTestId('book-card-2')).toBeInTheDocument();
        expect(screen.getByTestId('book-card-3')).toBeInTheDocument();

        // Search for "great"
        act(() => {
            fireEvent.change(searchInput, { target: { value: 'great' } });
            vi.advanceTimersByTime(300);
        });

        expect(screen.getByTestId('book-card-1')).toBeInTheDocument(); // The Great Gatsby
        expect(screen.queryByTestId('book-card-2')).not.toBeInTheDocument();
        expect(screen.queryByTestId('book-card-3')).not.toBeInTheDocument();
    });

    it('filters books by author case-insensitively', () => {
        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>
        );

        const searchInput = screen.getByTestId('library-search-input');

        // Search for "orwell"
        act(() => {
            fireEvent.change(searchInput, { target: { value: 'orwell' } });
            vi.advanceTimersByTime(300);
        });

        expect(screen.queryByTestId('book-card-1')).not.toBeInTheDocument();
        expect(screen.getByTestId('book-card-2')).toBeInTheDocument(); // 1984 by George Orwell
        expect(screen.queryByTestId('book-card-3')).not.toBeInTheDocument();
    });

    describe('regression: the search misses what the metadata spells differently', () => {
        it.each([
            ['an unaccented query', 'bronte', 'Jane Eyre', 'Charlotte Bront\u00eb'],
            ['a composed accent against a decomposed one', 'caf\u00e9', 'Cafe\u0301 Stories', 'Anna Lee'],
            ['a straight apostrophe against a typographic one', "ender's", 'Ender\u2019s Shadow', 'Orson Scott Card'],
            ['a typographic apostrophe (iOS types it) against a straight one', 'ender\u2019s', "Ender's Shadow", 'Orson Scott Card'],
            ['a hyphen against an en dash', '1914-1918', 'The War, 1914\u20131918', 'A. Historian'],
        ])('%s', (_case, query, title, author) => {
            useBookStore.setState({
                books: {
                    hit: { bookId: 'hit', title, author, addedAt: 1, lastInteraction: 1, tags: [], status: 'unread' as const },
                    miss: { bookId: 'miss', title: 'Emma', author: 'Jane Austen', addedAt: 1, lastInteraction: 1, tags: [], status: 'unread' as const },
                },
            });
            render(
                <MemoryRouter>
                    <LibraryView />
                </MemoryRouter>
            );

            act(() => {
                fireEvent.change(screen.getByTestId('library-search-input'), { target: { value: query } });
                vi.advanceTimersByTime(300);
            });

            expect(screen.getByTestId('book-card-hit')).toBeInTheDocument();
            expect(screen.queryByTestId('book-card-miss')).not.toBeInTheDocument();
        });
    });

    it('handles empty search results', () => {
        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>
        );

        const searchInput = screen.getByTestId('library-search-input');
        act(() => {
            fireEvent.change(searchInput, { target: { value: 'nonexistent' } });
            vi.advanceTimersByTime(300);
        });

        expect(screen.queryByTestId('book-card-1')).not.toBeInTheDocument();
        expect(screen.queryByTestId('book-card-2')).not.toBeInTheDocument();
        expect(screen.queryByTestId('book-card-3')).not.toBeInTheDocument();
        expect(screen.getByText('No books found matching "nonexistent"')).toBeInTheDocument();
    });

    it('updates filtered list when books change', async () => {
        render(
            <MemoryRouter>
                <LibraryView />
            </MemoryRouter>
        );

        const searchInput = screen.getByTestId('library-search-input');
        act(() => {
            fireEvent.change(searchInput, { target: { value: 'new' } });
            vi.advanceTimersByTime(300);
        });

        // Initially matches "Brave New World"
        expect(screen.getByTestId('book-card-3')).toBeInTheDocument();

        // Add a new book that matches. Awaited: the library projection
        // rebuilds on a microtask (one flush per task), not inline on every
        // input-store notification.
        await act(async () => {
            useBookStore.setState((state) => ({
                books: {
                    ...state.books,
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    '4': { id: '4', bookId: '4', title: 'New Moon', author: 'Stephenie Meyer', addedAt: 300, lastInteraction: 300 } as any
                }
            }));
            vi.advanceTimersByTime(300);
        });

        // Should see both now
        expect(screen.getByTestId('book-card-3')).toBeInTheDocument();
        expect(screen.getByTestId('book-card-4')).toBeInTheDocument();
    });

    const renderShelf = () => render(<MemoryRouter><LibraryView /></MemoryRouter>);
    const search = (value: string) => act(() => {
        fireEvent.change(screen.getByTestId('library-search-input'), { target: { value } });
        vi.advanceTimersByTime(300);
    });
    const shownIds = () =>
        screen.queryAllByTestId(/^book-card-/).map((el) => el.getAttribute('data-testid')?.replace('book-card-', ''));

    describe('regression: forgiving search', () => {
        it('matches words from the title and the author together, in any order', () => {
            renderShelf();
            search('orwell 1984');
            expect(shownIds()).toEqual(['2']);
        });

        it('ignores accents', () => {
            useBookStore.setState({
                books: {
                    '5': { bookId: '5', title: 'Jane Eyre', author: 'Charlotte Bront\u00eb', addedAt: 1, lastInteraction: 1, tags: [], status: 'unread' }
                }
            });
            renderShelf();
            search('bronte');
            expect(shownIds()).toEqual(['5']);
        });

        it('is still there on the way back from a book', () => {
            const first = renderShelf();
            search('orwell');
            first.unmount();
            renderShelf();
            expect(screen.getByTestId('library-search-input')).toHaveValue('orwell');
            expect(shownIds()).toEqual(['2']);
        });
    });

    describe('regression: the On Device filter hides every book', () => {
        afterEach(() => usePreferencesStore.setState({ libraryFilterMode: 'all' }));

        it('says so, and offers all books instead of clearing an empty search', () => {
            usePreferencesStore.setState({ libraryFilterMode: 'downloaded' });
            useLibraryStore.setState({ staticMetadata: {} });
            renderShelf();

            expect(screen.getByText('No books on this device')).toBeInTheDocument();
            expect(screen.queryByText('Clear search')).not.toBeInTheDocument();
            expect(screen.getByTestId('filter-downloaded-books')).toHaveAttribute('aria-pressed', 'true');

            fireEvent.click(screen.getByRole('button', { name: 'Show all books' }));
            expect(shownIds()).toHaveLength(3);
        });

        it('offers to widen a search that only looked on this device', () => {
            usePreferencesStore.setState({ libraryFilterMode: 'downloaded' });
            useLibraryStore.setState({ staticMetadata: {} });
            renderShelf();
            search('orwell');

            fireEvent.click(screen.getByRole('button', { name: 'Search all books' }));
            expect(shownIds()).toEqual(['2']);
        });
    });

    describe('regression: ties in the sort order', () => {
        afterEach(() => usePreferencesStore.setState({ librarySortOrder: 'recent' }));

        it("lists one author's books by title and books without an author last", () => {
            const item = (bookId: string, title: string, author: string) =>
                ({ bookId, title, author, addedAt: 1, lastInteraction: 1, tags: [], status: 'unread' as const });
            useBookStore.setState({
                books: { x: item('x', 'Anon', ''), b: item('b', 'Persuasion', 'Jane Austen'), a: item('a', 'Emma', 'Jane Austen') }
            });
            usePreferencesStore.setState({ librarySortOrder: 'author' });
            renderShelf();
            expect(shownIds()).toEqual(['a', 'b', 'x']);
        });
    });
});

describe('regression: Chinese titles are found however the query is typed', () => {
    beforeEach(() => {
        useBookStore.setState({
            books: {
                '1': { id: '1', bookId: '1', title: '紅樓夢 第1卷', author: '曹雪芹', addedAt: 100, lastInteraction: 100 },
                '2': { id: '2', bookId: '2', title: '《ＡＩ时代》', author: '阿西莫夫', addedAt: 200, lastInteraction: 200 },
                '3': { id: '3', bookId: '3', title: '百年孤独', author: '加西亚·马尔克斯', addedAt: 150, lastInteraction: 150 }
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
            } as unknown as any
        });
        useLibraryStore.setState({ isLoading: false, error: null, isImporting: false });
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it.each([
        ['红楼梦', '1'],
        ['紅樓', '1'],
        ['第１卷', '1'],
        ['红楼梦第1卷', '1'],
        ['红楼\u3000梦', '1'],
        ['《红楼梦》', '1'],
        ['ai时代', '2'],
        ['AI 時代', '2'],
        ['加西亚・马尔克斯', '3'],
        ['曹雪芹 红楼梦', '1'],
    ])('query %s finds book %s only', (query, id) => {
        render(<MemoryRouter><LibraryView /></MemoryRouter>);
        act(() => {
            fireEvent.change(screen.getByTestId('library-search-input'), { target: { value: query } });
        });
        act(() => {
            vi.advanceTimersByTime(300);
        });
        for (const other of ['1', '2', '3']) {
            expect(screen.queryByTestId(`book-card-${other}`) !== null).toBe(other === id);
        }
    });
});
