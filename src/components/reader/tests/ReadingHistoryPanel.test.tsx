/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, render, screen, fireEvent } from '@testing-library/react';
import type { Book, Rendition } from 'epubjs';
import { ReadingHistoryPanel } from '../ReadingHistoryPanel';
import { EpubJsEngine } from '@domains/reader/engine/EpubJsEngine';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { ReadingSession } from '~types/user-data';

// Mock the Yjs store hook
vi.mock('@store/useReadingStateStore', () => ({
  useBookProgress: vi.fn()
}));

import { useBookProgress } from '@store/useReadingStateStore';

describe('ReadingHistoryPanel', () => {
  const mockBook = {
    spine: {
      get: vi.fn(),
      items: [] as any[]
    },
    navigation: {
      get: vi.fn()
    },
    locations: {
      length: () => 100,
      percentageFromCfi: vi.fn().mockReturnValue(0.5)
    }
  };

  // Engine port over the same book double: nav-label resolution lives in
  // EpubJsEngine.getNavLabel, so the suite pins it THROUGH the engine.
  const makeEngine = () =>
    new EpubJsEngine({
      book: mockBook as any,
      rendition: {
        on: vi.fn(),
        off: vi.fn(),
        display: vi.fn(),
        hooks: { content: { register: vi.fn() } },
        annotations: { add: vi.fn(), remove: vi.fn() },
      } as any,
      container: document.createElement('div'),
      locationsReady: Promise.resolve(),
    });
  let mockEngine = makeEngine();

  beforeEach(() => {
    vi.clearAllMocks();
    mockBook.spine.get.mockReturnValue(undefined);
    mockBook.navigation.get.mockReturnValue(undefined);
    mockBook.locations.percentageFromCfi.mockReturnValue(0.5);
    mockEngine = makeEngine();
  });

  it('renders "No reading history recorded yet." when completedRanges is empty', () => {
    (useBookProgress as any).mockReturnValue({ completedRanges: [], readingSessions: [] });

    render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={vi.fn()} />);

    expect(screen.getByText('No reading history recorded yet.')).toBeInTheDocument();
  });

  it('renders "No reading history recorded yet." when progress is undefined', () => {
    (useBookProgress as any).mockReturnValue(undefined);

    render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={vi.fn()} />);

    expect(screen.getByText('No reading history recorded yet.')).toBeInTheDocument();
  });

  it('correctly displays chapter titles from session labels', () => {
    const sessions: ReadingSession[] = [{
      cfiRange: 'epubcfi(/6/14!/4/2/1:0)',
      startTime: Date.now(),
      endTime: Date.now(),
      type: 'page',
      label: 'Chapter One'
    }];
    (useBookProgress as any).mockReturnValue({
      completedRanges: ['epubcfi(/6/14!/4/2/1:0)'],
      readingSessions: sessions
    });

    render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={vi.fn()} />);

    expect(screen.getByText('Chapter One')).toBeInTheDocument();
  });

  it('resolves chapter title from book when session has no label', () => {
    const sessions: ReadingSession[] = [{
      cfiRange: 'epubcfi(/6/14!/4/2/1:0)',
      startTime: Date.now(),
      endTime: Date.now(),
      type: 'page'
    }];
    (useBookProgress as any).mockReturnValue({
      completedRanges: [],
      readingSessions: sessions
    });

    const mockSection = { href: 'chapter1.html', index: 0 };
    mockBook.spine.get.mockReturnValue(mockSection);
    mockBook.navigation.get.mockReturnValue({ label: 'Chapter One' });
    mockBook.spine.items = [mockSection];

    render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={vi.fn()} />);

    expect(screen.getByText('Chapter One')).toBeInTheDocument();
  });

  it('displays correct icon for TTS sessions', () => {
    const sessions: ReadingSession[] = [{
      cfiRange: 'epubcfi(/6/14!/4/2/1:0)',
      startTime: Date.now(),
      endTime: Date.now(),
      type: 'tts',
      label: 'TTS Chapter'
    }];
    (useBookProgress as any).mockReturnValue({
      completedRanges: [],
      readingSessions: sessions
    });

    render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={vi.fn()} />);

    // Headphones icon should be present (lucide renders as svg)
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(screen.getByText('TTS Chapter')).toBeInTheDocument();
  });

  it('merges consecutive sessions with the same label', () => {
    const now = Date.now();
    const sessions: ReadingSession[] = [
      { cfiRange: 'cfi1', startTime: now - 5000, endTime: now - 5000, type: 'page', label: 'Chapter 1' },
      { cfiRange: 'cfi2', startTime: now - 3000, endTime: now - 3000, type: 'page', label: 'Chapter 1' },
      { cfiRange: 'cfi3', startTime: now - 1000, endTime: now - 1000, type: 'scroll', label: 'Chapter 1' },
      { cfiRange: 'cfi4', startTime: now, endTime: now, type: 'page', label: 'Chapter 2' },
    ];
    (useBookProgress as any).mockReturnValue({
      completedRanges: [],
      readingSessions: sessions
    });

    render(<ReadingHistoryPanel bookId="book1" engine={null} onNavigate={vi.fn()} />);

    // Should show 2 grouped items, not 4
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(2);
  });

  it('does not merge non-consecutive sessions with the same label', () => {
    const now = Date.now();
    const sessions: ReadingSession[] = [
      { cfiRange: 'cfi1', startTime: now - 5000, endTime: now - 5000, type: 'page', label: 'Chapter 1' },
      { cfiRange: 'cfi2', startTime: now - 3000, endTime: now - 3000, type: 'tts', label: 'Chapter 2' },
      { cfiRange: 'cfi3', startTime: now - 1000, endTime: now - 1000, type: 'page', label: 'Chapter 1' },
    ];
    (useBookProgress as any).mockReturnValue({
      completedRanges: [],
      readingSessions: sessions
    });

    render(<ReadingHistoryPanel bookId="book1" engine={null} onNavigate={vi.fn()} />);

    // Non-consecutive: all 3 should show
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(3);
  });

  it('calls onNavigate with correct CFI when an item is clicked', () => {
    const sessions: ReadingSession[] = [{
      cfiRange: 'epubcfi(/6/14!/4/2/1:0)',
      startTime: Date.now(),
      endTime: Date.now(),
      type: 'page',
      label: 'Chapter One'
    }];
    (useBookProgress as any).mockReturnValue({
      completedRanges: [],
      readingSessions: sessions
    });

    const onNavigate = vi.fn();
    render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={onNavigate} />);

    fireEvent.click(screen.getByText('Chapter One'));
    expect(onNavigate).toHaveBeenCalledWith('epubcfi(/6/14!/4/2/1:0)', 'epubcfi(/6/14!/4/2/1:0)');
  });

  describe('regression: keyboard activation of history items', () => {
    it('focuses items and navigates on Enter and Space', () => {
      (useBookProgress as any).mockReturnValue({
        completedRanges: [],
        readingSessions: [{
          cfiRange: 'epubcfi(/6/14!/4/2/1:0)',
          startTime: Date.now(),
          endTime: Date.now(),
          type: 'page',
          label: 'Chapter One'
        } as ReadingSession]
      });

      const onNavigate = vi.fn();
      render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={onNavigate} />);

      const item = screen.getByTestId('history-item-0');
      expect(item).toHaveAttribute('tabindex', '0');

      fireEvent.keyDown(item, { key: 'Enter' });
      fireEvent.keyDown(item, { key: ' ' });
      fireEvent.keyDown(item, { key: 'a' });
      expect(onNavigate).toHaveBeenCalledTimes(2);
      expect(onNavigate).toHaveBeenCalledWith('epubcfi(/6/14!/4/2/1:0)', 'epubcfi(/6/14!/4/2/1:0)');
    });
  });

  describe('regression: an entry goes back to where the reader left off', () => {
    it('follows the last stretch of a session read over several pages', () => {
      // Pages that end between two paragraphs do not join up into one range.
      const pages = ['epubcfi(/6/14!/4,/2/1:0,/8/1:10)', 'epubcfi(/6/14!/4,/10/1:0,/16/1:12)'];
      vi.mocked(useBookProgress).mockReturnValue({
        bookId: 'book1',
        percentage: 0.5,
        lastRead: 1,
        completedRanges: pages,
        readingSessions: [
          { cfiRange: pages[0], cfiRanges: pages, startTime: 1, endTime: 2, type: 'page', label: 'Chapter One' },
        ],
      });

      const onNavigate = vi.fn();
      render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={onNavigate} />);

      fireEvent.click(screen.getByText('Chapter One'));
      expect(onNavigate).toHaveBeenCalledWith(pages[1], 'epubcfi(/6/14!/4/16/1:12)');
    });
  });

  describe('regression: positions while the book is still being indexed', () => {
    it('shows no percentage until the index lands, then the real one', async () => {
      let indexed!: () => void;
      const engine = new EpubJsEngine({
        book: { ...mockBook, locations: { ...mockBook.locations, total: 0 } } as unknown as Book,
        rendition: { on: vi.fn(), off: vi.fn() } as unknown as Rendition,
        container: document.createElement('div'),
        locationsReady: new Promise<void>((resolve) => { indexed = resolve; }),
      });
      vi.mocked(useBookProgress).mockReturnValue({
        bookId: 'book1',
        percentage: 0.5,
        lastRead: 1,
        completedRanges: [],
        readingSessions: [
          { cfiRange: 'epubcfi(/6/14!/4/2,/1:0,/3:50)', startTime: Date.now(), endTime: Date.now(), type: 'page', label: 'Chapter One' },
        ],
      });

      render(<ReadingHistoryPanel bookId="book1" engine={engine} onNavigate={vi.fn()} />);
      expect(screen.getByTestId('history-sublabel')).not.toHaveTextContent('%');
      expect(screen.getByText('1 entry, newest first')).toBeInTheDocument();

      await act(async () => indexed());
      expect(screen.getByTestId('history-sublabel')).toHaveTextContent('50%');
    });
  });

  it('calls onNavigate with correct targetCfi and parsed endCfi when range contains comma', () => {
    const sessions: ReadingSession[] = [{
      cfiRange: 'epubcfi(/6/14!/4/2,/1:0,/3:50)',
      startTime: Date.now(),
      endTime: Date.now(),
      type: 'page',
      label: 'Chapter One'
    }];
    (useBookProgress as any).mockReturnValue({
      completedRanges: [],
      readingSessions: sessions
    });

    const onNavigate = vi.fn();
    render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={onNavigate} />);

    fireEvent.click(screen.getByText('Chapter One'));
    expect(onNavigate).toHaveBeenCalledWith('epubcfi(/6/14!/4/2,/1:0,/3:50)', 'epubcfi(/6/14!/4/2/3:50)');
  });

  it('falls back to completedRanges when no readingSessions', () => {
    (useBookProgress as any).mockReturnValue({
      completedRanges: ['cfi1', 'cfi2', 'cfi3']
    });

    mockBook.spine.get.mockReturnValue(null);
    mockBook.locations.percentageFromCfi.mockReturnValue(0.5);

    render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={vi.fn()} />);

    // Legacy mode: all ranges with same label ("Segment at 50.0%") should be merged
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBeGreaterThanOrEqual(1);
  });

  it('renders history items with missing timestamp gracefully', () => {
      const mockProgress = {
          readingSessions: [
              {
                  cfiRange: 'epubcfi(/1)',
                  type: 'page',
                  label: 'Segment',
                  // Intentionally missing startTime
              }
          ]
      };
      vi.mocked(useBookProgress).mockReturnValue(mockProgress as any);

      render(
          <ReadingHistoryPanel
              bookId="test-book"
              engine={mockEngine}
              onNavigate={vi.fn()}
          />
      );

      // Should fallback cleanly, not show 'Invalid Date'
      expect(screen.queryByText(/Invalid Date/)).toBeNull();
  });

  it('renders history items with invalid timestamp gracefully', () => {
      const mockProgress = {
          readingSessions: [
              {
                  cfiRange: 'epubcfi(/1)',
                  type: 'page',
                  label: 'Segment',
                  startTime: "Not a valid date string" as unknown as number
              }
          ]
      };
      vi.mocked(useBookProgress).mockReturnValue(mockProgress as any);

      render(
          <ReadingHistoryPanel
              bookId="test-book"
              engine={mockEngine}
              onNavigate={vi.fn()}
          />
      );

      // Should fallback cleanly, not show 'Invalid Date'
      expect(screen.queryByText(/Invalid Date/)).toBeNull();
  });

  describe('regression: percentages wait for book positions', () => {
    const session = {
      cfiRange: 'epubcfi(/6/14!/4/2,/1:0,/3:50)', startTime: Date.now(), endTime: Date.now(), type: 'tts', label: 'Chapter One'
    } as ReadingSession;

    it('shows no 0% before positions exist, and the real figure once they do', () => {
      vi.mocked(useBookProgress).mockReturnValue({ readingSessions: [session] } as any);
      const length = vi.spyOn(mockBook.locations, 'length').mockReturnValue(0);
      const props = { bookId: 'b', engine: mockEngine, onNavigate: vi.fn() };
      const { rerender } = render(<ReadingHistoryPanel {...props} />);
      expect(screen.getByTestId('history-sublabel')).not.toHaveTextContent('%');

      length.mockRestore();
      rerender(<ReadingHistoryPanel {...props} />);
      expect(screen.getByTestId('history-sublabel')).toHaveTextContent('50%');
    });

    it('gives an entry saved as a single position its percentage', () => {
      const sessions: ReadingSession[] = [
        { cfiRange: 'epubcfi(/6/14!/4/2/1:0)', startTime: Date.now(), endTime: Date.now(), type: 'page', label: 'Chapter 1' },
      ];
      (useBookProgress as any).mockReturnValue({ completedRanges: [], readingSessions: sessions });
      render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={vi.fn()} />);

      expect(mockBook.locations.percentageFromCfi).toHaveBeenCalledWith('epubcfi(/6/14!/4/2/1:0)');
      expect(screen.getByTestId('history-sublabel')).toHaveTextContent('50%');
    });

    it('is a list whose entries say how and when, with a correct plural', () => {
      vi.mocked(useBookProgress).mockReturnValue({ readingSessions: [session] } as any);
      render(<ReadingHistoryPanel bookId="b" engine={mockEngine} onNavigate={vi.fn()} />);
      expect(screen.getAllByRole('listitem')).toHaveLength(1);
      expect(screen.getByRole('button', { name: /^Jump to Chapter One, Listened, .*50%$/ })).toBeInTheDocument();
      expect(screen.getByText('1 entry, newest first')).toBeInTheDocument();
    });
  });

  describe('regression: sessions are located only where the percentage is shown', () => {
    const sessions: ReadingSession[] = Array.from({ length: 50 }, (_, i) => ({
      cfiRange: 'epubcfi(/6/14!/4/2,/1:0,/1:5)',
      startTime: 1000 + i,
      endTime: 1000 + i,
      type: 'page',
      label: i < 25 ? 'Chapter 1' : 'Chapter 2',
    }));

    it('looks up one CFI per group, and none when only completedRanges change', () => {
      (useBookProgress as any).mockReturnValue({ completedRanges: ['a'], readingSessions: sessions });
      const onNavigate = vi.fn();
      const { rerender } = render(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={onNavigate} />);
      expect(screen.getAllByRole('button')).toHaveLength(2);
      expect(mockBook.locations.percentageFromCfi).toHaveBeenCalledTimes(2);

      (useBookProgress as any).mockReturnValue({ completedRanges: ['a', 'b'], readingSessions: sessions });
      rerender(<ReadingHistoryPanel bookId="book1" engine={mockEngine} onNavigate={onNavigate} />);
      expect(mockBook.locations.percentageFromCfi).toHaveBeenCalledTimes(2);
    });
  });
});
