import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { GlobalNotesView } from '../GlobalNotesView';
import { useLibraryStore } from '@store/useLibraryStore';
import { useBookStore } from '@store/useBookStore';
import type { UserInventoryItem } from '~types/user-data';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { useToastStore } from '@store/useToastStore';
import { MemoryRouter, useNavigate } from 'react-router-dom';

// Mock navigate
vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual('react-router-dom');
    return {
        ...(actual as Record<string, unknown>),
        useNavigate: vi.fn(),
    };
});

// Mock Zustand stores
vi.mock('@store/useLibraryStore', () => ({
    useLibraryStore: {
        getState: vi.fn(),
    }
}));

// The merged library row (inventory + metadata) the inbox takes its titles from.
vi.mock('@store/libraryViewStore', () => ({
    useBook: vi.fn(),
}));

vi.mock('@store/useAnnotationStore', () => ({
    useAnnotationStore: Object.assign(vi.fn(), {
        getState: vi.fn(),
    }),
    // The selector is exported from the annotation store module itself.
    selectPendingAudioBookmarks: (state: { annotations?: Record<string, { type: string }> }) =>
        Object.values(state.annotations || {}).filter((a) => a.type === 'audio-bookmark'),
}));

// Mock hooks
vi.mock('@hooks/useGroupedAnnotations', () => ({
    useGroupedAnnotations: vi.fn(),
}));

vi.mock('@hooks/useDebounce', () => ({
    useDebounce: (val: string) => val,
}));

import { useGroupedAnnotations } from '@hooks/useGroupedAnnotations';
import { useBook } from '@store/libraryViewStore';

// Mock sub-components
vi.mock('../NotesSearchBar', () => ({
    NotesSearchBar: ({ value, onChange }: { value: string, onChange: (v: string) => void }) => (
        <input
            data-testid="notes-search-bar"
            value={value}
            onChange={(e) => onChange(e.target.value)}
        />
    )
}));

vi.mock('../BookNotesBlock', () => ({
    BookNotesBlock: ({ group, onNavigate, onOpenBook }: { group: { bookId: string }, onNavigate: (id: string, cfi: string) => void, onOpenBook: (id: string) => void }) => (
        <div data-testid="book-notes-block" data-book={group.bookId}>
            <button data-testid={`nav-${group.bookId}`} onClick={() => onNavigate(group.bookId, 'epubcfi(/1)')}>Nav</button>
            <button data-testid={`open-${group.bookId}`} onClick={() => onOpenBook(group.bookId)}>Open</button>
        </div>
    )
}));

