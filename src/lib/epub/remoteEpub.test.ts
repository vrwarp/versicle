/**
 * remoteEpub fixture matrix: real EPUB ZIPs built in-memory with jszip,
 * read back through a buffer-backed RangeReader. Covers EPUB2/EPUB3 cover
 * conventions, stored vs deflated entries, ZIP comments, a central directory
 * that straddles the tail window, missing cover, malformed OPF, ZIP64 bail,
 * and that large files are read via targeted ranges (not fully buffered).
 */
import { describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import {
  readEpubIdentity,
  readRemoteEpubPreview,
  UnextractableEpubError,
  type RangeReader,
} from './remoteEpub';
import { MALFORMED_EPUB_FIXTURES, buildFixtureEpub, probePngHeader } from '@test/harness/epubFixtures';

const CONTAINER_XML = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

interface OpfOpts {
  title?: string;
  creator?: string;
  description?: string;
  language?: string;
  identifiers?: string[];
  /** 'epub3' → properties="cover-image"; 'epub2' → <meta name="cover">; 'none'. */
  coverStyle?: 'epub3' | 'epub2' | 'none';
}

function buildOpf(o: OpfOpts): string {
  const ids = (o.identifiers ?? ['urn:isbn:9781234567890'])
    .map((v, i) => `<dc:identifier id="id${i}">${v}</dc:identifier>`)
    .join('\n    ');
  const coverItem =
    o.coverStyle === 'epub3'
      ? `<item id="cover-img" href="images/cover.png" media-type="image/png" properties="cover-image"/>`
      : o.coverStyle === 'epub2'
        ? `<item id="cover-img" href="images/cover.png" media-type="image/png"/>`
        : '';
  const coverMeta = o.coverStyle === 'epub2' ? `<meta name="cover" content="cover-img"/>` : '';
  return `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${o.title ?? 'Untitled'}</dc:title>
    <dc:creator>${o.creator ?? 'Anon'}</dc:creator>
    ${o.description ? `<dc:description>${o.description}</dc:description>` : ''}
    <dc:language>${o.language ?? 'en'}</dc:language>
    ${ids}
    ${coverMeta}
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml"/>
    ${coverItem}
  </manifest>
  <spine><itemref idref="nav"/></spine>
</package>`;
}

/** A recognizable PNG-ish cover payload (bytes don't need to be a valid PNG). */
const COVER_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]);

async function buildEpub(
  opf: OpfOpts,
  opts: {
    compression?: 'STORE' | 'DEFLATE';
    comment?: string;
    padBytes?: number;
    withCover?: boolean;
  } = {},
): Promise<ArrayBuffer> {
  const zip = new JSZip();
  const compression = opts.compression ?? 'DEFLATE';
  // mimetype is conventionally stored uncompressed and first.
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', CONTAINER_XML, { compression });
  zip.file('OEBPS/content.opf', buildOpf(opf), { compression });
  const withCover = opts.withCover ?? opf.coverStyle !== 'none';
  if (withCover) {
    zip.file('OEBPS/images/cover.png', COVER_BYTES, { compression });
  }
  if (opts.padBytes) {
    // A big early entry pushes the central directory well past the file start,
    // so a large file is read via targeted ranges rather than fully buffered.
    zip.file('OEBPS/pad.bin', new Uint8Array(opts.padBytes), { compression: 'STORE' });
  }
  return zip.generateAsync({
    type: 'arraybuffer',
    comment: opts.comment,
  });
}

function bufferReader(buf: ArrayBuffer): RangeReader & { bytesRead: number } {
  return {
    size: buf.byteLength,
    bytesRead: 0,
    async readRange(start: number, end: number): Promise<ArrayBuffer> {
      this.bytesRead += end - start + 1;
      return buf.slice(start, end + 1);
    },
  };
}

