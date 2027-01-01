/**
 * `coverBackfillTask` — one-time recovery of covers for books that an
 * earlier build stored without one.
 *
 * Earlier builds found fewer covers (at first only through epub.js's two OPF
 * markers), so a book whose cover lives in a cover page, or is declared in
 * some other non-standard way, was stored with NO cover and shows the "Aa"
 * placeholder forever — reprocessing never rewrites the cover. This pass
 * re-runs just the cover step of the import preamble for every local book
 * without one, on idle, once per device (localStorage flag). The Data settings
 * panel's "Re-scan covers" button runs the same pass on demand.
 *
 * {@link runCoverBackfill} is pure/injectable (the suite drives it with
 * fakes); the boot task and {@link rescanCovers} bind the real repos/stores.
 */
import type { BootTask } from '../bootstrap';
import type { PerceptualPalette } from '~types/book';
import type { StaticManifestRow } from '@data/rows/static';
import { bookContent } from '@data/repos/bookContent';
import { useBookStore } from '@store/useBookStore';
import { createLogger } from '@lib/logger';
import { createLibraryRefresh } from './libraryRefresh';
import { readBackfillProgress, writeBackfillProgress } from './backfillProgress';

const logger = createLogger('CoverBackfill');

/**
 * Bump to re-run the automatic pass on every device, when the resolver has
 * learned to find covers it used to miss. The second pass is for covers
 * behind SVG wrappers, CSS backgrounds, `<object>` elements and wrong media
 * types. Only books without a stored cover are examined.
 */
export const COVER_BACKFILL_FLAG = 'versicle.coverBackfill.v2';

interface ExtractedCover {
  coverBlob?: Blob;
  coverPalette?: number[];
  perceptualPalette?: PerceptualPalette;
}

export interface CoverBackfillDeps {
  listManifests(): Promise<StaticManifestRow[]>;
  /** The book's EPUB bytes, or undefined when offloaded/missing. */
  getBookFile(bookId: string): Promise<Blob | ArrayBuffer | undefined>;
  extractCover(file: Blob): Promise<ExtractedCover>;
  saveCover(row: StaticManifestRow, cover: ExtractedCover & { coverBlob: Blob }): Promise<void>;
  shouldContinue(): boolean;
  /** The last book an interrupted pass finished with; the pass goes on after it. */
  resumeAfter?: string;
  /** Called, in book-id order, with each book this pass is finished with. */
  onExamined?(bookId: string): void;
  /** Breathing room between books (idle callback in the app). */
  pause?(): Promise<void>;
  /** Called once when the pass ends, however far it got. */
  finish?(): Promise<void>;
}

export interface CoverBackfillResult {
  /** Local books without a cover that were examined. */
  scanned: number;
  /** Of those, books that now have a cover. */
  found: number;
  failed: number;
}

function hasStoredCover(row: StaticManifestRow): boolean {
  const cover: unknown = row.coverBlob;
  if (cover instanceof Blob) return cover.size > 0;
  if (cover instanceof ArrayBuffer) return cover.byteLength > 0;
  return false;
}

export async function runCoverBackfill(deps: CoverBackfillDeps): Promise<CoverBackfillResult> {
  const result: CoverBackfillResult = { scanned: 0, found: 0, failed: 0 };
  const missing = (await deps.listManifests()).filter(
    (row) => !hasStoredCover(row) && (deps.resumeAfter === undefined || row.bookId > deps.resumeAfter),
  );
  for (const row of missing) {
    if (!deps.shouldContinue()) break;
    let file: Blob | ArrayBuffer | undefined;
    try {
      file = await deps.getBookFile(row.bookId);
    } catch (error) {
      // One unreadable book must not abort the pass for every book after it.
      result.failed++;
      logger.warn(`Cover backfill could not read ${row.bookId}:`, error);
      continue;
    }
    if (!file) continue; // offloaded: the next import/restore extracts it
    result.scanned++;
    try {
      const cover = await deps.extractCover(file instanceof Blob ? file : new Blob([file]));
      if (cover.coverBlob) {
        await deps.saveCover(row, { ...cover, coverBlob: cover.coverBlob });
        result.found++;
      }
    } catch (error) {
      result.failed++;
      logger.warn(`Cover backfill failed for ${row.bookId}:`, error);
    }
    deps.onExamined?.(row.bookId);
    await deps.pause?.();
  }
  await deps.finish?.();
  return result;
}

function nextIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve());
    else setTimeout(resolve, 0);
  });
}

/** The real seams: repos, the import preamble's cover step, the stores. */
function liveDeps(shouldContinue: () => boolean): CoverBackfillDeps {
  const refresh = createLibraryRefresh();
  return {
    listManifests: () => bookContent.listManifests(),
    getBookFile: (bookId) => bookContent.getBookFile(bookId),
    extractCover: async (file) => {
      // Lazy: the preamble pulls in epub.js; keep it off the boot graph.
      const { extractPreamble } = await import('@domains/library/import/extract');
      const { coverBlob, coverPalette, perceptualPalette } = await extractPreamble(file, { cover: 'thumbnail' });
      return { coverBlob, coverPalette, perceptualPalette };
    },
    saveCover: async (row, cover) => {
      const coverBlob = await cover.coverBlob.arrayBuffer();
      // The pass takes a while and others write manifests meanwhile (an
      // import, the metadata backfill, a deletion): add the cover to the row
      // as it is now, not as it was listed.
      const current = await bookContent.getManifest(row.bookId);
      if (!current || hasStoredCover(current)) return;
      await bookContent.putManifests([
        {
          ...current,
          coverBlob,
          coverPalette: cover.coverPalette ?? current.coverPalette,
          perceptualPalette: cover.perceptualPalette ?? current.perceptualPalette,
        },
      ]);
      // The palette is synced inventory (same write reprocess makes). Either
      // palette can be missing on its own (each derivation fails separately):
      // a missing one must not clear what another device synced for the book.
      if ((cover.coverPalette || cover.perceptualPalette) && useBookStore.getState().books[row.bookId]) {
        useBookStore.getState().updateBook(row.bookId, {
          ...(cover.coverPalette && { coverPalette: cover.coverPalette }),
          ...(cover.perceptualPalette && { perceptualPalette: cover.perceptualPalette }),
        });
      }
      // Refresh the library projection so the card switches to the cover.
      refresh.add(row.bookId);
    },
    shouldContinue,
    pause: nextIdle,
    finish: refresh.flush,
  };
}

/** Manual "Re-scan covers" (Data settings): runs regardless of the flag. */
export function rescanCovers(): Promise<CoverBackfillResult> {
  return runCoverBackfill(liveDeps(() => true));
}

function readFlag(): boolean {
  try {
    return localStorage.getItem(COVER_BACKFILL_FLAG) === '1';
  } catch {
    return false;
  }
}

function writeFlag(): void {
  try {
    localStorage.setItem(COVER_BACKFILL_FLAG, '1');
  } catch {
    // Unavailable storage: the pass re-runs next boot, and finds nothing new.
  }
}

export const coverBackfillTask: BootTask = {
  name: 'library/cover-backfill',
  run: (ctx) => {
    if (readFlag()) return;
    let cancelled = false;
    const start = () => {
      if (cancelled) return;
      runCoverBackfill({
        ...liveDeps(() => !cancelled),
        resumeAfter: readBackfillProgress(COVER_BACKFILL_FLAG),
        onExamined: (bookId) => writeBackfillProgress(COVER_BACKFILL_FLAG, bookId),
      })
        .then((result) => {
          // A cancelled pass (teardown mid-run) stays unflagged and resumes next boot.
          if (cancelled) return;
          writeFlag();
          writeBackfillProgress(COVER_BACKFILL_FLAG, null);
          if (result.found > 0) logger.info(`Recovered ${result.found} cover(s) of ${result.scanned} scanned`);
        })
        .catch((error) => logger.warn('Cover backfill failed; will retry next boot:', error));
    };
    let cancelIdle: () => void;
    if (typeof requestIdleCallback === 'function') {
      const handle = requestIdleCallback(start);
      cancelIdle = () => cancelIdleCallback(handle);
    } else {
      const timer = setTimeout(start, 0);
      cancelIdle = () => clearTimeout(timer);
    }
    ctx.addCleanup(() => {
      cancelled = true;
      cancelIdle();
    });
  },
};
