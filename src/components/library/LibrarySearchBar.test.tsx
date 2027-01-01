import { describe, it, expect, vi } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { LibrarySearchBar, type LibrarySearchBarRef } from './LibrarySearchBar';
import React from 'react';

describe('LibrarySearchBar', () => {
    it('renders input correctly', () => {
        const onQueryChange = vi.fn();
        render(<LibrarySearchBar onQueryChange={onQueryChange} filteredCount={0} isFilteredEmpty={false} />);

        expect(screen.getByTestId('library-search-input')).toBeInTheDocument();
        expect(screen.getByPlaceholderText('Search library...')).toBeInTheDocument();
    });

    it('debounces input changes', () => {
        vi.useFakeTimers();
        const onQueryChange = vi.fn();

        render(<LibrarySearchBar onQueryChange={onQueryChange} filteredCount={0} isFilteredEmpty={false} />);

        const input = screen.getByTestId('library-search-input');

        act(() => {
            fireEvent.change(input, { target: { value: 'test' } });
        });

        // Initial call with empty string from mount
        expect(onQueryChange).toHaveBeenCalledWith('');

        // Fast forward less than debounce time
        act(() => {
            vi.advanceTimersByTime(150);
        });

        // Should not have been called with new value yet
        expect(onQueryChange).not.toHaveBeenCalledWith('test');

        // Fast forward past debounce time
        act(() => {
            vi.advanceTimersByTime(200);
        });

        expect(onQueryChange).toHaveBeenCalledWith('test');

        vi.useRealTimers();
    });

    it('clears search when clear button is clicked', () => {
        const onQueryChange = vi.fn();

        render(<LibrarySearchBar onQueryChange={onQueryChange} filteredCount={0} isFilteredEmpty={false} />);

        const input = screen.getByTestId('library-search-input');

        act(() => {
            fireEvent.change(input, { target: { value: 'test' } });
        });

        const clearButton = screen.getByRole('button', { name: 'Clear search' });
        expect(clearButton).toBeInTheDocument();

        act(() => {
            fireEvent.click(clearButton);
        });

        expect(input).toHaveValue('');
    });

    it('exposes clearSearch via ref', () => {
        const onQueryChange = vi.fn();
        const ref = React.createRef<LibrarySearchBarRef>();

        render(<LibrarySearchBar ref={ref} onQueryChange={onQueryChange} filteredCount={0} isFilteredEmpty={false} />);

        const input = screen.getByTestId('library-search-input');

        act(() => {
            fireEvent.change(input, { target: { value: 'test' } });
        });

        expect(input).toHaveValue('test');

        act(() => {
            ref.current?.clearSearch();
        });

        expect(input).toHaveValue('');
    });

    it('displays screen reader text correctly when empty', () => {
        vi.useFakeTimers();
        const onQueryChange = vi.fn();

        render(<LibrarySearchBar onQueryChange={onQueryChange} filteredCount={0} isFilteredEmpty={true} />);

        const input = screen.getByTestId('library-search-input');

        act(() => {
            fireEvent.change(input, { target: { value: 'test' } });
        });

        act(() => {
            vi.advanceTimersByTime(350);
        });

        expect(screen.getByText('No books found')).toBeInTheDocument();
        vi.useRealTimers();
    });

    it('displays screen reader text correctly with results', () => {
        vi.useFakeTimers();
        const onQueryChange = vi.fn();

        const { rerender } = render(<LibrarySearchBar onQueryChange={onQueryChange} filteredCount={0} isFilteredEmpty={true} />);

        const input = screen.getByTestId('library-search-input');

        act(() => {
            fireEvent.change(input, { target: { value: 'test' } });
        });

        act(() => {
            vi.advanceTimersByTime(350);
        });

        rerender(<LibrarySearchBar onQueryChange={onQueryChange} filteredCount={5} isFilteredEmpty={false} />);

        expect(screen.getByText('5 books found')).toBeInTheDocument();
        vi.useRealTimers();
    });

    describe('regression: clearing the search', () => {
        const renderWith = (query: string, count = 5) => {
            const onQueryChange = vi.fn();
            render(<LibrarySearchBar onQueryChange={onQueryChange} filteredCount={count} isFilteredEmpty={false} initialQuery={query} />);
            return { onQueryChange, input: screen.getByTestId('library-search-input') };
        };

        it('applies at once and keeps focus in the field', () => {
            const { onQueryChange, input } = renderWith('test');
            fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
            expect(onQueryChange).toHaveBeenLastCalledWith('');
            expect(input).toHaveFocus();
        });

        it('happens on Escape', () => {
            const { input } = renderWith('test');
            fireEvent.keyDown(input, { key: 'Escape' });
            expect(input).toHaveValue('');
        });

        it('announces a single match in the singular', () => {
            renderWith('test', 1);
            expect(screen.getByText('1 book found')).toBeInTheDocument();
        });
    });

    describe('regression: typing right after a clear', () => {
        it('does not report the query from before the clear again', () => {
            vi.useFakeTimers();
            try {
                const onQueryChange = vi.fn();
                render(<LibrarySearchBar onQueryChange={onQueryChange} filteredCount={5} isFilteredEmpty={false} initialQuery="old" />);
                const input = screen.getByTestId('library-search-input');

                fireEvent.keyDown(input, { key: 'Escape' });
                expect(onQueryChange).toHaveBeenLastCalledWith('');
                onQueryChange.mockClear();

                // Inside the debounce window of the clear.
                act(() => {
                    vi.advanceTimersByTime(100);
                });
                fireEvent.change(input, { target: { value: 'n' } });
                act(() => {
                    vi.advanceTimersByTime(250);
                });
                expect(onQueryChange).not.toHaveBeenCalledWith('old');
                expect(screen.queryByText('5 books found')).not.toBeInTheDocument();

                act(() => {
                    vi.advanceTimersByTime(100);
                });
                expect(onQueryChange).toHaveBeenLastCalledWith('n');
            } finally {
                vi.useRealTimers();
            }
        });
    });
});
