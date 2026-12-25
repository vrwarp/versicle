import { act, render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TTSQueue } from '../TTSQueue';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';

vi.mock('@app/tts/useAudioCommands', () => ({
  useAudioCommands: () => ({ jumpTo: vi.fn() }),
}));

type Playback = Pick<ReturnType<typeof useTTSPlaybackStore.getState>, 'queue' | 'currentIndex'>;
/** What the engine mirror writes. */
const setPlayback = (state: Partial<Playback>) => act(() => useTTSPlaybackStore.setState(state));

// Mock scrollIntoView
window.HTMLElement.prototype.scrollIntoView = vi.fn();

describe('TTSQueue', () => {
  it('renders "No text available" when queue is empty', () => {
    setPlayback({
      queue: [],
      currentIndex: 0,
    });

    render(<TTSQueue />);
    expect(screen.getByText('No text available.')).toBeInTheDocument();
  });

  it('renders queue items correctly', () => {
    setPlayback({
      queue: [
        { text: 'First sentence', cfi: 'cfi1' },
        { text: 'Second sentence', cfi: 'cfi2' },
      ],
      currentIndex: 0,
    });

    render(<TTSQueue />);
    expect(screen.getByText('First sentence')).toBeInTheDocument();
    expect(screen.getByText('Second sentence')).toBeInTheDocument();
  });

  it('highlights active item', () => {
    setPlayback({
      queue: [
        { text: 'First sentence', cfi: 'cfi1' },
        { text: 'Second sentence', cfi: 'cfi2' },
      ],
      currentIndex: 1,
    });

    render(<TTSQueue />);
    const buttons = screen.getAllByRole('button');
    expect(buttons[1].className).toContain('bg-primary/20');
    expect(buttons[0].className).toContain('opacity-60');
    expect(buttons[1]).toHaveAttribute('aria-current', 'true');
    expect(buttons[0]).not.toHaveAttribute('aria-current');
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

    setPlayback({
      queue,
      currentIndex: 0,
    });

    render(<TTSQueue />);
    expect(scrollIntoViewMock).toHaveBeenCalled();
  });

  it('scrolls when previous active item was visible (following playback)', () => {
    mockRects['tts-queue-item-0'] = { top: 0, bottom: 10 };
    mockRects['tts-queue-item-1'] = { top: 110, bottom: 120 };

    setPlayback({
      queue,
      currentIndex: 0,
    });

    render(<TTSQueue />);
    scrollIntoViewMock.mockClear();

    setPlayback({
        queue, // Same ref
        currentIndex: 1,
    });

    expect(scrollIntoViewMock).toHaveBeenCalled();
  });

  it('does NOT scroll when previous active item was NOT visible (scrolled away)', () => {
    mockRects['tts-queue-item-0'] = { top: -200, bottom: -190 };
    mockRects['tts-queue-item-1'] = { top: -180, bottom: -170 };

    setPlayback({
      queue,
      currentIndex: 0,
    });

    render(<TTSQueue />);
    scrollIntoViewMock.mockClear();

    setPlayback({
        queue,
        currentIndex: 1,
    });

    expect(scrollIntoViewMock).not.toHaveBeenCalled();
  });

  it('does NOT scroll when jumping to a non-visible item without previous context', () => {
    mockRects['tts-queue-item-0'] = { top: -200, bottom: -190 };
    mockRects['tts-queue-item-10'] = { top: 200, bottom: 210 };

    setPlayback({
      queue, // Same ref
      currentIndex: 0,
    });

    render(<TTSQueue />);
    scrollIntoViewMock.mockClear();

    setPlayback({
        queue, // Same ref
        currentIndex: 10,
    });

    expect(scrollIntoViewMock).not.toHaveBeenCalled();
  });

  it('Always scrolls on initial mount (index 0)', () => {
    mockRects['tts-queue-item-0'] = { top: 0, bottom: 10 };

    setPlayback({
      queue,
      currentIndex: 0,
    });

    render(<TTSQueue />);
    expect(scrollIntoViewMock).toHaveBeenCalled();
  });

  it('Always scrolls when index resets to 0 (new chapter)', () => {

    // Start at end of previous queue
    setPlayback({
      queue: queue,
      currentIndex: 10,
    });

    render(<TTSQueue />);
    scrollIntoViewMock.mockClear();

    // Change to new queue (new ref), index 0
    const newQueue = Array(5).fill(null).map((_, i) => ({ text: `New Line ${i}`, cfi: `${i}` }));
    setPlayback({
      queue: newQueue,
      currentIndex: 0,
    });

    expect(scrollIntoViewMock).toHaveBeenCalled();
  });
});

describe('regression: follow-scroll across queue updates', () => {
  const section = (name: string) => [0, 1, 2].map((i) => ({ text: `${name} ${i}`, cfi: `${name}-${i}` }));

  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;
    setPlayback({ queue: section('one'), currentIndex: 0 });
  });

  it('scrolls to the current sentence of a new section at the same index', () => {
    render(<TTSQueue />);
    scrollIntoViewMock.mockClear();
    setPlayback({ queue: section('two') });
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
  });

  it('leaves a scrolled-away list alone when only skip flags change', () => {
    render(<TTSQueue />);
    setPlayback({ currentIndex: 1 });
    // The user scrolls away: no item intersects the list any more.
    const list = screen.getByTestId('tts-queue-list');
    list.getBoundingClientRect = () => ({ top: 1000, bottom: 2000 }) as DOMRect;
    scrollIntoViewMock.mockClear();
    setPlayback({ queue: section('one').map((item, i) => ({ ...item, isSkipped: i === 0 })) });
    setPlayback({ currentIndex: 2 });
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
  });
});
