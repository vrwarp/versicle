import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { LibraryView } from './LibraryView';
import { useLibraryStore } from '@store/useLibraryStore';
import { MemoryRouter } from 'react-router-dom';

// Mock everything needed to render LibraryView
vi.mock('zustand/middleware', () => ({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    persist: (config: any) => (set: any, get: any, api: any) => config(set, get, api),
    createJSONStorage: () => ({
        getItem: vi.fn(),
        setItem: vi.fn(),
        removeItem: vi.fn(),
    }),
}));

vi.mock('@store/useToastStore', () => ({
    useToastStore: () => ({ showToast: vi.fn() }),
}));

// Mock BookCard to avoid complex rendering
vi.mock('./BookCard', () => ({
    BookCard: () => <div>BookCard</div>
}));

// Mock EmptyLibrary
vi.mock('./EmptyLibrary', () => ({
    EmptyLibrary: () => <div>EmptyLibrary</div>
}));

// Mock ReprocessingInterstitial
vi.mock('./ReprocessingInterstitial', () => ({
    ReprocessingInterstitial: () => null
}));

describe('LibraryView Accessibility', () => {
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
