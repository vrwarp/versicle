import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { SmartLinkDialog } from './SmartLinkDialog';
import { vi, describe, it, expect, beforeEach, type Mock } from 'vitest';
import { useReadingListStore } from '@store/useReadingListStore';
import { useBookStore } from '@store/useBookStore';
import { useGenAIStore } from '@store/useGenAIStore';
import { useToastStore } from '@store/useToastStore';
import { mapReadingListToLibrary } from '@domains/google/genai/features/libraryMapping';

// Mock dependencies (the dialog deep-imports the libraryMapping feature
// module and the domain client).
vi.mock('@store/useReadingListStore');
vi.mock('@store/useBookStore');
vi.mock('@store/useGenAIStore');
vi.mock('@domains/google', () => ({ getGenAIClient: vi.fn(() => ({})) }));
vi.mock('@domains/google/genai/features/libraryMapping', () => ({
    mapReadingListToLibrary: vi.fn(),
}));

describe('SmartLinkDialog', () => {
    let mockAddEntry: Mock;
    let mockRemoveEntry: Mock;

    beforeEach(() => {
        vi.clearAllMocks();

        mockAddEntry = vi.fn();
        mockRemoveEntry = vi.fn();

        (useReadingListStore.getState as Mock).mockReturnValue({
            addEntry: mockAddEntry,
            removeEntry: mockRemoveEntry,
            entries: {
                'unmapped_entry_1': { filename: 'unmapped_entry_1', title: 'Test Book', author: 'Author A', percentage: 0.5 },
                'mapped_entry_2': { filename: 'mapped_entry_2', title: 'Mapped Book', author: 'Author B', percentage: 1 }
            }
        });

        (useReadingListStore as unknown as ReturnType<typeof vi.fn>).mockImplementation((selector) =>
            selector({
                entries: {
                    'unmapped_entry_1': { filename: 'unmapped_entry_1', title: 'Test Book', author: 'Author A', percentage: 0.5 },
                    'mapped_entry_2': { filename: 'mapped_entry_2', title: 'Mapped Book', author: 'Author B', percentage: 1 }
                }
            })
        );

        (useBookStore.getState as Mock).mockReturnValue({
            books: {
                'unmapped_book_1': { bookId: 'unmapped_book_1', title: 'Test Book', author: 'Author A', sourceFilename: 'some_other_filename.epub' },
                'mapped_book_2': { bookId: 'mapped_book_2', title: 'Mapped Book', author: 'Author B', sourceFilename: 'mapped_entry_2' }
            }
        });

        (useBookStore as unknown as ReturnType<typeof vi.fn>).mockImplementation((selector) =>
            selector({
                books: {
                    'unmapped_book_1': { bookId: 'unmapped_book_1', title: 'Test Book', author: 'Author A', sourceFilename: 'some_other_filename.epub' },
                    'mapped_book_2': { bookId: 'mapped_book_2', title: 'Mapped Book', author: 'Author B', sourceFilename: 'mapped_entry_2' }
                }
            })
        );

        (useGenAIStore as unknown as ReturnType<typeof vi.fn>).mockImplementation((selector) =>
            selector({ isEnabled: true })
        );

        (mapReadingListToLibrary as Mock).mockResolvedValue([
            { readingListFilename: 'unmapped_entry_1', libraryBookId: 'unmapped_book_1' }
        ]);
    });

    it('renders correctly when there are unmapped entries and books', async () => {
        render(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);

        expect(screen.getByText('Smart Link Books')).toBeInTheDocument();

        await waitFor(() => {
            expect(mapReadingListToLibrary).toHaveBeenCalledTimes(1);
        });

        // The mapped books should appear in the dialog
        expect(await screen.findAllByText('Test Book')).toHaveLength(2); // One for reading list side, one for library side
        expect(await screen.findAllByText('Author A')).toHaveLength(2);
    });

    it('displays error message if GenAI service fails', async () => {
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        (mapReadingListToLibrary as Mock).mockRejectedValue(new Error('AI Error'));

        render(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);

        expect(await screen.findByText('Something went wrong. Please try again.')).toBeInTheDocument();
        expect(screen.queryByText('AI Error')).not.toBeInTheDocument();

        consoleSpy.mockRestore();
    });

    it('shows no mappings message when no unmapped entries exist', async () => {
        (useReadingListStore as unknown as ReturnType<typeof vi.fn>).mockImplementation((selector) =>
            selector({
                entries: {
                    'mapped_entry_2': { filename: 'mapped_entry_2', title: 'Mapped Book', author: 'Author B', percentage: 1 }
                }
            })
        );

        render(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);

        expect(await screen.findByText('No suggested mappings found.')).toBeInTheDocument();
    });

    it('applies selected mappings and updates stores', async () => {
        // Need to reset the resolved value because it was changed in a previous test
        (mapReadingListToLibrary as Mock).mockResolvedValue([
            { readingListFilename: 'unmapped_entry_1', libraryBookId: 'unmapped_book_1' }
        ]);

        render(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);

        // Wait for mappings to load
        await waitFor(() => {
            expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0);
        });

        // Suggested mappings are selected by default
        const checkbox = screen.getByRole('checkbox');
        expect(checkbox).toBeChecked();

        const applyButton = screen.getByRole('button', { name: /Apply Selected/ });
        expect(applyButton).toBeEnabled();

        fireEvent.click(applyButton);

        expect(mockAddEntry).toHaveBeenCalledWith(expect.objectContaining({
            filename: 'some_other_filename.epub',
            title: 'Test Book',
            author: 'Author A'
        }));
        expect(mockRemoveEntry).toHaveBeenCalledWith('unmapped_entry_1');
    });

    describe('regression: a failed or outdated match request', () => {
        it('offers another try after a failure', async () => {
            const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            (mapReadingListToLibrary as Mock).mockRejectedValueOnce(new Error('AI Error'));
            render(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);

            fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

            expect(await screen.findByRole('checkbox')).toBeChecked();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
            consoleSpy.mockRestore();
        });

        it('ignores an answer that arrives after the dialog was closed', async () => {
            let answer: (value: unknown) => void = () => {};
            (mapReadingListToLibrary as Mock).mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
            const { rerender } = render(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);
            await waitFor(() => expect(mapReadingListToLibrary).toHaveBeenCalledTimes(1));

            rerender(<SmartLinkDialog open={false} onOpenChange={vi.fn()} />);
            answer([{ readingListFilename: 'unmapped_entry_1', libraryBookId: 'unmapped_book_1' }]);
            await new Promise(resolve => setTimeout(resolve, 0));
            rerender(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);

            await waitFor(() => expect(mapReadingListToLibrary).toHaveBeenCalledTimes(2));
        });
    });

    describe('regression: linking gives one result per book and says so', () => {
        it('offers a library book only once, so linking cannot overwrite an entry', async () => {
            (useReadingListStore as unknown as Mock).mockImplementation((selector) =>
                selector({
                    entries: {
                        a: { filename: 'a', title: 'First', author: 'A', percentage: 0 },
                        b: { filename: 'b', title: 'Second', author: 'A', percentage: 0 },
                    }
                })
            );
            (mapReadingListToLibrary as Mock).mockResolvedValue([
                { readingListFilename: 'a', libraryBookId: 'unmapped_book_1' },
                { readingListFilename: 'b', libraryBookId: 'unmapped_book_1' },
            ]);
            render(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);

            expect(await screen.findByText('First')).toBeInTheDocument();
            expect(screen.queryByText('Second')).not.toBeInTheDocument();
        });

        it('confirms how many entries were linked', async () => {
            useToastStore.getState().hideToast();
            render(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);
            await screen.findByRole('checkbox');

            fireEvent.click(screen.getByRole('button', { name: /Apply Selected/ }));

            expect(useToastStore.getState().toasts.map(t => t.message)).toEqual(['Linked 1 reading list entry to your library.']);
        });

        it('toggles a match from anywhere on its card', async () => {
            render(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);
            const checkbox = await screen.findByRole('checkbox');

            fireEvent.click(screen.getAllByText('Test Book')[0]);

            expect(checkbox).not.toBeChecked();
        });
    });

    describe('regression: an empty library is not called "already linked"', () => {
        it('says the library is empty', async () => {
            (useBookStore as unknown as Mock).mockImplementation((selector) => selector({ books: {} }));
            render(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);

            expect(await screen.findByText(/Your library is empty/)).toBeInTheDocument();
            expect(screen.queryByText('All library books are already linked.')).not.toBeInTheDocument();
        });
    });
});

