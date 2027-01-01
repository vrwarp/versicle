import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContentAnalysisLegend } from '../ContentAnalysisLegend';
import { EpubJsEngine } from '@domains/reader/engine/EpubJsEngine';
import { useGenAIStore } from '@store/useGenAIStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useToastStore } from '@store/useToastStore';
import { bookContent } from '@data/repos/bookContent';

// Mock Lucide icons
vi.mock('lucide-react', () => ({
  X: () => <span data-testid="icon-x" />,
  Copy: () => <span data-testid="icon-copy" />,
  ChevronRight: () => <span data-testid="icon-chevron-right" />,
  ChevronDown: () => <span data-testid="icon-chevron-down" />,
  RotateCcw: () => <span data-testid="icon-rotate-ccw" />,
  Loader2: () => <span data-testid="icon-loader" />,
  FileText: () => <span data-testid="icon-file-text" />,
}));

// Mock Store
vi.mock('@store/useGenAIStore', () => ({
  useGenAIStore: vi.fn(),
}));

// Mock Reader Store
vi.mock('@store/useReaderUIStore', () => ({
  useReaderUIStore: vi.fn(),
}));

// Mock the bookContent repo
vi.mock('@data/repos/bookContent', () => ({
  bookContent: {
    getTableImages: vi.fn(),
  },
}));

