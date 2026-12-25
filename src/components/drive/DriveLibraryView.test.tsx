import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { DriveLibraryView } from './DriveLibraryView';
import { useDriveStore } from '@store/useDriveStore';
import { useBookStore } from '@store/useBookStore';
import { useToastStore } from '@store/useToastStore';
import { GoogleAuthRequiredError } from '@domains/google/auth/errors';
import { GoogleAuthClient } from '@domains/google/auth/GoogleAuthClient';
import { setGoogleAuthClient } from '@domains/google/auth/holder';
import { AppError, DuplicateBookError } from '~types/errors';
import { useBackNavigationStore, BackButtonPriority } from '@store/useBackNavigationStore';
import type { DriveFileIndex } from '@store/useDriveStore';

const { driveSync, metadataService } = vi.hoisted(() => ({
  driveSync: { scanAndIndex: vi.fn(), importFile: vi.fn() },
  metadataService: { getPreview: vi.fn(), getCached: vi.fn() },
}));

// The shelf talks to the domain holder directly.
vi.mock('@domains/google/drive/holder', () => ({
  getDriveClient: vi.fn(),
  setDriveClient: vi.fn(),
  getDriveLibrarySync: vi.fn(() => driveSync),
  setDriveLibrarySync: vi.fn(),
  getDriveMetadataService: vi.fn(() => metadataService),
  setDriveMetadataService: vi.fn(),
  resetDriveHoldersForTesting: vi.fn(),
}));

vi.mock('@store/useDriveStore', () => ({ useDriveStore: vi.fn() }));
vi.mock('@store/useBookStore', () => ({ useBookStore: vi.fn() }));
vi.mock('@store/useToastStore', () => ({ useToastStore: vi.fn() }));

interface DriveStoreState {
  index: DriveFileIndex[];
  lastScanTime: number | null;
  isScanning: boolean;
  linkedFolderId: string | null;
  linkedFolderName: string | null;
}

interface FakeObserver {
  callback: IntersectionObserverCallback;
  targets: Element[];
}

/** Live fake observers, so a test can decide exactly what "scrolls into view". */
const observers: FakeObserver[] = [];

class FakeIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = '';
  readonly thresholds: readonly number[] = [];
  private readonly entry: FakeObserver;

  constructor(callback: IntersectionObserverCallback) {
    this.entry = { callback, targets: [] };
    observers.push(this.entry);
  }
  observe(el: Element): void {
    this.entry.targets.push(el);
  }
  unobserve(el: Element): void {
    this.entry.targets = this.entry.targets.filter((t) => t !== el);
  }
  disconnect(): void {
    const i = observers.indexOf(this.entry);
    if (i >= 0) observers.splice(i, 1);
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

/** Report an intersection for every observed element matching `match`. */
function scrollIntoView(match: (el: Element) => boolean): void {
  for (const observer of observers.slice()) {
    const hits = observer.targets.filter(match);
    if (hits.length === 0) continue;
    observer.callback(
      hits.map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry),
      null as unknown as IntersectionObserver,
    );
  }
}

const isSentinel = (el: Element) => el.getAttribute('data-testid') === 'drive-scroll-sentinel';

function makeFiles(count: number, prefix = 'Book'): DriveFileIndex[] {
  const idPrefix = prefix === 'Book' ? 'file' : prefix.toLowerCase();
  return Array.from({ length: count }, (_, i) => ({
    id: `${idPrefix}-${i}`,
    name: `${prefix} ${String(i).padStart(3, '0')}.epub`,
    size: 1000 + i,
    // Descending modifiedTime so index order and 'recent' order agree.
    modifiedTime: `2026-01-${String(28 - (i % 28)).padStart(2, '0')}T00:00:00.000Z`,
    mimeType: 'application/epub+zip',
  }));
}

const mockShowToast = vi.fn();

/**
 * The handler BackNavigationManager would run for a back press — the highest
 * priority one, which is how the manager itself picks.
 */
