/**
 * libraryViewStore hook suite — runs against the REAL input stores per the
 * harness philosophy.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useAllBooks, useLastReadBookId, useLastReadBook, useBook } from './libraryViewStore';
import { useLibraryStore } from './useLibraryStore';
import { useBookStore } from './useBookStore';
import { useReadingStateStore } from './useReadingStateStore';
import { useReadingListStore } from './useReadingListStore';
import { useLocalHistoryStore } from './useLocalHistoryStore';
import type { UserInventoryItem, UserProgress, ReadingListEntry } from '~types/user-data';
import { makeBookMetadata, makeInventoryItem } from '@test/harness';
import { getDeviceId } from '@lib/device-id';
import { parseCoverPath } from '@data/covers';
import { generateMatchKey, generateWorkKey } from '@lib/entity-resolution';

// Mock device ID (deterministic resolution)
vi.mock('@lib/device-id', () => ({
  getDeviceId: vi.fn(),
}));

// The real key derivation, counted.
vi.mock('@lib/entity-resolution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/entity-resolution')>();
  return { ...actual, generateMatchKey: vi.fn(actual.generateMatchKey), generateWorkKey: vi.fn(actual.generateWorkKey) };
});

const seedBooks = (books: Record<string, UserInventoryItem>) => {
  act(() => {
    useBookStore.setState({ books });
  });
};

const seedProgress = (progress: Record<string, Record<string, UserProgress>>) => {
  act(() => {
    useReadingStateStore.setState({ progress });
  });
};

const seedEntries = (entries: Record<string, ReadingListEntry>) => {
  act(() => {
    useReadingListStore.setState({ entries });
  });
};

const entry = (overrides: Partial<ReadingListEntry> & Pick<ReadingListEntry, 'filename'>): ReadingListEntry => ({
  title: overrides.filename,
  author: 'Author',
  percentage: 0,
  lastUpdated: 1,
  ...overrides,
});

const progressOf = (percentage: number, lastRead = 100, currentCfi?: string): UserProgress => ({
  bookId: 'irrelevant',
  percentage,
  lastRead,
  currentCfi,
  completedRanges: [],
});

describe('selectors', () => {
  beforeEach(() => {
    vi.mocked(getDeviceId).mockReturnValue('device-1');
    act(() => {
      useBookStore.setState({ books: {} });
      useLibraryStore.setState({ staticMetadata: {}, offloadedBookIds: new Set() });
      useReadingStateStore.setState({ progress: {} });
      useReadingListStore.setState({ entries: {} });
    });
  });

  describe('useAllBooks', () => {
    it('should prioritize customTitle from Yjs over static metadata', () => {
      seedBooks({
        b1: makeInventoryItem({ bookId: 'b1', title: 'Snapshot Title', customTitle: 'Custom Title' }),
      });
      act(() => {
        useLibraryStore.getState().setStaticMetadata('b1', makeBookMetadata({ id: 'b1', title: 'Static Title' }));
      });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].title).toBe('Custom Title');
    });

    it('should fallback to static metadata title if customTitle is missing', () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1', title: 'Snapshot Title' }) });
      act(() => {
        useLibraryStore.getState().setStaticMetadata('b1', makeBookMetadata({ id: 'b1', title: 'Static Title' }));
      });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].title).toBe('Static Title');
    });

    it('should fallback to reading list progress if device progress is missing', () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1', sourceFilename: 'book.epub' }) });
      seedEntries({ 'book.epub': entry({ filename: 'book.epub', percentage: 0.42, lastUpdated: 777 }) });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].progress).toBe(0.42);
      expect(result.current[0].lastRead).toBe(777);
    });

    it('regression: the bookId FK join wins even when filename and fuzzy keys diverge (Phase 7 §D)', () => {
      seedBooks({
        b1: makeInventoryItem({ bookId: 'b1', title: 'Completely Different', author: 'Nobody', sourceFilename: 'renamed.epub' }),
      });
      seedEntries({
        'original.epub': entry({
          filename: 'original.epub',
          title: 'Unrelated Title',
          author: 'Unrelated Author',
          percentage: 0.9,
          bookId: 'b1',
        }),
      });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].progress).toBe(0.9);
      expect(result.current[0].readingListEntry?.filename).toBe('original.epub');
    });

    it('regression: duplicate reading-list entries for one bookId resolve first-wins, like useBook', () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1', title: 'Some Title', author: 'Someone' }) });
      seedEntries({
        'first.epub': entry({ filename: 'first.epub', title: 'X', author: 'Y', percentage: 0.3, bookId: 'b1' }),
        'second.epub': entry({ filename: 'second.epub', title: 'Z', author: 'W', percentage: 0.6, bookId: 'b1' }),
      });

      const { result: all } = renderHook(() => useAllBooks());
      const { result: single } = renderHook(() => useBook('b1'));
      expect(all.current[0].readingListEntry?.filename).toBe('first.epub');
      expect(single.current?.progress).toBe(all.current[0].progress);
    });

    it('should fallback to title/author matching for reading list progress if sourceFilename is missing', () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1', title: 'Moby Dick', author: 'Melville' }) });
      seedEntries({
        'moby.epub': entry({ filename: 'moby.epub', title: 'Moby Dick', author: 'Melville', percentage: 0.3 }),
      });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].progress).toBe(0.3);
    });

    it('should match reading list entry when book title has file extension stripped during normalization', () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1', title: 'Moby Dick.epub', author: 'Melville' }) });
      seedEntries({
        'm.epub': entry({ filename: 'm.epub', title: 'Moby Dick', author: 'Melville', percentage: 0.25 }),
      });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].progress).toBe(0.25);
    });

    it('should match reading list entry when title uses underscores instead of spaces', () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1', title: 'Moby_Dick', author: 'Melville' }) });
      seedEntries({
        'm.epub': entry({ filename: 'm.epub', title: 'Moby Dick', author: 'Melville', percentage: 0.5 }),
      });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].progress).toBe(0.5);
    });

    it('should match reading list entry when title has bracketed edition metadata', () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1', title: 'Moby Dick [Deluxe Edition]', author: 'Melville' }) });
      seedEntries({
        'm.epub': entry({ filename: 'm.epub', title: 'Moby Dick', author: 'Melville', percentage: 0.6 }),
      });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].progress).toBe(0.6);
    });

    it('should match reading list entry when book has title but no author', () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1', title: 'Moby Dick', author: '' }) });
      seedEntries({
        'm.epub': entry({ filename: 'm.epub', title: 'Moby Dick', author: '', percentage: 0.7 }),
      });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].progress).toBe(0.7);
    });

    // `await act(async …)` throughout: the projection rebuilds on a
    // microtask (one flush per task, not one per input notification),
    // so the assertions have to let that microtask run.
    it('should maintain object reference stability for unchanged books when progress updates', async () => {
      seedBooks({
        'book-a': makeInventoryItem({ bookId: 'book-a', title: 'Book A', lastInteraction: 100 }),
        'book-b': makeInventoryItem({ bookId: 'book-b', title: 'Book B', lastInteraction: 100 }),
      });
      seedProgress({
        'book-a': { 'device-1': progressOf(0, 100) },
        'book-b': { 'device-1': progressOf(0, 100) },
      });

      const { result } = renderHook(() => useAllBooks());
      const firstRender = result.current;
      const bookA_v1 = firstRender.find((b) => b.id === 'book-a');
      const bookB_v1 = firstRender.find((b) => b.id === 'book-b');
      expect(bookA_v1).toBeDefined();
      expect(bookB_v1).toBeDefined();

      await act(async () => {
        useReadingStateStore.setState((state) => ({
          progress: { ...state.progress, 'book-a': { 'device-1': progressOf(0.5, 200) } },
        }));
      });

      const secondRender = result.current;
      const bookA_v2 = secondRender.find((b) => b.id === 'book-a');
      const bookB_v2 = secondRender.find((b) => b.id === 'book-b');

      expect(bookA_v2?.progress).toBe(0.5);
      expect(bookA_v2).not.toBe(bookA_v1);
      // Book B did NOT change, must be the SAME object reference (the
      // per-book memoization).
      expect(bookB_v2?.progress).toBe(0);
      expect(bookB_v2).toBe(bookB_v1);
    });

    it('should maintain object reference stability for unchanged books when another book is updated in inventory', async () => {
      const bookA = makeInventoryItem({ bookId: 'book-a', title: 'Book A', lastInteraction: 100 });
      const bookB = makeInventoryItem({ bookId: 'book-b', title: 'Book B', lastInteraction: 100 });
      seedBooks({ 'book-a': bookA, 'book-b': bookB });

      const { result } = renderHook(() => useAllBooks());
      const firstRender = result.current;
      const bookB_v1 = firstRender.find((b) => b.id === 'book-b');

      await act(async () => {
        useBookStore.setState({
          books: {
            'book-a': { ...bookA, title: 'Book A Updated', lastInteraction: 200 },
            'book-b': bookB, // SAME reference
          },
        });
      });

      const secondRender = result.current;
      const bookA_v2 = secondRender.find((b) => b.id === 'book-a');
      const bookB_v2 = secondRender.find((b) => b.id === 'book-b');

      expect(bookA_v2?.title).toBe('Book A Updated');
      // Book B kept its store reference → same result reference (WeakMap phase-1 cache).
      expect(bookB_v2).toBe(bookB_v1);
    });

    it('should rebuild cache when staticMetadata dependencies change, avoiding stale cache reads', async () => {
      seedBooks({ 'book-a': makeInventoryItem({ bookId: 'book-a', title: 'Book A', lastInteraction: 100 }) });

      const { result } = renderHook(() => useAllBooks());
      const bookA_v1 = result.current.find((b) => b.id === 'book-a');
      expect(bookA_v1?.title).toBe('Book A');

      await act(async () => {
        useLibraryStore.getState().setStaticMetadata('book-a', makeBookMetadata({ id: 'book-a', title: 'Book A - Static Meta' }));
      });

      const bookA_v2 = result.current.find((b) => b.id === 'book-a');
      expect(bookA_v2?.title).toBe('Book A - Static Meta');
      expect(bookA_v2).not.toBe(bookA_v1);
    });

    it('should not recreate the result when nothing changed (render predictability)', () => {
      seedBooks({ 'book-a': makeInventoryItem({ bookId: 'book-a', title: 'Book A', lastInteraction: 100 }) });

      const { result, rerender } = renderHook(() => useAllBooks());
      const firstRender = result.current;

      // Force a re-render without changing ANY dependencies. The derived
      // store's state is untouched, so identity MUST hold (no React cache
      // semantics involved at all).
      rerender();

      const secondRender = result.current;
      expect(firstRender).toStrictEqual(secondRender);
      expect(firstRender).toBe(secondRender);
      expect(firstRender[0]).toBe(secondRender[0]);
    });
  });

  /**
   * perf (P-mem): cover thumbnails are served by the service worker straight
   * from IndexedDB, so the merged metadata carries no Blob per book while the
   * page is SW controlled (app/repositories/BookRepository). The projection
   * must still emit the SW route — it reads `hasCover`, not the presence of
   * the bytes.
   */
  describe('regression: the reading-list join survives a changed title/author derivation', () => {
    const joined = (book: Partial<UserInventoryItem>, statics: { title: string; author: string } | null, listed: { title: string; author: string; bookId?: string }) => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1', sourceFilename: undefined, ...book }) });
      act(() => {
        useLibraryStore.setState({ staticMetadata: statics ? { b1: makeBookMetadata({ id: 'b1', ...statics }) } : {} });
      });
      seedEntries({ 'listed.epub': entry({ filename: 'listed.epub', percentage: 0.4, ...listed }) });
      const { result: all } = renderHook(() => useAllBooks());
      const { result: one } = renderHook(() => useBook('b1'));
      // The library card and the reader must agree.
      expect(one.current?.progress).toBe(all.current[0].progress);
      return all.current[0].progress;
    };
    const before = { title: 'The Tide', author: 'Marsh, Ada' };
    const after = { title: 'The Tide', author: 'Ada Marsh and Bo Quill' };

    it('an entry with the old strings joins a book showing the new ones, and the reverse', () => {
      expect(joined(after, after, before)).toBe(0.4);
      expect(joined(before, null, after)).toBe(0.4);
    });

    it('the synced snapshot still matches when this device derives another title', () => {
      const old = { title: 'Harbor', author: 'Ada Marsh' };
      expect(joined(old, { title: 'Harbor: Neap', author: 'Ada Marsh' }, old)).toBe(0.4);
    });

    it('joins neither another author nor an entry that belongs to another book', () => {
      expect(joined(after, after, { title: 'The Tide', author: 'Bo Quill' })).toBe(0);
      expect(joined(after, after, { ...before, bookId: 'b2' })).toBe(0);
    });
  });

  describe('regression: a metadata or offload write moves only the rows it names', () => {
    const seedTwo = () => {
      seedBooks({
        b1: makeInventoryItem({ bookId: 'b1', title: 'One', lastInteraction: 2 }),
        b2: makeInventoryItem({ bookId: 'b2', title: 'Two', lastInteraction: 1 }),
      });
    };

    it('hydrating one book keeps every other row', async () => {
      seedTwo();
      const { result } = renderHook(() => useAllBooks());
      const [one, two] = result.current;

      await act(async () =>
        useLibraryStore.getState().setStaticMetadata('b2', makeBookMetadata({ id: 'b2', title: 'Hydrated' })),
      );

      expect(result.current[1].title).toBe('Hydrated');
      expect(result.current[1]).not.toBe(two);
      expect(result.current[0]).toBe(one);
    });

    it('offloading one book, and restoring it, keeps every other row', async () => {
      seedTwo();
      const { result } = renderHook(() => useAllBooks());
      const [one] = result.current;

      await act(async () => useLibraryStore.setState({ offloadedBookIds: new Set(['b2']) }));
      expect(result.current[1].isOffloaded).toBe(true);
      expect(result.current[0]).toBe(one);

      await act(async () => useLibraryStore.setState({ offloadedBookIds: new Set() }));
      expect(result.current[1].isOffloaded).toBe(false);
      expect(result.current[0]).toBe(one);
    });

    it('a replaced map with the same contents keeps the array itself', async () => {
      seedTwo();
      const { result } = renderHook(() => useAllBooks());
      const before = result.current;

      await act(async () => useLibraryStore.setState({ staticMetadata: {}, offloadedBookIds: new Set() }));
      expect(result.current).toBe(before);
    });
  });

  describe('regression: join keys are derived once per row', () => {
    const unlinked = {
      'x.epub': entry({ filename: 'x.epub', title: 'Elsewhere', author: 'Someone Else' }),
    };

    it('a progress write re-derives no key, even for books outside the reading list', async () => {
      seedBooks({
        b1: makeInventoryItem({ bookId: 'b1', title: 'One', author: 'A' }),
        b2: makeInventoryItem({ bookId: 'b2', title: 'Two', author: 'B' }),
      });
      seedEntries(unlinked);
      const { result } = renderHook(() => useAllBooks());
      vi.mocked(generateMatchKey).mockClear();
      vi.mocked(generateWorkKey).mockClear();

      await act(async () => useReadingStateStore.setState({ progress: { b1: { 'device-1': progressOf(0.5) } } }));

      expect(result.current.find((b) => b.id === 'b1')?.progress).toBe(0.5);
      expect(generateMatchKey).not.toHaveBeenCalled();
      expect(generateWorkKey).not.toHaveBeenCalled();
    });

    it('an entry write derives keys for the written entry only', async () => {
      seedBooks({
        b1: makeInventoryItem({ bookId: 'b1', title: 'One', author: 'A' }),
        b2: makeInventoryItem({ bookId: 'b2', title: 'Two', author: 'B' }),
      });
      seedEntries(unlinked);
      const { result } = renderHook(() => useAllBooks());
      vi.mocked(generateMatchKey).mockClear();
      vi.mocked(generateWorkKey).mockClear();

      await act(async () =>
        useReadingListStore.setState({
          entries: { ...unlinked, 'y.epub': entry({ filename: 'y.epub', title: 'Two', author: 'B', percentage: 0.4 }) },
        }),
      );

      expect(result.current.find((b) => b.id === 'b2')?.progress).toBe(0.4);
      expect(generateMatchKey).toHaveBeenCalledTimes(1);
      expect(generateWorkKey).toHaveBeenCalledTimes(1);
    });
  });

  describe('regression: the cover route survives without the cover bytes', () => {
    it('emits coverUrl from hasCover alone, holding no blob', () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1' }) });
      act(() => {
        useLibraryStore
          .getState()
          .setStaticMetadata('b1', makeBookMetadata({ id: 'b1', hasCover: true }));
      });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].coverBlob).toBeUndefined();
      expect(result.current[0].coverUrl).toBe('/__versicle__/covers/b1');

      // The single-book join (the reader + the control bar) agrees.
      const single = renderHook(() => useBook('b1'));
      expect(single.result.current?.coverUrl).toBe('/__versicle__/covers/b1');
    });

    describe("regression: a replaced file's cover replaces the one on screen", () => {
      it('gives the new file a new cover URL on the same route', async () => {
        seedBooks({ b1: makeInventoryItem({ bookId: 'b1' }) });
        const hold = (fileHash: string) =>
          act(() => {
            useLibraryStore
              .getState()
              .setStaticMetadata('b1', makeBookMetadata({ id: 'b1', hasCover: true, fileHash }));
          });

        hold('book.epub-A Title-An Author-1a2b3c4d-5e6f7a8b');
        const shelf = renderHook(() => useAllBooks());
        const single = renderHook(() => useBook('b1'));
        const before = shelf.result.current[0].coverUrl;
        expect(single.result.current?.coverUrl).toBe(before);

        hold('book.epub-A Title-An Author-99887766-5e6f7a8b');
        await waitFor(() => expect(shelf.result.current[0].coverUrl).not.toBe(before));
        const after = shelf.result.current[0].coverUrl;
        expect(single.result.current?.coverUrl).toBe(after);

        // The service worker routes on the pathname: both name the same book.
        for (const url of [before, after]) {
          expect(parseCoverPath(new URL(url ?? '', 'https://app.test').pathname)).toBe('b1');
        }
      });
    });

    it('still derives the route from a materialized blob (no-controller lane)', () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1' }) });
      act(() => {
        useLibraryStore
          .getState()
          .setStaticMetadata(
            'b1',
            makeBookMetadata({ id: 'b1', coverBlob: new Blob(['x']), hasCover: true }),
          );
      });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].coverUrl).toBe('/__versicle__/covers/b1');
      expect(result.current[0].coverBlob).toBeInstanceOf(Blob);
    });

    it('emits no route for a book that has no cover at all', () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1' }) });
      act(() => {
        useLibraryStore
          .getState()
          .setStaticMetadata('b1', makeBookMetadata({ id: 'b1', hasCover: false }));
      });

      const { result } = renderHook(() => useAllBooks());
      expect(result.current[0].coverUrl).toBeUndefined();
    });
  });

  /**
   * perf: the projection listens to four input stores and a single page turn
   * writes two of them, so an unbatched listener would rebuild the reading-list
   * join maps and allocate a fresh N-element array TWICE per turn — even while
   * the library view is unmounted, because the subscriptions start on first use
   * and are never torn down.
   *
   * `getDeviceId` is read exactly once per phase-2 rebuild, so its call count
   * is the rebuild count.
   */
  describe('regression: the projection rebuilds once per task, and not while idle', () => {
    const rebuilds = () => vi.mocked(getDeviceId).mock.calls.length;

    it('coalesces the two writes of one page turn into ONE rebuild', async () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1', sourceFilename: 'book.epub' }) });
      const { result } = renderHook(() => useAllBooks());
      expect(result.current).toHaveLength(1);

      vi.mocked(getDeviceId).mockClear();
      await act(async () => {
        // What updateReadingSession does per relocation: the progress write,
        // then the reading-list mirror when a displayed field moved.
        useReadingStateStore.setState({ progress: { b1: { 'device-1': progressOf(0.5, 200) } } });
        useReadingListStore.setState({
          entries: { 'book.epub': entry({ filename: 'book.epub', percentage: 0.5 }) },
        });
      });

      expect(rebuilds()).toBe(1);
      expect(result.current[0].progress).toBe(0.5);
    });

    it('does no work at all while nothing is subscribed, and the next reader sees it', async () => {
      seedBooks({ b1: makeInventoryItem({ bookId: 'b1' }) });
      const first = renderHook(() => useAllBooks());
      expect(first.result.current).toHaveLength(1);

      // The router swaps the library out for the reader.
      first.unmount();

      vi.mocked(getDeviceId).mockClear();
      await act(async () => {
        useReadingStateStore.setState({ progress: { b1: { 'device-1': progressOf(0.8, 300) } } });
      });
      // A page turn with the library unmounted rebuilds NOTHING.
      expect(rebuilds()).toBe(0);

      // …and coming back reads fresh rows on the very first render.
      const second = renderHook(() => useAllBooks());
      expect(second.result.current[0].progress).toBe(0.8);
    });
  });

  describe('useLastReadBookId', () => {
    beforeEach(() => {
      act(() => {
        useLocalHistoryStore.setState({ lastReadBookId: null });
      });
    });

    it('should return null if no progress exists and no local history', () => {
      const { result } = renderHook(() => useLastReadBookId());
      expect(result.current).toBeNull();
    });

    it('should prioritize local history if available', () => {
      act(() => {
        useLocalHistoryStore.setState({ lastReadBookId: 'local-book' });
      });
      seedProgress({ other: { 'device-1': progressOf(0.5, 999_999) } });

      const { result } = renderHook(() => useLastReadBookId());
      expect(result.current).toBe('local-book');
    });

    it('should fallback to progress scan if local history is missing', () => {
      seedProgress({
        older: { 'device-1': progressOf(0.5, 100) },
        newer: { 'device-1': progressOf(0.5, 200) },
      });

      const { result } = renderHook(() => useLastReadBookId());
      expect(result.current).toBe('newer');
    });

    it('should ignore books not read on current device even if read recently on others', () => {
      seedProgress({
        'mine-old': { 'device-1': progressOf(0.5, 100) },
        'theirs-new': { 'device-2': progressOf(0.9, 999) },
      });

      const { result } = renderHook(() => useLastReadBookId());
      expect(result.current).toBe('mine-old');
    });
  });

  /**
   * perf: `useLastReadBook` feeds the app-wide ReaderControlBar summary pill,
   * which renders the title only. Going through the progress-joined `useBook`
   * would subscribe it to `state.progress[id]` — a NEW object on every write —
   * and re-render the pill on every page turn AND every background TTS tick,
   * even on the library route.
   */
  describe('regression: the last-read chrome projection ignores progress writes', () => {
    beforeEach(() => {
      act(() => {
        useLocalHistoryStore.setState({ lastReadBookId: 'book-1' });
      });
      seedBooks({ 'book-1': makeInventoryItem({ bookId: 'book-1', title: 'Title' }) });
      seedProgress({ 'book-1': { 'device-1': progressOf(0.5, 100, 'epubcfi(/6/2)') } });
    });

    it('keeps its identity across a progress write', () => {
      let renders = 0;
      const { result } = renderHook(() => {
        renders += 1;
        return useLastReadBook();
      });

      const before = result.current;
      const rendersBefore = renders;
      expect(before?.title).toBe('Title');

      // A TTS queue tick: a fresh progress object, nothing the pill displays.
      act(() => {
        useReadingStateStore.getState().updateTTSProgress('book-1', 3, 1);
      });

      expect(result.current).toBe(before);
      expect(renders).toBe(rendersBefore);
    });

    it('the full useBook join still tracks progress', () => {
      const { result } = renderHook(() => useBook('book-1'));
      expect(result.current?.progress).toBe(0.5);

      act(() => {
        useReadingStateStore.getState().updateLocation('book-1', 'epubcfi(/6/8)', 0.8);
      });

      expect(result.current?.progress).toBe(0.8);
      expect(result.current?.currentCfi).toBe('epubcfi(/6/8)');
    });
  });
});
