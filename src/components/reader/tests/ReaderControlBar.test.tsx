/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ReaderControlBar — the variant ROUTER over the pill feature components.
 * Renders the REAL pills against mocked stores: the routing priorities,
 * annotation action plumbing and navigation are the unit under test.
 * Absorbs (rule 8) the sync-alert/summary assertions of the deleted
 * ui/CompassPill.test.tsx + ui/CompassPill_Accessibility.test.tsx, and
 * pins the focus-survives-morph regression (variants morph by re-render,
 * with no key={variant} remount).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { ReaderControlBar } from '../ReaderControlBar';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { FakeReaderEngine } from '@domains/reader/engine/FakeReaderEngine';
import { setActiveReaderEngine } from '@domains/reader/engine/activeEngineRegistry';
import { usePreferencesStore } from '@store/usePreferencesStore';

// Hoisted mocks for selectors
const {
  mockUseBookChrome,
  mockUseBookJoin,
  mockUseLastReadBook,
  mockUsePercentage,
  mockUseRemoteProgress,
  progressObjectSelectorCalls,
} = vi.hoisted(() => {
  return {
    mockUseBookChrome: vi.fn(),
    // The progress-joined projection. The bar must NOT reach for it — see the
    // "progress-only write" regression block.
    mockUseBookJoin: vi.fn(),
    mockUseLastReadBook: vi.fn(),
    mockUsePercentage: vi.fn(),
    mockUseRemoteProgress: vi.fn(),
    // Tripwire log for the progress-OBJECT selectors (see the mock below).
    progressObjectSelectorCalls: [] as string[],
  };
});

// Mock stores and hooks
const mockUseAnnotationStore = vi.fn();
const mockUseTTSPlaybackStore = vi.fn();
const mockUseReaderUIStore = vi.fn();
const mockUseReadingStateStore = Object.assign(vi.fn(), {
  getState: undefined as (() => unknown) | undefined,
  setState: undefined as ((state: unknown) => unknown) | undefined,
  subscribe: undefined as ((listener: unknown) => unknown) | undefined,
});
const mockUseLibraryStore = vi.fn();
const mockUseToastStore = vi.fn();
const mockUseNavigate = vi.fn();

vi.mock('@store/useAnnotationStore', () => ({
  useAnnotationStore: (selector: unknown) => mockUseAnnotationStore(selector),
}));

vi.mock('@store/useTTSPlaybackStore', () => ({
  useTTSPlaybackStore: (selector: unknown) => mockUseTTSPlaybackStore(selector),
}));

vi.mock('@store/useReaderUIStore', () => ({
  useReaderUIStore: (selector: unknown) => mockUseReaderUIStore(selector),
}));

vi.mock('@store/useReadingStateStore', () => ({
  useReadingStateStore: Object.assign(
    (selector: unknown) => mockUseReadingStateStore(selector),
    {
      getState: () => mockUseReadingStateStore.getState?.() || {},
      setState: (state: unknown) => mockUseReadingStateStore.setState?.(state),
      subscribe: (listener: unknown) => mockUseReadingStateStore.subscribe?.(listener),
    }
  ),
  useBookPercentage: (bookId: any) => mockUsePercentage(bookId),
  useCurrentDevicePercentage: (bookId: any) => mockUsePercentage(bookId),
  // Tripwire: the progress-OBJECT selector the bar must never reach for.
  // It returns a usable entry rather than throwing, so a component that calls
  // it still renders its percentage — the test then fails on the CALL, which is
  // the thing that costs a re-render, not on a crash.
  useBookProgress: (bookId: any) => {
    progressObjectSelectorCalls.push(`useBookProgress(${bookId})`);
    return {
      bookId,
      percentage: mockUsePercentage(bookId),
      currentCfi: '',
      lastRead: 0,
      completedRanges: [],
    };
  },
}));

// Mock selectors
vi.mock('@store/libraryViewStore', () => ({
  useBook: (id: any) => mockUseBookJoin(id),
  useBookChrome: (id: any) => mockUseBookChrome(id),
  useLastReadBook: () => mockUseLastReadBook(),
  useAllBooks: vi.fn(),
}));

