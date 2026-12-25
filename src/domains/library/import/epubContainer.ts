/**
 * Container repair: make a zip that holds an EPUB open like an EPUB.
 *
 * epub.js, the reader and the service worker all expect the package where
 * the OCF spec puts it. Some files hold a perfectly good book that is not:
 * the unpacked folder was zipped from outside (everything sits one level
 * down), `META-INF/container.xml` was lost, or it names the OPF in another
 * case or with backslashes, or files are named in GBK or Big5, or the OPF has a bare `&` in a title, which no
 * XML parser accepts. Rather than teach every consumer each variant, the
 * import boundary rewrites such a file once, and the stored binary, its
 * hashes and the reader only ever see the conforming copy.
 *
 * The rewrite works on the zip's bytes: compressed data is copied untouched,
 * and only names, headers and the package's own XML change. That makes it
 * fast, and deterministic — the same input always gives the same output (so
 * the original can be recognized again on restore), and a repaired file
 * needs no repair.
 *
 * A file epub.js can already open is returned as the same `File` object
 * after a look at its tail, whatever else is odd about it: changing its
 * bytes would change its identity.
 */
import { CONTAINER_PATH, escapeStrayAmpersands, isArchiveJunk, locatePackage, repairLinkEscapes } from '@lib/epub/structure/packageModel';
import { blobRangeReader, readZipDirectory, readZipEntry, type ZipEntry } from '@lib/epub/remoteEpub';
import { decodeText } from '@lib/epub/structure/textEncoding';
import { createLogger } from '@lib/logger';

const logger = createLogger('EpubContainer');

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const MIMETYPE = 'application/epub+zip';
const FLAG_ENCRYPTED = 1 << 0;
const FLAG_SIZES_FOLLOW = 1 << 3;
const FLAG_UTF8_NAME = 1 << 11;
/** 1980-01-01 00:00 in MS-DOS form: a fixed date keeps synthesized entries deterministic. */
const DOS_EPOCH = 0x00210000;

/** An entry of the rewritten archive: where its data comes from and what to call it. */
interface OutputEntry extends Omit<ZipEntry, 'localHeaderOffset' | 'storedName'> {
  data: Uint8Array<ArrayBuffer>;
}

const encode = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(new TextEncoder().encode(text));

function crc32(bytes: Uint8Array): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

/** An uncompressed entry holding `text`. */
function storedEntry(name: string, text: string): OutputEntry {
  const data = encode(text);
  return {
    name,
    data,
    flags: FLAG_UTF8_NAME,
    method: 0,
    modified: DOS_EPOCH,
    crc32: crc32(data),
    compressedSize: data.length,
    uncompressedSize: data.length,
    externalAttributes: 0,
  };
}

/** `opfPath` is a zip entry name; readers percent-decode the path given here to get it. */
function containerXml(opfPath: string): string {
  const path = opfPath.replace(/%/g, '%25').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n' +
    `  <rootfiles><rootfile full-path="${path}" media-type="application/oebps-package+xml"/></rootfiles>\n` +
    '</container>\n'
  );
}

/** The fields local and central headers share, from `version needed` to the name length. */
function writeSharedHeader(view: DataView, at: number, entry: OutputEntry, nameLength: number): void {
  view.setUint16(at, 20, true);
  view.setUint16(at + 2, entry.flags, true);
  view.setUint16(at + 4, entry.method, true);
  view.setUint32(at + 6, entry.modified, true);
  view.setUint32(at + 10, entry.crc32, true);
  view.setUint32(at + 14, entry.compressedSize, true);
  view.setUint32(at + 18, entry.uncompressedSize, true);
  view.setUint16(at + 22, nameLength, true);
}