describe('readRemoteEpubPreview', () => {
  it('extracts metadata + cover from an EPUB3 (cover-image property, deflated)', async () => {
    const buf = await buildEpub({
      title: 'Project Hail Mary',
      creator: 'Andy Weir',
      description: 'A lone astronaut.',
      language: 'en',
      identifiers: ['urn:isbn:9780593135204'],
      coverStyle: 'epub3',
    });
    const preview = await readRemoteEpubPreview(bufferReader(buf));
    expect(preview.title).toBe('Project Hail Mary');
    expect(preview.author).toBe('Andy Weir');
    expect(preview.description).toBe('A lone astronaut.');
    expect(preview.language).toBe('en');
    expect(preview.identifiers).toContain('urn:isbn:9780593135204');
    expect(preview.cover).toBeDefined();
    expect(new Uint8Array(preview.cover!.bytes)).toEqual(COVER_BYTES);
    expect(preview.cover!.mediaType).toBe('image/png');
  });

  it('resolves an EPUB2 cover via <meta name="cover">', async () => {
    const buf = await buildEpub({ title: 'Old Book', coverStyle: 'epub2' });
    const preview = await readRemoteEpubPreview(bufferReader(buf));
    expect(preview.title).toBe('Old Book');
    expect(preview.cover).toBeDefined();
    expect(new Uint8Array(preview.cover!.bytes)).toEqual(COVER_BYTES);
  });

  it('reads a fully STORED (uncompressed) archive', async () => {
    const buf = await buildEpub({ title: 'Stored', coverStyle: 'epub3' }, { compression: 'STORE' });
    const preview = await readRemoteEpubPreview(bufferReader(buf));
    expect(preview.title).toBe('Stored');
    expect(new Uint8Array(preview.cover!.bytes)).toEqual(COVER_BYTES);
  });

  it('tolerates a trailing ZIP comment (EOCD not at the very end)', async () => {
    const buf = await buildEpub(
      { title: 'Commented', coverStyle: 'epub3' },
      { comment: 'generated by a tool' },
    );
    const preview = await readRemoteEpubPreview(bufferReader(buf));
    expect(preview.title).toBe('Commented');
  });

  it('returns metadata with no cover when none is present', async () => {
    const buf = await buildEpub({ title: 'Text Only', coverStyle: 'none' }, { withCover: false });
    const preview = await readRemoteEpubPreview(bufferReader(buf));
    expect(preview.title).toBe('Text Only');
    expect(preview.cover).toBeUndefined();
  });

  it('reads a >64KB archive via targeted ranges, not a full buffer', async () => {
    const padBytes = 200 * 1024;
    const buf = await buildEpub(
      { title: 'Large', coverStyle: 'epub3' },
      { padBytes, compression: 'DEFLATE' },
    );
    const reader = bufferReader(buf);
    const preview = await readRemoteEpubPreview(reader);
    expect(preview.title).toBe('Large');
    expect(new Uint8Array(preview.cover!.bytes)).toEqual(COVER_BYTES);
    // We must NOT have pulled the whole (200KB+) file down.
    expect(reader.bytesRead).toBeLessThan(buf.byteLength);
    expect(reader.bytesRead).toBeLessThan(padBytes);
  });

  it('throws UnextractableEpubError on a malformed OPF (no rootfile path)', async () => {
    // Hand-build an archive whose container.xml has no full-path.
    const zip = new JSZip();
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    zip.file(
      'META-INF/container.xml',
      `<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile media-type="application/oebps-package+xml"/></rootfiles></container>`,
    );
    const buf = await zip.generateAsync({ type: 'arraybuffer' });
    const error = await readRemoteEpubPreview(bufferReader(buf)).catch((e) => e);
    expect(error).toBeInstanceOf(UnextractableEpubError);
    expect(error.reason).toBe('missing-opf');
  });

  it('bails on a ZIP64 sentinel EOCD', async () => {
    // Minimal 22-byte EOCD with entryCount = 0xffff (ZIP64 marker).
    const buf = new ArrayBuffer(22);
    const view = new DataView(buf);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(10, 0xffff, true); // total entries → ZIP64 sentinel
    const error = await readRemoteEpubPreview(bufferReader(buf)).catch((e) => e);
    expect(error).toBeInstanceOf(UnextractableEpubError);
    expect(error.reason).toBe('zip64-unsupported');
  });

  it('reports inflate-failed (without an unhandled rejection) for corrupt deflate data', async () => {
    const buf = await buildEpub({ coverStyle: 'none' });
    const bytes = new Uint8Array(buf);
    // Locate container.xml's local header (the first occurrence of its name)
    // and trash the start of its compressed data (0xff = reserved block type).
    const nameBytes = new TextEncoder().encode('META-INF/container.xml');
    let nameAt = -1;
    for (let i = 0; i + nameBytes.length <= bytes.length && nameAt < 0; i++) {
      if (nameBytes.every((b, j) => bytes[i + j] === b)) nameAt = i;
    }
    expect(nameAt).toBeGreaterThanOrEqual(30);
    const extraLen = new DataView(buf).getUint16(nameAt - 2, true);
    bytes.fill(0xff, nameAt + nameBytes.length + extraLen, nameAt + nameBytes.length + extraLen + 8);

    const error = await readRemoteEpubPreview(bufferReader(buf)).catch((e) => e);
    expect(error).toBeInstanceOf(UnextractableEpubError);
    expect(error.reason).toBe('inflate-failed');
    // Let any stray stream-rejection surface before the test ends.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it('throws when no EOCD signature is present at all', async () => {
    const buf = new TextEncoder().encode('not a zip file at all').buffer;
    const error = await readRemoteEpubPreview(bufferReader(buf)).catch((e) => e);
    expect(error).toBeInstanceOf(UnextractableEpubError);
    expect(error.reason).toBe('eocd-not-found');
  });
});

