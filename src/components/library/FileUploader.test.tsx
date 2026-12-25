import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { FileUploader } from './FileUploader';
import { useLibraryStore } from '@store/useLibraryStore';
import { useToastStore } from '@store/useToastStore';
import { validateZipSignature } from '@lib/ingestion';
import { DuplicateBookError } from '~types/errors';
import { MemoryRouter } from 'react-router-dom';

// Mock dependencies
vi.mock('@store/useLibraryStore');
vi.mock('@store/useToastStore');
vi.mock('@lib/ingestion', () => ({
  validateZipSignature: vi.fn(),
}));

// Import workflows live on the shared controller, not the store.
const { mockAddBook, mockAddBooks, mockReplaceFile } = vi.hoisted(() => ({
  mockAddBook: vi.fn(),
  mockAddBooks: vi.fn(),
  mockReplaceFile: vi.fn(),
}));
vi.mock('@app/library/useImportController', () => {
  const controller = {
    importFile: mockAddBook,
    importFiles: mockAddBooks,
    replaceFile: mockReplaceFile,
  };
  return { useImportController: () => controller, libraryController: controller };
});

describe('FileUploader', () => {
  // The Drive button navigates to the /drive shelf, so the component needs a router.
  const mockShowToast = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockAddBook.mockResolvedValue({ status: 'imported', bookId: 'x' });
    mockReplaceFile.mockResolvedValue({ status: 'replaced', bookId: 'x' });

    // Default store projection
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useLibraryStore as any).mockImplementation((selector: any) => {
      const state = { isImporting: false, importStatus: '', importProgress: 0, uploadProgress: 0, uploadStatus: '', batchImportSummary: null };
      return selector ? selector(state) : state;
    });

    // Mock useToastStore
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useToastStore as any).mockReturnValue({
      showToast: mockShowToast,
    });

    // Mock validation to pass by default
    (validateZipSignature as Mock).mockResolvedValue(true);
  });

  it('should render upload instructions', () => {
    render(<FileUploader />, { wrapper: MemoryRouter });
    expect(screen.getByText(/Drop EPUBs or ZIPs here/)).toBeInTheDocument();
  });

  it('should handle file selection', async () => {
    const { container } = render(<FileUploader />, { wrapper: MemoryRouter });

    // Find input by selector directly as it has no label
    const input = container.querySelector('input[type="file"]');
    expect(input).toBeInTheDocument();

    const file = new File(['dummy content'], 'test.epub', { type: 'application/epub+zip' });

    fireEvent.change(input!, { target: { files: [file] } });

    await waitFor(() => {
      expect(validateZipSignature).toHaveBeenCalledWith(file);
      expect(mockAddBook).toHaveBeenCalledWith(file);
    });
  });

  it('should call addBook when file is selected', async () => {
    const { container } = render(<FileUploader />, { wrapper: MemoryRouter });
    const input = container.querySelector('input[type="file"]');

    const file = new File(['dummy'], 'test.epub', { type: 'application/epub+zip' });

    fireEvent.change(input!, { target: { files: [file] } });

    await waitFor(() => {
      expect(mockAddBook).toHaveBeenCalledWith(file);
    });
  });

  it('should show loading state', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useLibraryStore as any).mockImplementation((selector: any) => {
      const state = { isImporting: true, importStatus: 'Importing books...', importProgress: 10, uploadProgress: 0, uploadStatus: '', batchImportSummary: null };
      return selector ? selector(state) : state;
    });

    render(<FileUploader />, { wrapper: MemoryRouter });
    expect(screen.getByText('Importing books...')).toBeInTheDocument();
  });

  it('should handle drag and drop', async () => {
    const { container } = render(<FileUploader />, { wrapper: MemoryRouter });
    // Select the drop zone div (nested inside the wrapper)
    const dropZone = container.querySelector('.group.relative') as HTMLElement;
    expect(dropZone).toBeInTheDocument();

    // Drag enter
    fireEvent.dragEnter(dropZone);
    expect(dropZone).toHaveClass('border-primary');

    // Drag leave
    fireEvent.dragLeave(dropZone);
    expect(dropZone).not.toHaveClass('border-primary');

    // Drop
    const file = new File(['dummy'], 'test.epub', { type: 'application/epub+zip' });
    fireEvent.drop(dropZone, {
      dataTransfer: {
        files: [file],
      },
    });

    await waitFor(() => {
      expect(mockAddBook).toHaveBeenCalledWith(file);
      expect(dropZone).not.toHaveClass('border-primary');
    });
  });

  it('should reject non-epub extension files', async () => {
    const { container } = render(<FileUploader />, { wrapper: MemoryRouter });
    const dropZone = container.querySelector('.group.relative') as HTMLElement;

    const file = new File(['dummy'], 'test.pdf', { type: 'application/pdf' });
    fireEvent.drop(dropZone, {
      dataTransfer: {
        files: [file],
      },
    });

    await waitFor(() => {
      expect(mockAddBook).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith('Unsupported file type: test.pdf', 'error');
    });
  });

  it('should reject epub files with invalid content', async () => {
    // Mock validation to fail
    (validateZipSignature as Mock).mockResolvedValue(false);

    const { container } = render(<FileUploader />, { wrapper: MemoryRouter });
    const input = container.querySelector('input[type="file"]');

    const file = new File(['invalid content'], 'test.epub', { type: 'application/epub+zip' });

    fireEvent.change(input!, { target: { files: [file] } });

    await waitFor(() => {
      expect(validateZipSignature).toHaveBeenCalledWith(file);
      expect(mockAddBook).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith('Invalid EPUB file (header mismatch): test.epub', 'error');
    });
  });

  it('should reject zip files with invalid content', async () => {
    // Mock validation to fail
    (validateZipSignature as Mock).mockResolvedValue(false);

    const { container } = render(<FileUploader />, { wrapper: MemoryRouter });
    const input = container.querySelector('input[type="file"]');

    const file = new File(['invalid content'], 'test.zip', { type: 'application/zip' });

    fireEvent.change(input!, { target: { files: [file] } });

    await waitFor(() => {
      expect(validateZipSignature).toHaveBeenCalledWith(file);
      expect(mockAddBook).not.toHaveBeenCalled();
      expect(mockShowToast).toHaveBeenCalledWith('Invalid ZIP file (header mismatch): test.zip', 'error');
    });
  });

  it('should show replacement dialog when DuplicateBookError occurs', async () => {
    // importFile throws DuplicateBookError (the controller contract);
    // the dialog confirmation then calls replaceFile.
    mockAddBook.mockRejectedValueOnce(new DuplicateBookError("test.epub"));

    const { container } = render(<FileUploader />, { wrapper: MemoryRouter });
    const input = container.querySelector('input[type="file"]');
    const file = new File(['dummy'], 'test.epub', { type: 'application/epub+zip' });

    // 1. Upload file
    fireEvent.change(input!, { target: { files: [file] } });

    // 2. Expect addBook to be called and fail
    await waitFor(() => {
      expect(mockAddBook).toHaveBeenCalledWith(file);
    });

    // 3. Expect Dialog to appear
    expect(screen.getByText(/already exists in your library/)).toBeInTheDocument();
    expect(screen.getByText('Replace Book?')).toBeInTheDocument();

    // 4. Click Replace
    const replaceBtn = screen.getByTestId('confirm-replace');
    fireEvent.click(replaceBtn);

    // 5. Expect the Replace-dialog confirmation to call the controller's replaceFile
    await waitFor(() => {
      expect(mockReplaceFile).toHaveBeenCalledWith(file);
    });

    // 6. Expect toast success
    expect(mockShowToast).toHaveBeenCalledWith(
      'Replaced "test"',
      "success",
      5000,
      { label: 'common.open', onAction: expect.any(Function) },
    );
  });

  describe('regression: every picked file is accounted for', () => {
    it('hands a multi-file pick to the batch whole, so its summary can name the bad files', async () => {
      (validateZipSignature as Mock).mockImplementation(async (file: File) => file.name === 'good.epub');
      mockAddBooks.mockResolvedValue({ imported: 1, skipped: [], failed: [] });
      const { container } = render(<FileUploader />, { wrapper: MemoryRouter });
      const files = ['good.epub', 'corrupt.epub', 'notes.txt'].map((name) => new File(['dummy'], name));

      fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files } });

      await waitFor(() => expect(mockAddBooks).toHaveBeenCalledWith(files));
    });

    it('says that a single import failed', async () => {
      mockAddBook.mockRejectedValueOnce(new Error('damaged'));
      const { container } = render(<FileUploader />, { wrapper: MemoryRouter });
      const file = new File(['dummy'], 'damaged.epub', { type: 'application/epub+zip' });

      fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });

      await waitFor(() => {
        expect(mockShowToast).toHaveBeenCalledWith(expect.stringMatching(/^Import failed: /), 'error');
      });
    });
  });

  describe('regression: single-file import toast surfaces resolved book title', () => {
    it('uses the stored book title instead of a generic label', async () => {
      const { useBookStore } = await import('@store/useBookStore');
      useBookStore.setState({
        books: {
          x: {
            bookId: 'x',
            title: 'The Pilgrim’s Progress',
            author: 'John Bunyan',
            addedAt: 1,
            lastInteraction: 1,
            tags: [],
            status: 'unread',
          },
        },
      });

      const { container } = render(<FileUploader />, { wrapper: MemoryRouter });
      const input = container.querySelector('input[type="file"]');
      const file = new File(['dummy'], 'pg131.epub', { type: 'application/epub+zip' });

      fireEvent.change(input!, { target: { files: [file] } });

      await waitFor(() => {
        expect(mockShowToast).toHaveBeenCalledWith(
          'Imported "The Pilgrim’s Progress"',
          'success',
          5000,
          { label: 'common.open', onAction: expect.any(Function) },
        );
      });
    });
  });
});