describe('GlobalNotesView', () => {
    let mockNavigate: Mock;
    let mockOnContentMissing: Mock;
    let mockRemove: Mock;
    let mockAdd: Mock;

    beforeEach(() => {
        vi.clearAllMocks();
        mockNavigate = vi.fn();
        (useNavigate as Mock).mockReturnValue(mockNavigate);
        mockOnContentMissing = vi.fn();
        mockRemove = vi.fn();
        mockAdd = vi.fn();

        (useLibraryStore.getState as Mock).mockReturnValue({
            staticMetadata: {},
            offloadedBookIds: new Set()
        });

        (useAnnotationStore as unknown as Mock).mockImplementation((selector) => {
            return selector({ annotations: {} });
        });

        (useAnnotationStore.getState as Mock).mockReturnValue({
            remove: mockRemove,
            add: mockAdd
        });

        (useGroupedAnnotations as Mock).mockReturnValue([]);
    });

    const renderComponent = () => {
        return render(
            <MemoryRouter>
                <GlobalNotesView onContentMissing={mockOnContentMissing} />
            </MemoryRouter>
        );
    };

    it('renders empty state when there are no annotations', () => {
        renderComponent();
        expect(screen.getByText('No annotations yet')).toBeDefined();
        expect(screen.getByText(/Read a book and highlight text/)).toBeDefined();
    });

    it('renders no results found when search has no matches', () => {
        renderComponent();

        const searchInput = screen.getByTestId('notes-search-bar');
        act(() => {
            fireEvent.change(searchInput, { target: { value: 'query' } });
        });

        expect(screen.getByText('No results found')).toBeDefined();
        expect(screen.getByText(/No annotations or notes matching/)).toBeDefined();
    });

    it('clears search when Clear search button is clicked', () => {
        renderComponent();

        const searchInput = screen.getByTestId('notes-search-bar') as HTMLInputElement;
        act(() => {
            fireEvent.change(searchInput, { target: { value: 'query' } });
        });

        const clearBtn = screen.getByRole('button', { name: 'Clear search query' });
        act(() => {
            fireEvent.click(clearBtn);
        });

        expect(searchInput.value).toBe('');
    });

    it('renders grouped annotations', () => {
        (useGroupedAnnotations as Mock).mockReturnValue([
            { bookId: 'book-1', annotations: [] },
            { bookId: 'book-2', annotations: [] }
        ]);

        renderComponent();

        const blocks = screen.getAllByTestId('book-notes-block');
        expect(blocks).toHaveLength(2);
        expect(blocks[0].getAttribute('data-book')).toBe('book-1');
        expect(blocks[1].getAttribute('data-book')).toBe('book-2');
    });

    it('renders pending audio bookmarks and allows interaction', () => {
        const mockBookmarks = {
            'bookmark-1': { id: 'bookmark-1', bookId: 'book-1', type: 'audio-bookmark', text: 'Test bookmark', created: 123456789 }
        };

        (useAnnotationStore as unknown as Mock).mockImplementation((selector) => {
            return selector({ annotations: mockBookmarks });
        });

        (useBook as Mock).mockReturnValue({ title: 'Book One' });

        renderComponent();

        expect(screen.getByText(/Audio Bookmarks Inbox \(1\)/)).toBeDefined();
        expect(screen.getByText(/"Test bookmark"/)).toBeDefined();
        expect(screen.getByText('Book One')).toBeDefined();

        // Discard
        const discardBtn = screen.getByText('Discard');
        act(() => {
            fireEvent.click(discardBtn);
        });
        expect(mockRemove).toHaveBeenCalledWith('bookmark-1');

        // Keep
        const keepBtn = screen.getByText('Keep');
        act(() => {
            fireEvent.click(keepBtn);
        });
        expect(mockRemove).toHaveBeenCalledWith('bookmark-1');
        expect(mockAdd).toHaveBeenCalledWith(expect.objectContaining({
            id: 'bookmark-1',
            type: 'highlight',
            created: 123456789,
        }));
    });

    describe('regression: the audio bookmark inbox', () => {
        beforeEach(() => {
            (useAnnotationStore as unknown as Mock).mockImplementation((selector) => selector({
                annotations: {
                    'bookmark-1': { id: 'bookmark-1', bookId: 'book-1', type: 'audio-bookmark', text: 'Test bookmark', cfiRange: 'epubcfi(/6/4!/2)', created: 1 },
                },
            }));
        });

        it('names a book that has no metadata on this device (synced from another one)', () => {
            // staticMetadata is empty here (see the outer beforeEach): the title
            // can only come from the library row.
            (useBook as Mock).mockReturnValue({ title: 'Synced Book' });
            renderComponent();
            expect(screen.getByText('Synced Book')).toBeDefined();
            expect(screen.queryByText('Unknown Book')).toBeNull();
        });

        it('opens the bookmarked passage and does not claim there are no annotations', () => {
            (useLibraryStore.getState as Mock).mockReturnValue({
                staticMetadata: { 'book-1': { title: 'Book One' } },
                offloadedBookIds: new Set(),
            });
            (useBook as Mock).mockReturnValue({ title: 'Book One' });
            renderComponent();
            expect(screen.queryByText('No annotations yet')).toBeNull();
            act(() => {
                fireEvent.click(screen.getByText(/"Test bookmark"/));
            });
            expect(mockNavigate).toHaveBeenCalledWith('/read/book-1?cfi=epubcfi(%2F6%2F4!%2F2)');
        });
    });

    describe('regression: search feedback', () => {
        const announce = (groups: { bookId: string; annotations: { id: string }[] }[]) => {
            (useGroupedAnnotations as Mock).mockReturnValue(
                groups.map(g => ({ ...g, annotations: g.annotations.map(a => ({ ...a, text: 'the query' })) })),
            );
            renderComponent();
            act(() => {
                fireEvent.change(screen.getByTestId('notes-search-bar'), { target: { value: 'query' } });
            });
            return screen.getByRole('status').textContent;
        };

        it('announces one result in the singular', () => {
            expect(announce([{ bookId: 'book-1', annotations: [{ id: 'a' }] }])).toBe('1 annotation found in 1 book');
        });

        it('announces several results in the plural', () => {
            expect(announce([
                { bookId: 'book-1', annotations: [{ id: 'a' }, { id: 'b' }] },
                { bookId: 'book-2', annotations: [{ id: 'c' }] },
            ])).toBe('3 annotations found in 2 books');
        });

        it('does not treat a box of spaces as a search', () => {
            renderComponent();
            act(() => {
                fireEvent.change(screen.getByTestId('notes-search-bar'), { target: { value: '   ' } });
            });
            expect(screen.getByText('No annotations yet')).toBeDefined();
            expect(screen.queryByText('No results found')).toBeNull();
        });
    });

    describe('regression: audio bookmark inbox', () => {
        const bookmark = { id: 'b1', bookId: 'book-1', type: 'audio-bookmark', text: 'Passage', cfiRange: 'epubcfi(/1)', created: 5 };

        beforeEach(() => {
            (useAnnotationStore as unknown as Mock).mockImplementation((selector) => selector({ annotations: { b1: bookmark } }));
            (useGroupedAnnotations as Mock).mockReturnValue([{ bookId: 'book-1', annotations: [bookmark], latestActivity: 5 }]);
            useToastStore.getState().hideToast();
        });

        it('lists a pending bookmark once, with no empty-state message', () => {
            renderComponent();
            expect(screen.queryByTestId('book-notes-block')).toBeNull();
            expect(screen.queryByText('No annotations yet')).toBeNull();
        });

        it('offers undo after Discard', () => {
            renderComponent();
            fireEvent.click(screen.getByText('Discard'));
            const [toast] = useToastStore.getState().toasts;
            toast.action?.onAction();
            expect(mockAdd).toHaveBeenCalledWith(bookmark);
        });

        it('moves focus to the next bookmark after Discard', () => {
            const second = { ...bookmark, id: 'b2', text: 'Second' };
            (useAnnotationStore as unknown as Mock).mockImplementation((selector) => selector({ annotations: { b1: bookmark, b2: second } }));
            renderComponent();
            fireEvent.click(screen.getAllByText('Discard')[0]);
            expect(document.activeElement?.textContent).toContain('Second');
        });

        it('opens the passage from the quote', () => {
            (useLibraryStore.getState as Mock).mockReturnValue({
                staticMetadata: { 'book-1': { title: 'Book One' } },
                offloadedBookIds: new Set()
            });
            renderComponent();
            fireEvent.click(screen.getByText('"Passage"'));
            expect(mockNavigate).toHaveBeenCalledWith('/read/book-1?cfi=epubcfi(%2F1)');
        });
    });

    describe('Navigation', () => {
        beforeEach(() => {
            (useGroupedAnnotations as Mock).mockReturnValue([
                { bookId: 'book-1', annotations: [] }
            ]);
        });

        it('navigates to read view for known books', () => {
            (useLibraryStore.getState as Mock).mockReturnValue({
                staticMetadata: { 'book-1': { title: 'Book One' } },
                offloadedBookIds: new Set()
            });

            renderComponent();

            // Test onNavigate
            act(() => {
                fireEvent.click(screen.getByTestId('nav-book-1'));
            });
            expect(mockNavigate).toHaveBeenCalledWith('/read/book-1?cfi=epubcfi(%2F1)');

            // Test onOpenBook
            act(() => {
                fireEvent.click(screen.getByTestId('open-book-1'));
            });
            expect(mockNavigate).toHaveBeenCalledWith('/read/book-1');
        });

        it('calls onContentMissing for ghost books (no metadata, no file)', () => {
            (useLibraryStore.getState as Mock).mockReturnValue({
                staticMetadata: {}, // No metadata
                offloadedBookIds: new Set() // Not offloaded either = ghost
            });

            renderComponent();

            act(() => {
                fireEvent.click(screen.getByTestId('open-book-1'));
            });

            expect(mockOnContentMissing).toHaveBeenCalledWith('book-1');
            expect(mockNavigate).not.toHaveBeenCalled();
        });

        it('calls onContentMissing for offloaded books', () => {
            (useLibraryStore.getState as Mock).mockReturnValue({
                staticMetadata: { 'book-1': { title: 'Book One' } },
                offloadedBookIds: new Set(['book-1'])
            });

            renderComponent();

            act(() => {
                fireEvent.click(screen.getByTestId('nav-book-1'));
            });

            expect(mockOnContentMissing).toHaveBeenCalledWith('book-1');
            expect(mockNavigate).not.toHaveBeenCalled();
        });
    });

    describe('regression: notes search matches Chinese across script, width and spacing', () => {
        const ann = (id: string, text: string, note?: string) => ({ id, bookId: id, text, note, created: 1 });

        it.each([
            ['Simplified query, Traditional highlight', '红楼梦'],
            ['spaced IME query', '紅樓　夢'],
            ['fullwidth query, halfwidth note', '第１２回'],
        ])('%s', (_label, query) => {
            (useGroupedAnnotations as Mock).mockImplementation((q: string) => [
                { bookId: 'hit', annotations: [ann('hit', '開卷《紅樓夢》', '第12回')], latestActivity: 1 },
                { bookId: 'miss', annotations: [ann('miss', '西遊記')], latestActivity: 1 },
            ].filter(g => g.annotations.some(a => a.text.includes(q) || a.note?.includes(q))));
            renderComponent();

            fireEvent.change(screen.getByTestId('notes-search-bar'), { target: { value: query } });

            const blocks = screen.getAllByTestId('book-notes-block');
            expect(blocks.map(b => b.getAttribute('data-book'))).toEqual(['hit']);
        });

        it('finds the notes of a book by its title in the other script', () => {
            useBookStore.setState({
                books: { hit: { bookId: 'hit', title: '紅樓夢', author: '曹雪芹', language: 'zh' } as UserInventoryItem },
            });
            (useGroupedAnnotations as Mock).mockReturnValue([
                { bookId: 'hit', annotations: [ann('hit', '滿紙荒唐言')], latestActivity: 1 },
                { bookId: 'miss', annotations: [ann('miss', '西遊記')], latestActivity: 1 },
            ]);
            renderComponent();
            fireEvent.change(screen.getByTestId('notes-search-bar'), { target: { value: '红楼梦' } });
            expect(screen.getAllByTestId('book-notes-block').map(b => b.getAttribute('data-book'))).toEqual(['hit']);
            useBookStore.setState({ books: {} });
        });
    });

    describe('regression: a pending audio bookmark does not reorder the books', () => {
        it('sorts by the newest listed note, not by a bookmark shown only in the inbox', () => {
            const note = (id: string, bookId: string, created: number) =>
                ({ id, bookId, type: 'highlight', text: id, cfiRange: 'epubcfi(/1)', color: 'yellow', created });
            const bookmark = { id: 'bm', bookId: 'book-old', type: 'audio-bookmark', text: 'Passage', cfiRange: 'epubcfi(/1)', color: 'yellow', created: 300 };
            (useAnnotationStore as unknown as Mock).mockImplementation((selector) => selector({ annotations: { bm: bookmark } }));
            // As the hook returns them: newest activity first, bookmark included.
            (useGroupedAnnotations as Mock).mockReturnValue([
                { bookId: 'book-old', annotations: [note('n1', 'book-old', 100), bookmark], latestActivity: 300 },
                { bookId: 'book-new', annotations: [note('n2', 'book-new', 200)], latestActivity: 200 },
            ]);

            renderComponent();

            const blocks = screen.getAllByTestId('book-notes-block');
            expect(blocks.map((block) => block.getAttribute('data-book'))).toEqual(['book-new', 'book-old']);
        });
    });

    it('regression: tags inbox bookmarks with the book language so Han glyphs match it', () => {
        (useBook as Mock).mockReturnValue({ title: 'Book One', language: 'zh' });
        useBookStore.setState({
            books: { 'book-1': { bookId: 'book-1', title: '紅樓夢', author: '曹雪芹', language: 'zh' } as UserInventoryItem },
        });
        (useAnnotationStore as unknown as Mock).mockImplementation((selector) => selector({
            annotations: { b: { id: 'b', bookId: 'book-1', type: 'audio-bookmark', text: '滿紙荒唐言', created: 1 } },
        }));
        (useLibraryStore.getState as Mock).mockReturnValue({
            staticMetadata: { 'book-1': { title: '紅樓夢' } },
            offloadedBookIds: new Set(),
        });

        renderComponent();

        expect(screen.getByText(/滿紙荒唐言/)).toHaveAttribute('lang', 'zh');
        expect(screen.getByText('Book One')).toHaveAttribute('lang', 'zh');
        useBookStore.setState({ books: {} });
    });
});
