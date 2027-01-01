/**
 * Cover backfill — the one-time recovery of covers for books that an earlier
 * build stored without one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { StaticManifestRow } from '@data/rows/static';
import { bookContent } from '@data/repos/bookContent';
import { bookRepository } from '@app/repositories/BookRepository';
import { useBookStore } from '@store/useBookStore';
import type { PerceptualPalette } from '~types/book';
import type { UserInventoryItem } from '~types/user-data';
import { COVER_BACKFILL_FLAG, coverBackfillTask, rescanCovers, runCoverBackfill, type CoverBackfillDeps } from './coverBackfill';

// The live pass loads the import preamble, which needs a real browser to decode images.
vi.mock('@domains/library/import/extract', () => ({
  extractPreamble: async () => ({ coverBlob: new Blob([new Uint8Array([1, 2, 3])]), coverPalette: [7] }),
}));

const row = (bookId: string, coverBlob?: Blob | ArrayBuffer): StaticManifestRow =>
  ({ bookId, title: bookId, author: 'a', fileHash: 'h', fileSize: 1, totalChars: 1, schemaVersion: 1, coverBlob }) as StaticManifestRow;

const cover = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });

function deps(over: Partial<CoverBackfillDeps> = {}): CoverBackfillDeps & { saved: string[] } {
  const saved: string[] = [];
  return {
    saved,
    listManifests: async () => [
      row('has-blob', new Blob([new Uint8Array([9])])),
      row('has-buffer', new Uint8Array([9]).buffer),
      row('needs-cover'),
      row('offloaded'),
      row('no-cover-in-book'),
      row('broken'),
    ],
    getBookFile: async (id) => (id === 'offloaded' ? undefined : new Blob([id])),
    extractCover: async (file) => {
      const id = await file.text();
      if (id === 'broken') throw new Error('corrupt epub');
      return id === 'no-cover-in-book' ? {} : { coverBlob: cover, coverPalette: [1] };
    },
    saveCover: async (r) => {
      saved.push(r.bookId);
    },
    shouldContinue: () => true,
    ...over,
  };
}

describe('runCoverBackfill', () => {
  describe('regression: an interrupted pass goes on where it stopped', () => {
    it('skips the coverless books already examined and reports each one it finishes', async () => {
      const examined: string[] = [];
      const opened: string[] = [];
      const d = deps({
        listManifests: async () => [row('b1'), row('b2'), row('b3')],
        getBookFile: async (id) => {
          opened.push(id);
          return new Blob([id]);
        },
        resumeAfter: 'b1',
        onExamined: (id) => examined.push(id),
      });
      await runCoverBackfill(d);
      expect(opened).toEqual(['b2', 'b3']);
      expect(examined).toEqual(['b2', 'b3']);
    });
  });

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('extracts covers only for local books without one and reports counts', async () => {
    const d = deps();
    const result = await runCoverBackfill(d);
    expect(d.saved).toEqual(['needs-cover']);
    expect(result).toEqual({ scanned: 3, found: 1, failed: 1 });
  });

  it('treats an empty stored cover as missing', async () => {
    const d = deps({ listManifests: async () => [row('needs-cover', new ArrayBuffer(0))] });
    await runCoverBackfill(d);
    expect(d.saved).toEqual(['needs-cover']);
  });

  describe('regression: an unreadable book does not abort the pass', () => {
    it('counts it as failed and still backfills the books after it', async () => {
      const d = deps({
        listManifests: async () => [row('unreadable'), row('needs-cover')],
        getBookFile: async (id) => {
          if (id === 'unreadable') throw new Error('idb read failed');
          return new Blob([id]);
        },
      });
      const result = await runCoverBackfill(d);
      expect(d.saved).toEqual(['needs-cover']);
      expect(result).toEqual({ scanned: 1, found: 1, failed: 1 });
    });
  });

  it('stops when told to', async () => {
    const d = deps({ shouldContinue: () => false });
    expect(await runCoverBackfill(d)).toEqual({ scanned: 0, found: 0, failed: 0 });
    expect(d.saved).toEqual([]);
  });
});

describe('regression: the pass overlaps with others that write the same rows', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Rescan one coverless book whose stored row reads `current` by the time its cover is saved. */
  async function rescanWhile(current: StaticManifestRow | undefined): Promise<StaticManifestRow[]> {
    vi.spyOn(bookContent, 'listManifests').mockResolvedValue([row('b1')]);
    vi.spyOn(bookContent, 'getBookFile').mockResolvedValue(new Blob(['b1']));
    vi.spyOn(bookContent, 'getManifest').mockResolvedValue(current);
    vi.spyOn(bookRepository, 'getBookMetadata').mockResolvedValue(undefined);
    const put = vi.spyOn(bookContent, 'putManifests').mockResolvedValue();
    expect(await rescanCovers()).toMatchObject({ scanned: 1, failed: 0 });
    return put.mock.calls.flatMap(([rows]) => rows);
  }

  it('keeps what was written to the row since it was listed', async () => {
    const [saved, ...more] = await rescanWhile({ ...row('b1'), title: 'Upgraded meanwhile', totalChars: 9 });
    expect(more).toEqual([]);
    expect(saved).toMatchObject({ bookId: 'b1', title: 'Upgraded meanwhile', totalChars: 9 });
    expect(saved.coverPalette).toEqual([7]);
    expect((saved.coverBlob as ArrayBuffer).byteLength).toBe(3);
  });

  it('writes nothing to a book that was deleted or got its cover meanwhile', async () => {
    expect(await rescanWhile(undefined)).toEqual([]);
    expect(await rescanWhile(row('b1', cover))).toEqual([]);
  });
});

