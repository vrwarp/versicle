import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { BookIndexingStatus, useGlobalSearch } from '@app/search/useGlobalSearch';
import { useSearchHistoryStore } from '@store/useSearchHistoryStore';
import { ConfirmHost } from '../ui/ConfirmDialog';
import { GlobalSemanticSearchView } from './GlobalSemanticSearchView';

type SearchState = ReturnType<typeof useGlobalSearch>;

let state: SearchState;
vi.mock('@app/search/useGlobalSearch', () => ({ useGlobalSearch: () => state }));

/** The books whose cover rendered, in order. */
const { coverRenders } = vi.hoisted(() => ({ coverRenders: [] as string[] }));
vi.mock('../library/BookCover', async () => {
  const { memo } = await import('react');
  return {
    BookCover: memo(({ book }: { book: { id: string } }) => {
      coverRenders.push(book.id);
      return null;
    }),
  };
});

const executeSearch = vi.fn(async () => {});

const match = (charOffset: number) => ({
  href: 's.xhtml',
  sectionTitle: 'Loomings',
  excerpt: 'Call me Ishmael.',
  charOffset,
  matchLength: 4,
  occurrence: 1,
  similarity: 0.6,
});
const group = (bookId: string, charOffset: number) => ({
  bookId,
  bookTitle: `Title ${bookId}`,
  author: 'A',
  matches: [match(charOffset)],
});

const LocationProbe = () => {
  const { pathname, search } = useLocation();
  return <div data-testid="location">{pathname + search}</div>;
};

const view = (url: string) => (
  <MemoryRouter initialEntries={[url]}>
    <GlobalSemanticSearchView />
    <LocationProbe />
    <ConfirmHost />
  </MemoryRouter>
);

const renderView = (overrides: Partial<SearchState> = {}, url = '/search?q=whale') => {
  state = { ...state, ...overrides };
  return render(view(url));
};

