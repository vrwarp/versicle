/**
 * `metadataBackfillTask` — one-time upgrade of stored titles and authors to
 * what an import derives today.
 *
 * Earlier builds stored the package's first `dc:title` and `dc:creator` as
 * written: one author of several, `Doe, Jane`, `Unknown Author`, the
 * publisher, a file name. Reprocessing never rewrites title/author, so this
 * pass re-derives them for every local book, on idle, once per device
 * (localStorage flag). It reads little more than each file's OPF.
 *
 * Only values an earlier build derived are replaced: a stored string that is
 * neither a placeholder nor the package's own first entry came from
 * somewhere else and stays. `customTitle`/`customAuthor` are never touched.
 *
 * {@link runMetadataBackfill} is pure/injectable (the suite drives it with
 * fakes); the boot task binds the real repos/stores.
 */
import type { BootTask } from '../bootstrap';
import type { StaticManifestRow } from '@data/rows/static';
import { bookContent } from '@data/repos/bookContent';
import { bookRepository } from '@app/repositories/BookRepository';
import { useBookStore } from '@store/useBookStore';
import { useLibraryStore } from '@store/useLibraryStore';
import type { EpubIdentity } from '@lib/epub/remoteEpub';
import { sanitizeAuthor, sanitizeTitle } from '@domains/library/import/metadata';
import { createLogger } from '@lib/logger';
import { readBackfillProgress, writeBackfillProgress } from './backfillProgress';

const logger = createLogger('MetadataBackfill');

/** Bump to re-run the automatic pass on every device (e.g. after resolver improvements). */
export const METADATA_BACKFILL_FLAG = 'versicle.metadataBackfill.v2';

const UNKNOWN_AUTHOR = 'Unknown Author';

export interface RecoveredMetadata {
  title?: string;
  author?: string;
}

/** What the pass compares against; the rest of the manifest (its cover) is not kept. */
type StoredMetadata = Pick<StaticManifestRow, 'bookId' | 'title' | 'author'>;

export interface MetadataBackfillDeps {
  listManifests(): Promise<StoredMetadata[]>;
  /** The book's EPUB bytes, or undefined when offloaded/missing. */
  getBookFile(bookId: string): Promise<Blob | ArrayBuffer | undefined>;
  readIdentity(file: Blob): Promise<EpubIdentity>;
  /** Write `recovered` over `row`'s values, wherever those are still in place. */
  saveMetadata(row: StoredMetadata, recovered: RecoveredMetadata): Promise<void>;
  shouldContinue(): boolean;
  /** The last book an interrupted pass finished with; the pass goes on after it. */
  resumeAfter?: string;
  /** Called, in book-id order, with each book this pass is finished with. */
  onExamined?(bookId: string): void;
  /** Breathing room between books (idle callback in the app). */
  pause?(): Promise<void>;
}

export interface MetadataBackfillResult {
  /** Local books examined. */
  scanned: number;
  /** Of those, books whose title and/or author changed. */
  fixed: number;
  failed: number;
}

export function isPlaceholderAuthor(author: string | undefined): boolean {
  const a = author?.trim() ?? '';
  return !a || a === UNKNOWN_AUTHOR;
}

const sameText = (a: string | undefined, b: string | undefined): boolean =>
  !!a && !!b && a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

export async function runMetadataBackfill(deps: MetadataBackfillDeps): Promise<MetadataBackfillResult> {
  // Lazy, like everything that parses a package: off the boot graph.
  const { isPlaceholderTitle } = await import('@lib/epub/structure/copyrightPage');
  const result: MetadataBackfillResult = { scanned: 0, fixed: 0, failed: 0 };
  for (const row of await deps.listManifests()) {
    if (!deps.shouldContinue()) break;
    if (deps.resumeAfter !== undefined && row.bookId <= deps.resumeAfter) continue;
    let file: Blob | ArrayBuffer | undefined;
    try {
      file = await deps.getBookFile(row.bookId);
    } catch (error) {
      // One unreadable book must not abort the pass for every book after it.
      result.failed++;
      logger.warn(`Metadata backfill could not read ${row.bookId}:`, error);
      continue;
    }
    if (!file) continue; // offloaded: nothing on this device to derive from
    result.scanned++;
    try {
      const derived = await deps.readIdentity(file instanceof Blob ? file : new Blob([file]));
      const title = sanitizeTitle(derived.title ?? '');
      const author = sanitizeAuthor(derived.author ?? '');
      const recovered: RecoveredMetadata = {};
      const staleTitle = isPlaceholderTitle(row.title) || sameText(row.title, sanitizeTitle(derived.declared.title ?? ''));
      const staleAuthor = isPlaceholderAuthor(row.author) || sameText(row.author, sanitizeAuthor(derived.declared.author ?? ''));
      if (staleTitle && !isPlaceholderTitle(title) && title !== row.title) recovered.title = title;
      if (staleAuthor && !isPlaceholderAuthor(author) && author !== row.author) recovered.author = author;
      if (recovered.title || recovered.author) {
        await deps.saveMetadata(row, recovered);
        result.fixed++;
      }
    } catch (error) {
      result.failed++;
      logger.warn(`Metadata backfill failed for ${row.bookId}:`, error);
    }
    deps.onExamined?.(row.bookId);
    await deps.pause?.();
  }
  return result;
}

function nextIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve());
    else setTimeout(resolve, 0);
  });
}

async function readIdentity(file: Blob): Promise<EpubIdentity> {
  try {
    const { readEpubIdentity } = await import('@lib/epub/remoteEpub');
    return await readEpubIdentity(file);
  } catch (error) {
    // An archive only epub.js can take apart (ZIP64): pay for the full open.
    logger.debug('Reading the package directly failed, opening the book instead:', error);
    const { extractPreamble } = await import('@domains/library/import/extract');
    const { title, author, rawTitle, rawAuthor } = await extractPreamble(file, { cover: 'raw' });
    return { title, author, declared: { title: rawTitle, author: rawAuthor } };
  }
}

/** `recovered`, minus the fields `current` no longer holds `row`'s value for. */
function stillStale(current: RecoveredMetadata, row: RecoveredMetadata, recovered: RecoveredMetadata): RecoveredMetadata {
  return {
    ...(recovered.title && current.title === row.title && { title: recovered.title }),
    ...(recovered.author && current.author === row.author && { author: recovered.author }),
  };
}

/** The real seams: repos, the package reader, the stores. */
function liveDeps(shouldContinue: () => boolean): MetadataBackfillDeps {
  return {
    // The covers are dropped here: a library's worth of them must not stay in
    // memory for as long as the pass runs.
    listManifests: async () =>
      (await bookContent.listManifests()).map(({ bookId, title, author }) => ({ bookId, title, author })),
    getBookFile: (bookId) => bookContent.getBookFile(bookId),
    readIdentity,
    saveMetadata: async (row, recovered) => {
      // The pass takes a while and others write manifests meanwhile (an
      // import, the cover backfill): merge into the row as it is now.
      const current = await bookContent.getManifest(row.bookId);
      if (!current) return;
      await bookContent.putManifests([{ ...current, ...stillStale(current, row, recovered) }]);
      // The inventory snapshot is synced (what other devices show for a book
      // they do not hold). It was written from the same derivation, so it is
      // upgraded where it still says the same thing.
      const inventory = useBookStore.getState().books[row.bookId];
      const updates = inventory && stillStale(inventory, row, recovered);
      if (updates?.title || updates?.author) useBookStore.getState().updateBook(row.bookId, updates);
      // Refresh the library projection so the card shows the new metadata.
      const fresh = await bookRepository.getBookMetadata(row.bookId);
      if (fresh) useLibraryStore.getState().setStaticMetadata(row.bookId, fresh);
    },
    shouldContinue,
    pause: nextIdle,
  };
}

function readFlag(): boolean {
  try {
    return localStorage.getItem(METADATA_BACKFILL_FLAG) === '1';
  } catch {
    return false;
  }
}

function writeFlag(): void {
  try {
    localStorage.setItem(METADATA_BACKFILL_FLAG, '1');
  } catch {
    // Unavailable storage: the pass re-runs next boot, and finds nothing new.
  }
}

export const metadataBackfillTask: BootTask = {
  name: 'library/metadata-backfill',
  run: (ctx) => {
    if (readFlag()) return;
    let cancelled = false;
    const start = () => {
      if (cancelled) return;
      runMetadataBackfill({
        ...liveDeps(() => !cancelled),
        resumeAfter: readBackfillProgress(METADATA_BACKFILL_FLAG),
        onExamined: (bookId) => writeBackfillProgress(METADATA_BACKFILL_FLAG, bookId),
      })
        .then((result) => {
          // A cancelled pass (teardown mid-run) stays unflagged and resumes next boot.
          if (cancelled) return;
          writeFlag();
          writeBackfillProgress(METADATA_BACKFILL_FLAG, null);
          if (result.fixed > 0) logger.info(`Updated title/author of ${result.fixed} of ${result.scanned} book(s)`);
        })
        .catch((error) => logger.warn('Metadata backfill failed; will retry next boot:', error));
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
