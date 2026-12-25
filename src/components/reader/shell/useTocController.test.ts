/**
 * useTocController — the synthetic-TOC state machine.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useTocController } from './useTocController';
import { useReaderUIStore } from '@store/useReaderUIStore';
import type { BookMetadata, NavigationItem } from '~types/book';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { FakeReaderEngine } from '@domains/reader/engine/FakeReaderEngine';

/**
 * The Smart TOC seam. The real hook calls the `setSyntheticToc` setter the
 * controller hands it once an AI enhancement pass finishes; capturing that
 * setter is the only way a test can put a synthetic TOC into the controller's
 * state that did NOT come from metadata — and that is what makes "the metadata
 * sync did not re-run" observable (see the regression block below).
 */
const { smartToc, persistStoredToc } = vi.hoisted(() => ({
  smartToc: { setter: null as ((toc: NavigationItem[]) => void) | null },
  persistStoredToc: vi.fn(async () => undefined),
}));

vi.mock('@hooks/useSmartTOC', () => ({
  persistStoredToc,
  useSmartTOC: (
    _engine: unknown,
    _bookId: unknown,
    _toc: unknown,
    setSyntheticToc: (toc: NavigationItem[]) => void,
  ) => {
    smartToc.setter = setSyntheticToc;
    return { enhanceTOC: vi.fn(), isEnhancing: false, progress: null };
  },
}));

const metadata = (over: Partial<BookMetadata> = {}): BookMetadata => ({
  id: 'book-1',
  title: 'A Book',
  author: 'An Author',
  addedAt: 0,
  ...over,
});

/** One microtask + one commit — the effect defers its sync a microtask. */
const flush = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