describe('GlobalSemanticSearchView', () => {
  beforeEach(() => {
    executeSearch.mockClear();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    useSearchHistoryStore.setState({ recentQueries: [], savedQueries: [] });
    state = {
      query: 'whale',
      setQuery: vi.fn(),
      results: [],
      status: 'success',
      setStatus: vi.fn(),
      errorType: undefined,
      truncated: false,
      searchedBookCount: 2,
      libraryBookCount: 2,
      indexingStatuses: [],
      indexingLoad: 'ready',
      recentQueries: [],
      savedQueries: [],
      toggleSaved: vi.fn(),
      deleteQuery: vi.fn(),
      clearHistory: vi.fn(),
      executeSearch,
      triggerHighlightFor: vi.fn(async () => {}),
    };
  });

  describe('regression: a failed search can be repeated', () => {
    it('runs again from the Search button and from Try again, with the query unchanged', () => {
      renderView({ status: 'error', errorType: 'offline' });
      executeSearch.mockClear();

      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

      expect(executeSearch.mock.calls).toEqual([['whale'], ['whale']]);
    });

    it('offers the settings page when the key is missing', () => {
      renderView({ status: 'error', errorType: 'unconfigured' });
      fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
      expect(screen.getByTestId('location')).toHaveTextContent('/settings/genai');
    });
  });

  describe('regression: the result summary counts what is there', () => {
    it('counts a book once however many groups it has', () => {
      renderView({ results: [group('a', 0), group('b', 1), group('a', 2)] });
      expect(screen.getByText('Found 3 matches in 2 books')).toBeInTheDocument();
    });

    it('uses the singular and says when part of the library was left out', () => {
      renderView({ results: [group('a', 0)], searchedBookCount: 1, libraryBookCount: 4 });
      expect(screen.getByText('Found 1 match in 1 book')).toBeInTheDocument();
      expect(screen.getByText(/Searched 1 of 4 books/)).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Found 1 match');
    });

    it('does not blame the query when no book is ready to search', () => {
      renderView({ searchedBookCount: 0 });
      expect(screen.getByText(/ready to search yet\. Turn on Semantic Search/)).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('None of your books are ready to search yet');
    });
  });

  describe('regression: the start page does not claim an empty library while loading', () => {
    it('shows a checking line until the books have been read', () => {
      renderView({ status: 'idle', indexingLoad: 'loading' }, '/search');
      expect(screen.getByText('Checking your books...')).toBeInTheDocument();
      expect(screen.queryByText(/library is empty/)).not.toBeInTheDocument();
    });
  });

  describe('regression: clearing and saving', () => {
    it('clears typed text that was never searched and keeps focus in the field', () => {
      renderView({ status: 'idle' }, '/search');
      const input = screen.getByTestId('semantic-search-input');
      fireEvent.change(input, { target: { value: 'draft' } });
      fireEvent.click(screen.getByRole('button', { name: 'Clear search input' }));
      expect(input).toHaveValue('');
      expect(input).toHaveFocus();
    });

    it('unsaves the stored spelling when the capitals differ', () => {
      renderView({ savedQueries: [{ query: 'Whale', lastUsedAt: 0, isSaved: true }] });
      fireEvent.click(screen.getByRole('button', { name: 'Remove from saved searches' }));
      expect(state.toggleSaved).toHaveBeenCalledWith('Whale');
    });

    it('asks before clearing the recent searches', async () => {
      useSearchHistoryStore.setState({
        recentQueries: [{ query: 'ships', lastUsedAt: 0, isSaved: false }],
      });
      renderView({ status: 'idle' }, '/search');
      fireEvent.click(screen.getByRole('button', { name: 'Clear recent' }));
      expect(await screen.findByText(/This removes 1 recent search /)).toBeInTheDocument();
      expect(useSearchHistoryStore.getState().recentQueries).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
      await waitFor(() => expect(useSearchHistoryStore.getState().recentQueries).toHaveLength(0));
    });
  });

  describe('regression: covers do not re-render with the list around them', () => {
    const url = '/search?q=whale';

    it('keeps every cover when one card receives its highlights', () => {
      const highlighted = (bookId: string, end: number) => ({
        ...group(bookId, 0),
        matches: [{ ...match(0), sentenceHighlights: [{ start: 0, end, score: 1 }] }],
      });
      const second = highlighted('bk-2', 7);
      coverRenders.length = 0;
      const { rerender } = renderView({ results: [highlighted('bk-1', 7), second] }, url);
      expect(coverRenders).toEqual(['bk-1', 'bk-2']);

      state = { ...state, results: [highlighted('bk-1', 12), second] };
      rerender(view(url));

      expect(screen.getByText('Title bk-1')).toBeInTheDocument();
      expect(coverRenders).toEqual(['bk-1', 'bk-2']);
    });

    it('keeps every cover when the indexing badges reload with equal books', () => {
      const indexed = (bookId: string): BookIndexingStatus => ({
        bookId,
        title: bookId,
        author: 'Author',
        status: 'indexed',
      });
      coverRenders.length = 0;
      const { rerender } = renderView({ status: 'idle', indexingStatuses: [indexed('bk-1'), indexed('bk-2')] }, '/search');
      state = { ...state, indexingStatuses: [indexed('bk-1'), indexed('bk-2')] };
      rerender(view('/search'));
      expect(coverRenders).toEqual(['bk-1', 'bk-2']);
    });
  });

  describe('regression: Chinese excerpts are not slanted', () => {
    it('keeps italics for Latin-script excerpts only, Han fonts having no italic face', () => {
      const excerptOf = (bookId: string, language: string, excerpt: string) => ({
        ...group(bookId, 0),
        language,
        matches: [{ ...match(0), excerpt }],
      });
      renderView({ results: [excerptOf('zh', 'zh-TW', '戰爭結束後。'), excerptOf('en', 'en', 'After the war.')] });
      expect(screen.getByText('戰爭結束後。')).not.toHaveClass('italic');
      expect(screen.getByText('After the war.')).toHaveClass('italic');
    });
  });
});
