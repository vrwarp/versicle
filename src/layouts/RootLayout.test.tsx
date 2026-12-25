import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { useLibraryStore } from '@store/useLibraryStore';
import { useBookStore } from '@store/useBookStore';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { autoResetStores } from '@test/harness';
import { RootLayout } from './RootLayout';

vi.mock('@components/reader/ReaderControlBar', () => ({ ReaderControlBar: () => null }));
vi.mock('@components/BackNavigationManager', () => ({ BackNavigationManager: () => null }));
vi.mock('@components/sync/SyncToastPropagator', () => ({ SyncToastPropagator: () => null }));

function renderAt(path: string) {
  const router = createMemoryRouter(
    [{ path: '/', element: <RootLayout />, children: [{ path: '*', element: null }] }],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('RootLayout', () => {
  autoResetStores(useLibraryStore, useBookStore, usePreferencesStore);
  beforeEach(() => localStorage.clear());

  describe('regression: the browser tab names what is open', () => {
    it('follows the page and falls back to the app name', async () => {
      const router = renderAt('/notes');
      expect(document.title).toBe('Notes – Versicle');
      await act(() => router.navigate('/settings/sync'));
      expect(document.title).toBe('Settings – Versicle');
      await act(() => router.navigate('/read/unknown'));
      expect(document.title).toBe('Versicle');
    });

    it('names the open book, also with settings open over it', async () => {
      useBookStore.setState({
        books: { b1: { bookId: 'b1', title: 'Middlemarch', author: 'George Eliot' } },
      } as unknown as Partial<ReturnType<typeof useBookStore.getState>>);
      const router = renderAt('/read/b1');
      expect(document.title).toBe('Middlemarch – Versicle');
      await act(() => router.navigate('/read/b1/settings/general'));
      expect(document.title).toBe('Middlemarch – Versicle');
    });
  });

  describe('regression: the next start screen uses the chosen theme', () => {
    it('keeps a copy of the theme for index.html to read', () => {
      renderAt('/');
      act(() => usePreferencesStore.setState({ currentTheme: 'dark' }));
      expect(localStorage.getItem('versicle-theme')).toBe('dark');
    });
  });
});