vi.mock('@store/useLibraryStore', () => ({
  useLibraryStore: (selector: unknown) => mockUseLibraryStore(selector),
}));

vi.mock('@store/useBookStore', () => ({
  useBookStore: (selector: any) => selector({ books: { zh: { language: 'zh' } } }),
}));

vi.mock('@store/useToastStore', () => ({
  useToastStore: (selector: unknown) => mockUseToastStore(selector),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockUseNavigate,
}));

vi.mock('zustand/react/shallow', () => ({
  useShallow: (selector: any) => selector
}));

vi.mock('@hooks/useRemoteProgress', () => ({
  useRemoteProgress: (bookId: any) => mockUseRemoteProgress(bookId),
}));

vi.mock('@hooks/useSectionDuration', () => ({
  useSectionDuration: () => ({ timeRemaining: 5, progress: 50 }),
}));

vi.mock('@app/tts/useAudioCommands', () => ({
  useAudioCommands: () => ({
    play: vi.fn(),
    pause: vi.fn(),
  }),
}));

// Mock LexiconManager
vi.mock('../LexiconManager', () => ({
  LexiconManager: ({ open, onOpenChange, initialTerm }: any) => (
    open ? (
      <div data-testid="lexicon-manager-mock">
        Lexicon Manager Open: {initialTerm}
        <button onClick={() => onOpenChange(false)}>Close</button>
      </div>
    ) : <div data-testid="lexicon-manager-closed" />
  )
}));

const annotationMode = (overrides: Record<string, unknown> = {}) => ({
  mode: 'annotation',
  selection: { x: 0, y: 0, cfiRange: 'cfi', text: 'selected text' },
  ...overrides,
});

const readerUIState = (overrides: Record<string, unknown> = {}) => ({
  immersiveMode: false,
  toc: [],
  currentSectionTitle: null,
  currentSectionId: null,
  currentBookId: null,
  compass: { mode: 'idle' },
  dispatchCompass: vi.fn(),
  ...overrides,
});