/** Serialize a zip: local headers with data, central directory, end record. */
function writeZip(entries: readonly OutputEntry[]): BlobPart[] {
  const parts: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directorySize = 0;
  for (const entry of entries) {
    const name = encode(entry.name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, SIG_LOCAL, true);
    writeSharedHeader(local, 4, entry, name.length);
    parts.push(local, name, entry.data);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, SIG_CENTRAL, true);
    central.setUint16(4, 20, true);
    writeSharedHeader(central, 6, entry, name.length);
    central.setUint32(38, entry.externalAttributes, true);
    central.setUint32(42, offset, true);
    directory.push(central, name);

    offset += 30 + name.length + entry.data.length;
    directorySize += 46 + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, SIG_EOCD, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return [...parts, ...directory, end];
}

/** Compressed bytes of `entry`, located through its local header. */
function entryData(archive: ArrayBuffer, entry: ZipEntry): Uint8Array<ArrayBuffer> {
  const header = new DataView(archive, entry.localHeaderOffset, 30);
  if (header.getUint32(0, true) !== SIG_LOCAL) throw new Error(`No local header for ${entry.name}`);
  const start = entry.localHeaderOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  return new Uint8Array(archive, start, entry.compressedSize);
}

/**
 * Return `file` itself when it opens as an EPUB (or holds none that can be
 * told apart), else a conforming copy with the same name.
 */
export async function repairEpubContainer(file: File): Promise<File> {
  try {
    const port = blobRangeReader(file);
    const { entries, prefix } = await readZipDirectory(port);
    const byName = new Map(entries.map((entry) => [entry.name, entry]));
    const readText = async (name: string): Promise<string | undefined> => {
      const entry = byName.get(name);
      return entry && decodeText(new Uint8Array(await readZipEntry(port, entry))).replace(/^\uFEFF/, '');
    };
    const location = await locatePackage([...byName.keys()], readText);
    if (!location) return file;
    const packageText = (await readText(location.opf)) ?? '';
    const packageXml = repairLinkEscapes(escapeStrayAmpersands(packageText));
    const asStored = (name: string) => byName.get(name)?.storedName === name;
    // A name in GBK or Big5 comes out of epub.js's zip reader as garbage no link matches.
    const isMisnamed = (e: ZipEntry) => e.name !== e.storedName.replace(/\\/g, '/') && !isArchiveJunk(e.name);
    const conforming = location.conforming && asStored(CONTAINER_PATH) && asStored(location.opf);
    if (conforming && prefix === 0 && packageXml === packageText && !entries.some(isMisnamed)) return file;
    if (entries.some((entry) => entry.flags & FLAG_ENCRYPTED)) return file;

    const { root, opf } = location;
    const archive = await file.arrayBuffer();
    const kept = [...byName.values()]
      .filter((e) => e.name.startsWith(root) && !e.name.endsWith('/') && !isArchiveJunk(e.name))
      .sort((a, b) => a.localHeaderOffset - b.localHeaderOffset)
      .map((e): OutputEntry => {
        const name = e.name.slice(root.length);
        if (e.name === opf && packageXml !== packageText) return storedEntry(name, packageXml);
        // Sizes come from the directory, so nothing has to follow the data.
        return { ...e, name, flags: (e.flags & ~FLAG_SIZES_FOLLOW) | FLAG_UTF8_NAME, data: entryData(archive, e) };
      });
    const mimetype = kept.find((e) => e.name === 'mimetype') ?? storedEntry('mimetype', MIMETYPE);
    const others = kept.filter((e) => e !== mimetype);
    const output = conforming
      ? [mimetype, ...others]
      : [
          mimetype,
          storedEntry(CONTAINER_PATH, containerXml(opf.slice(root.length))),
          ...others.filter((e) => e.name.toLowerCase() !== CONTAINER_PATH.toLowerCase()),
        ];
    logger.info(`Repaired the container of "${file.name}" (package at ${opf})`);
    return new File(writeZip(output), file.name, {
      type: file.type || MIMETYPE,
      lastModified: file.lastModified,
    });
  } catch (error) {
    // Not a zip, or one this cannot take apart: the import reports it.
    logger.debug(`Container check skipped for "${file.name}":`, error);
    return file;
  }
}