describe('ContentAnalysisLegend', () => {
  const mockSetDebugModeEnabled = vi.fn();
  const mockRendition = {
    on: vi.fn(),
    off: vi.fn(),
    display: vi.fn(),
    getRange: vi.fn(),
    getContents: vi.fn(),
    hooks: { content: { register: vi.fn() } },
    annotations: {
        add: vi.fn(),
        remove: vi.fn(),
    }
  };

  // Engine port over the same rendition double: the suite keeps pinning the
  // raw epub.js call shapes (display/getRange/annotations) THROUGH the port.
  const makeEngine = () =>
    new EpubJsEngine({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      book: {} as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      rendition: mockRendition as any,
      container: document.createElement('div'),
      locationsReady: Promise.resolve(),
    });

  beforeEach(() => {
    vi.clearAllMocks();
    (useGenAIStore as unknown as ReturnType<typeof vi.fn>).mockImplementation((selector: (state: unknown) => unknown) =>
      selector({
        isDebugModeEnabled: true,
        setDebugModeEnabled: mockSetDebugModeEnabled,
      })
    );
    (useReaderUIStore as unknown as ReturnType<typeof vi.fn>).mockImplementation((selector?: (state: unknown) => unknown) => {
        const state = {
            currentBookId: 'book1',
            toc: []
        };
        return selector ? selector(state) : state;
    });
  });

  it('renders nothing when debug mode is disabled', () => {
    (useGenAIStore as unknown as ReturnType<typeof vi.fn>).mockImplementation((selector: (state: unknown) => unknown) =>
        selector({
          isDebugModeEnabled: false,
          setDebugModeEnabled: mockSetDebugModeEnabled,
        })
      );

     
    render(<ContentAnalysisLegend engine={makeEngine()} />);
    expect(screen.queryByText('Debug Panel')).toBeNull();
  });

  it('renders correctly when debug mode is enabled', () => {
     
    render(<ContentAnalysisLegend engine={makeEngine()} />);
    expect(screen.getByText('GenAI Debug Panel')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('epubcfi(...)')).toBeInTheDocument();
  });

  it('toggles expansion', () => {
     
    render(<ContentAnalysisLegend engine={makeEngine()} />);

    // Initially expanded
    expect(screen.getByText('Current CFI')).toBeInTheDocument();

    // Click toggle
    fireEvent.click(screen.getByText('GenAI Debug Panel'));

    // Should be collapsed (content hidden)
    expect(screen.queryByText('Current CFI')).toBeNull();

    // Click toggle again
    fireEvent.click(screen.getByText('GenAI Debug Panel'));
    expect(screen.getByText('Current CFI')).toBeInTheDocument();
  });

  it('updates CFI input on selection', () => {
     
    render(<ContentAnalysisLegend engine={makeEngine()} />);

    // Simulate selection event
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const onSelected = mockRendition.on.mock.calls.find((call: any[]) => call[0] === 'selected')![1];

    mockRendition.getRange.mockReturnValue({ toString: () => 'Selected Text' });

    act(() => {
        onSelected('epubcfi(/6/2!/4/2)', {});
    });

    const input = screen.getByPlaceholderText('epubcfi(...)') as HTMLInputElement;
    expect(input.value).toBe('epubcfi(/6/2!/4/2)');
    expect(screen.getByDisplayValue('Selected Text')).toBeInTheDocument();
  });

  it('updates rendition on manual CFI input', async () => {
      
     render(<ContentAnalysisLegend engine={makeEngine()} />);
     const input = screen.getByPlaceholderText('epubcfi(...)');

     mockRendition.display.mockResolvedValue(undefined);
     mockRendition.getRange.mockReturnValue({ toString: () => 'New Text' });
     mockRendition.getContents.mockReturnValue([]);

     await act(async () => {
         fireEvent.change(input, { target: { value: 'epubcfi(/6/4)' } });
     });

     expect(mockRendition.display).toHaveBeenCalledWith('epubcfi(/6/4)');
     expect(screen.getByDisplayValue('New Text')).toBeInTheDocument();
  });

  it('highlights table when jumping from image', async () => {
    // Setup mock image
    const mockImage = {
        id: 'book1-cfi1',
        bookId: 'book1',
        sectionId: 'section1',
        cfi: 'epubcfi(/6/10)',
        imageBlob: new Blob([''], { type: 'image/webp' })
    };
    (bookContent.getTableImages as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([mockImage]);

    // Mock URL.createObjectURL
    const mockCreateObjectURL = vi.fn().mockReturnValue('blob:http://localhost/uuid');
    global.URL.createObjectURL = mockCreateObjectURL;

    // Render
     
    render(<ContentAnalysisLegend engine={makeEngine()} />);

    // Wait for images to load (wait for "Table Images" text)
    // The text is "Table Images (1)"
    const header = await screen.findByText(/Table Images/i);
    expect(header).toBeInTheDocument();

    // Click JUMP button
    // It's in a button with text "JUMP"
    const jumpButton = screen.getByText('JUMP');
    fireEvent.click(jumpButton);

    // Verify display called
    expect(mockRendition.display).toHaveBeenCalledWith('epubcfi(/6/10)');

    // Verify annotation added
    expect(mockRendition.annotations.add).toHaveBeenCalledWith(
        'highlight',
        'epubcfi(/6/10)',
        expect.anything(),
        null,
        'temp-table-highlight',
        expect.objectContaining({
            fill: 'yellow'
        })
    );
  });

  describe('regression: the CFI and text fields are labelled, and a refused copy says so', () => {
    const typeCfi = (cfi: string) =>
      fireEvent.change(screen.getByLabelText('Current CFI'), { target: { value: cfi } });

    beforeEach(() => {
      useToastStore.setState({ toasts: [] });
    });

    it('names both fields', () => {
      render(<ContentAnalysisLegend engine={makeEngine()} />);
      expect(screen.getByRole('textbox', { name: 'Current CFI' })).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'Selected Text' })).toBeInTheDocument();
    });

    it('disables Copy while there is nothing to copy', () => {
      render(<ContentAnalysisLegend engine={null} />);
      expect(screen.getByRole('button', { name: 'Copy CFI' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Copy Content' })).toBeDisabled();
      typeCfi('epubcfi(/6/2)');
      expect(screen.getByRole('button', { name: 'Copy CFI' })).toBeEnabled();
    });

    it('reports a clipboard the browser refuses', async () => {
      vi.stubGlobal('navigator', {
        clipboard: { writeText: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) },
      });
      try {
        render(<ContentAnalysisLegend engine={null} />);
        typeCfi('epubcfi(/6/2)');
        fireEvent.click(screen.getByRole('button', { name: 'Copy CFI' }));
        await vi.waitFor(() =>
          expect(useToastStore.getState().toasts).toEqual([
            expect.objectContaining({ message: expect.stringContaining('Could not copy.'), type: 'error' }),
          ]),
        );
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('regression: a slow display() for an older CFI does not overwrite the newer one', () => {
    it('keeps the text of the CFI typed last when the first display resolves late', async () => {
      render(<ContentAnalysisLegend engine={makeEngine()} />);
      const input = screen.getByPlaceholderText('epubcfi(...)');

      let finishFirst: () => void = () => {};
      mockRendition.display
        .mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirst = resolve; }))
        .mockResolvedValueOnce(undefined);
      mockRendition.getRange.mockImplementation((cfi: string) => ({
        toString: () => (cfi === 'epubcfi(/6/4)' ? 'Old Text' : 'New Text'),
      }));
      mockRendition.getContents.mockReturnValue([]);

      await act(async () => {
        fireEvent.change(input, { target: { value: 'epubcfi(/6/4)' } });
      });
      await act(async () => {
        fireEvent.change(input, { target: { value: 'epubcfi(/6/8)' } });
      });
      expect(screen.getByDisplayValue('New Text')).toBeInTheDocument();

      await act(async () => { finishFirst(); });

      expect((input as HTMLInputElement).value).toBe('epubcfi(/6/8)');
      expect(screen.getByDisplayValue('New Text')).toBeInTheDocument();
      expect(screen.queryByDisplayValue('Old Text')).toBeNull();
    });
  });

  describe('regression: the closed report does no work', () => {
    it('reads the TOC for the report only once it is opened', () => {
      let tocReads = 0;
      (useReaderUIStore as unknown as ReturnType<typeof vi.fn>).mockImplementation((selector: (state: unknown) => unknown) =>
        selector({
          currentBookId: 'book1',
          get toc() { tocReads += 1; return []; },
        })
      );
      vi.mocked(bookContent.getTableImages).mockResolvedValue([]);
      render(<ContentAnalysisLegend />);
      expect(tocReads).toBe(0);

      fireEvent.click(screen.getByLabelText('View Content Analysis Report'));

      expect(tocReads).toBeGreaterThan(0);
      expect(screen.getByText(/^This book has not been analyzed yet\./)).toBeInTheDocument();
    });
  });
});
