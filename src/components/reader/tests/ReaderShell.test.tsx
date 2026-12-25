import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { ReaderShell } from '../ReaderShell';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import ePub from 'epubjs';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { CURRENT_BOOK_VERSION } from '@lib/constants';

// Mock dependencies
vi.mock('epubjs');
// Counts header renders through an icon only the header draws.
const { headerRenders } = vi.hoisted(() => ({ headerRenders: vi.fn() }));
vi.mock('lucide-react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('lucide-react')>();
  return {
    ...actual,
    Highlighter: () => {
      headerRenders();
      return null;
    },
  };
});
vi.mock('@data/connection', () => ({
  getConnection: vi.fn(() => Promise.resolve({
     
    get: vi.fn((store, _id) => {
      if (store === 'static_resources') return Promise.resolve({ bookId: 'test-book-id', epubBlob: new ArrayBuffer(10) });

      if (store === 'static_manifests') return Promise.resolve({
        bookId: 'test-book-id', title: 'Test Book', author: 'Author',
        fileHash: 'hash', fileSize: 100, totalChars: 100, schemaVersion: CURRENT_BOOK_VERSION,
        coverBlob: new Blob([''])
      });

      if (store === 'user_inventory') return Promise.resolve({
        bookId: 'test-book-id', addedAt: Date.now(), status: 'reading', lastInteraction: Date.now()
      });

      if (store === 'user_progress') return Promise.resolve({
        bookId: 'test-book-id', percentage: 0, lastRead: Date.now(), completedRanges: []
      });

      return Promise.resolve(null);
    }),
    getAllFromIndex: vi.fn(() => Promise.resolve([])),
    put: vi.fn(() => Promise.resolve()),
    transaction: vi.fn(() => ({
      objectStore: vi.fn((name) => ({
         
        get: vi.fn((_id) => {
          if (name === 'static_resources') return Promise.resolve({ bookId: 'test-book-id', epubBlob: new ArrayBuffer(10) });
          if (name === 'static_manifests') return Promise.resolve({
            bookId: 'test-book-id', title: 'Test Book', author: 'Author',
            fileHash: 'hash', fileSize: 100, totalChars: 100, schemaVersion: CURRENT_BOOK_VERSION
          });
          if (name === 'user_inventory') return Promise.resolve({
            bookId: 'test-book-id', addedAt: Date.now(), status: 'reading', lastInteraction: Date.now()
          });
          if (name === 'user_progress') return Promise.resolve({
            bookId: 'test-book-id', percentage: 0, lastRead: Date.now(), completedRanges: []
          });
          return Promise.resolve(null);
        }),
        put: vi.fn()
      })),
      done: Promise.resolve()
    }))
  })),
}));

