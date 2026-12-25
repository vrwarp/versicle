import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TTSQueue } from '../TTSQueue';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';

// Mock the store
vi.mock('@store/useTTSPlaybackStore', () => ({
  useTTSPlaybackStore: vi.fn(),
}));

const mockBook = vi.hoisted(() => ({ current: undefined as { language: string } | undefined }));
vi.mock('@store/libraryViewStore', () => ({
  useBook: () => mockBook.current,
}));

// Mock scrollIntoView
window.HTMLElement.prototype.scrollIntoView = vi.fn();

describe('TTSQueue', () => {
  it('renders "No text available" when queue is empty', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useTTSPlaybackStore as any).mockReturnValue({
      queue: [],
      currentIndex: 0,
      jumpTo: vi.fn(),
    });

    render(<TTSQueue />);
    expect(screen.getByText('No text available.')).toBeInTheDocument();
  });

  it('renders queue items correctly', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useTTSPlaybackStore as any).mockReturnValue({
      queue: [
        { text: 'First sentence', cfi: 'cfi1' },
        { text: 'Second sentence', cfi: 'cfi2' },
      ],
      currentIndex: 0,
      jumpTo: vi.fn(),
    });

    render(<TTSQueue />);
    expect(screen.getByText('First sentence')).toBeInTheDocument();
    expect(screen.getByText('Second sentence')).toBeInTheDocument();
  });

  it('highlights active item', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useTTSPlaybackStore as any).mockReturnValue({
      queue: [
        { text: 'First sentence', cfi: 'cfi1' },
        { text: 'Second sentence', cfi: 'cfi2' },
      ],
      currentIndex: 1,
      jumpTo: vi.fn(),
    });

    render(<TTSQueue />);
    const buttons = screen.getAllByRole('button');
    expect(buttons[1].className).toContain('bg-primary/20');
    expect(buttons[0].className).toContain('opacity-60');
  });
});


// ── auto-scroll regression block, with its own geometry-mock setup
// scoped below. ──
const scrollIntoViewMock = vi.fn();
let mockRects: Record<string, { top: number; bottom: number }> = {};
const CONTAINER_RECT = { top: 0, bottom: 100 };

