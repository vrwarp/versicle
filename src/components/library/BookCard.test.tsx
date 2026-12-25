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

    expect(screen.getByText('Test Title')).toBeInTheDocument();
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

  it('should render offloaded overlay with accessibility attributes', () => {
    const offloadedBook = { ...mockBook, isOffloaded: true };
    renderCard(offloadedBook);

    const overlay = screen.getByTestId('offloaded-overlay');
    expect(overlay).toBeInTheDocument();
    expect(overlay).toHaveAttribute('title', 'Offloaded - Click to restore');
    expect(screen.getByText('Offloaded')).toHaveClass('sr-only');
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

    const card = screen.getByTestId(`book-card-${mockBook.id}`);
    expect(card).toHaveAttribute('role', 'button');
    expect(card).toHaveAttribute('tabIndex', '0');

    // Check for the menu trigger instead of the mocked menu
    expect(screen.getByTestId('book-context-menu-trigger')).toBeInTheDocument();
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
});
