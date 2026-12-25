/**
 * GlobalSemanticSearchView suite — the whole-library search page rendered over
 * a stubbed `useGlobalSearch`, so each test drives the exact hook state.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { BookIndexingStatus, GroupedBookMatches } from '@app/search/useGlobalSearch';
import { GlobalSemanticSearchView } from './GlobalSemanticSearchView';

const { hookState, coverRenders } = vi.hoisted(() => ({
  hookState: { current: {} as Record<string, unknown> },
  coverRenders: [] as string[],
}));

vi.mock('@app/search/useGlobalSearch', () => ({ useGlobalSearch: () => hookState.current }));
vi.mock('../library/BookCover', async () => {
  const { memo } = await import('react');
  return {
    BookCover: memo(({ book }: { book: { id: string } }) => {
      coverRenders.push(book.id);
      return null;
    }),
  };
});

const group = (bookId: string): GroupedBookMatches => ({
  bookId,
  bookTitle: `Title ${bookId}`,
  author: 'Author',
  matches: [
    {
      href: 's0.xhtml',
      excerpt: `Excerpt ${bookId}`,
      charOffset: 0,
      matchLength: 7,
      matchStartInExcerpt: 0,
      matchLengthInExcerpt: 7,
      occurrence: 1,
      sentenceHighlights: [{ start: 0, end: 7, score: 1 }],
    },
  ],
});

const baseState = {
  query: 'whale',
  results: [] as GroupedBookMatches[],
  status: 'success',
  errorType: undefined,
  truncated: false,
  indexingStatuses: [] as BookIndexingStatus[],
  savedQueries: [],
  toggleSaved: vi.fn(),
  executeSearch: vi.fn(),
  triggerHighlightFor: vi.fn(),
};

const view = () => (
  <MemoryRouter>
    <GlobalSemanticSearchView />
  </MemoryRouter>
);

describe('GlobalSemanticSearchView', () => {
  describe('regression: covers do not re-render with the list around them', () => {
    it('keeps every cover when one card receives its highlights', () => {
      const first = group('bk-1');
      const second = group('bk-2');
      hookState.current = { ...baseState, results: [first, second] };
      coverRenders.length = 0;
      const { rerender } = render(view());
      expect(coverRenders).toEqual(['bk-1', 'bk-2']);

      const highlighted = {
        ...first,
        matches: [{ ...first.matches[0], sentenceHighlights: [{ start: 0, end: 12, score: 0.5 }] }],
      };
      hookState.current = { ...baseState, results: [highlighted, second] };
      rerender(view());

      expect(screen.getByText('Excerpt bk-1')).toBeTruthy();
      expect(coverRenders).toEqual(['bk-1', 'bk-2']);
    });

    it('keeps every cover when the indexing badges reload with equal books', () => {
      const status = (bookId: string): BookIndexingStatus => ({
        bookId,
        title: bookId,
        author: 'Author',
        status: 'indexed',
      });
      hookState.current = { ...baseState, status: 'idle', indexingStatuses: [status('bk-1'), status('bk-2')] };
      coverRenders.length = 0;
      const { rerender } = render(view());
      hookState.current = { ...baseState, status: 'idle', indexingStatuses: [status('bk-1'), status('bk-2')] };
      rerender(view());
      expect(coverRenders).toEqual(['bk-1', 'bk-2']);
    });
  });
});

describe('regression: Chinese excerpts are not slanted', () => {
  it('keeps italics for Latin-script excerpts only, Han fonts having no italic face', () => {
    const excerptOf = (bookId: string, language: string, excerpt: string): GroupedBookMatches => ({
      ...group(bookId),
      language,
      matches: [{ href: 'c.xhtml', charOffset: 0, matchLength: 1, excerpt, similarity: 0.6 } as GroupedBookMatches['matches'][number]],
    });
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    hookState.current = {
      ...baseState,
      results: [excerptOf('zh', 'zh-TW', '戰爭結束後。'), excerptOf('en', 'en', 'After the war.')],
    };
    render(
      <MemoryRouter>
        <GlobalSemanticSearchView />
      </MemoryRouter>,
    );
    expect(screen.getByText('戰爭結束後。')).not.toHaveClass('italic');
    expect(screen.getByText('After the war.')).toHaveClass('italic');
    vi.unstubAllGlobals();
  });
});
