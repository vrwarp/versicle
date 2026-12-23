import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import DataPanel from './DataPanel';
import { exportReadingListToCSV } from '@lib/csv';
import { useBookStore } from '@store/useBookStore';
import { useReadingListStore } from '@store/useReadingListStore';
import { useReadingStateStore } from '@store/useReadingStateStore';
import type { ReadingListEntry } from '~types/user-data';

const csvFixture = vi.hoisted(() => ({ text: '' }));

vi.mock('@components/ui/ConfirmDialog', () => ({
  useConfirm: () => vi.fn().mockResolvedValue(true),
}));

// The presentational tab is exercised in its own suite; here it only exposes
// the import handler.
vi.mock('@components/settings', () => ({
  DataManagementTab: ({ onImportReadingList }: { onImportReadingList: (file: File) => void }) => (
    <>
      <button onClick={() => onImportReadingList(new File([''], 'reading-list.csv', { type: 'text/csv' }))}>
        import-empty-csv
      </button>
      <button onClick={() => onImportReadingList(new File([csvFixture.text], 'reading-list.csv', { type: 'text/csv' }))}>
        import-fixture-csv
      </button>
    </>
  ),
}));

vi.mock('@components/ReadingListDialog', () => ({
  ReadingListDialog: () => null,
}));

afterEach(() => {
  vi.useRealTimers();
});

describe('DataPanel', () => {
  describe('regression: re-importing an exported reading list is lossless', () => {
    it('keeps rating, status, finish date and the exact position of an owned book', async () => {
      const finished = new Date(2024, 0, 15).getTime();
      const entries: Record<string, ReadingListEntry> = {
        'done.epub': {
          filename: 'done.epub', bookId: 'done', title: 'Done', author: 'A',
          percentage: 0.4321, lastUpdated: finished, status: 'read', rating: 5,
        },
        'unopened.epub': {
          filename: 'unopened.epub', bookId: 'unopened', title: 'Unopened', author: 'B',
          percentage: 0, lastUpdated: finished, status: 'to-read',
        },
      };
      const book = (bookId: string) => ({
        bookId, title: bookId, author: 'x', addedAt: 0, lastInteraction: 0,
        sourceFilename: `${bookId}.epub`, tags: [], status: 'reading' as const,
      });
      useBookStore.setState({ books: { done: book('done'), unopened: book('unopened') } });
      useReadingStateStore.getState().reset();
      useReadingStateStore.getState().updateLocation('done', 'epubcfi(/6/14!/4/2/1:0)', 0.4321);
      useReadingListStore.setState({ entries });
      csvFixture.text = exportReadingListToCSV(Object.values(entries));

      render(
        <MemoryRouter>
          <DataPanel />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByText('import-fixture-csv'));
      await waitFor(() => expect(screen.getByText('Successfully imported 2 entries.')).toBeTruthy(), {
        timeout: 4000,
      });

      const after = useReadingListStore.getState().entries;
      expect(after['done.epub']).toMatchObject({ rating: 5, status: 'read', bookId: 'done', lastUpdated: finished });
      expect(after['unopened.epub']).toMatchObject({ status: 'to-read', percentage: 0 });
      expect(useReadingStateStore.getState().getProgress('done')?.currentCfi).toBe('epubcfi(/6/14!/4/2/1:0)');
    });
  });

  describe('regression: reading-list CSV import overlay', () => {
    it('dismisses itself when the picked file is empty instead of hanging forever', async () => {
      render(
        <MemoryRouter>
          <DataPanel />
        </MemoryRouter>,
      );

      fireEvent.click(screen.getByText('import-empty-csv'));

      // Failure message is shown first...
      await waitFor(() => expect(screen.getByText('Failed to import CSV.')).toBeTruthy());
      expect(screen.getByText('Importing Reading List')).toBeTruthy();

      // ...then the overlay closes on its own.
      await act(async () => {
        await new Promise((r) => setTimeout(r, 2100));
      });
      expect(screen.queryByText('Importing Reading List')).toBeNull();
    });
  });
});