describe('regression: percent-encoded cover href / cover via XHTML', () => {
  // The preview resolves covers with the shared structure resolver and looks
  // zip entries up by the decoded manifest href. Books whose cover lives only
  // in a cover page, or whose file name needs percent-encoding, must still
  // preview with a cover.
  const fixture = (name: string) => MALFORMED_EPUB_FIXTURES.find((f) => f.name === name)!;
  const coverBytes = (name: string, zipPath: string) => fixture(name).files[zipPath] as Uint8Array;

  const preview = async (name: string, probe?: Parameters<typeof readRemoteEpubPreview>[1]) => {
    const bytes = await buildFixtureEpub(fixture(name));
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return readRemoteEpubPreview(bufferReader(buf), probe);
  };

  it('C6: decodes the manifest href to find the zip entry', async () => {
    const result = await preview('href-variants');
    expect(new Uint8Array(result.cover!.bytes)).toEqual(coverBytes('href-variants', 'OEBPS/Images/cover art.png'));
  });

  it('C1: finds the cover inside an undeclared cover page', async () => {
    const result = await preview('nav-subfolder-undeclared-cover');
    expect(result.cover?.mediaType).toBe('image/png');
    expect(new Uint8Array(result.cover!.bytes)).toEqual(
      coverBytes('nav-subfolder-undeclared-cover', 'OEBPS/Images/img-0001.png'),
    );
  });

  it('C7: skips a corrupt declared cover and a logo within the read budget', async () => {
    const result = await preview('cover-meta-href-corrupt', { probe: probePngHeader });
    expect(new Uint8Array(result.cover!.bytes)).toEqual(coverBytes('cover-meta-href-corrupt', 'OEBPS/Images/front.png'));
  });

  it('opens at most six documents and three images in search of a cover', async () => {
    const numbers = Array.from({ length: 12 }, (_, i) => i);
    // Longer than what is read of the next file along with one.
    const filling = ' '.repeat(4000);
    const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml">${filling}<body>${body}</body></html>`;
    const opf = `<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Tide</dc:title><dc:creator>Ada Marsh</dc:creator></metadata>
      <manifest>
        <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
        ${numbers.map((i) => `<item id="p${i}" href="p${i}.xhtml" media-type="application/xhtml+xml"/><item id="i${i}" href="i${i}.png" media-type="image/png"/>`).join('')}
        <item id="spare" href="front.png" media-type="image/png"/>
      </manifest>
      <spine><itemref idref="cover"/>${numbers.map((i) => `<itemref idref="p${i}"/>`).join('')}</spine>
    </package>`;
    const zip = new JSZip();
    zip.file('META-INF/container.xml', CONTAINER_XML);
    zip.file('OEBPS/content.opf', opf);
    zip.file('OEBPS/cover.xhtml', page(`<!--document c-->${numbers.map((i) => `<img src="i${i}.png"/>`).join('')}`));
    for (const i of numbers) {
      zip.file(`OEBPS/p${i}.xhtml`, page(`<!--document ${i}--><p>Nothing to see.</p>`));
      zip.file(`OEBPS/i${i}.png`, `${filling}picture ${i};`);
    }
    zip.file('OEBPS/front.png', `${filling}picture spare;`);
    // The end of the archive is read in one piece: keep everything else out of it.
    zip.file('OEBPS/padding.bin', new Uint8Array(200_000));
    const reader = bufferReader(await zip.generateAsync({ type: 'arraybuffer', compression: 'STORE' }));

    const fetched = new Set<string>();
    const recording: RangeReader = {
      size: reader.size,
      async readRange(start, end) {
        const bytes = await reader.readRange(start, end);
        for (const [mark] of new TextDecoder().decode(bytes).matchAll(/(?:document|picture) \w+/g)) fetched.add(mark);
        return bytes;
      },
    };
    const preview = await readRemoteEpubPreview(recording, { probe: async () => ({ width: 40, height: 40 }) });
    expect(preview.cover).toBeUndefined();
    const count = (kind: string) => [...fetched].filter((mark) => mark.startsWith(kind)).length;
    expect({ documents: count('document'), pictures: count('picture') }).toEqual({ documents: 6, pictures: 3 });
  });
});