describe('regression: TTSQueue auto-scroll follows playback (D13 absorption)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRects = {};
    scrollIntoViewMock.mockClear();
    window.HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const testId = this.getAttribute('data-testid');
      if (testId === 'tts-queue-list') {
          return { ...CONTAINER_RECT, height: 100, width: 100, left: 0, right: 100, x: 0, y: 0, toJSON: () => {} } as DOMRect;
      }
      if (testId && mockRects[testId]) {
        return {
          ...mockRects[testId],
          height: mockRects[testId].bottom - mockRects[testId].top,
          width: 100,
          left: 0,
          right: 100,
          x: 0,
          y: mockRects[testId].top,
          toJSON: () => {},
        } as DOMRect;
      }
      return { top: 1000, bottom: 1010, height: 10, width: 100, left: 0, right: 100, x: 0, y: 1000, toJSON: () => {} } as DOMRect;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Stable queue reference to avoid unwanted useEffect triggers in component
  const queue = Array(11).fill(null).map((_, i) => ({ text: `Line ${i}`, cfi: `${i}` }));

  it('scrolls when active item is visible', () => {
    mockRects['tts-queue-item-0'] = { top: 0, bottom: 10 };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useTTSPlaybackStore as any).mockReturnValue({
      queue,
      currentIndex: 0,
      jumpTo: vi.fn(),
    });

    render(<TTSQueue />);
    expect(scrollIntoViewMock).toHaveBeenCalled();
  });

  it('scrolls when previous active item was visible (following playback)', () => {
    mockRects['tts-queue-item-0'] = { top: 0, bottom: 10 };
    mockRects['tts-queue-item-1'] = { top: 110, bottom: 120 };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mockStore = (useTTSPlaybackStore as any);
    mockStore.mockReturnValue({
      queue,
      currentIndex: 0,
      jumpTo: vi.fn(),
    });

    const { rerender } = render(<TTSQueue />);
    scrollIntoViewMock.mockClear();

    mockStore.mockReturnValue({
        queue, // Same ref
        currentIndex: 1,
        jumpTo: vi.fn(),
    });

    rerender(<TTSQueue />);
    expect(scrollIntoViewMock).toHaveBeenCalled();
  });

  it('does NOT scroll when previous active item was NOT visible (scrolled away)', () => {
    mockRects['tts-queue-item-0'] = { top: -200, bottom: -190 };
    mockRects['tts-queue-item-1'] = { top: -180, bottom: -170 };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mockStore = (useTTSPlaybackStore as any);
    mockStore.mockReturnValue({
      queue,
      currentIndex: 0,
      jumpTo: vi.fn(),
    });

    const { rerender } = render(<TTSQueue />);
    scrollIntoViewMock.mockClear();

    mockStore.mockReturnValue({
        queue,
        currentIndex: 1,
        jumpTo: vi.fn(),
    });

    rerender(<TTSQueue />);
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
  });

  it('does NOT scroll when jumping to a non-visible item without previous context', () => {
    mockRects['tts-queue-item-0'] = { top: -200, bottom: -190 };
    mockRects['tts-queue-item-10'] = { top: 200, bottom: 210 };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mockStore = (useTTSPlaybackStore as any);
    mockStore.mockReturnValue({
      queue, // Same ref
      currentIndex: 0,
      jumpTo: vi.fn(),
    });

    const { rerender } = render(<TTSQueue />);
    scrollIntoViewMock.mockClear();

    mockStore.mockReturnValue({
        queue, // Same ref
        currentIndex: 10,
        jumpTo: vi.fn(),
    });

    rerender(<TTSQueue />);
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
  });

  it('Always scrolls on initial mount (index 0)', () => {
    mockRects['tts-queue-item-0'] = { top: 0, bottom: 10 };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useTTSPlaybackStore as any).mockReturnValue({
      queue,
      currentIndex: 0,
      jumpTo: vi.fn(),
    });

    render(<TTSQueue />);
    expect(scrollIntoViewMock).toHaveBeenCalled();
  });

  it('Always scrolls when index resets to 0 (new chapter)', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mockStore = (useTTSPlaybackStore as any);

    // Start at end of previous queue
    mockStore.mockReturnValue({
      queue: queue,
      currentIndex: 10,
      jumpTo: vi.fn(),
    });

    const { rerender } = render(<TTSQueue />);
    scrollIntoViewMock.mockClear();

    // Change to new queue (new ref), index 0
    const newQueue = Array(5).fill(null).map((_, i) => ({ text: `New Line ${i}`, cfi: `${i}` }));
    mockStore.mockReturnValue({
      queue: newQueue,
      currentIndex: 0,
      jumpTo: vi.fn(),
    });

    rerender(<TTSQueue />);
    expect(scrollIntoViewMock).toHaveBeenCalled();
  });
});

describe('regression: TTSQueue shows the same Chinese script as the page', () => {
  const text = '汉语学习很难。';
  const show = (language: string) => {
    mockBook.current = { language };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useTTSPlaybackStore as any).mockReturnValue({ queue: [{ text, cfi: 'c' }], currentIndex: 0 });
    render(<TTSQueue />);
  };

  afterEach(() => {
    mockBook.current = undefined;
    usePreferencesStore.setState({ forceTraditionalChinese: false });
  });

  it('shows Traditional with zh-Hant when forced on a Chinese book', async () => {
    usePreferencesStore.setState({ forceTraditionalChinese: true });
    show('zh-CN');
    const shown = await screen.findByText('漢語學習很難。');
    expect(shown).toHaveAttribute('lang', 'zh-Hant');
  });

  it('leaves the text alone when the preference is off', () => {
    show('zh');
    expect(screen.getByText(text)).toHaveAttribute('lang', 'zh');
  });

  it('leaves a non-Chinese book alone', () => {
    usePreferencesStore.setState({ forceTraditionalChinese: true });
    show('ja');
    expect(screen.getByText(text)).toHaveAttribute('lang', 'ja');
  });
});
