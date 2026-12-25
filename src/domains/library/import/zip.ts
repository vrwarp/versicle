/**
 * ZIP expansion for batch import — cancellable, with read-progress
 * (entries are decompressed one at a time with an abort check and a
 * main-thread yield between them).
 */
// The jszip runtime module loads lazily inside the exported helpers —
// jszip (~96KB min) otherwise rides the eager LibraryView graph (via the
// ImportOrchestrator) into the entry chunk and is parsed on every boot.
import { CancellationError } from '@lib/cancellable-task-runner';
import { createLogger } from '@lib/logger';

const logger = createLogger('Ingestion');

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new CancellationError('ZIP extraction cancelled');
}

/**
 * Read the whole archive once, reporting read progress as it goes, and
 * always finishing at 100 so a caller's byte-weighted bar reaches this
 * file's share even when the platform emits no `progress` events.
 *
 * This costs no extra memory over handing the File to `loadAsync`: jszip's
 * `prepareContent` runs exactly this FileReader itself for a Blob/File, and
 * then does `new Uint8Array(arrayBuffer)` (`transform.arraybuffer.uint8array`
 * in `jszip/lib/utils.js`) — a VIEW over the same buffer, not a copy. The
 * `Uint8ArrayReader` it hands to `zipEntries.load` keeps that same view and
 * serves entries with `subarray`. So the archive is resident exactly once
 * either way; passing the buffer only moves the read to where we can watch it.
 */
function readArchiveWithProgress(file: File, onProgress: (percent: number) => void): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      if (e.target?.result) {
        onProgress(100);
        resolve(e.target.result as ArrayBuffer);
      } else {
        reject(new Error('Failed to read file'));
      }
    };
    reader.onerror = () => reject(reader.error);
    reader.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) {
        onProgress(Math.min(100, (e.loaded / e.total) * 100));
      }
    };
    reader.readAsArrayBuffer(file);
  });
}

/**
 * One EPUB inside a ZIP, NOT yet decompressed. `read()` inflates it on
 * demand so a batch importer can consume books one at a time instead of
 * holding every extracted EPUB of the archive in memory at once.
 */
export interface ZipEpubEntry {
  /** The entry's basename (nested paths are flattened). */
  name: string;
  /** Inflate this entry into a File. Intended to be called once. */
  read(): Promise<File>;
}

type JunkTest = (path: string) => boolean;

/**
 * An EPUB to import. macOS adds AppleDouble resource-fork stubs that carry the
 * suffix but are not EPUBs: Archive Utility under `__MACOSX/`, other tools next
 * to the book (`books/._book.epub`).
 */
const isEpubEntry = (path: string, isArchiveJunk: JunkTest): boolean =>
  path.toLowerCase().endsWith('.epub') && !isArchiveJunk(path);

/** The path is flattened to its basename (collisions surface as duplicates downstream). */
const entryBasename = (path: string): string => path.split('/').pop() || path;

const FLAG_ENCRYPTED = 1 << 0;
const ATTRIBUTE_DIRECTORY = 1 << 4;

/**
 * The EPUB entries by the archive's central directory alone: its tail is
 * read here and each book's own byte range when that book is wanted, so an
 * archive of any size is never in memory as a whole.
 *
 * Undefined for an archive that is out of the ordinary (ZIP64, encrypted,
 * another compression method, names that are not UTF-8, a repeated path) or
 * damaged: jszip decides what those are.
 */
async function listByDirectory(
  file: File,
  isArchiveJunk: JunkTest,
  signal: AbortSignal | undefined,
): Promise<ZipEpubEntry[] | undefined> {
  const { blobRangeReader, readZipDirectory, readZipEntry } = await import('@lib/epub/remoteEpub');
  try {
    const port = blobRangeReader(file);
    const { entries } = await readZipDirectory(port);
    const isOrdinary =
      new Set(entries.map((entry) => entry.storedName)).size === entries.length &&
      entries.every(
        ({ flags, method, storedName }) =>
          !(flags & FLAG_ENCRYPTED) && (method === 0 || method === 8) && !storedName.includes('\uFFFD'),
      );
    if (!isOrdinary) return undefined;
    const books = entries.filter((entry) => isEpubEntry(entry.storedName, isArchiveJunk));
    if (books.some((entry) => entry.externalAttributes & ATTRIBUTE_DIRECTORY)) return undefined;
    // Throws where the platform cannot inflate raw deflate data.
    if (books.some((entry) => entry.method === 8)) new DecompressionStream('deflate-raw');

    return books.map((entry) => {
      const name = entryBasename(entry.storedName);
      return {
        name,
        read: async () => {
          throwIfAborted(signal);
          const bytes = await readZipEntry(port, entry);
          if (bytes.byteLength !== entry.uncompressedSize) {
            throw new Error(`"${name}" is damaged inside the ZIP file.`);
          }
          return new File([bytes], name, { type: 'application/epub+zip' });
        },
      };
    });
  } catch (error) {
    logger.debug(`Reading "${file.name}" as a whole:`, error);
    return undefined;
  }
}

