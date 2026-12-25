import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import React from 'react';
import { BrowserRouter } from 'react-router-dom';
import { BookCard } from './BookCard';
import { coverUrl } from '@data/covers';
import type { BookMetadata } from '~types/book';

// Mock Reading State Store
vi.mock('@store/useReadingStateStore', () => ({
  useReadingStateStore: vi.fn((selector) => {
    return selector({ progress: {} });
  }),
  useBookProgress: vi.fn(),
  useCurrentDeviceProgress: vi.fn(),
}));

// Mock Device Store
vi.mock('@store/useDeviceStore', () => ({
  useDeviceStore: vi.fn((selector) => {
    const mockState = {
      devices: {
        'test-device-id': { name: 'Current Device', platform: 'browser' },
        'other-device': { name: 'Other Device', platform: 'mobile' }
      }
    };
    return selector(mockState);
  })
}));

// Mock Device ID
vi.mock('@lib/device-id', () => ({
  getDeviceId: () => 'test-device-id'
}));

// Mock UI DropdownMenu to avoid Radix issues in JSDOM
vi.mock('../ui/DropdownMenu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({ children, onClick, ...props }: { children: React.ReactNode; onClick?: () => void; [key: string]: unknown }) => (
    <div
      onClick={onClick}
      {...props}
    >
      {children}
    </div>
  ),
  DropdownMenuSeparator: () => <div />,
  DropdownMenuSub: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSubTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSubContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

