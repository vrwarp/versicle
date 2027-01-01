/**
 * `remoteEpub` — extract an EPUB's metadata and cover from a handful of
 * byte RANGES, without downloading the whole file. This is the pure engine
 * behind the Google Drive partial-fetch previews (see
 * plan/gdrive-partial-metadata.md); it knows only "how to read an EPUB through
 * a `readRange` port", nothing about Drive or the network gateway.
 *
 * A ZIP's authoritative directory (the End Of Central Directory record +
 * central directory) lives at the END of the archive, not the front. So the
 * first read is a TAIL fetch; from the central directory we compute the exact
 * byte range of each entry we want (container.xml → the OPF → the cover) and
 * fetch only those.
 *
 * OCF permits only stored (method 0) and deflate (method 8); deflate is
 * inflated with the platform-native `DecompressionStream('deflate-raw')` — no
 * decompression dependency. ZIP64 archives (EPUBs > 4 GB / > 65 535 entries)
 * are detected and rejected rather than parsed.
 *
 * Pure module: no store/network/Drive imports. Every malformed-structure path
 * throws {@link UnextractableEpubError} so the caller can negative-cache the
 * file instead of retrying it forever.
 */

// Type-only: the package and cover resolvers load on first use (this module
// rides the eager Drive/library graph, so they stay out of it via dynamic
// import).
import type { ArchivePort } from './structure/bookStructure';
import type { ImageProbe } from './structure/coverResolver';

/** The port the reader pulls bytes through. `end` is INCLUSIVE (HTTP Range). */
export interface RangeReader {
  /** Total file size in bytes (lets the reader compute tail offsets). */
  readonly size: number;
  /** Resolve to the bytes of `[start, end]` inclusive. */
  readRange(start: number, end: number): Promise<ArrayBuffer>;
}

/** The extracted preview. All metadata fields are best-effort/optional. */
export interface RemoteEpubPreview {
  title?: string;
  author?: string;
  description?: string;
  /** Raw OPF `dc:language` (unnormalized). */
  language?: string;
  /** Every `dc:identifier` found (ISBNs, UUIDs, …), in document order. */
  identifiers: string[];
  /** The cover image bytes + its manifest media-type, when one was found. */
  cover?: { bytes: ArrayBuffer; mediaType: string };
}

/** Why a file could not be read via ranges — the negative-cache reason. */
export type UnextractableReason =
  | 'eocd-not-found'
  | 'zip64-unsupported'
  | 'bad-central-directory'
  | 'bad-local-header'
  | 'unsupported-compression'
  | 'missing-container'
  | 'missing-opf'
  | 'inflate-failed';

export class UnextractableEpubError extends Error {
  constructor(public readonly reason: UnextractableReason, detail?: string) {
    super(`EPUB not extractable via ranges (${reason})${detail ? `: ${detail}` : ''}`);
    this.name = 'UnextractableEpubError';
  }
}

/** Cover search budget beyond the OPF: content documents opened, images read. */
const MAX_TEXT_READS = 6;
const MAX_IMAGE_READS = 3;
/** Budget for a title or author the OPF does not supply: NCX, copyright page, title page. */
const MAX_IDENTITY_READS = 5;

// ── ZIP structural constants ────────────────────────────────────────────────
const SIG_LOCAL = 0x04034b50; // PK\x03\x04
const SIG_CENTRAL = 0x02014b50; // PK\x01\x02
const SIG_EOCD = 0x06054b50; // PK\x05\x06
const SIG_ZIP64_LOCATOR = 0x07064b50; // PK\x06\x07
const EOCD_MIN_SIZE = 22;
const ZIP_MAX_COMMENT = 0xffff;
/** How much tail to fetch: EOCD (22) + the max ZIP comment (65535). */
const TAIL_FETCH = EOCD_MIN_SIZE + ZIP_MAX_COMMENT;
/** Slack added past the local-header estimate to grab the entry in one read. */
const LOCAL_EXTRA_SLACK = 512;