/**
 * Enumerate the EPUB entries of a ZIP without decompressing any of them.
 *
 * An ordinary archive is listed from its central directory (see
 * {@link listByDirectory}). Any other is read whole by jszip, which for a
 * multi-GB batch is seconds of nothing to look at: with `onProgress` that
 * read goes through a FileReader so the wait is visible; see
 * {@link readArchiveWithProgress} for why that does not cost a second copy.
 *
 * @param file - The ZIP file to enumerate.
 * @param onProgress - Optional READ progress (0-100); always ends at 100.
 * @param signal - Aborts before the read and inside each `read()`.
 */
export async function listZipEpubEntries(
  file: File,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
): Promise<ZipEpubEntry[]> {
  try {
    throwIfAborted(signal);

    // The junk filter comes with the package parser, so it loads lazily too.
    const { isArchiveJunk } = await import('@lib/epub/structure/packageModel');
    const listed = await listByDirectory(file, isArchiveJunk, signal);
    if (listed) {
      onProgress?.(100);
      return listed;
    }

    const { default: JSZipCtor } = await import('jszip');
    const { decodeEntryNames } = await import('@lib/epub/structure/textEncoding');
    const zip = new JSZipCtor();
    const source = onProgress ? await readArchiveWithProgress(file, onProgress) : file;
    const zipContent = await zip.loadAsync(source, {
      // Asked only for names the archive does not mark as UTF-8. JSZip's own
      // reading swallows the dot after a GBK name, and with it the extension.
      decodeFileName: (bytes) => decodeEntryNames([bytes as Uint8Array])[0],
    });
    const entries: ZipEpubEntry[] = [];

    zipContent.forEach((_, zipEntry) => {
      if (zipEntry.dir) return; // Skip directories
      if (!isEpubEntry(zipEntry.name, isArchiveJunk)) return;

      const name = entryBasename(zipEntry.name);
      entries.push({
        name,
        read: async () => {
          throwIfAborted(signal);
          const blob = await zipEntry.async('blob');
          return new File([blob], name, { type: 'application/epub+zip' });
        },
      });
    });

    return entries;
  } catch (e) {
    if (e instanceof CancellationError) throw e;
    logger.error('Failed to process ZIP file:', e);
    throw new Error('Failed to process ZIP file. It might be corrupted or not a valid ZIP.');
  }
}

/**
 * Unzips a file and extracts all EPUBs contained within.
 * Nested paths are flattened to basenames; non-EPUB entries are skipped.
 *
 * Eager convenience wrapper over {@link listZipEpubEntries} — it materializes
 * every EPUB. Importers should consume the entries one at a time instead.
 *
 * @param file - The ZIP file to process.
 * @param onProgress - Optional callback for extraction progress (0-100).
 * @param signal - Aborts between entries (throws CancellationError).
 * @returns A Promise resolving to an array of EPUB Files.
 */
export async function extractEpubsFromZip(
  file: File,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
): Promise<File[]> {
  const entries = await listZipEpubEntries(file, undefined, signal);
  const epubFiles: File[] = [];

  try {
    for (let i = 0; i < entries.length; i++) {
      throwIfAborted(signal);
      epubFiles.push(await entries[i].read());
      onProgress?.(((i + 1) / entries.length) * 100);

      // Yield to main thread to prevent UI freezing
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } catch (e) {
    if (e instanceof CancellationError) throw e;
    logger.error('Failed to process ZIP file:', e);
    throw new Error('Failed to process ZIP file. It might be corrupted or not a valid ZIP.');
  }

  throwIfAborted(signal);
  return epubFiles;
}