describe('regression: a cover found without one of its palettes keeps the synced one', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useBookStore.setState({ books: {} });
  });

  it('does not clear the perceptual palette another device synced', async () => {
    const synced = { swatches: ['from-another-device'] } as unknown as PerceptualPalette;
    useBookStore.setState({
      books: { b1: { bookId: 'b1', title: 'b1', author: 'a', addedAt: 1, perceptualPalette: synced } as UserInventoryItem },
    });
    vi.spyOn(bookContent, 'listManifests').mockResolvedValue([row('b1')]);
    vi.spyOn(bookContent, 'getBookFile').mockResolvedValue(new Blob(['b1']));
    vi.spyOn(bookContent, 'getManifest').mockResolvedValue(row('b1'));
    vi.spyOn(bookRepository, 'getBookMetadata').mockResolvedValue(undefined);
    vi.spyOn(bookContent, 'putManifests').mockResolvedValue();

    // The mocked preamble finds a cover and a coverPalette, but no perceptual palette.
    expect(await rescanCovers()).toMatchObject({ found: 1, failed: 0 });

    const item = useBookStore.getState().books.b1;
    expect(item.coverPalette).toEqual([7]);
    expect(item.perceptualPalette).toEqual(synced);
  });
});

describe('coverBackfillTask', () => {
  const ctx = () => {
    const cleanups: Array<() => void> = [];
    return {
      cleanups,
      ctx: {
        setStatusMessage: () => {},
        syncAllowed: true,
        pendingMigration: null,
        halt: () => {},
        addCleanup: (fn: () => void) => cleanups.push(fn),
      },
    };
  };

  beforeEach(() => {
    localStorage.removeItem(COVER_BACKFILL_FLAG);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.removeItem(COVER_BACKFILL_FLAG);
  });

  it('runs once on idle and then sets the per-device flag', async () => {
    const list = vi.spyOn(bookContent, 'listManifests').mockResolvedValue([]);
    const { ctx: c } = ctx();
    coverBackfillTask.run(c as never);
    await vi.waitFor(() => expect(localStorage.getItem(COVER_BACKFILL_FLAG)).toBe('1'));
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('does nothing once the flag is set', () => {
    localStorage.setItem(COVER_BACKFILL_FLAG, '1');
    const list = vi.spyOn(bookContent, 'listManifests').mockResolvedValue([]);
    const { ctx: c, cleanups } = ctx();
    coverBackfillTask.run(c as never);
    expect(cleanups).toHaveLength(0);
    expect(list).not.toHaveBeenCalled();
  });

  describe('regression: devices that finished an earlier pass', () => {
    it('run once more, for covers the resolver has since learned to find', async () => {
      localStorage.setItem('versicle.coverBackfill.v1', '1');
      const list = vi.spyOn(bookContent, 'listManifests').mockResolvedValue([]);
      coverBackfillTask.run(ctx().ctx as never);
      await vi.waitFor(() => expect(localStorage.getItem(COVER_BACKFILL_FLAG)).toBe('1'));
      expect(list).toHaveBeenCalledTimes(1);
      localStorage.removeItem('versicle.coverBackfill.v1');
    });
  });

  it('a teardown before idle cancels the pass and leaves the flag unset', async () => {
    vi.useFakeTimers();
    const list = vi.spyOn(bookContent, 'listManifests').mockResolvedValue([]);
    const { ctx: c, cleanups } = ctx();
    coverBackfillTask.run(c as never);
    cleanups.forEach((fn) => fn());
    await vi.runAllTimersAsync();
    expect(list).not.toHaveBeenCalled();
    expect(localStorage.getItem(COVER_BACKFILL_FLAG)).toBeNull();
  });
});