/** One file of a ZIP, as its central directory records it. */
export interface ZipEntry {
  /** Entry name with `/` separators, in whichever encoding the archive has it. */
  name: string;
  /** Entry name as other readers see it: some archivers write `\\`, or an encoding other than UTF-8. */
  storedName: string;
  /** General-purpose flags: bit 0 encrypted, bit 3 sizes follow the data, bit 11 UTF-8 name. */
  flags: number;
  method: number;
  /** MS-DOS time and date, as one little-endian 32-bit value. */
  modified: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  externalAttributes: number;
  /** Offset of the local header from the start of the file. */
  localHeaderOffset: number;
}

export interface ZipDirectory {
  entries: ZipEntry[];
  /** Foreign bytes in front of the archive (e.g. a kept download header); normally 0. */
  prefix: number;
}

/** A {@link RangeReader} over bytes already on this device. */
export function blobRangeReader(blob: Blob): RangeReader {
  return {
    size: blob.size,
    readRange: (start, end) => blob.slice(start, end + 1).arrayBuffer(),
  };
}

function dv(buf: ArrayBuffer): DataView {
  return new DataView(buf);
}

/** Inflate a compressed entry (method 0 stored / 8 deflate). */
async function inflate(bytes: Uint8Array<ArrayBuffer>, method: number): Promise<ArrayBuffer> {
  if (method === 0) {
    // Stored: copy out to an owned buffer (bytes may be a view onto a larger one).
    return bytes.slice().buffer;
  }
  if (method !== 8) {
    throw new UnextractableEpubError('unsupported-compression', `method ${method}`);
  }
  try {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    // Corrupt input errors the stream: the failure surfaces through the
    // readable side below, so these write/close rejections are redundant and
    // would otherwise be reported as unhandled promise rejections.
    writer.write(bytes).catch(() => undefined);
    writer.close().catch(() => undefined);
    return await new Response(ds.readable).arrayBuffer();
  } catch (error) {
    throw new UnextractableEpubError('inflate-failed', String(error));
  }
}

interface EndOfCentralDirectory {
  cdOffset: number;
  cdSize: number;
  entryCount: number;
  /** Position of the record within the tail. */
  position: number;
}

/** Locate + parse the EOCD record within the fetched tail buffer. */
function parseEocd(tail: ArrayBuffer): EndOfCentralDirectory {
  const view = dv(tail);
  let position = -1;
  // Scan backwards for the EOCD signature (a ZIP comment may follow it).
  for (let i = tail.byteLength - EOCD_MIN_SIZE; i >= 0; i--) {
    if (view.getUint32(i, true) !== SIG_EOCD) continue;
    const end = i + EOCD_MIN_SIZE + view.getUint16(i + 20, true);
    // The record + its comment should reach the end of the file; failing
    // that, take the last one that fits (bytes were appended after it).
    if (end === tail.byteLength) {
      position = i;
      break;
    }
    if (position < 0 && end < tail.byteLength) position = i;
  }
  if (position < 0) throw new UnextractableEpubError('eocd-not-found');

  const entryCount = view.getUint16(position + 10, true);
  const cdSize = view.getUint32(position + 12, true);
  const cdOffset = view.getUint32(position + 16, true);
  // ZIP64 sentinels, or a ZIP64 locator right before the record — bail (we
  // don't parse the ZIP64 records).
  const zip64 =
    entryCount === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    (position >= 20 && view.getUint32(position - 20, true) === SIG_ZIP64_LOCATOR);
  if (zip64) throw new UnextractableEpubError('zip64-unsupported');
  return { cdOffset, cdSize, entryCount, position };
}

/** The UTF-8 name an archiver adds (Info-ZIP extra field 0x7075) beside one in the encoding of its system. */
function unicodeNameIn(extra: Uint8Array): Uint8Array | undefined {
  for (let at = 0; at + 4 <= extra.length; ) {
    const size = extra[at + 2] | (extra[at + 3] << 8);
    if (extra[at] === 0x75 && extra[at + 1] === 0x70 && size > 5) return extra.subarray(at + 9, at + 4 + size);
    at += 4 + size;
  }
  return undefined;
}

