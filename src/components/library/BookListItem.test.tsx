import { render, screen, fireEvent } from '@testing-library/react';
import { BookListItem } from './BookListItem';
import type { BookMetadata } from '~types/book';
import { MemoryRouter } from 'react-router-dom';
import { vi, describe, it, expect, beforeEach } from 'vitest';

// Mock dependencies
vi.mock('@store/useLibraryStore', () => ({
    useLibraryStore: vi.fn(() => ({
        removeBook: vi.fn(),
        offloadBook: vi.fn(),
        restoreBook: vi.fn(),
    })),
}));

vi.mock('@store/useReadingStateStore', () => ({
    useReadingStateStore: vi.fn(() => vi.fn()),
    useBookProgress: vi.fn(() => ({ percentage: 0.5, lastRead: Date.now() })),
}));

describe('BookListItem', () => {
    const mockBook: BookMetadata = {
        id: '1',
        title: 'Test Book',
        author: 'Test Author',
        addedAt: Date.now(),
        progress: 0.5,
        fileSize: 1024 * 1024 * 2.5, // 2.5 MB
        isOffloaded: false,
    };

    const mockOnDelete = vi.fn();
    const mockOnOffload = vi.fn();
    const mockOnRestore = vi.fn();
    const mockOnOpen = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
    });

    const renderItem = (book = mockBook, isGhostBook = false) => {
        return render(
            <MemoryRouter>
                <BookListItem
                    book={book}
                    isGhostBook={isGhostBook}
                    onOpen={mockOnOpen}
                    onDelete={mockOnDelete}
                    onOffload={mockOnOffload}
                    onRestore={mockOnRestore}
                />
            </MemoryRouter>
        );
    };

    it('renders book details correctly', () => {
        renderItem();

        expect(screen.getByText('Test Book')).toBeInTheDocument();
        expect(screen.getByText('Test Author')).toBeInTheDocument();
        expect(screen.getByText(/50%/)).toBeInTheDocument();
        expect(screen.getByText('2.5 MB')).toBeInTheDocument();
    });

    it('handles missing file size gracefully', () => {
        const bookWithoutSize = { ...mockBook, fileSize: undefined };
        renderItem(bookWithoutSize);

        expect(screen.getByText('Test Book')).toBeInTheDocument();
        expect(screen.queryByText(/MB/)).not.toBeInTheDocument();
    });

    it('shows offloaded status', () => {
        const offloadedBook = { ...mockBook, isOffloaded: true };
        renderItem(offloadedBook);

        expect(screen.getByRole('button', { name: 'Test Book' })).toHaveAccessibleDescription('Not on this device');
    });

    it('renders palette background when no cover image is present', () => {
        const paletteBook = {
            ...mockBook,
            coverPalette: [123, 456, 789, 101, 112]
        };
        const { container } = renderItem(paletteBook);

        const thumbnail = container.querySelector('[style*="background-image"]');
        expect(thumbnail).toBeInTheDocument();
        expect(thumbnail?.getAttribute('style')).toContain('radial-gradient');
    });

    describe('regression: clicking an offloaded or ghost BookListItem triggers onRestore', () => {
        it('calls onRestore instead of dead-ending when offloaded', () => {
            const offloadedBook = { ...mockBook, isOffloaded: true };
            renderItem(offloadedBook);

            fireEvent.click(screen.getByText('Test Book'));
            expect(mockOnRestore).toHaveBeenCalledWith(offloadedBook);
            expect(mockOnOpen).not.toHaveBeenCalled();
        });

        it('calls onRestore when ghost book is clicked', () => {
            renderItem(mockBook, true);

            fireEvent.click(screen.getByText('Test Book'));
            expect(mockOnRestore).toHaveBeenCalledWith(mockBook);
            expect(mockOnOpen).not.toHaveBeenCalled();
        });
    });


    describe('regression: a cover that fails to load does not leave a broken image', () => {
        it('falls back to the palette', () => {
            // Cover routes are only used while a service worker controls the page.
            Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
            const { container } = renderItem({
                ...mockBook,
                coverUrl: 'https://example.test/cover.jpg',
                coverPalette: [123, 456, 789, 101, 112],
            });
            const img = container.querySelector('img');
            if (!img) throw new Error('expected a cover image');
            fireEvent.error(img);
            expect(container.querySelector('img')).toBeNull();
            expect(container.querySelector('[style*="background-image"]')).toBeInTheDocument();
            Reflect.deleteProperty(navigator, 'serviceWorker');
        });
    });

    describe('regression: the row menu', () => {
        it('is a single named button outside the one that opens the book', () => {
            renderItem();
            const trigger = screen.getByRole('button', { name: 'Options for Test Book' });
            expect(screen.getAllByRole('button')).toHaveLength(2);
            expect(trigger.parentElement?.closest('button, [role="button"]')).toBeNull();
        });

        it('offers a restore instead of removing a download that is not there', async () => {
            renderItem(mockBook, true);
            fireEvent.keyDown(screen.getByRole('button', { name: 'Options for Test Book' }), { key: 'Enter' });
            expect(await screen.findByTestId('menu-restore')).toBeInTheDocument();
            expect(screen.queryByTestId('menu-offload')).not.toBeInTheDocument();
            expect(mockOnRestore).not.toHaveBeenCalled();
        });
    });

    it('names a missing author instead of starting the line with a separator', () => {
        renderItem({ ...mockBook, author: '' });
        expect(screen.getByText('Unknown Author')).toBeInTheDocument();
    });

    describe('regression: progress is announced once', () => {
        it('hides the printed percentage beside the named progress bar', () => {
            renderItem();
            expect(screen.getByRole('progressbar', { name: 'Reading progress' })).toBeInTheDocument();
            expect(screen.getByText('50%')).toHaveAttribute('aria-hidden', 'true');
        });
    });

    describe('regression: off-screen rows do not load their covers', () => {
        it('defers the cover image to the browser', () => {
            Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
            try {
                const { container } = renderItem({ ...mockBook, coverUrl: '/__versicle__/covers/1' });
                const cover = container.querySelector('img');
                expect(cover).toHaveAttribute('loading', 'lazy');
                expect(cover).toHaveAttribute('decoding', 'async');
            } finally {
                Reflect.deleteProperty(navigator, 'serviceWorker');
            }
        });
    });
});

describe('regression: reading time on a Chinese list row', () => {
    it('counts Chinese characters at a Chinese reading rate', () => {
        const book: BookMetadata = { id: 'zh', title: '活着', author: '余华', addedAt: 0, totalChars: 9000, language: 'zh' };
        render(
            <MemoryRouter>
                <BookListItem book={book} onOpen={vi.fn()} onDelete={vi.fn()} onOffload={vi.fn()} onRestore={vi.fn()} />
            </MemoryRouter>
        );
        expect(screen.getByText(/30m/)).toBeInTheDocument();
    });
});
