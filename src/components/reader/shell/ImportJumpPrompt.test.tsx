import React, { useEffect } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { useImportJumpPrompt, type ImportJumpApi } from './ImportJumpPrompt';
import type { BookMetadata } from '~types/book';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { FakeReaderEngine } from '@domains/reader/engine/FakeReaderEngine';
import { useToastStore } from '@store/useToastStore';
import { useBackNavigationStore } from '@store/useBackNavigationStore';

const Harness: React.FC<{
  areLocationsReady: boolean;
  engine?: ReaderEngine | null;
  progress?: number;
}> = ({ areLocationsReady, engine = null, progress = 0.42 }) => {
  const bookMetadata: BookMetadata = {
    id: 'book-1',
    title: 'War and Peace',
    author: 'Leo Tolstoy',
    addedAt: 1,
    progress,
  };
  const api = useImportJumpPrompt({
    bookId: 'book-1',
    engine,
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
      // The engine arrives after the first render, as it does in the reader.
      const { rerender } = render(<Harness areLocationsReady={false} />);
      rerender(<Harness areLocationsReady engine={engine} />);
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

  describe('regression: a saved place that cannot be found is reported', () => {
    beforeEach(() => useToastStore.setState({ toasts: [] }));

    const expectReported = () =>
      vi.waitFor(() => {
        expect(useToastStore.getState().toasts.at(-1)?.message).toContain('42%');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

    it('when the locations are ready but have no match', async () => {
      const engine = new FakeReaderEngine();
      vi.spyOn(engine.locations, 'cfiFromPercentage').mockReturnValue('');
      render(<Harness areLocationsReady engine={engine} />);
      fireEvent.click(screen.getByRole('button', { name: 'Yes, jump to location' }));
      await expectReported();
    });

    it('when the locations arrive while waiting but have no match', async () => {
      const engine = new FakeReaderEngine();
      vi.spyOn(engine.locations, 'cfiFromPercentage').mockReturnValue('');
      const view = render(<Harness areLocationsReady={false} engine={engine} />);
      fireEvent.click(screen.getByRole('button', { name: 'Yes, jump to location' }));
      view.rerender(<Harness areLocationsReady engine={engine} />);
      await expectReported();
    });
  });

  describe('regression: Back answers the open prompt', () => {
    it('closes the dialog and hands Back over again', () => {
      render(<Harness areLocationsReady />);
      const { handlers } = useBackNavigationStore.getState();
      expect(handlers).toHaveLength(1);
      act(() => void handlers[0].handler());
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(useBackNavigationStore.getState().handlers).toHaveLength(0);
    });
  });

  // `/read/A` -> `/read/B` keeps the reader mounted. The "already asked" flag
  // of book A then answered for book B: no prompt, and the relocation at the
  // start was saved over B's imported progress.
  describe('regression: each book opened in the same reader is asked about', () => {
    const TwoBooks: React.FC<{ bookId: string; currentCfi?: string; onApi: (api: ImportJumpApi) => void }> = ({
      bookId,
      currentCfi,
      onApi,
    }) => {
      const bookMetadata = { id: bookId, title: bookId, author: '', addedAt: 1, progress: 0.42, currentCfi } as BookMetadata;
      const api = useImportJumpPrompt({ bookId, engine: null, areLocationsReady: false, bookMetadata });
      useEffect(() => onApi(api));
      return <>{api.dialog}</>;
    };

    it('prompts for a second, imported book after one that was already started', () => {
      let api!: ImportJumpApi;
      const onApi = (next: ImportJumpApi) => { api = next; };
      const { rerender } = render(<TwoBooks bookId="book-a" currentCfi="epubcfi(/6/4!/4/2/1:0)" onApi={onApi} />);
      expect(api.checkImportJump(0.3)).toBe(false);

      rerender(<TwoBooks bookId="book-b" onApi={onApi} />);
      let withheld = false;
      act(() => { withheld = api.checkImportJump(0); });
      expect(withheld).toBe(true);
      expect(screen.getByText('Resume from Reading List?')).toBeInTheDocument();
    });
  });

  describe('regression: a barely started book is not offered a jump to 0%', () => {
    it('rounds up to 1%', () => {
      render(<Harness areLocationsReady progress={0.003} />);
      expect(screen.getByText(/\(1%\)/)).toBeInTheDocument();
    });
  });
});