/** Parse the central directory bytes. `prefix` is added to every stored offset. */
async function parseCentralDirectory(cd: ArrayBuffer, entryCount: number, prefix: number): Promise<ZipEntry[]> {
  const view = dv(cd);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  const names: Uint8Array[] = [];
  let offset = 0;
  for (let n = 0; n < entryCount; n++) {
    if (offset + 46 > cd.byteLength || view.getUint32(offset, true) !== SIG_CENTRAL) {
      throw new UnextractableEpubError('bad-central-directory', `entry ${n} at ${offset}`);
    }
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    // A name that runs past the directory (truncated or corrupt record) is
    // malformed structure, not a RangeError out of the typed-array views below.
    if (offset + 46 + nameLen > cd.byteLength) {
      throw new UnextractableEpubError('bad-central-directory', `entry ${n} name at ${offset}`);
    }
    const extra = new Uint8Array(cd, offset + 46 + nameLen, Math.min(extraLen, cd.byteLength - offset - 46 - nameLen));
    const name = unicodeNameIn(extra) ?? new Uint8Array(cd, offset + 46, nameLen);
    const storedName = decoder.decode(name);
    names.push(name);
    entries.push({
      name: storedName.replace(/\\/g, '/'),
      storedName,
      flags: view.getUint16(offset + 8, true),
      method: view.getUint16(offset + 10, true),
      modified: view.getUint32(offset + 12, true),
      crc32: view.getUint32(offset + 16, true),
      compressedSize: view.getUint32(offset + 20, true),
      uncompressedSize: view.getUint32(offset + 24, true),
      externalAttributes: view.getUint32(offset + 38, true),
      localHeaderOffset: view.getUint32(offset + 42, true) + prefix,
    });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  if (entries.some(({ name }) => name.includes('\uFFFD'))) {
    const { decodeEntryNames } = await import('./structure/textEncoding');
    // Decoded before separators are replaced: a byte of a Big5 character may equal a backslash.
    decodeEntryNames(names).forEach((name, i) => (entries[i].name = name.replace(/\\/g, '/')));
  }
  return entries;
}

/** Read a ZIP's file list from its tail: one or two ranged reads. */
export async function readZipDirectory(port: RangeReader): Promise<ZipDirectory> {
  if (port.size <= 0) throw new UnextractableEpubError('eocd-not-found', 'empty file');
  const tailStart = Math.max(0, port.size - TAIL_FETCH);
  const tail = await port.readRange(tailStart, port.size - 1);
  const { cdOffset, cdSize, entryCount, position } = parseEocd(tail);

  const read = async (start: number): Promise<ArrayBuffer> => {
    const end = start + cdSize;
    if (start >= tailStart) return tail.slice(start - tailStart, end - tailStart);
    if (end <= tailStart) return port.readRange(start, end - 1);
    // The directory of a book with many files begins in front of the tail: only that part is missing.
    const front = await port.readRange(start, tailStart - 1);
    const rest = tail.slice(0, end - tailStart);
    const whole = new Uint8Array(front.byteLength + rest.byteLength);
    whole.set(new Uint8Array(front));
    whole.set(new Uint8Array(rest), front.byteLength);
    return whole.buffer;
  };
  // Bytes in front of the archive shift everything in it: the directory then
  // sits right before its end record rather than at the recorded offset.
  const recorded = await read(cdOffset);
  const adjacent = tailStart + position - cdSize;
  const shifted =
    adjacent > cdOffset && (recorded.byteLength < 4 || dv(recorded).getUint32(0, true) !== SIG_CENTRAL);
  if (!shifted) return { entries: await parseCentralDirectory(recorded, entryCount, 0), prefix: 0 };
  const prefix = adjacent - cdOffset;
  return { entries: await parseCentralDirectory(await read(adjacent), entryCount, prefix), prefix };
}

/** Read + inflate one entry through the range port. */
export async function readZipEntry(port: RangeReader, entry: ZipEntry): Promise<ArrayBuffer> {
  if (entry.compressedSize === 0) return new ArrayBuffer(0);

  // One optimistic read: local header (30 + name + a slack for the extra field)
  // plus the compressed data. If the extra field overruns the slack, re-read
  // the data range exactly.
  const guessLen = 30 + entry.name.length + LOCAL_EXTRA_SLACK + entry.compressedSize;
  const guessEnd = Math.min(port.size - 1, entry.localHeaderOffset + guessLen - 1);
  const headBuf = await port.readRange(entry.localHeaderOffset, guessEnd);
  const view = dv(headBuf);
  if (headBuf.byteLength < 30 || view.getUint32(0, true) !== SIG_LOCAL) {
    throw new UnextractableEpubError('bad-local-header', entry.name);
  }
  const nameLen = view.getUint16(26, true);
  const extraLen = view.getUint16(28, true);
  const dataStart = 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;

  let compressed: Uint8Array<ArrayBuffer>;
  if (dataEnd <= headBuf.byteLength) {
    compressed = new Uint8Array(headBuf, dataStart, entry.compressedSize);
  } else {
    const absStart = entry.localHeaderOffset + dataStart;
    const exact = await port.readRange(absStart, absStart + entry.compressedSize - 1);
    compressed = new Uint8Array(exact);
  }
  return inflate(compressed, entry.method);
}

/**
 * `port`, answering from the archive's tail whatever lies within it. The
 * directory read fetches up to 64 KiB, which holds all of a small book and
 * often the OPF of a large one; asking for those bytes again costs a request.
 */
function reusingTail(port: RangeReader): RangeReader {
  let tail: { start: number; bytes: ArrayBuffer } | undefined;
  return {
    size: port.size,
    async readRange(start, end) {
      if (tail && start >= tail.start && end < port.size) return tail.bytes.slice(start - tail.start, end - tail.start + 1);
      const bytes = await port.readRange(start, end);
      // A reader that answers with more or less than asked is not to be indexed into.
      if (!tail && end === port.size - 1 && bytes.byteLength === end - start + 1) tail = { start, bytes };
      return bytes;
    },
  };
}

/** `read`, fetching each path once. A failed read is forgotten, so the next caller tries again. */
function remembered<T>(read: (zipPath: string) => Promise<T>): (zipPath: string) => Promise<T> {
  const reads = new Map<string, Promise<T>>();
  return (zipPath) => {
    let content = reads.get(zipPath);
    if (!content) {
      content = read(zipPath);
      reads.set(zipPath, content);
      content.catch(() => reads.delete(zipPath));
    }
    return content;
  };
}

// ── The package ─────────────────────────────────────────────────────────────

/** An EPUB opened through a range port: its OPF located, its files readable by zip path. */
interface RemoteEpub {
  opfPath: string;
  readText(zipPath: string): Promise<string | undefined>;
  readBytes(zipPath: string): Promise<ArrayBuffer | undefined>;
}

/**
 * Open an EPUB through the range port. Archives whose container file is
 * missing, sits one folder down, or misspells the OPF's path are read as
 * they are — see `locatePackage`.
 */
async function openRemoteEpub(archive: RangeReader): Promise<RemoteEpub> {
  const port = reusingTail(archive);
  const { entries } = await readZipDirectory(port);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const { CONTAINER_PATH, locatePackage } = await import('./structure/packageModel');
  const { entryFinder } = await import('./structure/paths');
  const { decodeText } = await import('./structure/textEncoding');
  const find = entryFinder([...byName.keys()]);

  const readBytes = async (zipPath: string): Promise<ArrayBuffer | undefined> => {
    const entry = byName.get(find(zipPath) ?? '');
    return entry && readZipEntry(port, entry);
  };
  const readText = async (zipPath: string): Promise<string | undefined> => {
    const bytes = await readBytes(zipPath);
    return bytes && decodeText(new Uint8Array(bytes)).replace(/^\uFEFF/, '');
  };

  const location = await locatePackage([...byName.keys()], readText);
  if (!location) {
    throw new UnextractableEpubError(byName.has(CONTAINER_PATH) ? 'missing-opf' : 'missing-container');
  }
  return { opfPath: location.opf, readText, readBytes };
}

/** Open the EPUB and parse its OPF. */
async function openPackage(port: RangeReader) {
  const epub = await openRemoteEpub(port);
  const opfText = await epub.readText(epub.opfPath);
  if (!opfText) throw new UnextractableEpubError('missing-opf', epub.opfPath);
  const { parseMarkup } = await import('./structure/markup');
  const { escapeStrayAmpersands, parsePackageDocument } = await import('./structure/packageModel');
  const { PackageIndex } = await import('./structure/packageIndex');
  const opf = parseMarkup(escapeStrayAmpersands(opfText));
  return { epub, opf, index: new PackageIndex(parsePackageDocument(opf, epub.opfPath)) };
}

/**
 * `read`, answering `undefined` once `limit` files were fetched. Paths not in
 * the archive are free; a read that fails is not, as it was a request all the
 * same (a dropped connection, an entry that does not inflate).
 */
function budgeted<T>(limit: number, read: (zipPath: string) => Promise<T | undefined>) {
  let reads = 0;
  return async (zipPath: string): Promise<T | undefined> => {
    if (reads >= limit) return undefined;
    let content: T | undefined;
    try {
      content = await read(zipPath);
    } catch (error) {
      reads++;
      throw error;
    }
    if (content !== undefined) reads++;
    return content;
  };
}

/**
 * Read an EPUB's metadata + cover through the range port. Fetches: the tail
 * (EOCD + central directory), META-INF/container.xml, the OPF, and the cover
 * entry — typically 3–5 small ranged reads total.
 */
export async function readRemoteEpubPreview(
  port: RangeReader,
  options: { probe?: ImageProbe } = {},
): Promise<RemoteEpubPreview> {
  const { epub, opf, index } = await openPackage(port);
  const { byLocalName } = await import('./structure/markup');
  const identifiers = byLocalName(opf, 'identifier')
    .map((el) => el.textContent?.trim())
    .filter((v): v is string => !!v);

  // 1. Title and author. Nearly every package states them; the exceptions
  //    may cost a few small reads of the book's own front matter.
  const { resolveTitleAndAuthor } = await import('./structure/copyrightPage');
  //    The cover search below opens the same first pages.
  const readPackageText = remembered(epub.readText);
  const readFrontMatter = budgeted(MAX_IDENTITY_READS, readPackageText);
  const { title, author } = await resolveTitleAndAuthor({
    index,
    readText: (path) => readFrontMatter(index.toZipPath(path)).catch(() => undefined),
  });

  const preview: RemoteEpubPreview = {
    title,
    author,
    description: index.model.metadata?.description,
    language: index.model.metadata?.language,
    identifiers,
  };

  // 2. Cover — best effort; a missing/failed cover never fails the preview.
  //    The shared resolver (@lib/epub/structure) handles the malformed
  //    shapes (cover only in a cover page, meta naming an href, encoded
  //    names, corrupt declared files). Reads are capped: the OPF is parsed
  //    once, at most MAX_TEXT_READS documents and MAX_IMAGE_READS images are
  //    fetched, so a pathological book costs a bounded number of ranges.
  try {
    const { resolveStructureCover } = await import('./structure/bookStructure');
    const readText = budgeted(MAX_TEXT_READS, readPackageText);
    const readImage = budgeted(MAX_IMAGE_READS, epub.readBytes);
    const archive: ArchivePort = {
      readText,
      async readBlob(zipPath, mediaType) {
        const bytes = await readImage(zipPath);
        return bytes?.byteLength ? new Blob([bytes], { type: mediaType }) : undefined;
      },
    };
    // The nav and NCX are left unread: the cover search only gains landmarks from them, at a read each.
    const cover = await resolveStructureCover({ index, nav: null, ncx: null, identifiers }, archive, options.probe);
    if (cover.pick) {
      preview.cover = {
        bytes: await cover.pick.blob.arrayBuffer(),
        mediaType: cover.pick.candidate.mediaType || 'image/jpeg',
      };
    }
  } catch {
    // Cover inflate/read failure is non-fatal: keep the metadata preview.
  }

  return preview;
}

export interface EpubIdentity {
  title?: string;
  author?: string;
  /** The first title and creator as the package writes them. */
  declared: { title?: string; author?: string };
}

/**
 * Title and author of an EPUB on this device, derived exactly as an import
 * derives them but without opening the book in epub.js: usually the zip's
 * tail and the OPF are all that is read.
 */
export async function readEpubIdentity(file: Blob): Promise<EpubIdentity> {
  const { epub, index } = await openPackage(blobRangeReader(file));
  const { resolveTitleAndAuthor } = await import('./structure/copyrightPage');
  const { title, author } = await resolveTitleAndAuthor({
    index,
    readText: (path) => epub.readText(index.toZipPath(path)).catch(() => undefined),
  });
  const { titles, credits } = index.model.metadata!;
  return {
    title,
    author,
    declared: { title: titles[0]?.text, author: credits.find((c) => c.element === 'creator')?.name },
  };
}
