/**
 * ReaderRoute — the `/read/:id` gate.
 *
 * Boot hydration no longer reads every book's stored TOC (it is served from
 * the cover-less book index), and the reader consumes that TOC at book-load
 * time. The gate is what keeps those two facts compatible: the reader must
 * not mount until THIS book's full metadata is in the projection.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { useToastStore } from '@store/useToastStore';
import { ReaderRoute } from './ReaderRoute';

const h = vi.hoisted(() => ({
  hasFullMetadata: vi.fn<(id: string) => boolean>(),
  ensureFullMetadata: vi.fn<(id: string) => Promise<void>>(),
}));

vi.mock('../library/createLibrary', () => ({
  getLibrary: () => ({ service: { hasFullMetadata: h.hasFullMetadata, ensureFullMetadata: h.ensureFullMetadata } }),
}));

/** Stand-in for ReaderShell: records which book it mounted for. */
const mounted: string[] = [];
function FakeReader() {
  const { id } = useParams();
  const navigate = useNavigate();
  if (id && mounted[mounted.length - 1] !== id) mounted.push(id);
  return (
    <button type="button" data-testid="reader" onClick={() => navigate('/read/b2')}>
      reader:{id}
    </button>
  );
}

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/read/:id"
          element={
            <ReaderRoute fallback={<div data-testid="fallback" />}>
              <FakeReader />
            </ReaderRoute>
          }
        />
      </Routes>
    </MemoryRouter>,
  );

/** A promise the test settles by hand. */
function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  mounted.length = 0;
  h.hasFullMetadata.mockReturnValue(false);
  h.ensureFullMetadata.mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('ReaderRoute', () => {
  it('holds the reader behind the fallback until the full metadata is in', async () => {
    const read = deferred();
    h.ensureFullMetadata.mockReturnValue(read.promise);

    renderAt('/read/b1');

    expect(screen.getByTestId('fallback')).toBeInTheDocument();
    expect(screen.queryByTestId('reader')).not.toBeInTheDocument();
    expect(h.ensureFullMetadata).toHaveBeenCalledWith('b1');
    expect(mounted).toEqual([]);

    await act(async () => {
      read.resolve();
      await read.promise;
    });

    expect(screen.getByTestId('reader')).toHaveTextContent('reader:b1');
    expect(screen.queryByTestId('fallback')).not.toBeInTheDocument();
  });

  it('renders straight through — no fallback frame, no read — when the book is already full', () => {
    h.hasFullMetadata.mockReturnValue(true);

    renderAt('/read/b1');

    expect(screen.getByTestId('reader')).toHaveTextContent('reader:b1');
    expect(h.ensureFullMetadata).not.toHaveBeenCalled();
  });

  it('opens the reader anyway when the read fails (publisher TOC, never a dead route)', async () => {
    const read = deferred();
    h.ensureFullMetadata.mockReturnValue(read.promise);

    renderAt('/read/b1');
    await act(async () => {
      read.reject(new Error('idb exploded'));
      await read.promise.catch(() => undefined);
    });

    expect(screen.getByTestId('reader')).toHaveTextContent('reader:b1');
  });

  it('gates again when the route moves to another book', async () => {
    const second = deferred();
    h.ensureFullMetadata.mockImplementation((id) => (id === 'b2' ? second.promise : Promise.resolve()));

    renderAt('/read/b1');
    expect(await screen.findByTestId('reader')).toHaveTextContent('reader:b1');

    // In-reader navigation to a different book: the reader for b1 must come
    // down until b2's metadata is in, not carry on with b1's.
    await act(async () => {
      screen.getByTestId('reader').click();
    });
    expect(screen.getByTestId('fallback')).toBeInTheDocument();
    expect(screen.queryByTestId('reader')).not.toBeInTheDocument();
    expect(h.ensureFullMetadata).toHaveBeenLastCalledWith('b2');

    await act(async () => {
      second.resolve();
      await second.promise;
    });
    expect(screen.getByTestId('reader')).toHaveTextContent('reader:b2');
    expect(mounted).toEqual(['b1', 'b2']);
  });

  it('ignores a read that resolves after the route has moved on', async () => {
    const first = deferred();
    const second = deferred();
    h.ensureFullMetadata.mockImplementation((id) => (id === 'b1' ? first.promise : second.promise));

    const view = renderAt('/read/b1');
    view.unmount();

    // Settling the abandoned read must not touch the unmounted gate.
    await act(async () => {
      first.resolve();
      await first.promise;
    });
    expect(screen.queryByTestId('reader')).not.toBeInTheDocument();
  });

  describe('regression: the "Imported … Open" toast does not cover the open book', () => {
    it('clears the offer for this book, also when it arrives after the reader', async () => {
      h.hasFullMetadata.mockReturnValue(true);
      const offer = (opensBookId: string) =>
        useToastStore.getState().showToast(`Imported ${opensBookId}`, 'success', 5000, {
          label: 'common.open',
          onAction: () => {},
          opensBookId,
        });
      const shown = () => useToastStore.getState().toasts.map((t) => t.message);
      useToastStore.setState({ toasts: [] });
      offer('b1');
      offer('b2');

      renderAt('/read/b1');
      expect(shown()).toEqual(['Imported b2']);

      act(() => offer('b1'));
      expect(shown()).toEqual(['Imported b2']);
    });
  });
});
