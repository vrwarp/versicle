import { Profiler } from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import DataPanel from './DataPanel';
import { exportReadingListToCSV } from '@lib/csv';
import { useBookStore } from '@store/useBookStore';
import { useReadingListStore } from '@store/useReadingListStore';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { useToastStore } from '@store/useToastStore';
import { backupService } from '@lib/BackupService';
import { maintenanceService } from '@lib/MaintenanceService';
import type { DataManagementTabProps } from '@components/settings/DataManagementTab';
import type { ReadingListEntry } from '~types/user-data';

const csvFixture = vi.hoisted(() => ({ text: '' as BlobPart }));

vi.mock('@components/ui/ConfirmDialog', () => ({
  useConfirm: () => vi.fn().mockResolvedValue(true),
}));

// The presentational tab is exercised in its own suite; here it only exposes
// the import handler.
vi.mock('@components/settings', () => ({
  DataManagementTab: ({ onExportLight, onImportReadingList, onRestoreBackup, onRegenerateMetadata, backupStatus, isBackupBusy, regenerationProgress }: DataManagementTabProps) => (
    <>
      <button onClick={() => onImportReadingList(new File([''], 'reading-list.csv', { type: 'text/csv' }))}>
        import-empty-csv
      </button>
      <button onClick={() => onImportReadingList(new File([csvFixture.text], 'reading-list.csv', { type: 'text/csv' }))}>
        import-fixture-csv
      </button>
      <button onClick={() => onRestoreBackup(new File(['x'], 'notes.zip'))}>restore</button>
      <button onClick={onRegenerateMetadata}>regenerate</button>
      <button onClick={onExportLight}>export light</button>
      <p data-testid="backup-status">{backupStatus}</p>
      <p data-testid="backup-busy">{String(isBackupBusy)}</p>
      <p data-testid="regeneration">{regenerationProgress}</p>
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
  it('regression: imports a CSV that Chinese Excel saved as GBK', async () => {
    useBookStore.setState({ books: {} });
    useReadingListStore.setState({ entries: {} });
    const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
    // "活着" and "余华" in GBK.
    csvFixture.text = new Uint8Array([
      ...ascii('Title,Author\n'), 0xbb, 0xee, 0xd7, 0xc5, ...ascii(','), 0xd3, 0xe0, 0xbb, 0xaa, ...ascii('\n'),
    ]);

    render(
      <MemoryRouter>
        <DataPanel />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText('import-fixture-csv'));
    await waitFor(() => expect(screen.getByText('Successfully imported 1 entry.')).toBeTruthy(), {
      timeout: 4000,
    });
    expect(Object.values(useReadingListStore.getState().entries)).toMatchObject([{ title: '活着', author: '余华' }]);
  });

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

  describe('regression: an older CSV does not undo a finish made since', () => {
    it('keeps the Read mark, the finish date and the rating the row does not have', async () => {
      const finishedAt = new Date(2025, 2, 3).getTime();
      useBookStore.setState({ books: {} });
      useReadingStateStore.getState().reset();
      useReadingListStore.setState({
        entries: {
          'old.epub': {
            filename: 'old.epub', title: 'Old', author: 'A', percentage: 1,
            lastUpdated: finishedAt, status: 'read', finishedAt, rating: 5,
          },
        },
      });
      // The export predates the finish: still "currently reading", no rating.
      csvFixture.text = exportReadingListToCSV([
        { filename: 'old.epub', title: 'Old', author: 'A', percentage: 0.4, lastUpdated: 1, status: 'currently-reading' },
      ]);

      render(
        <MemoryRouter>
          <DataPanel />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByText('import-fixture-csv'));
      await waitFor(() => expect(screen.getByText('Successfully imported 1 entry.')).toBeTruthy(), {
        timeout: 4000,
      });

      expect(useReadingListStore.getState().entries['old.epub']).toMatchObject({
        status: 'read', finishedAt, rating: 5,
      });
    });
  });

  describe('regression: an older CSV never moves a book this device is reading', () => {
    it('keeps the local position and percentage when the file says 30% and the reader is at 80%', async () => {
      const entry: ReadingListEntry = {
        filename: 'mid.epub', bookId: 'mid', title: 'Mid', author: 'A',
        percentage: 0.3, lastUpdated: 1, status: 'currently-reading', rating: 4,
      };
      useBookStore.setState({
        books: {
          mid: {
            bookId: 'mid', title: 'Mid', author: 'A', addedAt: 0, lastInteraction: 0,
            sourceFilename: 'mid.epub', tags: [], status: 'reading' as const,
          },
        },
      });
      csvFixture.text = exportReadingListToCSV([entry]);
      useReadingStateStore.getState().reset();
      useReadingStateStore.getState().updateLocation('mid', 'epubcfi(/6/40!/4/2/1:0)', 0.8);

      render(
        <MemoryRouter>
          <DataPanel />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByText('import-fixture-csv'));
      await waitFor(() => expect(screen.getByText('Successfully imported 1 entry.')).toBeTruthy(), {
        timeout: 4000,
      });

      const progress = useReadingStateStore.getState().getProgress('mid');
      expect(progress?.currentCfi).toBe('epubcfi(/6/40!/4/2/1:0)');
      expect(progress?.percentage).toBe(0.8);
      expect(useReadingListStore.getState().entries['mid.epub']).toMatchObject({ percentage: 0.8, rating: 4 });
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

  const renderPanel = () =>
    render(
      <MemoryRouter>
        <DataPanel />
      </MemoryRouter>,
    );

  describe('regression: a CSV that is not a reading list is refused', () => {
    it('adds nothing and says which file to choose', async () => {
      useReadingListStore.setState({ entries: {} });
      useToastStore.setState({ toasts: [] });
      csvFixture.text = 'Date,Amount\n2024-01-01,12.50\n2024-01-02,3.10\n';
      renderPanel();
      fireEvent.click(screen.getByText('import-fixture-csv'));
      await waitFor(() => expect(screen.getByText('Failed to import CSV.')).toBeTruthy(), { timeout: 4000 });

      expect(useReadingListStore.getState().entries).toEqual({});
      expect(useToastStore.getState().toasts.map((t) => t.key)).toContain('data.importReadingList.failed');
    });
  });

  describe('regression: a failed restore is explained without file internals', () => {
    it('says the file is not usable and frees the buttons again', async () => {
      const restore = vi
        .spyOn(backupService, 'restoreBackup')
        .mockRejectedValue(new Error('Fatal: yjsSnapshot is missing. Legacy V1 restoration is not supported.'));
      renderPanel();
      fireEvent.click(screen.getByText('restore'));
      await waitFor(() =>
        expect(screen.getByTestId('backup-status').textContent).toMatch(/not a Versicle backup.*was not changed/),
      );
      expect(screen.getByTestId('backup-status').textContent).not.toContain('yjsSnapshot');
      expect(screen.getByTestId('backup-busy').textContent).toBe('false');
      restore.mockRestore();
    });

    it.each([
      [
        'This backup file is damaged or incomplete. Your library was left as it was.',
        'Restore failed. This backup file is damaged or incomplete. Your library was left as it was.',
      ],
      [
        'Invalid backup manifest: it was made by a newer version of Versicle (backup format 4). Your library was left as it was.',
        'Restore failed. It was made by a newer version of Versicle (backup format 4). Your library was left as it was.',
      ],
      [
        'Unsupported file format. Please use .json, .json.gz or .zip files.',
        'Restore failed. Unsupported file format. Please use .json, .json.gz or .zip files.',
      ],
    ])('keeps a reason that was written for the reader: %s', async (thrown, shown) => {
      const restore = vi.spyOn(backupService, 'restoreBackup').mockRejectedValue(new Error(thrown));
      renderPanel();
      fireEvent.click(screen.getByText('restore'));
      await waitFor(() => expect(screen.getByTestId('backup-status').textContent).toBe(shown));
      restore.mockRestore();
    });
  });

  describe('regression: regenerating an empty library', () => {
    it('says there is nothing to do instead of reporting success', () => {
      useBookStore.setState({ books: {} });
      renderPanel();
      fireEvent.click(screen.getByText('regenerate'));
      expect(screen.getByTestId('regeneration').textContent).toBe('There are no books to regenerate yet.');
    });
  });

  describe('regression: a regeneration that skipped books says so', () => {
    it('counts the failed books and the ones with no file', async () => {
      useBookStore.setState({ books: { a: {} } } as never);
      const regenerate = vi
        .spyOn(maintenanceService, 'regenerateAllMetadata')
        .mockResolvedValue({ failed: 1, missing: 2 });
      renderPanel();
      fireEvent.click(screen.getByText('regenerate'));
      await waitFor(() =>
        expect(screen.getByTestId('regeneration').textContent).toBe(
          'Regeneration complete. 1 book could not be regenerated. 2 books have no file on this device.',
        ),
      );
      regenerate.mockRestore();
      useBookStore.setState({ books: {} });
    });
  });

  describe('regression: a cancelled export is not a failure', () => {
    it('says nothing was saved', async () => {
      const backup = vi
        .spyOn(backupService, 'createLightBackup')
        .mockRejectedValue(Object.assign(new Error('Share canceled'), { name: 'AbortError' }));
      renderPanel();
      fireEvent.click(screen.getByText('export light'));
      await waitFor(() =>
        expect(screen.getByTestId('backup-status').textContent).toBe('Export cancelled. Nothing was saved.'),
      );
      backup.mockRestore();
    });
  });

  describe('regression: a progress write does not re-render the panel', () => {
    it('ignores entry updates that keep the reading-list size', () => {
      const entry: ReadingListEntry = {
        filename: 'a.epub', title: 'A', author: 'x', percentage: 0.1, lastUpdated: 1, status: 'to-read',
      };
      useReadingListStore.setState({ entries: { 'a.epub': entry } });
      let commits = 0;
      render(
        <MemoryRouter>
          <Profiler id="data-panel" onRender={() => { commits++; }}>
            <DataPanel />
          </Profiler>
        </MemoryRouter>,
      );
      commits = 0;
      act(() => {
        useReadingListStore.setState({ entries: { 'a.epub': { ...entry, percentage: 0.2 } } });
      });
      expect(commits).toBe(0);
    });
  });
});