describe('regression: archives and metadata that are not laid out by the book', () => {
  /** An EPUB from explicit files; `opf` metadata is written as given. */
  const zipOf = (files: Record<string, string>): Promise<ArrayBuffer> => {
    const zip = new JSZip();
    for (const [name, text] of Object.entries(files)) zip.file(name, text, { createFolders: false });
    return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  };
  const opfWith = (metadata: string, items = '', refs = '') =>
    `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${metadata}</metadata>` +
    `<manifest>${items}</manifest><spine>${refs}</spine></package>`;
  const TIDE = opfWith('<dc:title>The Tide</dc:title><dc:creator>Ada Marsh</dc:creator>');
  const previewOf = async (files: Record<string, string>) => readRemoteEpubPreview(bufferReader(await zipOf(files)));

  it('reads a book zipped inside its folder', async () => {
    const preview = await previewOf({
      '__MACOSX/The Tide/._mimetype': 'x',
      'The Tide/META-INF/container.xml': CONTAINER_XML,
      'The Tide/OEBPS/content.opf': TIDE,
    });
    expect(preview).toMatchObject({ title: 'The Tide', author: 'Ada Marsh' });
  });

  it('reads a book whose container file is missing or misspells the OPF path', async () => {
    expect(await previewOf({ 'OPS/tide.opf': TIDE })).toMatchObject({ title: 'The Tide' });
    for (const path of ['/OEBPS/content.opf', 'oebps/CONTENT.opf', 'OEBPS\\content.opf']) {
      const container = CONTAINER_XML.replace('OEBPS/content.opf', path);
      expect(await previewOf({ 'META-INF/container.xml': container, 'OEBPS/content.opf': TIDE })).toMatchObject({ title: 'The Tide' });
    }
  });

  it('still reports an archive with no package, or two', async () => {
    await expect(previewOf({ 'readme.txt': 'x' })).rejects.toMatchObject({ reason: 'missing-container' });
    await expect(previewOf({ 'META-INF/container.xml': CONTAINER_XML, 'x.txt': 'x' })).rejects.toMatchObject({ reason: 'missing-opf' });
    await expect(previewOf({ 'a/one.opf': TIDE, 'b/two.opf': TIDE })).rejects.toMatchObject({ reason: 'missing-container' });
  });

  it('reads past bytes added in front of the archive or after it', async () => {
    const zip = new Uint8Array(await zipOf({ 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': TIDE }));
    const front = new TextEncoder().encode('HTTP/1.1 200 OK\r\n\r\n');
    for (const parts of [[front, zip], [zip, front], [front, zip, front]]) {
      const bytes = await new Blob(parts as BlobPart[]).arrayBuffer();
      expect(await readRemoteEpubPreview(bufferReader(bytes))).toMatchObject({ title: 'The Tide', author: 'Ada Marsh' });
    }
  });

  it('shows the principal authors, as an import would', async () => {
    const metadata =
      '<dc:title>The Tide : Its Causes</dc:title><dc:creator id="a">Marsh, Ada</dc:creator><dc:creator id="b">Bo Quill</dc:creator>' +
      '<dc:creator id="c">Cy Reed</dc:creator><meta refines="#b" property="role">aut</meta><meta refines="#c" property="role">ill</meta>';
    const preview = await previewOf({ 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': opfWith(metadata) });
    expect(preview).toMatchObject({ title: 'The Tide: Its Causes', author: 'Ada Marsh and Bo Quill' });
  });

  it('looks for a missing author in a bounded number of reads', async () => {
    const pages = Array.from({ length: 30 }, (_, i) => `ch${i}.xhtml`);
    const opf = opfWith(
      '<dc:title>The Tide</dc:title>',
      pages.map((name, i) => `<item id="p${i}" href="${name}" media-type="application/xhtml+xml"/>`).join(''),
      pages.map((_, i) => `<itemref idref="p${i}"/>`).join(''),
    );
    const body = (text: string) => `<html xmlns="http://www.w3.org/1999/xhtml"><body><p>${text}</p></body></html>`;
    const files = {
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': opf,
      ...Object.fromEntries(pages.map((name) => [`OEBPS/${name}`, body('Nothing to see.')])),
    };
    const buf = await zipOf({ ...files, 'OEBPS/ch2.xhtml': body('Copyright © 2015 by Ada Marsh') });
    expect((await readRemoteEpubPreview(bufferReader(buf))).author).toBe('Ada Marsh');

    let ranges = 0;
    const reader = bufferReader(await zipOf(files));
    const counting: RangeReader = { size: reader.size, readRange: (a, b) => (ranges++, reader.readRange(a, b)) };
    expect((await readRemoteEpubPreview(counting)).author).toBeUndefined();
    expect(ranges).toBeLessThanOrEqual(12);
  });

  it('readEpubIdentity reports what an import derives beside what the package declares', async () => {
    const metadata = '<dc:title>The Tide, eBook</dc:title><dc:creator opf:role="aut" xmlns:opf="http://www.idpf.org/2007/opf">Marsh, Ada</dc:creator><dc:creator opf:role="aut" xmlns:opf="http://www.idpf.org/2007/opf">Bo Quill</dc:creator>';
    const buf = await zipOf({ 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': opfWith(metadata) });
    expect(await readEpubIdentity(new Blob([buf]))).toEqual({
      title: 'The Tide',
      author: 'Ada Marsh and Bo Quill',
      declared: { title: 'The Tide, eBook', author: 'Marsh, Ada' },
    });
  });
});

describe('regression: bytes already fetched are not requested again', () => {
  const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`;
  const opf = `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Tide</dc:title></metadata>
    <manifest>${[0, 1, 2].map((i) => `<item id="p${i}" href="p${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
    <spine>${[0, 1, 2].map((i) => `<itemref idref="p${i}"/>`).join('')}</spine></package>`;
  const archive = (paddingAtEnd: number): Promise<ArrayBuffer> => {
    const zip = new JSZip();
    zip.file('META-INF/container.xml', CONTAINER_XML);
    zip.file('OEBPS/content.opf', opf);
    // Longer than what is read of the next file along with one.
    for (const i of [0, 1, 2]) zip.file(`OEBPS/p${i}.xhtml`, page(`<p>Nothing to see.</p>${' '.repeat(2000)}`));
    if (paddingAtEnd) zip.file('OEBPS/padding.bin', new Uint8Array(paddingAtEnd));
    return zip.generateAsync({ type: 'arraybuffer', compression: 'STORE' });
  };
  const rangesOf = async (buf: ArrayBuffer): Promise<number[]> => {
    const starts: number[] = [];
    const reader = bufferReader(buf);
    await readRemoteEpubPreview({ size: reader.size, readRange: (a, b) => (starts.push(a), reader.readRange(a, b)) });
    return starts;
  };

  it('reads an archive that fits the tail in one request', async () => {
    expect(await rangesOf(await archive(0))).toEqual([0]);
  });

  it('reads a page once for the author and the cover', async () => {
    const starts = await rangesOf(await archive(200_000));
    expect(starts.length).toBeGreaterThan(3);
    expect(new Set(starts).size).toBe(starts.length);
  });

  it('completes a directory longer than the tail from the part in front of it', async () => {
    const zip = new JSZip();
    zip.file('META-INF/container.xml', CONTAINER_XML);
    zip.file('OEBPS/content.opf', opf);
    zip.file('OEBPS/padding.bin', new Uint8Array(100_000));
    for (let i = 0; i < 1500; i++) zip.file(`OEBPS/images/a-picture-with-a-long-name-${i}.png`, '');
    const reader = bufferReader(await zip.generateAsync({ type: 'arraybuffer', compression: 'STORE' }));
    const ranges: [number, number][] = [];
    const preview = await readRemoteEpubPreview({
      size: reader.size,
      readRange: (a, b) => (ranges.push([a, b]), reader.readRange(a, b)),
    });
    expect(preview.title).toBe('The Tide');
    expect(ranges[1][1]).toBe(ranges[0][0] - 1);
  });

  it('parses the package document once', async () => {
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    try {
      await rangesOf(await archive(0));
      expect(parse.mock.calls.filter(([text]) => String(text).includes('<package'))).toHaveLength(1);
    } finally {
      parse.mockRestore();
    }
  });
});

describe('regression: a central directory entry whose name overruns the directory', () => {
  it('is reported as unextractable rather than thrown as a RangeError', async () => {
    const buf = await buildEpub({ title: 'Cut Short', coverStyle: 'none' });
    const view = new DataView(buf);
    // No ZIP comment: the end record is the last 22 bytes.
    const eocd = buf.byteLength - 22;
    const entryCount = view.getUint16(eocd + 10, true);
    let offset = view.getUint32(eocd + 16, true);
    for (let n = 0; n < entryCount - 1; n++) {
      offset += 46 + view.getUint16(offset + 28, true) + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
    // The last entry claims a name far longer than what is left of the directory.
    view.setUint16(offset + 28, 0xffff, true);

    const error = await readRemoteEpubPreview(bufferReader(buf)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnextractableEpubError);
    expect((error as UnextractableEpubError).reason).toBe('bad-central-directory');
  });
});

describe('regression: reads that fail count against the cover search budget', () => {
  it('stops asking for documents once six requests for them have failed', async () => {
    const numbers = Array.from({ length: 20 }, (_, i) => i);
    // Longer than what is read of the next file along with one.
    const filling = ' '.repeat(4000);
    const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml">${filling}<body>${body}</body></html>`;
    const opf = `<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Tide</dc:title><dc:creator>Ada Marsh</dc:creator></metadata>
      <manifest>
        ${numbers.map((i) => `<item id="p${i}" href="p${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}
        <item id="art" href="art.png" media-type="image/png"/>
      </manifest>
      <spine>${numbers.map((i) => `<itemref idref="p${i}"/>`).join('')}</spine>
    </package>`;
    const zip = new JSZip();
    zip.file('META-INF/container.xml', CONTAINER_XML);
    zip.file('OEBPS/content.opf', opf);
    for (const i of numbers) zip.file(`OEBPS/p${i}.xhtml`, page(`<!--document ${i}--><p>Nothing to see.</p>`));
    zip.file('OEBPS/art.png', `${filling}picture;`);
    // The end of the archive is read in one piece: keep everything else out of it.
    zip.file('OEBPS/padding.bin', new Uint8Array(200_000));
    const reader = bufferReader(await zip.generateAsync({ type: 'arraybuffer', compression: 'STORE' }));

    // Every request for a content document fails, as when the connection drops
    // or the host throttles: each one was still a request.
    let failed = 0;
    const failing: RangeReader = {
      size: reader.size,
      async readRange(start, end) {
        const bytes = await reader.readRange(start, end);
        if (/document \d+/.test(new TextDecoder().decode(bytes))) {
          failed++;
          throw new Error('network down');
        }
        return bytes;
      },
    };
    const preview = await readRemoteEpubPreview(failing, { probe: async () => ({ width: 40, height: 40 }) });
    expect(preview.title).toBe('The Tide');
    expect(preview.cover).toBeUndefined();
    expect(failed).toBe(6);
  });
});
