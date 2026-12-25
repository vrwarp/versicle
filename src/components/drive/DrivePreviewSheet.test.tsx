import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { DrivePreviewSheet } from './DrivePreviewSheet';
import { useBookStore } from '@store/useBookStore';
import { useDrivePreview, type UseDrivePreviewResult } from './useDrivePreview';
import type { DriveFileIndex } from '@store/useDriveStore';

vi.mock('@store/useBookStore', () => ({ useBookStore: vi.fn() }));
vi.mock('./useDrivePreview', () => ({ useDrivePreview: vi.fn() }));

const FILE: DriveFileIndex = {
  id: 'file-1',
  name: 'Matthew C. Bingham - A Heart Aflame for God.epub',
  size: 572800,
  modifiedTime: '2026-08-01T00:00:00.000Z',
  mimeType: 'application/epub+zip',
};

interface LibraryBook {
  bookId: string;
  title?: string;
  author?: string;
  sourceFilename?: string;
}

function setLibraryBooks(books: Record<string, LibraryBook>): void {
  (useBookStore as unknown as Mock).mockImplementation(
    (selector: (s: { books: Record<string, LibraryBook> }) => unknown) => selector({ books }),
  );
}

function setPreview(overrides: Partial<UseDrivePreviewResult> = {}): void {
  (useDrivePreview as unknown as Mock).mockReturnValue({
    status: 'ok',
    loading: false,
    needsAuth: false,
    ...overrides,
  });
}

function renderSheet() {
  return render(
    <DrivePreviewSheet file={FILE} onClose={vi.fn()} onImport={vi.fn()} />,
  );
}

