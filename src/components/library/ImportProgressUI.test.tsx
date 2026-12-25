import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ImportProgressUI } from './ImportProgressUI';
import { useLibraryStore } from '@store/useLibraryStore';

// Mock the store module (the component reads everything through this hook)
vi.mock('@store/useLibraryStore', () => ({
  useLibraryStore: vi.fn(),
}));

describe('ImportProgressUI', () => {
  const baseState = {
    isImporting: false,
    importProgress: 0,
    importStatus: '',
    uploadProgress: 0,
    uploadStatus: '',
    batchImportSummary: null,
    clearBatchImportSummary: vi.fn()
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mockState = (overrides: Record<string, any> = {}) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useLibraryStore as any).mockImplementation((selector: any) =>
      selector({ ...baseState, ...overrides })
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when idle with no summary', () => {
    mockState();
    const { container } = render(<ImportProgressUI />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows progress while importing without a redundant spinner', () => {
    mockState({
      isImporting: true,
      uploadProgress: 40,
      uploadStatus: 'Processing books.zip...',
      importProgress: 15,
      importStatus: 'Importing 2 of 10...',
    });
    const { container } = render(<ImportProgressUI />);
    expect(screen.getByText('Processing books.zip...')).toBeInTheDocument();
    expect(screen.getByText('Importing 2 of 10...')).toBeInTheDocument();
    expect(container.querySelectorAll('.animate-spin')).toHaveLength(0);
  });

  describe('regression: a single import has one progress bar', () => {
    it('shows no upload bar, which would stay at 0% for the whole import', () => {
      mockState({ isImporting: true, importProgress: 0, importStatus: 'Checking for existing library entries...' });
      render(<ImportProgressUI />);

      expect(screen.getAllByRole('progressbar')).toHaveLength(1);
      expect(screen.getByRole('progressbar', { name: 'Import progress' })).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Checking for existing library entries...');
    });

    it('still shows an archive being read before any of its books', () => {
      mockState({ isImporting: true, uploadProgress: 40, uploadStatus: 'Processing books.zip...' });
      render(<ImportProgressUI />);

      expect(screen.getAllByRole('progressbar')).toHaveLength(1);
      expect(screen.getByRole('progressbar', { name: 'Upload progress' })).toHaveAttribute('aria-valuenow', '40');
    });
  });

  describe('regression: single EPUB import shows only its own progress', () => {
    it('shows the first step at zero percent and no ZIP bar', () => {
      mockState({ isImporting: true, importStatus: 'Checking for existing library entries...' });
      render(<ImportProgressUI />);
      expect(screen.getByText('Checking for existing library entries...')).toBeInTheDocument();
      expect(screen.getAllByRole('progressbar')).toHaveLength(1);
    });
  });

  describe('regression: batch import per-file outcome summary (D1)', () => {
    const summary = {
      imported: 2,
      skipped: ['dup.epub'],
      failed: [{ filename: 'bad.epub', reason: 'Corrupt EPUB structure' }]
    };

    it('shows imported/skipped/failed counts with reasons after a batch import', () => {
      mockState({ batchImportSummary: summary });
      render(<ImportProgressUI />);

      expect(screen.getByTestId('batch-import-summary')).toBeInTheDocument();
      expect(
        screen.getByText('Import complete: 2 imported, 1 duplicate skipped, 1 failed')
      ).toBeInTheDocument();
      expect(screen.getByText('dup.epub')).toBeInTheDocument();
      expect(screen.getByText('bad.epub')).toBeInTheDocument();
      expect(screen.getByText(/Corrupt EPUB structure/)).toBeInTheDocument();
    });

    it('says so when nothing was imported', () => {
      mockState({ batchImportSummary: { ...summary, imported: 0 } });
      render(<ImportProgressUI />);
      expect(screen.getByText('No books imported, 1 duplicate skipped, 1 failed')).toBeInTheDocument();
    });

    it('dismisses the summary via the store action', () => {
      const clearBatchImportSummary = vi.fn();
      mockState({ batchImportSummary: summary, clearBatchImportSummary });
      render(<ImportProgressUI />);

      fireEvent.click(screen.getByRole('button', { name: /dismiss import summary/i }));
      expect(clearBatchImportSummary).toHaveBeenCalledTimes(1);
    });

    it('does not show the summary while a new import is running', () => {
      mockState({ isImporting: true, batchImportSummary: summary });
      render(<ImportProgressUI />);
      expect(screen.queryByTestId('batch-import-summary')).not.toBeInTheDocument();
    });
  });
});