describe('useTocController', () => {
  beforeEach(() => {
    useReaderUIStore.getState().reset();
  });

  it('adopts the synthetic TOC and preference from metadata', async () => {
    const syntheticToc: NavigationItem[] = [{ id: 's1', href: 'c1.xhtml', label: 'One' }];
    const { result } = renderHook(() =>
      useTocController({
        bookId: 'book-1',
        engine: null,
        bookMetadata: metadata({ syntheticToc, useSyntheticToc: true }),
        isTocOpen: true,
      }),
    );

    await waitFor(() => expect(result.current.useSyntheticToc).toBe(true));
    expect(result.current.syntheticToc).toBe(syntheticToc);
  });

  it('keeps an explicit user toggle across a metadata change', async () => {
    const { result, rerender } = renderHook(
      (props: { bookMetadata: BookMetadata }) =>
        useTocController({ bookId: 'book-1', engine: null, isTocOpen: true, ...props }),
      { initialProps: { bookMetadata: metadata({ useSyntheticToc: false }) } },
    );
    await flush();

    act(() => result.current.onUseSyntheticTocChange(true));
    rerender({ bookMetadata: metadata({ useSyntheticToc: false }) });
    await flush();

    expect(result.current.useSyntheticToc).toBe(true);
  });

  /**
   * perf: `bookMetadata` comes from the live library projection, so its
   * identity moves on EVERY progress write (page turn / TTS sentence). The
   * effect used to be keyed on that object and to `setSyntheticToc([])` with a
   * fresh array inside a microtask — a new state value each time, so every page
   * turn re-rendered ReaderSidebars and re-ran two findTocItem walks for any
   * book without a synthetic TOC. It is now keyed on the two fields it reads.
   *
   * Note what a REFERENCE assertion can and cannot see. For the empty case the
   * old code minted a fresh `[]`, so a stable reference does pin the fix. For a
   * POPULATED TOC it pins nothing: the old effect re-set the caller's own array
   * and React bails out of a same-value setState, so the reference held either
   * way. The populated case therefore observes the narrowed DEPENDENCY LIST
   * instead — it puts a value into the state that did not come from metadata
   * (via the Smart TOC setter, exactly as an AI enhancement pass does) and
   * checks that a progress-only change does not re-run the sync and overwrite
   * it.
   */
  describe('regression: a progress-only metadata change keeps the synthetic TOC stable', () => {
    it('returns the same empty array reference across a metadata identity change', async () => {
      const { result, rerender } = renderHook(
        (props: { bookMetadata: BookMetadata }) =>
          useTocController({ bookId: 'book-1', engine: null, isTocOpen: true, ...props }),
        { initialProps: { bookMetadata: metadata({ progress: 0.1 }) } },
      );
      await flush();

      const before = result.current.syntheticToc;
      expect(before).toEqual([]);

      // A progress write: a brand-new metadata object, same TOC fields.
      rerender({ bookMetadata: metadata({ progress: 0.2, currentCfi: 'epubcfi(/6/4)' }) });
      await flush();

      expect(result.current.syntheticToc).toBe(before);
    });

    it('does not re-run the metadata sync — an enhanced TOC survives a progress write', async () => {
      const syntheticToc: NavigationItem[] = [{ id: 's1', href: 'c1.xhtml', label: 'One' }];
      const { result, rerender } = renderHook(
        (props: { bookMetadata: BookMetadata }) =>
          useTocController({ bookId: 'book-1', engine: null, isTocOpen: true, ...props }),
        { initialProps: { bookMetadata: metadata({ syntheticToc, progress: 0.1 }) } },
      );
      await flush();
      expect(result.current.syntheticToc).toBe(syntheticToc);

      // A Smart TOC enhancement pass lands a different list.
      const enhanced: NavigationItem[] = [{ id: 's1', href: 'c1.xhtml', label: 'One — enhanced' }];
      expect(smartToc.setter).not.toBeNull();
      act(() => smartToc.setter!(enhanced));
      expect(result.current.syntheticToc).toBe(enhanced);

      // A page turn: a brand-new metadata object, not one TOC field moved.
      rerender({
        bookMetadata: metadata({ syntheticToc, progress: 0.2, currentCfi: 'epubcfi(/6/4)' }),
      });
      await flush();

      // Keyed on the whole object, the sync re-ran and reset the list to the
      // metadata's copy — which also clobbered the enhancement.
      expect(result.current.syntheticToc).toBe(enhanced);
    });

    it('hands the TOC panel the same toggle callback across page turns', () => {
      const { result, rerender } = renderHook(
        (props: { bookMetadata: BookMetadata }) =>
          useTocController({ bookId: 'book-1', engine: null, isTocOpen: true, ...props }),
        { initialProps: { bookMetadata: metadata({ progress: 0.1 }) } },
      );
      const before = result.current.onUseSyntheticTocChange;
      rerender({ bookMetadata: metadata({ progress: 0.2 }) });
      expect(result.current.onUseSyntheticTocChange).toBe(before);
    });

    it('still adopts a synthetic TOC that actually changed', async () => {
      const first: NavigationItem[] = [{ id: 's1', href: 'c1.xhtml', label: 'One' }];
      const second: NavigationItem[] = [{ id: 's2', href: 'c2.xhtml', label: 'Two' }];
      const { result, rerender } = renderHook(
        (props: { bookMetadata: BookMetadata }) =>
          useTocController({ bookId: 'book-1', engine: null, isTocOpen: true, ...props }),
        { initialProps: { bookMetadata: metadata({ syntheticToc: first }) } },
      );
      await flush();
      expect(result.current.syntheticToc).toBe(first);

      rerender({ bookMetadata: metadata({ syntheticToc: second }) });
      await flush();

      expect(result.current.syntheticToc).toBe(second);
    });
  });

  describe('regression: a stored TOC with nav-relative hrefs is healed and written back', () => {
    // Books imported before the malformed-EPUB hardening stored their nav's
    // hrefs verbatim (`../Text/ch1.xhtml`), so the "synthetic" TOC toggle was
    // as dead as the publisher TOC. The controller resolves the stored TOC
    // against the live spine and persists the healed copy once.
    const engine = {
      normalizeToc: (items: NavigationItem[]) =>
        items.map((i) => ({ ...i, href: i.href.replace('../', '') })),
    } as unknown as ReaderEngine;

    beforeEach(() => {
      persistStoredToc.mockClear();
      useReaderUIStore.setState({ toc: [{ id: 'p', href: 'Text/ch1.xhtml', label: 'Publisher' }] });
    });

    it('serves the healed TOC and persists it exactly once', async () => {
      const stored: NavigationItem[] = [{ id: 's1', href: '../Text/ch1.xhtml', label: 'One' }];
      const { result, rerender } = renderHook(() =>
        useTocController({ bookId: 'book-1', engine, bookMetadata: metadata({ syntheticToc: stored }), isTocOpen: true }),
      );
      await waitFor(() => expect(result.current.syntheticToc[0]?.href).toBe('Text/ch1.xhtml'));
      expect(persistStoredToc).toHaveBeenCalledTimes(1);
      expect(persistStoredToc).toHaveBeenCalledWith('book-1', [{ id: 's1', href: 'Text/ch1.xhtml', label: 'One' }]);

      rerender();
      await flush();
      expect(persistStoredToc).toHaveBeenCalledTimes(1);
    });

    it('leaves a healthy stored TOC alone (same identity, no write)', async () => {
      const stored: NavigationItem[] = [{ id: 's1', href: 'Text/ch1.xhtml', label: 'One' }];
      const { result } = renderHook(() =>
        useTocController({ bookId: 'book-1', engine, bookMetadata: metadata({ syntheticToc: stored }), isTocOpen: true }),
      );
      await waitFor(() => expect(result.current.syntheticToc).toBe(stored));
      await flush();
      expect(persistStoredToc).not.toHaveBeenCalled();
    });
  });

  describe('regression: the active entry follows the sub-section inside one file', () => {
    // A chapter is one spine file with its sections as TOC fragments; the
    // highlight used to stay on the chapter row for the whole file.
    const toc: NavigationItem[] = [
      {
        id: 'c3',
        href: 'chap03.html',
        label: 'Chapter 3',
        subitems: [
          { id: 's12', href: 'chap03.html#chp12', label: 'The Upper Mill' },
          { id: 's13', href: 'chap03.html#chp13', label: 'The Lower Mill' },
        ],
      },
    ];

    it('picks the anchored entry, and falls back to the chapter without one', async () => {
      useReaderUIStore.setState({ toc });
      const { result } = renderHook(() => useTocController({ bookId: 'book-1', engine: null, bookMetadata: null, isTocOpen: true }));
      act(() => useReaderUIStore.getState().setCurrentSection('Chapter 3', 'chap03.html', 'chp13'));
      expect(result.current.activeTocId).toBe('s13');
      act(() => useReaderUIStore.getState().setCurrentSection('Chapter 3', 'chap03.html', null));
      expect(result.current.activeTocId).toBe('c3');
      // An anchor the TOC does not list keeps the chapter highlighted.
      act(() => useReaderUIStore.getState().setCurrentSection('Chapter 3', 'chap03.html', 'unknown'));
      expect(result.current.activeTocId).toBe('c3');
    });
  });

  describe('regression: a file the TOC does not list belongs to the chapter before it', () => {
    const sections = ['cover', 'c1', 'c1b', 'c1c', 'c2', 'c3'].map((id) => ({ href: `Text/${id}.xhtml`, label: '', text: '' }));
    const engine = new FakeReaderEngine({ sections });
    const row = (id: string, label: string, href = `Text/${id}.xhtml`): NavigationItem => ({ id, href, label });
    const activeAt = (toc: NavigationItem[], file: string, reader: ReaderEngine | null = engine) => {
      useReaderUIStore.setState({ toc });
      const { result } = renderHook(() => useTocController({ bookId: 'book-1', engine: reader, bookMetadata: null, isTocOpen: true }));
      act(() => useReaderUIStore.getState().setCurrentSection('Section', `Text/${file}.xhtml`));
      return result.current.activeTocId;
    };

    it('keeps that chapter highlighted, wherever its row stands', () => {
      const toc = [row('c2', 'Sand'), row('c1', 'Salt'), row('c3', 'Stone')];
      expect(activeAt(toc, 'c1b')).toBe('c1');
      expect(activeAt(toc, 'c1c')).toBe('c1');
      expect(activeAt(toc, 'c2')).toBe('c2');
      expect(activeAt([{ ...row('p', 'Part One', 'Text/c1.xhtml'), subitems: [row('c1', 'Salt'), row('c3', 'Stone')] }], 'c2')).toBe('p');
    });

    it('highlights nothing before the first chapter, or without a book', () => {
      const toc = [row('c1', 'Salt'), row('c2', 'Sand')];
      expect(activeAt(toc, 'cover')).toBeNull();
      expect(activeAt(toc, 'unknown')).toBeNull();
      expect(activeAt(toc, 'c1b', null)).toBeNull();
    });

    it('passes over rows the book cannot display', () => {
      expect(activeAt([row('c1', 'Salt'), { ...row('gone', 'Gone'), unresolved: true }], 'c1c')).toBe('c1');
    });

    describe('regression: a closed TOC panel does not resolve the book for its highlight', () => {
      it('resolves no file while closed, and once per file (not per anchor) while open', () => {
        const toc = [row('c1', 'Salt'), row('c2', 'Sand'), row('c3', 'Stone')];
        useReaderUIStore.setState({ toc });
        const resolve = vi.spyOn(engine, 'resolveSection');
        try {
          const { result, rerender } = renderHook(
            (props: { isTocOpen: boolean }) =>
              useTocController({ bookId: 'book-1', engine, bookMetadata: null, ...props }),
            { initialProps: { isTocOpen: false } },
          );
          act(() => useReaderUIStore.getState().setCurrentSection('Section', 'Text/c1b.xhtml', 'a1'));
          expect(resolve).not.toHaveBeenCalled();
          expect(result.current.activeTocId).toBeNull();

          rerender({ isTocOpen: true });
          expect(result.current.activeTocId).toBe('c1');
          const perFile = resolve.mock.calls.length;
          expect(perFile).toBe(toc.length + 1);
          act(() => useReaderUIStore.getState().setCurrentSection('Section', 'Text/c1b.xhtml', 'a2'));
          expect(resolve).toHaveBeenCalledTimes(perFile);
          expect(result.current.activeTocId).toBe('c1');
        } finally {
          resolve.mockRestore();
        }
      });
    });

    it('does not rename the section', () => {
      activeAt([row('c1', 'Salt')], 'c1b');
      expect(useReaderUIStore.getState().currentSectionTitle).toBe('Section');
    });
  });
});
