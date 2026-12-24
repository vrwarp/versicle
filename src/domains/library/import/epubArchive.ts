/**
 * Adapters over an epub.js Book: opening one without waiting forever
 * ({@link whenBookReady}, {@link disposeBook}), and reading its archive.
 *
 * {@link archiveOfEpubJsBook} maps an opened, ARCHIVED Book to the
 * `ArchivePort` the pure structure resolvers (`@lib/epub/structure`) read
 * through, so import reuses the zip epub.js already inflated instead of
 * opening the file twice.
 *
 * epub.js `Archive.getText/getBlob` take a root-absolute URL, percent-decode
 * it, and return `undefined` for a missing entry.
 */
import type { ArchivePort } from '@lib/epub/structure/bookStructure';
import { entryFinder, safeDecode } from '@lib/epub/structure/paths';
import { oncePerFile, type ReadingOrderEntry } from '@lib/epub/structure/readingOrder';
import { CancellationError } from '@lib/cancellable-task-runner';
import { AppError } from '~types/errors';

interface EpubJsArchiveLike {
  /** The JSZip archive, once the book is open. Absent on test doubles. */
  zip?: { files?: Record<string, unknown> };
  getText(url: string): Promise<string> | undefined;
  getBlob(url: string, mimeType?: string): Promise<Blob> | undefined;
}

interface EpubJsBookLike {
  archive?: EpubJsArchiveLike;
  container?: { packagePath?: string };
}

/** Where a package says its table of contents is. */
interface NavigationPaths {
  navPath?: string;
  ncxPath?: string;
}

/** epub.js's reading order, and the lookups from a file or an entry's id to a position in it. */
interface SpineLike {
  spineItems?: (ReadingOrderEntry & { index: number; idref?: string })[];
  spineByHref?: Record<string, number>;
  spineById?: Record<string, number>;
}

/** The opening half of an epub.js Book. Optional members are absent on test doubles. */
interface OpeningBook {
  ready: Promise<unknown>;
  opened: Promise<unknown>;
  isOpen?: boolean;
  archive?: Pick<EpubJsArchiveLike, 'getText'>;
  resolve?(path: string): string;
  loadNavigation?(packaging: NavigationPaths): Promise<unknown>;
  spine?: SpineLike;
  on?(event: 'openFailed', listener: (cause: unknown) => void): void;
  destroy(): void;
}

/** How long unzipping and reading the package may take on the slowest device. */
const OPEN_TIMEOUT_MS = 60_000;
/** How long closing waits for work epub.js still has in flight. */
const SETTLE_TIMEOUT_MS = 5_000;

function unreadable(detail: string, cause?: unknown): AppError {
  return new AppError(`This file could not be opened as an EPUB: ${detail}`, { code: 'INGEST_INVALID_FILE', cause });
}