describe('BookCard', () => {
  const mockBook: BookMetadata = {
    id: '1',
    title: 'Test Title',
    author: 'Test Author',
    description: 'Test Description',
    addedAt: 1234567890,
    coverBlob: new Blob(['mock-image'], { type: 'image/jpeg' }),
  };

  const mockOnDelete = vi.fn();
  const mockOnOffload = vi.fn();
  const mockOnRestore = vi.fn();
  const mockOnOpen = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();

    // Polyfill PointerEvent for Radix UI if needed
    if (!window.PointerEvent) {
      // @ts-expect-error - Polyfill for JSDOM
      window.PointerEvent = class PointerEvent extends MouseEvent { };
    }

    // Polyfill ResizeObserver for Radix UI
    global.ResizeObserver = class ResizeObserver {
      observe() { }
      unobserve() { }
      disconnect() { }
    };

    // Mock navigator.serviceWorker.controller so that coverUrl is returned
    // instead of fallback URL.createObjectURL(blob)
    Object.defineProperty(navigator, 'serviceWorker', {
      writable: true,
      configurable: true,
      value: {
        controller: {},
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  const renderWithRouter = (ui: React.ReactElement) => {
    return render(<BrowserRouter>{ui}</BrowserRouter>);
  };

  const renderCard = (book = mockBook) => {
    return renderWithRouter(
      <BookCard
        book={book}
        onOpen={mockOnOpen}
        onDelete={mockOnDelete}
        onOffload={mockOnOffload}
        onRestore={mockOnRestore}
      />
    );
  };

  it('should render book info', () => {
    renderCard();

    expect(screen.getByRole('button', { name: 'Test Title' })).toBeInTheDocument();
    expect(screen.getByText('Test Author')).toBeInTheDocument();
  });

  it('should render cover image if blob is present', () => {
    renderCard();

    const img = screen.getByRole('img');
    expect(img).toHaveAttribute('src', coverUrl(mockBook.id));
    expect(img).toHaveAttribute('alt', 'Cover of Test Title');
  });

  it('should render placeholder if no cover blob', () => {
    const bookWithoutCover = { ...mockBook, coverBlob: undefined };
    renderCard(bookWithoutCover);

    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText('Aa')).toBeInTheDocument();
  });

  it('should mark an offloaded book as not on this device', () => {
    const offloadedBook = { ...mockBook, isOffloaded: true };
    renderCard(offloadedBook);

    const overlay = screen.getByTestId('offloaded-overlay');
    expect(overlay).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test Title' })).toHaveAccessibleDescription('Not on this device');
  });

  it('should render progress bar when progress > 0', () => {
    const bookWithProgress = { ...mockBook, progress: 0.45 };
    renderCard(bookWithProgress);

    const progressBar = screen.getByTestId('progress-bar');
    expect(progressBar).toBeInTheDocument();
    expect(progressBar).toHaveStyle({ width: '45%' });

    const progressContainer = screen.getByRole('progressbar');
    expect(progressContainer).toBeInTheDocument();
    expect(progressContainer).toHaveAttribute('aria-valuenow', '45');
  });

  it('should not render progress bar when progress is 0', () => {
    const bookWithZeroProgress = { ...mockBook, progress: 0 };
    renderCard(bookWithZeroProgress);
    expect(screen.queryByTestId('progress-bar')).not.toBeInTheDocument();
  });

  it('should have accessibility attributes', () => {
    renderCard();

    fireEvent.click(screen.getByRole('button', { name: 'Test Title' }));
    expect(mockOnOpen).toHaveBeenCalledWith(mockBook);
    expect(screen.getByTestId('book-context-menu-trigger')).toHaveAccessibleName('Options for Test Title');
  });

  describe('regression: the menu of a book with no file on this device offers a restore', () => {
    it('shows Restore, not Remove Download, for a ghost book', () => {
      renderWithRouter(
        <BookCard
          book={mockBook}
          isGhostBook
          onOpen={mockOnOpen}
          onDelete={mockOnDelete}
          onOffload={mockOnOffload}
          onRestore={mockOnRestore}
        />
      );

      expect(screen.queryByTestId('menu-offload')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('menu-restore'));
      expect(mockOnRestore).toHaveBeenCalledWith(mockBook);
      expect(mockOnOpen).not.toHaveBeenCalled();
    });
  });

  it('should trigger onDelete when delete menu item is clicked', async () => {
    renderCard();

    const deleteButton = screen.getByTestId('menu-delete');

    await act(async () => {
      fireEvent.click(deleteButton);
    });

    expect(mockOnDelete).toHaveBeenCalledWith(mockBook);
  });

  describe('regression: the card is not a button wrapped around other buttons', () => {
    it('keeps the menu trigger outside the control that opens the book', () => {
      renderCard();
      const trigger = screen.getByTestId('book-context-menu-trigger');
      expect(trigger.parentElement?.closest('button, [role="button"]')).toBeNull();
      fireEvent.click(trigger);
      expect(mockOnOpen).not.toHaveBeenCalled();
    });
  });

  describe('regression: the menu only offers what works for a book without its file', () => {
    it('offers a restore, and neither Open nor Remove download, for a ghost book', () => {
      renderWithRouter(
        <BookCard
          book={mockBook}
          isGhostBook
          onOpen={mockOnOpen}
          onDelete={mockOnDelete}
          onOffload={mockOnOffload}
          onRestore={mockOnRestore}
        />
      );
      expect(screen.queryByText('Open')).not.toBeInTheDocument();
      expect(screen.queryByTestId('menu-offload')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('menu-restore'));
      expect(mockOnRestore).toHaveBeenCalledWith(mockBook);
    });
  });

  describe('regression: a session on another device says how long ago it was', () => {
    it('shows days, not a bare time of day', () => {
      const book = {
        ...mockBook,
        allProgress: { 'other-device': { bookId: mockBook.id, percentage: 0.4, currentCfi: '/2', lastRead: Date.now() - 3 * 86_400_000, completedRanges: [] } },
      };
      renderWithRouter(
        <BookCard
          book={book}
          onOpen={mockOnOpen}
          onDelete={mockOnDelete}
          onOffload={mockOnOffload}
          onRestore={mockOnRestore}
          onResume={vi.fn()}
        />
      );
      expect(screen.getByText(/40% • 3d ago/)).toBeInTheDocument();
    });
  });
});

describe('regression: reading time on a Chinese book card', () => {
  it('counts Chinese characters at a Chinese reading rate', () => {
    const book: BookMetadata = { id: 'zh', title: '活着', author: '余华', addedAt: 0, totalChars: 9000, language: 'zh-TW' };
    render(
      <BrowserRouter>
        <BookCard book={book} onOpen={vi.fn()} onDelete={vi.fn()} onOffload={vi.fn()} onRestore={vi.fn()} />
      </BrowserRouter>
    );
    expect(screen.getByText('30m read')).toBeInTheDocument();
  });
});
