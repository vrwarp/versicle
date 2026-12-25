import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GlobalSemanticSearchView } from './GlobalSemanticSearchView';

const match = (excerpt: string) => ({ href: 'c.xhtml', charOffset: 0, matchLength: 1, excerpt, similarity: 0.6 });

vi.mock('@app/search/useGlobalSearch', () => ({
  useGlobalSearch: () => ({
    query: 'war',
    status: 'success',
    results: [
      { bookId: 'zh', bookTitle: '活着', author: '余华', language: 'zh-TW', matches: [match('戰爭結束後。')] },
      { bookId: 'en', bookTitle: 'War', author: 'A', language: 'en', matches: [match('After the war.')] },
    ],
    indexingStatuses: [],
    savedQueries: [],
    toggleSaved: () => {},
    executeSearch: () => {},
    triggerHighlightFor: () => {},
  }),
}));
vi.mock('../library/BookCover', () => ({ BookCover: () => null }));

describe('regression: Chinese excerpts are not slanted', () => {
  it('keeps italics for Latin-script excerpts only, Han fonts having no italic face', () => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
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
