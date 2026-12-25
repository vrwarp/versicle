import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ErrorBoundary } from './ErrorBoundary';

function Crash({ message }: { message: string }): never {
  throw new Error(message);
}

describe('ErrorBoundary', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
  });

  describe('regression: a crashed page is not a dead end', () => {
    it('drops the error when the reader moves to another page', () => {
      const { rerender } = render(
        <ErrorBoundary resetKey="/read/1"><Crash message="boom" /></ErrorBoundary>,
      );
      expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');

      rerender(<ErrorBoundary resetKey="/"><p>Library</p></ErrorBoundary>);
      expect(screen.getByText('Library')).toBeInTheDocument();
    });

    it('does not retry a page that fails as soon as it is opened', () => {
      const caught = vi.spyOn(ErrorBoundary.prototype, 'componentDidCatch');
      const { rerender } = render(<ErrorBoundary resetKey="/"><p>Library</p></ErrorBoundary>);
      rerender(<ErrorBoundary resetKey="/read/1"><Crash message="boom" /></ErrorBoundary>);
      expect(caught).toHaveBeenCalledTimes(1);
      caught.mockRestore();
    });

    it('offers the library, except on the library itself', () => {
      window.history.replaceState({}, '', '/read/1');
      const { unmount } = render(<ErrorBoundary><Crash message="boom" /></ErrorBoundary>);
      expect(screen.getByRole('link', { name: 'Go to library' })).toHaveAttribute('href', '/');
      unmount();

      window.history.replaceState({}, '', '/');
      render(<ErrorBoundary><Crash message="boom" /></ErrorBoundary>);
      expect(screen.queryByRole('link', { name: 'Go to library' })).toBeNull();
    });

    it('blames the connection when the page code could not be downloaded', () => {
      render(
        <ErrorBoundary>
          <Crash message="Failed to fetch dynamically imported module: /assets/x.js" />
        </ErrorBoundary>,
      );
      expect(screen.getByRole('alert')).toHaveTextContent('Check your connection');
    });
  });
});