describe('ReaderView', () => {
  const mockRenderTo = vi.fn();
  const mockDisplay = vi.fn();
  const mockPrev = vi.fn();
  const mockNext = vi.fn();
  const mockRegister = vi.fn();
  const mockSelect = vi.fn();
  const mockFontSize = vi.fn();
  const mockFont = vi.fn();
  const mockAnnotations = { add: vi.fn(), remove: vi.fn() };
  const mockDefault = vi.fn();

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => { });
    vi.spyOn(console, 'error').mockImplementation(() => { });
    vi.clearAllMocks();

    // Mock epubjs instance
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ePub as any).mockReturnValue({
      renderTo: mockRenderTo.mockReturnValue({
        display: mockDisplay,
        prev: mockPrev,
        next: mockNext,
        themes: {
          register: mockRegister,
          select: mockSelect,
          fontSize: mockFontSize,
          font: mockFont,
          default: mockDefault
        },
        annotations: mockAnnotations,
        on: vi.fn(),
        off: vi.fn(),
        getContents: vi.fn(() => []),
        spread: vi.fn(),
        flow: vi.fn(),
        resize: vi.fn(),
        views: vi.fn().mockReturnValue([]),
        hooks: {
          content: {
            register: vi.fn(),
            deregister: vi.fn()
          }
        },
        manager: {
          container: {
            clientWidth: 1000,
            querySelector: vi.fn().mockReturnValue(null)
          }
        }
      }),
      ready: Promise.resolve(),
      navigation: { toc: [{ id: '1', label: 'Chapter 1', href: 'chap1.html' }] },
      loaded: {
        navigation: Promise.resolve({ toc: [{ id: '1', label: 'Chapter 1', href: 'chap1.html' }] })
      },
      locations: {
        generate: vi.fn().mockResolvedValue(['cfi1']),
        percentageFromCfi: vi.fn(() => 0.5),
        save: vi.fn(() => '["cfi1"]'),
        load: vi.fn()
      },
      spine: {
        get: vi.fn(() => ({ label: 'Chapter 1' }))
      },
      destroy: vi.fn(),
    });

    useReadingStateStore.setState({
      progress: {},
      updateLocation: vi.fn(),
      getProgress: vi.fn(),
      reset: vi.fn(),
    });

    useReaderUIStore.setState({
      isLoading: false,
      toc: [],
      immersiveMode: false,
      currentSectionTitle: null,
      currentSectionId: null,
      currentBookId: null,
      reset: vi.fn(),
      setToc: (toc) => useReaderUIStore.setState({ toc }),
      setIsLoading: (isLoading) => useReaderUIStore.setState({ isLoading }),
      setCurrentSection: (title, id) => useReaderUIStore.setState({ currentSectionTitle: title, currentSectionId: id }),
      setCurrentBookId: (id) => useReaderUIStore.setState({ currentBookId: id }),
    });

    usePreferencesStore.setState({
      currentTheme: 'light',
      fontSize: 100,
      lineHeight: 1.5,
      fontProfiles: {
        en: { fontSize: 100, lineHeight: 1.5 }
      },
      shouldForceFont: false,
      readerViewMode: 'paginated',
    });

    useTTSPlaybackStore.setState({
      isPlaying: false,
      activeCfi: null
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderComponent = (id = 'test-book-id') => {
    return render(
      <MemoryRouter initialEntries={[`/read/${id}`]}>
        <Routes>
          <Route path="/read/:id" element={<ReaderShell />} />
        </Routes>
      </MemoryRouter>
    );
  };

  it('initializes epub.js and renders book', async () => {
    renderComponent();

    await waitFor(() => {
      expect(ePub).toHaveBeenCalled();
      expect(mockRenderTo).toHaveBeenCalled();
      expect(mockDisplay).toHaveBeenCalled();
    });
  });

  it('toggles TOC', async () => {
    renderComponent();
    await waitFor(() => expect(mockRenderTo).toHaveBeenCalled());

    // Reset immersive mode to false so header buttons are visible
    act(() => {
      useReaderUIStore.setState({ immersiveMode: false });
    });

    const tocBtn = screen.getByLabelText('Table of Contents');
    fireEvent.click(tocBtn);

    await waitFor(() => {
      expect(screen.getByText('Chapter 1')).toBeInTheDocument();
    });
  });

  it('updates settings', async () => {
    renderComponent();
    await waitFor(() => expect(mockRenderTo).toHaveBeenCalled());

    // Reset immersive mode to false so header buttons are visible
    act(() => {
      useReaderUIStore.setState({ immersiveMode: false });
    });

    // Open Visual Settings (Theme, Font, etc.)
    const visualSettingsBtn = screen.getByLabelText('Visual Settings');
    fireEvent.click(visualSettingsBtn);

    // Change Theme
    const darkThemeBtn = await screen.findByLabelText('Select Dark theme');
    fireEvent.click(darkThemeBtn);

    expect(usePreferencesStore.getState().currentTheme).toBe('dark');

    // Toggle Force Theme
    // We use getByRole for switch as it might not be labeled by text directly in a way JSDOM likes with Radix
    const forceThemeSwitch = screen.getByRole('switch', { name: 'Force Theme' });
    fireEvent.click(forceThemeSwitch);

    expect(usePreferencesStore.getState().shouldForceFont).toBe(true);
  });
  it('resumes reading from stored position', async () => {
    // Set up initial reading state with per-device progress structure
    const deviceId = 'test-device';
    const storedProgress = {
      bookId: 'test-book-id',
      currentCfi: 'epubcfi(/6/4!/4/2/2)',
      percentage: 0.5,
      lastRead: Date.now(),
      completedRanges: []
    };

    useReadingStateStore.setState({
      progress: {
        'test-book-id': {
          [deviceId]: storedProgress
        }
      },
      // getProgress should return the max progress entry
      getProgress: (bookId: string) => bookId === 'test-book-id' ? storedProgress : null
    });

    renderComponent();

    await waitFor(() => {
      expect(mockDisplay).toHaveBeenCalledWith('epubcfi(/6/4!/4/2/2)');
    });
  });

  it('calls display twice when jumping to a location to correct layout shift', async () => {
    const originalRaf = window.requestAnimationFrame;
    window.requestAnimationFrame = vi.fn().mockImplementation((cb) => {
      cb(0);
      return 0;
    });

    mockDisplay.mockResolvedValue(undefined);
    renderComponent();
    await waitFor(() => expect(mockRenderTo).toHaveBeenCalled());

    act(() => {
      useReaderUIStore.setState({ immersiveMode: false });
    });

    const tocBtn = screen.getByLabelText('Table of Contents');
    fireEvent.click(tocBtn);

    const chapterBtn = await screen.findByText('Chapter 1');
    mockDisplay.mockClear();
    fireEvent.click(chapterBtn);

    // 1st call happens immediately/synchronously
    expect(mockDisplay).toHaveBeenCalledTimes(1);
    expect(mockDisplay).toHaveBeenCalledWith('chap1.html');

    // 2nd call should happen after requestAnimationFrame to correct layout shifts
    await waitFor(() => {
      expect(mockDisplay).toHaveBeenCalledTimes(2);
      expect(mockDisplay).toHaveBeenLastCalledWith('chap1.html');
    });

    window.requestAnimationFrame = originalRaf;
  });

  describe('regression: page turns leave the header alone', () => {
    it('does not re-render the header when only the shell re-renders', async () => {
      renderComponent();
      await waitFor(() => expect(mockRenderTo).toHaveBeenCalled());
      act(() => {
        useReaderUIStore.setState({ immersiveMode: false, currentSectionTitle: 'Chapter 1' });
      });
      headerRenders.mockClear();

      // The shell subscribes to the pinyin size; the header does not show it.
      act(() => {
        usePreferencesStore.setState({ pinyinSize: 133 });
      });

      expect(headerRenders).not.toHaveBeenCalled();
    });
  });
});