describe('regression: a response that lands after the dialog closed', () => {
    it('does not show its error on the next open', async () => {
        vi.clearAllMocks();
        const state = {
            entries: { a: { filename: 'a', title: 'A', author: 'A', percentage: 0 } },
            books: { b: { bookId: 'b', title: 'B', author: 'B', sourceFilename: 'b.epub' } },
        };
        (useReadingListStore as unknown as Mock).mockImplementation((selector) => selector(state));
        (useBookStore as unknown as Mock).mockImplementation((selector) => selector(state));
        (useGenAIStore as unknown as Mock).mockImplementation((selector) => selector({ isEnabled: true }));
        let fail: (err: Error) => void = () => {};
        (mapReadingListToLibrary as Mock)
            .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }))
            .mockResolvedValue([]);

        const { rerender } = render(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);
        await waitFor(() => expect(mapReadingListToLibrary).toHaveBeenCalledTimes(1));
        rerender(<SmartLinkDialog open={false} onOpenChange={vi.fn()} />);
        await act(async () => fail(new Error('stale failure')));
        rerender(<SmartLinkDialog open={true} onOpenChange={vi.fn()} />);

        await waitFor(() => expect(mapReadingListToLibrary).toHaveBeenCalledTimes(2));
        expect(screen.queryByText('stale failure')).not.toBeInTheDocument();
    });
});

describe('regression: a closed Smart Link dialog ignores the stores', () => {
    it('selects neither the reading list nor the library while closed', () => {
        const picked: unknown[] = [];
        const select = (selector: (state: object) => unknown) => {
            const value = selector({ entries: {}, books: {} });
            picked.push(value);
            return value;
        };
        (useReadingListStore as unknown as Mock).mockImplementation(select);
        (useBookStore as unknown as Mock).mockImplementation(select);
        (useGenAIStore as unknown as Mock).mockImplementation(
            (selector: (state: object) => unknown) => selector({ isEnabled: true })
        );

        render(<SmartLinkDialog open={false} onOpenChange={vi.fn()} />);

        expect(picked.length).toBeGreaterThan(0);
        expect(picked.every((value) => value === null)).toBe(true);
    });
});