function topBackHandler(): (() => Promise<void> | void) | undefined {
  const [top] = useBackNavigationStore.getState().handlers;
  expect(top?.priority).toBe(BackButtonPriority.MODAL);
  return top?.handler;
}

function setDriveState(overrides: Partial<DriveStoreState> = {}): void {
  const state: DriveStoreState = {
    index: [],
    lastScanTime: 1700000000000,
    isScanning: false,
    linkedFolderId: 'folder-1',
    linkedFolderName: 'Books',
    ...overrides,
  };
  (useDriveStore as unknown as Mock).mockImplementation(
    (selector: (s: DriveStoreState) => unknown) => selector(state),
  );
}

function setLibraryBooks(
  books: Record<string, { bookId?: string; title?: string; sourceFilename?: string }>,
): void {
  (useBookStore as unknown as Mock).mockImplementation(
    (
      selector: (s: {
        books: Record<string, { bookId?: string; title?: string; sourceFilename?: string }>;
      }) => unknown,
    ) => selector({ books }),
  );
  Object.assign(useBookStore, { getState: () => ({ books }) });
}

function renderShelf(viewMode: 'grid' | 'list' = 'grid') {
  return render(<DriveLibraryView viewMode={viewMode} />, { wrapper: MemoryRouter });
}

describe('DriveLibraryView', () => {
  const originalIntersectionObserver = globalThis.IntersectionObserver;

  beforeEach(() => {
    vi.clearAllMocks();
    observers.length = 0;
    // Real store (not mocked): clear any handler a leaked mount left behind.
    useBackNavigationStore.setState({ handlers: [] });
    globalThis.IntersectionObserver =
      FakeIntersectionObserver as unknown as typeof IntersectionObserver;
    metadataService.getPreview.mockResolvedValue({ status: 'error' });
    driveSync.importFile.mockResolvedValue(undefined);
    driveSync.scanAndIndex.mockResolvedValue(undefined);
    setDriveState();
    setLibraryBooks({});
    (useToastStore as unknown as Mock).mockImplementation(
      (selector: (s: { showToast: typeof mockShowToast }) => unknown) =>
        selector({ showToast: mockShowToast }),
    );
  });

  afterEach(() => {
    globalThis.IntersectionObserver = originalIntersectionObserver;
  });

  describe('index refresh', () => {
    it('renders the refresh control', () => {
      renderShelf();
      expect(screen.getByTestId('drive-refresh-button')).toHaveTextContent('Refresh');
    });

    it('calls scanAndIndex interactively when refresh is clicked (user gesture may reprompt sign-in)', () => {
      renderShelf();
      fireEvent.click(screen.getByTestId('drive-refresh-button'));
      expect(driveSync.scanAndIndex).toHaveBeenCalledWith({ interactive: true });
    });

    it('regression: an auth failure surfaces a reconnect toast, not a generic one', async () => {
      driveSync.scanAndIndex.mockRejectedValue(
        new GoogleAuthRequiredError('drive', 'no-credential'),
      );
      renderShelf();
      fireEvent.click(screen.getByTestId('drive-refresh-button'));
      await waitFor(() => {
        expect(mockShowToast).toHaveBeenCalledWith(
          'Google Drive needs to be reconnected. Sign in and try again.',
          'error',
          5000,
          { label: 'common.reconnect', onAction: expect.any(Function) },
        );
      });
    });

    it('shows the scanning state while a scan is in flight', () => {
      setDriveState({ isScanning: true });
      renderShelf();
      const button = screen.getByTestId('drive-refresh-button');
      expect(button).toHaveTextContent('Scanning...');
      expect(button).toBeDisabled();
    });
  });

  describe('empty states', () => {
    it('offers to link a folder when none is linked', () => {
      setDriveState({ linkedFolderId: null, linkedFolderName: null });
      renderShelf();
      expect(screen.getByText('No Drive folder linked')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Link a folder' })).toBeInTheDocument();
      expect(screen.queryByTestId('drive-refresh-button')).not.toBeInTheDocument();
    });

    it('points at the refresh control when the index is empty', () => {
      setDriveState({ lastScanTime: null });
      renderShelf();
      expect(screen.getByText('No indexed files yet')).toBeInTheDocument();
    });
  });

  describe('layouts', () => {
    it('renders the grid layout', () => {
      setDriveState({ index: makeFiles(3) });
      renderShelf('grid');
      expect(screen.getAllByTestId(/^drive-card-/)).toHaveLength(3);
      expect(screen.queryAllByTestId(/^drive-list-item-/)).toHaveLength(0);
    });

    it('renders the list layout', () => {
      setDriveState({ index: makeFiles(3) });
      renderShelf('list');
      expect(screen.getAllByTestId(/^drive-list-item-/)).toHaveLength(3);
      expect(screen.queryAllByTestId(/^drive-card-/)).toHaveLength(0);
    });

    it('falls back to the filename when no preview is cached', () => {
      setDriveState({ index: makeFiles(1) });
      renderShelf('list');
      expect(screen.getByText('Book 000.epub')).toBeInTheDocument();
    });
  });

  describe('infinite scroll', () => {
    it('renders only the first page up front', () => {
      setDriveState({ index: makeFiles(60) });
      renderShelf();
      expect(screen.getAllByTestId(/^drive-card-/)).toHaveLength(24);
      expect(screen.getByTestId('drive-scroll-sentinel')).toBeInTheDocument();
    });

    it('appends a page each time the sentinel scrolls into view', () => {
      setDriveState({ index: makeFiles(60) });
      renderShelf();

      act(() => scrollIntoView(isSentinel));
      expect(screen.getAllByTestId(/^drive-card-/)).toHaveLength(48);

      act(() => scrollIntoView(isSentinel));
      expect(screen.getAllByTestId(/^drive-card-/)).toHaveLength(60);
      // Everything is rendered — the sentinel retires rather than looping.
      expect(screen.queryByTestId('drive-scroll-sentinel')).not.toBeInTheDocument();
    });

    it('restarts paging when the filter changes', async () => {
      setDriveState({ index: makeFiles(60) });
      renderShelf();
      act(() => scrollIntoView(isSentinel));
      expect(screen.getAllByTestId(/^drive-card-/)).toHaveLength(48);

      fireEvent.change(screen.getByTestId('drive-search-input'), { target: { value: 'Book' } });
      await waitFor(() => {
        expect(screen.getAllByTestId(/^drive-card-/)).toHaveLength(24);
      });
    });
  });

  describe('filtering', () => {
    it('searches by filename', async () => {
      setDriveState({ index: [...makeFiles(2, 'Dune'), ...makeFiles(2, 'Neuromancer')] });
      renderShelf('list');
      expect(screen.getAllByTestId(/^drive-list-item-/)).toHaveLength(4);

      fireEvent.change(screen.getByTestId('drive-search-input'), { target: { value: 'neuro' } });
      await waitFor(() => {
        expect(screen.getAllByTestId(/^drive-list-item-/)).toHaveLength(2);
      });
      expect(screen.getByText('Neuromancer 000.epub')).toBeInTheDocument();
    });

    it('regression: finds a Chinese filename in either script, width and spacing', async () => {
      setDriveState({
        index: ['紅樓夢（一）.epub', '三体 第１卷.epub', 'Dune.epub'].map((name, i) => ({
          ...makeFiles(1)[0],
          id: `zh-${i}`,
          name,
        })),
      });
      renderShelf('list');
      const search = (value: string) =>
        fireEvent.change(screen.getByTestId('drive-search-input'), { target: { value } });

      search('红楼梦(一)');
      await waitFor(() => expect(screen.getAllByTestId(/^drive-list-item-/)).toHaveLength(1));
      expect(screen.getByTestId('drive-list-item-zh-0')).toBeInTheDocument();

      search('三體第1卷');
      await waitFor(() => expect(screen.getByTestId('drive-list-item-zh-1')).toBeInTheDocument());
      expect(screen.getAllByTestId(/^drive-list-item-/)).toHaveLength(1);
    });

    it('hides already-imported files behind the "Not Imported" filter', () => {
      setDriveState({ index: makeFiles(3) });
      setLibraryBooks({ b1: { sourceFilename: 'Book 001.epub' } });
      renderShelf('list');

      // The already-imported file is flagged, not hidden, by default.
      expect(screen.getAllByTestId(/^drive-list-item-/)).toHaveLength(3);
      expect(screen.getAllByText('In library')).toHaveLength(1);

      fireEvent.click(screen.getByTestId('drive-filter-new'));
      expect(screen.getAllByTestId(/^drive-list-item-/)).toHaveLength(2);
      expect(screen.queryByTestId('drive-list-item-file-1')).not.toBeInTheDocument();
    });
  });

  describe('import', () => {
    it('imports a file interactively and reports success with an Open action', async () => {
      setDriveState({ index: makeFiles(1) });
      driveSync.importFile.mockResolvedValue('book-000');
      renderShelf('list');

      fireEvent.click(screen.getByTestId('drive-import-file-0'));

      await waitFor(() => {
        expect(driveSync.importFile).toHaveBeenCalledWith(
          'file-0',
          'Book 000.epub',
          undefined,
          { interactive: true },
        );
      });
      await waitFor(() => {
        expect(mockShowToast).toHaveBeenCalledWith(
          'Imported "Book 000"',
          'success',
          5000,
          { label: 'common.open', onAction: expect.any(Function), opensBookId: expect.any(String) },
        );
      });
    });

    it('reports a failed import without breaking the shelf', async () => {
      setDriveState({ index: makeFiles(1) });
      driveSync.importFile.mockRejectedValue(new Error('boom'));
      renderShelf('list');

      fireEvent.click(screen.getByTestId('drive-import-file-0'));

      await waitFor(() => {
        expect(mockShowToast).toHaveBeenCalledWith(
          'Failed to import "Book 000.epub": Something went wrong. Please try again.',
          'error',
        );
      });
      expect(screen.getByTestId('drive-list-item-file-0')).toBeInTheDocument();
    });

    it('maps a typed failure through presentError instead of relaying service prose', async () => {
      setDriveState({ index: makeFiles(1) });
      driveSync.importFile.mockRejectedValue(
        new AppError('QuotaExceededError: the disk is full', { code: 'DB_QUOTA_EXCEEDED' }),
      );
      renderShelf('list');

      fireEvent.click(screen.getByTestId('drive-import-file-0'));

      await waitFor(() => {
        expect(mockShowToast).toHaveBeenCalledWith(
          'Failed to import "Book 000.epub": Device storage full. Please delete some books.',
          'error',
        );
      });
    });

    // The shelf's own "In library" badge and the preview sheet's dedup hint
    // both promise an "import anyway", and the orchestrator answers a filename
    // duplicate with DuplicateBookError rather than a real failure. Reporting
    // that as "Failed to import" would read as data loss, name no cause, and
    // leave the user no way through, so the shelf prompts to replace instead.
    describe('duplicates', () => {
      it('prompts to replace instead of reporting a failure', async () => {
        setDriveState({ index: makeFiles(1) });
        setLibraryBooks({ b1: { sourceFilename: 'Book 000.epub' } });
        renderShelf('list');

        fireEvent.click(screen.getByTestId('drive-import-file-0'));

        await screen.findByText(
          '"Book 000.epub" already exists in your library. Do you want to replace it?',
        );
        expect(mockShowToast).not.toHaveBeenCalled();
      });

      it('asks before spending the download when the filename is already known', async () => {
        setDriveState({ index: makeFiles(1) });
        setLibraryBooks({ b1: { sourceFilename: 'Book 000.epub' } });
        renderShelf('list');

        fireEvent.click(screen.getByTestId('drive-import-file-0'));

        await screen.findByTestId('confirm-replace');
        expect(driveSync.importFile).not.toHaveBeenCalled();
      });

      // The orchestrator's gate has a second half — the DB filename index —
      // that the shelf's inventory-backed set cannot see.
      it('prompts on a DuplicateBookError the inventory did not predict', async () => {
        setDriveState({ index: makeFiles(1) });
        setLibraryBooks({}); // inventory projection has not caught up
        driveSync.importFile.mockRejectedValue(new DuplicateBookError('Book 000.epub'));
        renderShelf('list');

        fireEvent.click(screen.getByTestId('drive-import-file-0'));

        await screen.findByTestId('confirm-replace');
        expect(mockShowToast).not.toHaveBeenCalled();
      });

      it('re-imports with overwrite when the replace is confirmed', async () => {
        setDriveState({ index: makeFiles(1) });
        setLibraryBooks({ b1: { bookId: 'b1', title: 'Canonical Book', sourceFilename: 'Book 000.epub' } });
        renderShelf('list');

        fireEvent.click(screen.getByTestId('drive-import-file-0'));
        const confirm = await screen.findByTestId('confirm-replace');

        driveSync.importFile.mockResolvedValue('b1');
        fireEvent.click(confirm);

        await waitFor(() => {
          expect(driveSync.importFile).toHaveBeenCalledWith(
            'file-0',
            'Book 000.epub',
            { overwrite: true },
            { interactive: true },
          );
        });
        await waitFor(() => {
          expect(mockShowToast).toHaveBeenCalledWith(
            'Replaced "Canonical Book"',
            'success',
            5000,
            { label: 'common.open', onAction: expect.any(Function), opensBookId: expect.any(String) },
          );
        });
      });

      it('keeps the prompt open and explains a failed replace', async () => {
        setDriveState({ index: makeFiles(1) });
        setLibraryBooks({ b1: { sourceFilename: 'Book 000.epub' } });
        renderShelf('list');

        fireEvent.click(screen.getByTestId('drive-import-file-0'));
        const confirm = await screen.findByTestId('confirm-replace');

        driveSync.importFile.mockRejectedValue(new Error('network died'));
        fireEvent.click(confirm);

        await waitFor(() => {
          expect(mockShowToast).toHaveBeenCalledWith(
            'Failed to replace "Book 000.epub": Something went wrong. Please try again.',
            'error',
          );
        });
        expect(screen.getByTestId('confirm-replace')).toBeInTheDocument();
      });

      it('dismisses the prompt without importing when cancelled', async () => {
        setDriveState({ index: makeFiles(1) });
        setLibraryBooks({ b1: { sourceFilename: 'Book 000.epub' } });
        renderShelf('list');

        fireEvent.click(screen.getByTestId('drive-import-file-0'));
        await screen.findByTestId('confirm-replace');

        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

        await waitFor(() => {
          expect(screen.queryByTestId('confirm-replace')).not.toBeInTheDocument();
        });
        expect(driveSync.importFile).not.toHaveBeenCalled();
      });
    });

    // The shelf renders inside LibraryView, which registers guards for its own
    // dialogs; the shelf registers matching ones so back closes an open sheet
    // instead of leaving /drive.
    describe('back navigation', () => {
      it('registers no guard while the shelf has nothing open', () => {
        setDriveState({ index: makeFiles(1) });
        renderShelf('list');
        expect(useBackNavigationStore.getState().handlers).toHaveLength(0);
      });

      it('closes the preview sheet instead of leaving the shelf', async () => {
        setDriveState({ index: makeFiles(1) });
        renderShelf('grid');

        fireEvent.click(screen.getByRole('button', { name: 'Book 000.epub' }));
        await screen.findByText('Review this book before importing it.');

        await act(async () => {
          await topBackHandler()!();
        });

        await waitFor(() => {
          expect(
            screen.queryByText('Review this book before importing it.'),
          ).not.toBeInTheDocument();
        });
      });

      it('regression: holds the preview sheet open while a Drive import is in flight, then closes on success', async () => {
        setDriveState({ index: makeFiles(1) });
        let resolveImport!: (id: string) => void;
        driveSync.importFile.mockReturnValue(
          new Promise<string>((resolve) => {
            resolveImport = resolve;
          }),
        );
        renderShelf('grid');

        fireEvent.click(screen.getByRole('button', { name: 'Book 000.epub' }));
        await screen.findByText('Review this book before importing it.');

        fireEvent.click(screen.getByTestId('drive-preview-import'));
        await waitFor(() => {
          expect(screen.getByTestId('drive-preview-import')).toHaveTextContent('Importing...');
        });

        // Back button must not undercut the in-flight import sheet either.
        await act(async () => {
          await topBackHandler()!();
        });
        expect(screen.getByText('Review this book before importing it.')).toBeInTheDocument();

        await act(async () => {
          resolveImport('book-000');
        });
        await waitFor(() => {
          expect(
            screen.queryByText('Review this book before importing it.'),
          ).not.toBeInTheDocument();
        });
      });

      it('dismisses the replace prompt instead of leaving the shelf', async () => {
        setDriveState({ index: makeFiles(1) });
        setLibraryBooks({ b1: { sourceFilename: 'Book 000.epub' } });
        renderShelf('list');

        fireEvent.click(screen.getByTestId('drive-import-file-0'));
        await screen.findByTestId('confirm-replace');

        await act(async () => {
          await topBackHandler()!();
        });

        await waitFor(() => {
          expect(screen.queryByTestId('confirm-replace')).not.toBeInTheDocument();
        });
      });

      it('holds the replace prompt open while the replace is in flight', async () => {
        setDriveState({ index: makeFiles(1) });
        setLibraryBooks({ b1: { sourceFilename: 'Book 000.epub' } });
        renderShelf('list');

        fireEvent.click(screen.getByTestId('drive-import-file-0'));
        const confirm = await screen.findByTestId('confirm-replace');

        // Import that never settles: the dialog is mid-replace, where it also
        // refuses its own Cancel.
        driveSync.importFile.mockReturnValue(new Promise(() => {}));
        fireEvent.click(confirm);
        await waitFor(() => expect(driveSync.importFile).toHaveBeenCalled());

        // A guard is still registered (back must not fall through to leaving
        // the route either), it simply declines to act.
        await act(async () => {
          await topBackHandler()!();
        });

        expect(screen.getByTestId('confirm-replace')).toBeInTheDocument();
      });
    });

    it('regression: an auth failure during import asks for a reconnect', async () => {
      setDriveState({ index: makeFiles(1) });
      driveSync.importFile.mockRejectedValue(
        new GoogleAuthRequiredError('drive', 'connect-failed', new Error('Popup closed')),
      );
      renderShelf('list');

      fireEvent.click(screen.getByTestId('drive-import-file-0'));

      await waitFor(() => {
        expect(mockShowToast).toHaveBeenCalledWith(
          'Google Drive needs to be reconnected. Sign in and try again.',
          'error',
          5000,
          { label: 'common.reconnect', onAction: expect.any(Function) },
        );
      });
    });
  });

  describe('regression: zero idle shelf spinners and single visible import spinner', () => {
    it('renders zero spinners across uncached cards and scroll sentinel while previews load', () => {
      metadataService.getPreview.mockReturnValue(new Promise(() => {}));
      setDriveState({ index: makeFiles(60) });

      const { container } = renderShelf('grid');

      // Trigger intersection on cards so useDrivePreview enters loading=true.
      act(() => scrollIntoView((el) => !isSentinel(el)));

      expect(screen.getAllByTestId(/^drive-card-/)).toHaveLength(24);
      expect(screen.getByTestId('drive-scroll-sentinel')).toHaveTextContent(
        'Showing 24 of 60 files',
      );
      expect(container.querySelectorAll('.animate-spin')).toHaveLength(0);
    });

    it('renders exactly one visible spinner on the clicked card while importing', async () => {
      metadataService.getPreview.mockReturnValue(new Promise(() => {}));
      driveSync.importFile.mockReturnValue(new Promise(() => {}));
      setDriveState({ index: makeFiles(3) });

      const { container } = renderShelf('grid');
      act(() => scrollIntoView((el) => !isSentinel(el)));

      const importBtn = screen.getByTestId('drive-import-file-0');
      fireEvent.click(importBtn);

      await waitFor(() => {
        expect(container.querySelectorAll('.animate-spin')).toHaveLength(1);
      });
      // Desktop grid wrapper stays visible (opacity-100) while importing without hover.
      expect(importBtn.parentElement).toHaveClass('opacity-100');
    });
  });

  // A tile stays mounted for as long as the shelf is open, so the preview it
  // shows has to follow what changes underneath it.
  describe('regression: tiles kept an outdated preview', () => {
    const previewOf = (title: string) => ({
      status: 'ok',
      preview: { fileId: 'file-0', status: 'ok', title },
    });

    it('fetches again when a rescan finds new bytes for the file', async () => {
      const [file] = makeFiles(1);
      metadataService.getPreview.mockResolvedValue(previewOf('First Edition'));
      setDriveState({ index: [{ ...file, md5Checksum: 'v1' }] });
      const { rerender } = renderShelf();
      act(() => scrollIntoView((el) => !isSentinel(el)));
      expect(await screen.findByText('First Edition')).toBeInTheDocument();

      metadataService.getPreview.mockResolvedValue(previewOf('Second Edition'));
      setDriveState({ index: [{ ...file, md5Checksum: 'v2' }] });
      rerender(<DriveLibraryView viewMode="grid" />);

      expect(await screen.findByText('Second Edition')).toBeInTheDocument();
      expect(screen.queryByText('First Edition')).not.toBeInTheDocument();
    });

    it('tries again once a Google sign-in succeeds', async () => {
      const login = vi.fn().mockResolvedValue({
        provider: 'google',
        result: { responseType: 'online', accessToken: { token: 'token' } },
      });
      const auth = new GoogleAuthClient({ socialLogin: { login, logout: vi.fn() } });
      setGoogleAuthClient(auth);
      metadataService.getPreview.mockResolvedValue({ status: 'auth' });
      const [file] = makeFiles(1);
      setDriveState({ index: [file] });
      renderShelf();
      act(() => scrollIntoView((el) => !isSentinel(el)));
      await waitFor(() => expect(metadataService.getPreview).toHaveBeenCalledTimes(1));
      expect(screen.getByText(file.name)).toBeInTheDocument();
      await act(async () => {}); // Let the refusal land.

      metadataService.getPreview.mockResolvedValue(previewOf('Signed In'));
      await act(async () => {
        await auth.connect('drive');
      });

      expect(await screen.findByText('Signed In')).toBeInTheDocument();
    });
  });

  describe('regression: empty shelf says why it is empty', () => {
    it('names the folder when a finished scan found nothing', () => {
      renderShelf();
      expect(screen.getByText('No EPUB files found in "Books"')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Choose another folder' })).toBeInTheDocument();
    });

    it('says it is still looking while the first scan runs', () => {
      setDriveState({ isScanning: true, lastScanTime: null });
      renderShelf();
      expect(screen.getByText('Looking for EPUB files...')).toBeInTheDocument();
    });

    it('offers both ways out when a search only matches imported files', async () => {
      setDriveState({ index: makeFiles(2) });
      setLibraryBooks({ b1: { sourceFilename: 'Book 001.epub' } });
      renderShelf('list');
      fireEvent.click(screen.getByTestId('drive-filter-new'));
      fireEvent.change(screen.getByTestId('drive-search-input'), { target: { value: '001' } });
      await screen.findByText('No files left to import match "001"');
      fireEvent.click(screen.getByRole('button', { name: 'Show all files' }));
      expect(screen.getByTestId('drive-list-item-file-1')).toBeInTheDocument();
    });
  });

  describe('regression: every shelf action reports its outcome', () => {
    it('confirms a refresh that found nothing new', async () => {
      renderShelf();
      fireEvent.click(screen.getByTestId('drive-refresh-button'));
      await waitFor(() => {
        expect(mockShowToast).toHaveBeenCalledWith('No new files in Google Drive', 'success');
      });
    });

    it('says why a refresh failed', async () => {
      driveSync.scanAndIndex.mockRejectedValue(
        new AppError('HTTP 404', { code: 'DRIVE_API_ERROR', context: { status: 404 } }),
      );
      renderShelf();
      fireEvent.click(screen.getByTestId('drive-refresh-button'));
      await waitFor(() => {
        expect(mockShowToast).toHaveBeenCalledWith(
          'Could not refresh the list. That folder is no longer in Google Drive. Choose another one.',
          'error',
        );
      });
    });

    it('reports a reconnect that did not go through', async () => {
      setGoogleAuthClient({
        connect: vi.fn().mockRejectedValue(new Error('popup closed')),
      } as unknown as GoogleAuthClient);
      driveSync.scanAndIndex.mockRejectedValue(new GoogleAuthRequiredError('drive', 'expired'));
      renderShelf();
      fireEvent.click(screen.getByTestId('drive-refresh-button'));
      await waitFor(() => expect(mockShowToast).toHaveBeenCalled());
      mockShowToast.mock.calls[0][3].onAction();
      await waitFor(() => {
        expect(mockShowToast).toHaveBeenCalledWith(
          'Google Drive was not reconnected. Try again.',
          'error',
        );
      });
    });
  });

  describe('regression: previewing one book while another imports', () => {
    it('disables Import with a reason and still lets back close the sheet', async () => {
      setDriveState({ index: makeFiles(2) });
      driveSync.importFile.mockReturnValue(new Promise(() => {}));
      renderShelf('grid');
      fireEvent.click(screen.getByTestId('drive-import-file-0'));
      expect(screen.getByRole('button', { name: 'Importing Book 000.epub' })).toBeDisabled();

      fireEvent.click(screen.getByRole('button', { name: 'Book 001.epub' }));
      expect(await screen.findByTestId('drive-preview-import')).toBeDisabled();
      expect(screen.getByText(/Another book is being imported/)).toBeInTheDocument();

      await act(async () => {
        await topBackHandler()!();
      });
      await waitFor(() => {
        expect(screen.queryByTestId('drive-preview-import')).not.toBeInTheDocument();
      });
    });
  });

  describe('regression: shelf semantics', () => {
    it.each(['grid', 'list'] as const)('nests no button inside another in the %s', (mode) => {
      setDriveState({ index: makeFiles(1) });
      const { container } = renderShelf(mode);
      expect(
        container.querySelectorAll('button button, [role="button"] button'),
      ).toHaveLength(0);
    });

    it('exposes which filter is on', () => {
      setDriveState({ index: makeFiles(1) });
      renderShelf();
      fireEvent.click(screen.getByTestId('drive-filter-new'));
      expect(screen.getByTestId('drive-filter-new')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('drive-filter-all')).toHaveAttribute('aria-pressed', 'false');
    });

    it('does not call the author unknown before a preview has loaded', () => {
      setDriveState({ index: makeFiles(1) });
      renderShelf('grid');
      expect(screen.queryByText('Unknown Author')).not.toBeInTheDocument();
    });
  });
});

describe('regression: typing in the shelf search does not re-sort the index', () => {
  it('reads no modification times when only the query changes', async () => {
    const originalIntersectionObserver = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver =
      FakeIntersectionObserver as unknown as typeof IntersectionObserver;
    try {
      let reads = 0;
      const files = makeFiles(10).map((file) => {
        const { modifiedTime } = file;
        return Object.defineProperty(file, 'modifiedTime', {
          get: () => {
            reads += 1;
            return modifiedTime;
          },
        });
      });
      setDriveState({ index: files });
      setLibraryBooks({});
      renderShelf('grid');
      expect(reads).toBeGreaterThan(0);
      reads = 0;

      fireEvent.change(screen.getByTestId('drive-search-input'), { target: { value: 'Book 00' } });
      await waitFor(() => {
        expect(screen.queryByTestId('drive-card-file-0')).toBeInTheDocument();
      });
      await act(() => new Promise((resolve) => setTimeout(resolve, 500)));

      expect(reads).toBe(0);
    } finally {
      globalThis.IntersectionObserver = originalIntersectionObserver;
    }
  });
});
