import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { ErrorBoundary } from './ErrorBoundary';

const BrokenPage = () => {
  throw new Error('this page cannot render');
};

/** Two routes, each with its own boundary, the way src/app/routes.tsx has them. */
function renderRoutes(startAt: string) {
  window.history.replaceState({}, '', startAt);
  const router = createBrowserRouter([
    { path: '/', element: <ErrorBoundary><p>The library</p></ErrorBoundary> },
    { path: '/read/:id', element: <ErrorBoundary><BrokenPage /></ErrorBoundary> },
  ]);
  render(<RouterProvider router={router} />);
  return router;
}

describe('ErrorBoundary', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
  });

  it('shows the error page, with a way back to the library, when a page fails', async () => {
    renderRoutes('/read/1');

    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload Page' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to Library' })).toBeInTheDocument();
  });

  describe('regression: the error does not stay on screen after leaving the page that failed', () => {
    it('shows the library when the user goes back to it', async () => {
      const router = renderRoutes('/');
      expect(await screen.findByText('The library')).toBeInTheDocument();
      await act(() => router.navigate('/read/1'));
      expect(await screen.findByText('Something went wrong')).toBeInTheDocument();

      await act(() => router.navigate('/'));

      expect(await screen.findByText('The library')).toBeInTheDocument();
      expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
    });
  });
});
