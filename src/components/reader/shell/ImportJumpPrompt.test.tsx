import React, { useEffect } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { useImportJumpPrompt } from './ImportJumpPrompt';
import type { BookMetadata } from '~types/book';

const Harness: React.FC<{ areLocationsReady: boolean; engine?: ReaderEngine }> = ({ areLocationsReady, engine }) => {
  const bookMetadata: BookMetadata = {
    id: 'book-1',
    title: 'War and Peace',
    author: 'Leo Tolstoy',
    addedAt: 1,
    progress: 0.42,
  };
  const api = useImportJumpPrompt({
    bookId: 'book-1',
    engine: engine ?? null,
    areLocationsReady,
    bookMetadata,
  });

  useEffect(() => {
    api.checkImportJump(0);
  }, [api]);

  return <>{api.dialog}</>;
};

describe('ImportJumpPrompt', () => {
  describe('regression: Cancel stays enabled while waiting for location generation', () => {
    it('allows aborting Locating... via Start from Beginning without waiting for the 2-minute timeout', () => {
      render(<Harness areLocationsReady={false} />);

      expect(screen.getByText('Resume from Reading List?')).toBeInTheDocument();
      const jumpBtn = screen.getByRole('button', { name: 'Yes, jump to location' });
      act(() => {
        fireEvent.click(jumpBtn);
      });

      expect(screen.getByText('Locating...')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Calculating...' })).toBeDisabled();
      const cancelBtn = screen.getByRole('button', { name: 'Cancel' });
      expect(cancelBtn).not.toBeDisabled();

      act(() => {
        fireEvent.click(cancelBtn);
      });
      expect(screen.queryByText('Locating...')).not.toBeInTheDocument();
    });
  });

  // The prompt withholds the save of the relocation it opened on, so a "No"
  // that looked for a SAVED place found none, saved nothing, and the same
  // question came back every time the book was opened.
  describe('regression: "No, start from beginning" is remembered', () => {
    beforeEach(() => useReadingStateStore.getState().reset());

    it('saves the page on screen as the place in the book', () => {
      const engine = {
        currentLocation: () => ({ startCfi: 'epubcfi(/6/2!/4/2/1:0)', percentage: 0 }),
      } as unknown as ReaderEngine;
      render(<Harness areLocationsReady engine={engine} />);
      expect(useReadingStateStore.getState().getProgress('book-1')).toBeNull();

      act(() => {
        fireEvent.click(screen.getByRole('button', { name: 'No, start from beginning' }));
      });

      expect(useReadingStateStore.getState().getProgress('book-1')).toMatchObject({
        currentCfi: 'epubcfi(/6/2!/4/2/1:0)',
        percentage: 0,
      });
    });
  });
});