describe('ReaderControlBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    progressObjectSelectorCalls.length = 0;

    // Default mocks
    mockUseBookChrome.mockReturnValue(null);
    mockUseLastReadBook.mockReturnValue(null);
    mockUsePercentage.mockReturnValue(0);
    mockUseRemoteProgress.mockReturnValue(null);

    // Default store states
    mockUseAnnotationStore.mockImplementation((selector: any) => selector({
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    }));
    mockUseTTSPlaybackStore.mockImplementation((selector: any) => selector({
      queue: [],
      isPlaying: false,
      status: 'stopped',
      currentIndex: 0,
    }));
    // Popover state lives in the ephemeral reader UI store.
    mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState()));
    mockUseReadingStateStore.mockImplementation((selector: any) => selector({ progress: {} }));
    mockUseReadingStateStore.getState = vi.fn().mockReturnValue({
      progress: {},
      getProgress: () => null
    });
    mockUseLibraryStore.mockImplementation((selector: any) => selector({ books: {} }));
    mockUseToastStore.mockImplementation((selector: any) => selector({
      showToast: vi.fn()
    }));
  });

  it('renders nothing when idle (no book, no audio, no annotations)', () => {
    const { container } = render(<ReaderControlBar />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders the annotation pill in annotation mode', () => {
    mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
      compass: annotationMode(),
    })));
    render(<ReaderControlBar />);
    expect(screen.getByTestId('compass-pill-annotation')).toBeInTheDocument();
  });

  it('renders the triage pill with its payload in audio-triage mode', () => {
    // The compass machine makes an 'audio-triage' mode without its target
    // annotation unrepresentable: audio-triage always carries the bookmark
    // it reviews.
    mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
      compass: {
        mode: 'audio-triage',
        annotation: {
          id: 'bookmark-1',
          bookId: 'book-1',
          cfiRange: 'cfi',
          text: 'bookmarked',
          type: 'audio-bookmark',
          color: 'yellow',
          created: 0,
        },
      },
    })));
    render(<ReaderControlBar />);
    expect(screen.getByTestId('compass-pill-triage')).toBeInTheDocument();
  });

  it('a live interaction outranks the sync alert (interaction > ambient)', () => {
    mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
      currentBookId: '123',
      compass: annotationMode(),
    })));
    mockUseRemoteProgress.mockReturnValue({
      deviceId: 'phone-1',
      deviceName: 'Phone',
      percentage: 0.45,
      cfi: 'epubcfi(/6/4!/4/2)',
    });
    render(<ReaderControlBar />);
    expect(screen.getByTestId('compass-pill-annotation')).toBeInTheDocument();
    expect(screen.queryByTestId('compass-pill-sync-alert')).not.toBeInTheDocument();
  });

  it('renders the active audio pill when currentBookId is present (Reader Active)', () => {
    mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
      currentSectionTitle: 'Chapter 1',
      currentBookId: '123',
    })));
    mockUseBookChrome.mockImplementation((id) => id === '123' ? { bookId: '123', title: 'Book 1' } : null);
    mockUsePercentage.mockImplementation((id) => (id === '123' ? 0.5 : 0));

    render(<ReaderControlBar />);
    expect(screen.getByTestId('compass-pill-active')).toBeInTheDocument();
    // The book progress override reaches the pill's progress underlay (50%).
    expect(screen.getByTestId('compass-pill-progress-bar')).toHaveStyle({ width: '50%' });
  });

  it('renders the compact audio pill when immersive mode is on', () => {
    mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
      immersiveMode: true,
      currentSectionTitle: 'Chapter 1',
      currentBookId: '123',
    })));
    mockUseBookChrome.mockImplementation((id) => id === '123' ? { bookId: '123', title: 'Book 1' } : null);
    mockUsePercentage.mockImplementation((id) => (id === '123' ? 0.75 : 0));

    render(<ReaderControlBar />);
    expect(screen.getByTestId('compass-pill-compact')).toBeInTheDocument();
  });

  it('renders the summary pill when on home with a last-read book (absorbed: descriptive aria-label)', () => {
    mockUseLastReadBook.mockReturnValue({ bookId: '123', id: '123', title: 'Book 123' });
    mockUsePercentage.mockImplementation((id) => (id === '123' ? 0.25 : 0));

    render(<ReaderControlBar />);

    const pill = screen.getByTestId('compass-pill-summary');
    expect(pill).toBeInTheDocument();
    expect(pill).toHaveAttribute('role', 'button');
    expect(pill).toHaveAttribute(
      'aria-label',
      'Continue reading Book 123, 25% complete',
    );
    expect(screen.getByText('25% complete')).toBeInTheDocument();
  });

  it('navigates to the book when clicking the summary pill', () => {
    mockUseLastReadBook.mockReturnValue({ bookId: '123', id: '123', title: 'Book 1' });
    mockUsePercentage.mockImplementation((id) => (id === '123' ? 0.25 : 0));

    render(<ReaderControlBar />);
    fireEvent.click(screen.getByTestId('compass-pill-summary'));
    expect(mockUseNavigate).toHaveBeenCalledWith('/read/123');
  });

  it('renders the sync-alert pill with remote-progress copy and dismisses it (absorbed)', () => {
    mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
      currentBookId: '123',
    })));
    mockUseBookChrome.mockImplementation((id) => id === '123' ? { bookId: '123', title: 'Book 1' } : null);
    mockUseRemoteProgress.mockReturnValue({
      deviceId: 'phone-1',
      deviceName: 'Phone',
      percentage: 0.45,
      cfi: 'epubcfi(/6/4!/4/2)',
    });

    render(<ReaderControlBar />);

    const pill = screen.getByTestId('compass-pill-sync-alert');
    expect(pill).toBeInTheDocument();
    expect(screen.getByText('Pick up from Phone?')).toBeInTheDocument();
    expect(screen.getByText('Jump to 45%')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Pick up from Phone?. Jump to 45%' }),
    ).toBeInTheDocument();

    // Dismiss → the alert is replaced by the active pill (priority falls through)
    fireEvent.click(screen.getByLabelText('Dismiss update'));
    expect(screen.queryByTestId('compass-pill-sync-alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('compass-pill-active')).toBeInTheDocument();
  });

  it('handles annotation actions through the real pill buttons', () => {
    const add = vi.fn();
    const dispatchCompass = vi.fn();
    const showToast = vi.fn();

    mockUseAnnotationStore.mockImplementation((selector: any) => selector({
      add,
    }));
    mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
      currentBookId: '123',
      compass: annotationMode(),
      dispatchCompass,
    })));
    mockUseToastStore.mockImplementation((selector: any) => selector({
      showToast
    }));

    render(<ReaderControlBar />);

    fireEvent.click(screen.getByTestId('popover-color-yellow'));
    expect(add).toHaveBeenCalledWith({
      type: 'highlight',
      color: 'yellow',
      bookId: '123',
      text: 'selected text',
      cfiRange: 'cfi'
    });
    expect(dispatchCompass).toHaveBeenCalledWith({ type: 'ACTION_COMMITTED' });
  });

  it('regression: stores a highlight as the book spells it under Force Traditional', async () => {
    const add = vi.fn();
    const range = document.createRange();
    const node = document.body.appendChild(document.createElement('p'));
    node.textContent = '银行';
    range.selectNodeContents(node);
    setActiveReaderEngine({ getRange: async () => range } as unknown as ReaderEngine);
    usePreferencesStore.setState({ forceTraditionalChinese: true });
    try {
      mockUseAnnotationStore.mockImplementation((selector: any) => selector({ add }));
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
        currentBookId: '123',
        compass: annotationMode({ selection: { x: 0, y: 0, cfiRange: 'cfi', text: '銀行' } }),
      })));
      render(<ReaderControlBar />);
      fireEvent.click(screen.getByTestId('popover-color-yellow'));
      await vi.waitFor(() => expect(add).toHaveBeenCalledWith(expect.objectContaining({ text: '银行', cfiRange: 'cfi' })));
    } finally {
      usePreferencesStore.setState({ forceTraditionalChinese: false });
      setActiveReaderEngine(null);
      node.remove();
    }
  });

  it('opens LexiconManager when the pronounce action is triggered', () => {
    const dispatchCompass = vi.fn();
    mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
      compass: annotationMode({ selection: { x: 0, y: 0, cfiRange: 'cfi', text: 'Desolate' } }),
      dispatchCompass,
    })));

    render(<ReaderControlBar />);

    expect(screen.queryByTestId('lexicon-manager-mock')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('popover-fix-pronunciation-button'));
    expect(screen.getByTestId('lexicon-manager-mock')).toBeInTheDocument();
    expect(dispatchCompass).toHaveBeenCalledWith({ type: 'ACTION_COMMITTED' });
  });

  describe('regression: the closed LexiconManager is not mounted', () => {
    it('renders no manager until the pronounce action opens it', () => {
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
        compass: annotationMode(),
      })));

      render(<ReaderControlBar />);

      expect(screen.queryByTestId('lexicon-manager-closed')).not.toBeInTheDocument();
      expect(screen.queryByTestId('lexicon-manager-mock')).not.toBeInTheDocument();
    });
  });

  describe('regression: focus survives the variant morph (a11y item 8)', () => {
    it('moves focus into the new pill when the focused control unmounts on morph', () => {
      // Start in annotation mode with focus on a toolbar button.
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
        currentBookId: '123',
        compass: annotationMode(),
      })));
      mockUseBookChrome.mockImplementation((id) => id === '123' ? { bookId: '123', title: 'Book 1' } : null);

      const { rerender } = render(<ReaderControlBar />);
      const copyButton = screen.getByTestId('popover-copy-button');
      copyButton.focus();
      expect(document.activeElement).toBe(copyButton);

      // Morph: interaction returns to idle → active audio pill replaces the toolbar.
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
        currentBookId: '123',
        currentSectionTitle: 'Chapter 1',
      })));
      rerender(<ReaderControlBar />);

      const pill = screen.getByTestId('compass-pill-active');
      expect(pill).toBeInTheDocument();
      // Focus did NOT fall to <body>: the router restored it into the pill.
      expect(document.activeElement).not.toBe(document.body);
      expect(pill.contains(document.activeElement)).toBe(true);
    });

    it('does NOT steal focus from a live reader-iframe selection on morph (Android drag)', () => {
      // A reader iframe holding a live, non-collapsed selection (Android
      // long-press). Focusing a pill button here would deactivate the native
      // selection and drop its drag handles.
      const iframe = document.createElement('iframe');
      document.body.appendChild(iframe);
      Object.defineProperty(iframe, 'contentWindow', {
        configurable: true,
        value: {
          getSelection: () => ({
            isCollapsed: false,
            rangeCount: 1,
            toString: () => 'Conclusion',
          }),
        },
      });

      // Start on the active audio pill with focus inside it (sets the
      // "pill had focus" flag the restore keys off).
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
        currentBookId: '123',
        currentSectionTitle: 'Chapter 1',
      })));
      mockUseBookChrome.mockImplementation((id) => id === '123' ? { bookId: '123', title: 'Book 1' } : null);

      const { rerender } = render(<ReaderControlBar />);
      // The active pill's focusable control is the center toggle (the prev/next
      // arrows are disabled while TTS is idle). Focusing it sets the router's
      // "pill had focus" flag.
      screen.getByTestId('compass-active-toggle').focus();

      // Morph: the user's selection opens the annotation toolbar.
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
        currentBookId: '123',
        compass: annotationMode({ selection: { x: 0, y: 0, cfiRange: 'cfi', text: 'Conclusion' } }),
      })));
      rerender(<ReaderControlBar />);

      const annotationPill = screen.getByTestId('compass-pill-annotation');
      expect(annotationPill).toBeInTheDocument();
      // Focus must NOT have been pulled into the new pill — the iframe keeps
      // it so the native selection stays active and draggable.
      expect(annotationPill.contains(document.activeElement)).toBe(false);

      document.body.removeChild(iframe);
    });
  });

  /**
   * perf: the bar is mounted app-wide (RootLayout), so every subscription it
   * holds costs on every route. Progress-derived subscriptions — above all
   * full `useBook` joins (reading-list scan included), whose results are a
   * NEW object on every progress write — would re-render the whole pill on
   * every page turn, and even on a background-TTS tick on the library route.
   * So the bar takes the chrome projections and plain percentage numbers.
   */
  describe('regression: a progress-only write does not re-render the control bar', () => {
    it('never subscribes to the progress-joined book projection', () => {
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
        currentSectionTitle: 'Chapter 1',
        currentBookId: '123',
      })));
      mockUseBookChrome.mockImplementation((id) => (id === '123' ? { bookId: '123', id: '123', title: 'Book 1' } : null));
      mockUsePercentage.mockImplementation((id) => (id === '123' ? 0.5 : 0));

      render(<ReaderControlBar />);

      expect(screen.getByTestId('compass-pill-active')).toBeInTheDocument();
      expect(mockUseBookJoin).not.toHaveBeenCalled();
    });

    it('reads progress as a percentage number, not a progress object', () => {
      mockUseLastReadBook.mockReturnValue({ bookId: '123', id: '123', title: 'Book 123' });
      mockUsePercentage.mockImplementation((id) => (id === '123' ? 0.25 : 0));

      render(<ReaderControlBar />);

      // The number selector is what fed the pill…
      expect(screen.getByText('25% complete')).toBeInTheDocument();
      expect(mockUsePercentage).toHaveBeenCalledWith('123');
      // …and no progress-OBJECT subscription was opened for it. Those selectors
      // hand back a fresh object on every progress write — a TTS queue tick, a
      // playback-position save, a re-relocation to the same page — so holding
      // one re-rendered this app-wide bar for values it does not draw. A number
      // is Object.is-equal instead, and the write stops at the selector.
      expect(progressObjectSelectorCalls).toEqual([]);
      expect(mockUseBookJoin).not.toHaveBeenCalled();
    });
  });

  describe('regression: clearing a note and saving removes it', () => {
    it('updates the annotation back to a plain highlight instead of ignoring the save', () => {
      const mockUpdate = vi.fn();
      const target = {
        id: 'ann-1', bookId: '123', cfiRange: 'epubcfi(/6/4!/4/2)', text: 'quote',
        type: 'note' as const, color: 'blue', note: 'old thought', created: 1,
      };
      mockUseAnnotationStore.mockImplementation((selector: any) =>
        selector({ annotations: { 'ann-1': target }, add: vi.fn(), update: mockUpdate, remove: vi.fn() }),
      );
      mockUseToastStore.mockImplementation((selector: any) => selector({ showToast: vi.fn() }));
      mockUseReaderUIStore.mockImplementation((selector: any) =>
        selector(
          readerUIState({
            currentBookId: '123',
            compass: {
              mode: 'annotation',
              selection: { x: 0, y: 0, cfiRange: target.cfiRange, text: target.text, annotationId: 'ann-1' },
            },
          }),
        ),
      );

      render(<ReaderControlBar />);
      if (!screen.queryByPlaceholderText('Add a note...')) {
        fireEvent.click(screen.getByTestId('popover-add-note-button'));
      }
      fireEvent.change(screen.getByPlaceholderText('Add a note...'), { target: { value: '' } });
      fireEvent.click(screen.getByText('Save'));

      expect(mockUpdate).toHaveBeenCalledWith('ann-1', { note: '', type: 'highlight' });
    });
  });

  describe('regression: a note of only spaces is not saved', () => {
    it('adds nothing for a new selection', () => {
      const add = vi.fn();
      mockUseAnnotationStore.mockImplementation((selector: any) => selector({ add, update: vi.fn(), remove: vi.fn() }));
      mockUseToastStore.mockImplementation((selector: any) => selector({ showToast: vi.fn() }));
      mockUseReaderUIStore.mockImplementation((selector: any) =>
        selector(readerUIState({ currentBookId: '123', compass: annotationMode() })),
      );

      render(<ReaderControlBar />);
      fireEvent.click(screen.getByTestId('popover-add-note-button'));
      fireEvent.change(screen.getByPlaceholderText('Add a note...'), { target: { value: '   ' } });
      fireEvent.click(screen.getByText('Save'));

      expect(add).not.toHaveBeenCalled();
    });
  });

  describe('regression: the close that follows a copy only closes the toolbar it was made from', () => {
    const copyThen = async (after: (rerender: () => void, show: (compass: unknown) => void) => void) => {
      const dispatchCompass = vi.fn();
      const show = (compass: unknown) =>
        mockUseReaderUIStore.mockImplementation((selector: any) =>
          selector(readerUIState({ currentBookId: '123', compass, dispatchCompass })),
        );
      mockUseAnnotationStore.mockImplementation((selector: any) => selector({}));
      mockUseToastStore.mockImplementation((selector: any) => selector({ showToast: vi.fn() }));
      show(annotationMode());
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
      vi.useFakeTimers();
      try {
        const { rerender } = render(<ReaderControlBar />);
        fireEvent.click(screen.getByTestId('popover-copy-button'));
        after(() => rerender(<ReaderControlBar />), show);
        // The copy settles first, then the timer it started runs out.
        await act(() => vi.advanceTimersByTimeAsync(0));
        await act(() => vi.advanceTimersByTimeAsync(1500));
        return dispatchCompass;
      } finally {
        vi.useRealTimers();
        vi.unstubAllGlobals();
      }
    };

    it('closes it when nothing else happened', async () => {
      expect(await copyThen(() => {})).toHaveBeenCalledWith({ type: 'ACTION_COMMITTED' });
    });

    it('leaves a note that was begun meanwhile open', async () => {
      const dispatchCompass = await copyThen(() => fireEvent.click(screen.getByTestId('popover-add-note-button')));
      expect(dispatchCompass).not.toHaveBeenCalled();
    });

    it('leaves the toolbar of a newer selection open', async () => {
      const dispatchCompass = await copyThen((rerender, show) => {
        show(annotationMode({ selection: { x: 0, y: 0, cfiRange: 'cfi-2', text: 'other text' } }));
        rerender();
      });
      expect(dispatchCompass).not.toHaveBeenCalled();
    });
  });

  describe('regression: annotation delete Undo action, SummaryPill restore gate, and pillVisible sync', () => {
    it('attaches an Undo action on annotation delete that re-adds the deleted annotation', () => {
      const mockAdd = vi.fn();
      const mockRemove = vi.fn();
      const mockShowToast = vi.fn();
      const targetAnnotation = {
        id: 'ann-1',
        bookId: '123',
        cfiRange: 'epubcfi(/6/4!/4/2)',
        text: 'highlighted quote',
        type: 'note' as const,
        color: 'blue',
        note: 'important thought',
        created: 1700000000000,
      };

      mockUseAnnotationStore.mockImplementation((selector: any) =>
        selector({
          annotations: { 'ann-1': targetAnnotation },
          add: mockAdd,
          update: vi.fn(),
          remove: mockRemove,
        }),
      );
      mockUseToastStore.mockImplementation((selector: any) => selector({ showToast: mockShowToast }));
      mockUseReaderUIStore.mockImplementation((selector: any) =>
        selector(
          readerUIState({
            currentBookId: '123',
            compass: {
              mode: 'annotation',
              selection: { x: 0, y: 0, cfiRange: targetAnnotation.cfiRange, text: targetAnnotation.text, annotationId: 'ann-1' },
            },
          }),
        ),
      );

      render(<ReaderControlBar />);
      fireEvent.click(screen.getByTestId('popover-delete-button'));

      expect(mockRemove).toHaveBeenCalledWith('ann-1');
      expect(mockShowToast).toHaveBeenCalledWith(
        'Annotation deleted',
        'success',
        5000,
        { label: 'common.undo', onAction: expect.any(Function) },
      );

      const undoAction = mockShowToast.mock.calls[0][3].onAction as () => void;
      undoAction();
      expect(mockAdd).toHaveBeenCalledWith({
        bookId: '123',
        cfiRange: targetAnnotation.cfiRange,
        text: 'highlighted quote',
        type: 'note',
        color: 'blue',
        note: 'important thought',
        created: 1700000000000,
      });
    });

    it('routes SummaryPill click to restoreBookId when last-read book is offloaded or ghost', () => {
      mockUseLastReadBook.mockReturnValue({
        bookId: 'offloaded-1',
        id: 'offloaded-1',
        title: 'Offloaded Book',
        isOffloaded: true,
        isGhost: false,
      });
      mockUsePercentage.mockReturnValue(0.4);

      render(<ReaderControlBar />);
      fireEvent.click(screen.getByTestId('compass-pill-summary'));

      expect(mockUseNavigate).toHaveBeenCalledWith('/', { state: { restoreBookId: 'offloaded-1' } });
    });

    it('reports pillVisible=true when rendering a pill and false when idle/unmounted', () => {
      const setPillVisible = vi.fn();
      mockUseReaderUIStore.mockImplementation((selector: any) =>
        selector(readerUIState({ setPillVisible })),
      );

      const idleView = render(<ReaderControlBar />);
      expect(setPillVisible).toHaveBeenCalledWith(false);
      idleView.unmount();

      setPillVisible.mockClear();
      mockUseLastReadBook.mockReturnValue({ bookId: '123', id: '123', title: 'Book 123' });
      const activeView = render(<ReaderControlBar />);
      expect(setPillVisible).toHaveBeenCalledWith(true);

      activeView.unmount();
      expect(setPillVisible).toHaveBeenLastCalledWith(false);
    });
  });

  it('regression: pills tag Chinese titles with the book language', () => {
    mockUseLastReadBook.mockReturnValue({ bookId: 'zh', id: 'zh', title: '紅樓夢' });
    const { unmount } = render(<ReaderControlBar />);
    expect(screen.getByText('紅樓夢')).toHaveAttribute('lang', 'zh');
    unmount();

    mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
      currentSectionTitle: '第一回',
      currentBookId: 'zh',
    })));
    mockUseBookChrome.mockReturnValue({ bookId: 'zh', title: '紅樓夢' });
    render(<ReaderControlBar />);
    expect(screen.getByText('第一回')).toHaveAttribute('lang', 'zh');
  });

  describe('regression: a pronunciation rule from a Chinese selection matches the spoken text', () => {
    const pronounce = (text: string) => {
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
        currentBookId: 'zh',
        compass: annotationMode({ selection: { x: 0, y: 0, cfiRange: 'cfi', text } }),
      })));
      render(<ReaderControlBar />);
      fireEvent.click(screen.getByTestId('popover-fix-pronunciation-button'));
    };

    afterEach(() => {
      setActiveReaderEngine(null);
      usePreferencesStore.setState({ forceTraditionalChinese: false });
    });

    it.each([
      ['plain text', '银行'],
      ['printed pinyin', '<ruby>银<rt>yín</rt>行<rt>háng</rt></ruby>'],
    ])('takes the term from the book, not from the Traditional display (%s)', async (_label, html) => {
      const paragraph = document.createElement('p');
      paragraph.innerHTML = html;
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const engine = new FakeReaderEngine();
      vi.spyOn(engine, 'getRange').mockResolvedValue(range);
      setActiveReaderEngine(engine);
      usePreferencesStore.setState({ forceTraditionalChinese: true });

      pronounce('銀行');

      expect(await screen.findByText(/Lexicon Manager Open: 银行/)).toBeInTheDocument();
    });

    it('drops the U+3000 paragraph indent', () => {
      pronounce('\u3000\u3000重庆\n');
      expect(screen.getByTestId('lexicon-manager-mock').textContent).toMatch(/Open: 重庆Close/);
    });
  });

  describe('regression: the page beside the compact bar takes taps', () => {
    it('only the bar itself captures the pointer', () => {
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
        immersiveMode: true, currentBookId: '123',
      })));
      render(<ReaderControlBar />);
      expect(screen.getByRole('region', { name: 'Quick actions' }).firstElementChild).not.toHaveClass('pointer-events-auto');
      expect(screen.getByTestId('compass-pill-compact')).toHaveClass('pointer-events-auto');
    });
  });

  describe('regression: failures and dismissals keep the reader informed', () => {
    it('keeps the toolbar up when audio is not ready, so the tap can be repeated', () => {
      const dispatchCompass = vi.fn();
      const showToast = vi.fn();
      mockUseToastStore.mockImplementation((selector: any) => selector({ showToast }));
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
        currentBookId: '123', compass: annotationMode(), dispatchCompass,
      })));
      render(<ReaderControlBar />);
      fireEvent.click(screen.getByTestId('popover-play-button'));
      expect(showToast).toHaveBeenCalledWith('reader.audioNotReady', 'error');
      expect(dispatchCompass).not.toHaveBeenCalled();
    });

    it('reports a failed copy when the clipboard is unavailable', async () => {
      const showToast = vi.fn();
      mockUseToastStore.mockImplementation((selector: any) => selector({ showToast }));
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({
        currentBookId: '123', compass: annotationMode(),
      })));
      vi.stubGlobal('navigator', { clipboard: undefined });
      try {
        render(<ReaderControlBar />);
        fireEvent.click(screen.getByTestId('popover-copy-button'));
        await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Failed to copy', 'error'));
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('dismissing the sync offer in one book does not hide it in another', () => {
      mockUseRemoteProgress.mockReturnValue({ deviceId: 'phone-1', deviceName: 'Phone', percentage: 0.45, cfi: 'cfi' });
      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({ currentBookId: 'a' })));
      const { rerender } = render(<ReaderControlBar />);
      fireEvent.click(screen.getByLabelText('Dismiss update'));
      expect(screen.queryByTestId('compass-pill-sync-alert')).not.toBeInTheDocument();

      mockUseReaderUIStore.mockImplementation((selector: any) => selector(readerUIState({ currentBookId: 'b' })));
      rerender(<ReaderControlBar />);
      expect(screen.getByTestId('compass-pill-sync-alert')).toBeInTheDocument();
    });

    it('says a book must be restored instead of "Continue Reading" when it is not on the device', () => {
      mockUseLastReadBook.mockReturnValue({ bookId: '1', id: '1', title: 'Away', isOffloaded: true });
      render(<ReaderControlBar />);
      expect(screen.getByText('Not on this device. Restore to continue')).toBeInTheDocument();
      expect(screen.queryByText('Continue Reading')).not.toBeInTheDocument();
    });
  });
});