describe('DrivePreviewSheet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setLibraryBooks({});
    setPreview();
  });

  it('shows no dedup hint when the library holds nothing similar', () => {
    setPreview({ title: 'A Heart Aflame for God', author: 'Matthew C. Bingham' });
    renderSheet();
    expect(screen.queryByTestId('drive-preview-dedup')).not.toBeInTheDocument();
  });

  // The import gate is findExistingBookIdByFilename, so a sourceFilename hit is
  // the one signal that predicts the outcome: the shelf will offer Replace, so
  // the copy must not say "import anyway?" here.
  it('warns that a filename match will ask to replace', () => {
    setLibraryBooks({
      b1: {
        bookId: 'b1',
        title: 'A Heart Aflame for God',
        author: 'Matthew C. Bingham',
        sourceFilename: FILE.name,
      },
    });
    setPreview({ title: 'A Heart Aflame for God', author: 'Matthew C. Bingham' });
    renderSheet();

    expect(screen.getByTestId('drive-preview-dedup')).toHaveTextContent(
      '“A Heart Aflame for God — Matthew C. Bingham” is already in your library — importing asks whether to replace it (your progress and notes are kept).',
    );
  });

  // Same book, different filename: the import really does add a second entry,
  // so "import anyway?" is the honest question.
  it('keeps the softer "import anyway?" hint for a title-only match', () => {
    setLibraryBooks({
      b1: {
        bookId: 'b1',
        title: 'A Heart Aflame for God',
        author: 'Matthew C. Bingham',
        sourceFilename: 'a-heart-aflame.epub',
      },
    });
    setPreview({ title: 'A Heart Aflame for God', author: 'Matthew C. Bingham' });
    renderSheet();

    expect(screen.getByTestId('drive-preview-dedup')).toHaveTextContent(
      'Looks like “A Heart Aflame for God — Matthew C. Bingham” is already in your library — import anyway?',
    );
  });

  it('regression: hints when the library holds the other script edition of a Chinese title', () => {
    setLibraryBooks({ b1: { bookId: 'b1', title: '红楼梦', sourceFilename: 'hlm.epub' } });
    setPreview({ title: '《紅樓夢》' });
    renderSheet();

    expect(screen.getByTestId('drive-preview-dedup')).toHaveTextContent(
      'Looks like “红楼梦” is already in your library — import anyway?',
    );
  });

  it('still hints on a filename match when the preview metadata never loaded', () => {
    setLibraryBooks({
      b1: { bookId: 'b1', title: 'A Heart Aflame for God', sourceFilename: FILE.name },
    });
    setPreview(); // no title/author — the ranged fetch failed
    renderSheet();

    expect(screen.getByTestId('drive-preview-dedup')).toHaveTextContent(
      '“A Heart Aflame for God” is already in your library',
    );
  });

  describe('regression: Open Book primary + Replace secondary for filename match, and Importing... state', () => {
    it('renders Open Book primary and Replace secondary when matched by filename', () => {
      setLibraryBooks({
        b1: {
          bookId: 'b1',
          title: 'A Heart Aflame for God',
          author: 'Matthew C. Bingham',
          sourceFilename: FILE.name,
        },
      });
      setPreview({ title: 'A Heart Aflame for God', author: 'Matthew C. Bingham' });

      const onOpenBook = vi.fn();
      const onImport = vi.fn();
      render(
        <DrivePreviewSheet
          file={FILE}
          onClose={vi.fn()}
          onImport={onImport}
          onOpenBook={onOpenBook}
        />,
      );

      const openBtn = screen.getByTestId('drive-preview-open');
      const replaceBtn = screen.getByTestId('drive-preview-replace');
      expect(openBtn).toHaveTextContent('Open Book');
      expect(replaceBtn).toHaveTextContent('Replace');

      fireEvent.click(openBtn);
      expect(onOpenBook).toHaveBeenCalledWith('b1');

      fireEvent.click(replaceBtn);
      expect(onImport).toHaveBeenCalledWith(FILE);
    });

    it('renders Importing... and disables Cancel while importing is true', () => {
      setPreview({ title: 'A Heart Aflame for God' });
      render(
        <DrivePreviewSheet
          file={FILE}
          importing={true}
          onClose={vi.fn()}
          onImport={vi.fn()}
        />,
      );

      expect(screen.getByTestId('drive-preview-import')).toHaveTextContent('Importing...');
      expect(screen.getByTestId('drive-preview-import')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    });
  });

  describe('regression: cover placeholder uses skeleton pulse instead of spinner while loading', () => {
    it('renders zero spinners while preview metadata is still loading', () => {
      setPreview({ loading: true });
      renderSheet();

      expect(document.body.querySelectorAll('.animate-spin')).toHaveLength(0);
      expect(document.body.querySelectorAll('.animate-pulse').length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('regression: the sheet contradicting itself', () => {
    it('keeps its verdict while its own import adds the book to the library', () => {
      setPreview({ title: 'A Heart Aflame for God' });
      const props = { file: FILE, onClose: vi.fn(), onImport: vi.fn() };
      const { rerender } = render(<DrivePreviewSheet {...props} importing />);
      // The importer registers the book before the import promise settles.
      setLibraryBooks({
        b1: { bookId: 'b1', title: 'A Heart Aflame for God', sourceFilename: FILE.name },
      });
      rerender(<DrivePreviewSheet {...props} importing />);

      expect(screen.queryByTestId('drive-preview-dedup')).not.toBeInTheDocument();
      expect(screen.getByTestId('drive-preview-import')).toHaveTextContent('Importing...');
    });

    it('looks at the library again each time it is opened', () => {
      setPreview({ title: 'A Heart Aflame for God' });
      const props = { onClose: vi.fn(), onImport: vi.fn() };
      const { rerender } = render(<DrivePreviewSheet {...props} file={FILE} />);
      expect(screen.queryByTestId('drive-preview-dedup')).not.toBeInTheDocument();
      rerender(<DrivePreviewSheet {...props} file={null} />);
      setLibraryBooks({
        b1: { bookId: 'b1', title: 'A Heart Aflame for God', sourceFilename: FILE.name },
      });
      rerender(<DrivePreviewSheet {...props} file={FILE} />);

      expect(screen.getByTestId('drive-preview-dedup')).toBeInTheDocument();
      expect(screen.getByTestId('drive-preview-replace')).toBeEnabled();
    });
  });

  describe('regression: a preview that cannot load says so', () => {
    it('explains a failure and retries on request', () => {
      const retry = vi.fn();
      setPreview({ status: 'error', retry });
      renderSheet();
      expect(
        screen.getByText('The cover and details could not load. You can still import this book.'),
      ).toBeInTheDocument();
      expect(screen.getByTestId('drive-preview-import')).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(retry).toHaveBeenCalledTimes(1);
    });

    it('offers to reconnect when sign-in is what is missing', () => {
      setPreview({ status: 'auth', needsAuth: true });
      renderSheet();
      expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    });

    it('does not offer to import a file that is gone from Drive', () => {
      setPreview({ status: 'gone' });
      renderSheet();
      expect(screen.getByTestId('drive-preview-import')).toBeDisabled();
      expect(screen.getByText(/no longer in Google Drive/)).toBeInTheDocument();
    });
  });

  describe('regression: preview details', () => {
    it('shows the language by name', () => {
      setPreview({ language: 'fr' });
      renderSheet();
      expect(screen.getByText('Language: French')).toBeInTheDocument();
    });

    it('hides the close button while it would be refused', () => {
      render(<DrivePreviewSheet file={FILE} importing onClose={vi.fn()} onImport={vi.fn()} />);
      expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    });
  });
  describe('regression: a closed sheet ignores library writes', () => {
    it('selects nothing from the book store while no file is shown', () => {
      render(<DrivePreviewSheet file={null} onClose={vi.fn()} onImport={vi.fn()} />);

      const selector = (useBookStore as unknown as Mock).mock.calls.at(-1)?.[0] as (
        state: { books: Record<string, LibraryBook> },
      ) => unknown;
      expect(selector({ books: {} })).toBeNull();
    });
  });
});