/** `promise`, or `onTimeout()` when it has not settled after `ms`. */
function within<T>(promise: Promise<T>, ms: number, onTimeout: () => T | Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      try {
        resolve(onTimeout());
      } catch (error) {
        reject(error);
      }
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Let epub.js go on when the navigation document its package declares is not
 * in the archive, or damaged there: with the NCX if that one is sound, else
 * with an empty table of contents. By itself it waits for the file forever.
 */
function tolerateMissingNavigation(book: OpeningBook): void {
  const { archive, resolve, loadNavigation } = book;
  if (!archive || !resolve || !loadNavigation) return;
  book.loadNavigation = async (packaging) => {
    for (const source of [packaging, { ncxPath: packaging.ncxPath }]) {
      const path = source.navPath || source.ncxPath;
      if (!path) continue;
      try {
        // Read ahead of epub.js, which does not notice when inflating fails.
        const text = await archive.getText(resolve.call(book, path));
        if (text !== undefined) return await loadNavigation.call(book, source);
      } catch {
        // As good as missing.
      }
    }
    return loadNavigation.call(book, {});
  };
}

/**
 * Make epub.js pass over entries of its reading order that name no file, and
 * the extra entries of a file listed more than once, and look the file up at
 * the entry that stays.
 *
 * The extra entries keep their place: positions in the book (CFIs) count
 * them, so removing one would shift every position after it.
 */
function passOverSurplusEntries({ spine }: OpeningBook): void {
  if (!spine?.spineItems) return;
  const { spineItems, spineByHref = {}, spineById = {} } = spine;
  const kept = oncePerFile(spineItems);
  if (kept.length === 0 || kept.length === spineItems.length) return;
  const keptFor = new Map(kept.map((section) => [section.href, section]));
  for (const section of spineItems) {
    const stays = keptFor.get(section.href);
    if (stays === section) continue;
    section.linear = false;
    if (!section.href || !stays) continue;
    for (const spelling of [section.href, safeDecode(section.href), encodeURI(section.href)]) {
      spineByHref[spelling] = stays.index;
    }
    if (section.idref) spineById[section.idref] = stays.index;
  }
}

/**
 * Wait until a freshly constructed epub.js Book is ready, or throw.
 *
 * `book.ready` alone never rejects: epub.js reports a missing container or
 * package only through its `openFailed` event, and swallows other failures
 * altogether. Left alone, one such file blocks the import queue, or leaves
 * the reader loading, for good. A book without its navigation document is
 * still a book, and opens without one. A chapter listed twice in the reading
 * order is read once, and an entry for a missing chapter is passed over.
 *
 * Call it before anything else is awaited, or the failure event is missed.
 */
export async function whenBookReady(book: unknown, options: { signal?: AbortSignal } = {}): Promise<void> {
  const opening = book as OpeningBook;
  const { signal } = options;
  tolerateMissingNavigation(opening);
  let onAbort: (() => void) | undefined;
  const failed = new Promise<never>((_, reject) => {
    opening.on?.('openFailed', (cause) => reject(unreadable('its package is missing or damaged.', cause)));
    onAbort = () => reject(new CancellationError('Extraction cancelled'));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  // Failing after the race below is over concerns nobody.
  failed.catch(() => {});

  try {
    await within(Promise.race([opening.ready, failed]), OPEN_TIMEOUT_MS, () => {
      throw unreadable('it took too long to read.');
    });
    passOverSurplusEntries(opening);
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Destroy a Book once epub.js is done with it: destroying earlier pulls the
 * archive out from under its remaining work. A book that failed to open has
 * no such work, and its `opened` never settles.
 */
export async function disposeBook(book: unknown): Promise<void> {
  const opening = book as OpeningBook;
  if (opening.isOpen !== false) {
    await within(Promise.resolve(opening.opened).catch(() => undefined), SETTLE_TIMEOUT_MS, () => undefined);
  }
  opening.destroy();
}

/** The port plus the OPF's zip path, or `null` for a non-archived/mocked book. */
export function archiveOfEpubJsBook(book: unknown): { port: ArchivePort; opfPath: string } | null {
  const { archive, container } = (book ?? {}) as EpubJsBookLike;
  // Some containers write the path from the root (`/OEBPS/content.opf`).
  const opfPath = container?.packagePath?.replace(/^\/+/, '');
  if (!archive || typeof archive.getText !== 'function' || typeof archive.getBlob !== 'function' || !opfPath) {
    return null;
  }
  const files = archive.zip?.files;
  const find = files ? entryFinder(Object.keys(files)) : safeDecode;
  /** What `read` makes of the file the path means; undefined for one that is missing or damaged. */
  const attempt = async <T>(zipPath: string, read: (url: string) => Promise<T> | undefined): Promise<T | undefined> => {
    const name = find(zipPath);
    if (name === undefined) return undefined;
    try {
      return (await read(`/${name.replace(/%/g, '%25')}`)) ?? undefined;
    } catch {
      return undefined;
    }
  };
  return {
    opfPath,
    port: {
      readText: (zipPath) => attempt(zipPath, (url) => archive.getText(url)),
      readBlob: (zipPath, mediaType) => attempt(zipPath, (url) => archive.getBlob(url, mediaType || undefined)),
    },
  };
}
