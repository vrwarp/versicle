/**
 * Container repair, checked with jszip (the reader epub.js uses) rather than
 * with the module's own zip code: what matters is that the rewritten file
 * opens elsewhere, holds the same bytes, and is the same file every time.
 */
import { describe, it, expect } from 'vitest';
import ePub from 'epubjs';
import JSZip from 'jszip';
import { disposeBook, whenBookReady } from './epubArchive';
import { blobRangeReader, readRemoteEpubPreview } from '@lib/epub/remoteEpub';
import { repairEpubContainer } from './epubContainer';
import { computeContentHash } from './identity';
import { validateZipSignature } from './validate';

const OPF = '<package xmlns="http://www.idpf.org/2007/opf"><metadata/><manifest/><spine/></package>';
const CHAPTER = `<html><body>${'<p>The tide came in twice that day.</p>'.repeat(50)}</body></html>`;
const container = (fullPath: string) =>
  `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>` +
  `<rootfile full-path="${fullPath}" media-type="application/oebps-package+xml"/></rootfiles></container>`;

const book = (prefix = ''): Record<string, string> => ({
  [`${prefix}mimetype`]: 'application/epub+zip',
  [`${prefix}META-INF/container.xml`]: container('OEBPS/content.opf'),
  [`${prefix}OEBPS/content.opf`]: OPF,
  [`${prefix}OEBPS/Text/ch 1.xhtml`]: CHAPTER,
});

async function epubFile(files: Record<string, string>, options: { streamFiles?: boolean; name?: string } = {}): Promise<File> {
  const zip = new JSZip();
  for (const [name, text] of Object.entries(files)) {
    zip.file(name, text, { date: new Date(Date.UTC(2020, 1, 2, 3, 4, 6)), createFolders: false });
  }
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', streamFiles: options.streamFiles });
  return new File([bytes as BlobPart], options.name ?? 'the-tide.epub', { type: 'application/epub+zip', lastModified: 42 });
}

const open = async (file: File) => JSZip.loadAsync(await file.arrayBuffer(), { checkCRC32: true });
const namesIn = async (file: File) => Object.keys((await open(file)).files);
const rootfileOf = async (file: File) =>
  /full-path="([^"]+)"/.exec(await (await open(file)).file('META-INF/container.xml')!.async('string'))?.[1];

/** The records of the archive's directory, read by hand. */
async function directoryOf(file: File) {
  const view = new DataView(await file.arrayBuffer());
  const records: { at: number; versionNeeded: number; attributes: number }[] = [];
  let at = view.getUint32(view.byteLength - 22 + 16, true);
  while (view.getUint32(at, true) === 0x02014b50) {
    records.push({ at, versionNeeded: view.getUint16(at + 6, true), attributes: view.getUint32(at + 38, true) });
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return records;
}

/** The title epub.js reads from the file, or a rejection when it cannot open it. */
async function titleInEpubJs(file: File): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const book = (ePub as any)(await file.arrayBuffer(), { replacements: 'none' });
  await whenBookReady(book);
  const { title } = await book.loaded.metadata;
  await disposeBook(book);
  return title;
}

describe('repairEpubContainer', () => {
  it('returns the very same File for a conforming EPUB', async () => {
    const file = await epubFile(book());
    expect(await repairEpubContainer(file)).toBe(file);
  });

  it('leaves a file epub.js opens alone, however untidy', async () => {
    const junk = await epubFile({
      ...book(),
      '__MACOSX/OEBPS/._content.opf': 'x',
      'OEBPS/.DS_Store': 'x',
    });
    expect(await repairEpubContainer(junk)).toBe(junk);
    const encoded = await epubFile({
      'META-INF/container.xml': container('My%20Book/content.opf'),
      'My Book/content.opf': OPF,
    });
    expect(await repairEpubContainer(encoded)).toBe(encoded);
  });

  it('lifts a book out of the folder it was zipped in', async () => {
    const file = await epubFile({ ...book('The Tide.epub/'), '__MACOSX/The Tide.epub/._mimetype': 'x', 'read me.txt': 'x' });
    const repaired = await repairEpubContainer(file);

    expect(repaired).not.toBe(file);
    expect(repaired.name).toBe('the-tide.epub');
    expect(repaired.type).toBe('application/epub+zip');
    expect(repaired.lastModified).toBe(42);
    expect(await namesIn(repaired)).toEqual([
      'mimetype',
      'META-INF/container.xml',
      'OEBPS/content.opf',
      'OEBPS/Text/ch 1.xhtml',
    ]);
    expect(await rootfileOf(repaired)).toBe('OEBPS/content.opf');
    expect(await (await open(repaired)).file('OEBPS/Text/ch 1.xhtml')!.async('string')).toBe(CHAPTER);
  });

  it('copies compressed data as it is, also when its sizes were written after it', async () => {
    const plain = await epubFile(book('wrapper/'));
    const streamed = await epubFile(book('wrapper/'), { streamFiles: true });
    const [a, b] = [await repairEpubContainer(plain), await repairEpubContainer(streamed)];
    expect(await namesIn(b)).toEqual(await namesIn(a));
    expect(new Uint8Array(await b.arrayBuffer())).toEqual(new Uint8Array(await a.arrayBuffer()));
  });

  it('is deterministic, and leaves its own output alone', async () => {
    const file = await epubFile(book('wrapper/'));
    const once = await repairEpubContainer(file);
    const again = await repairEpubContainer(await epubFile(book('wrapper/')));
    expect(await computeContentHash(again)).toBe(await computeContentHash(once));
    expect(await repairEpubContainer(once)).toBe(once);
  });

  it('writes the container file a lone OPF was shipped without', async () => {
    const repaired = await repairEpubContainer(await epubFile({ 'OPS/bo&k.opf': OPF, 'OPS/ch1.xhtml': CHAPTER }));
    expect(await namesIn(repaired)).toEqual(['mimetype', 'META-INF/container.xml', 'OPS/bo&k.opf', 'OPS/ch1.xhtml']);
    expect(await rootfileOf(repaired)).toBe('OPS/bo&amp;k.opf');
  });

  it.each([
    ['another case', 'oebps/Content.opf'],
    ['backslashes', 'OEBPS\\content.opf'],
    ['a file that is not there', 'gone/package.opf'],
  ])('corrects a rootfile path given in %s', async (_, path) => {
    const repaired = await repairEpubContainer(await epubFile({ ...book(), 'META-INF/container.xml': container(path) }));
    expect(await rootfileOf(repaired)).toBe('OEBPS/content.opf');
  });

  it('turns backslashes in entry names into folders', async () => {
    const file = await epubFile(Object.fromEntries(Object.entries(book()).map(([n, t]) => [n.replace(/\//g, '\\'), t])));
    expect(await namesIn(await repairEpubContainer(file))).toEqual(Object.keys(book()));
  });

  it('drops foreign bytes in front of the archive', async () => {
    const good = await epubFile(book());
    const bad = new File(['HTTP/1.1 200 OK\r\n\r\n', good], good.name);
    expect(await validateZipSignature(bad)).toBe(false);
    const repaired = await repairEpubContainer(bad);
    expect(await validateZipSignature(repaired)).toBe(true);
    expect(await namesIn(repaired)).toEqual(Object.keys(book()));
  });

  it('keeps what the archive says of each file, and the order of their data', async () => {
    const zip = new JSZip();
    const date = new Date(Date.UTC(2020, 1, 2, 3, 4, 6));
    const files = Object.entries(book('wrapper/')).reverse();
    for (const [name, text] of files) zip.file(name, text, { date, createFolders: false, unixPermissions: 0o640 });
    const file = new File([await zip.generateAsync({ type: 'arraybuffer', platform: 'UNIX' })], 'a.epub');

    const repaired = await repairEpubContainer(file);

    // The type comes first and the container file second; the rest stay as they were.
    expect(await namesIn(repaired)).toEqual(['mimetype', 'META-INF/container.xml', 'OEBPS/Text/ch 1.xhtml', 'OEBPS/content.opf']);
    expect((await open(repaired)).file('OEBPS/content.opf')!.date).toEqual(date);

    // Not shown by jszip: the version needed to read an entry, and its attributes.
    const [before, after] = [await directoryOf(file), await directoryOf(repaired)];
    expect(after.map((entry) => entry.versionNeeded)).toEqual([20, 20, 20, 20]);
    expect(before[0].attributes).not.toBe(0);
    expect(after.map((entry) => entry.attributes)).toEqual([before[0].attributes, 0, before[0].attributes, before[0].attributes]);
  });

  it('takes the type file from the book, and a type for the file where it has none', async () => {
    const own = await epubFile({ ...book('wrapper/'), 'wrapper/mimetype': 'application/epub+zip\n' });
    const untyped = new File([own], own.name);
    const repaired = await repairEpubContainer(untyped);
    expect(await (await open(repaired)).file('mimetype')!.async('string')).toBe('application/epub+zip\n');
    expect(repaired.type).toBe('application/epub+zip');

    const without = await repairEpubContainer(await epubFile({ 'content.opf': OPF }));
    expect(await (await open(without)).file('mimetype')!.async('string')).toBe('application/epub+zip');
  });

  it('writes a container file that XML parsers read, whatever is in the path', async () => {
    const repaired = await repairEpubContainer(await epubFile({ 'a<b"c.opf': OPF }));
    const xml = await (await open(repaired)).file('META-INF/container.xml')!.async('string');
    expect(xml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<container /);
    const parsed = new DOMParser().parseFromString(xml, 'application/xml');
    expect(parsed.querySelector('rootfile')?.getAttribute('full-path')).toBe('a<b"c.opf');
  });

  it('leaves a book with an encrypted entry as it is', async () => {
    const bytes = new Uint8Array(await (await epubFile(book('wrapper/'))).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const last = (await directoryOf(new File([bytes], 'a.epub'))).at(-1)!.at;
    view.setUint16(last + 8, view.getUint16(last + 8, true) | 1, true);
    const locked = new File([bytes], 'locked.epub');
    expect(await repairEpubContainer(locked)).toBe(locked);
  });

  it('leaves a book alone whose directory points at something else than its files', async () => {
    const bytes = new Uint8Array(await (await epubFile({ ...book('wrapper/'), 'wrapper/z.xhtml': CHAPTER })).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const last = (await directoryOf(new File([bytes], 'a.epub'))).at(-1)!.at;
    view.setUint32(last + 42, view.getUint32(last + 42, true) + 4, true);
    const broken = new File([bytes], 'broken.epub');
    expect(await repairEpubContainer(broken)).toBe(broken);
  });

  it('does not guess between two packages', async () => {
    const file = await epubFile({ 'a/one.opf': OPF, 'b/two.opf': OPF });
    expect(await repairEpubContainer(file)).toBe(file);
  });

  it('hands back what is not a readable zip', async () => {
    for (const content of ['', 'not a zip', 'PK\u0003\u0004 cut off']) {
      const file = new File([content], 'x.epub');
      expect(await repairEpubContainer(file)).toBe(file);
    }
  });
});

describe('regression: a repaired file opens, and needs no second repair', () => {
  const titled = (title: string, more = '') =>
    `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title>${more}</metadata><manifest/><spine/></package>`;

  it.each([
    ['an escape in the file name itself', 'OEBPS/my%20book.opf', 'OEBPS/my%20book.opf'],
    ['an escape in the folder name itself', 'my%20book/content.opf', 'my%20book/content.opf'],
    ['a percent sign that escapes nothing', 'OEBPS/100%.opf', 'OEBPS/100%.opf'],
    ['a percent sign in the name, escaped in the container file only', 'OEBPS/100%.opf', 'OEBPS/100%25.opf'],
    ['an unescaped ampersand in the path', 'Fish & Chips/content.opf', 'Fish & Chips/content.opf'],
  ])('%s', async (_, name, fullPath) => {
    const file = await epubFile({ 'META-INF/container.xml': container(fullPath), [name]: titled('The Tide') });
    const repaired = await repairEpubContainer(file);
    expect(await titleInEpubJs(repaired)).toBe('The Tide');
    expect(await namesIn(repaired)).toContain(name);
    expect(await repairEpubContainer(repaired)).toBe(repaired);
  });

  it.each([
    ['Fish & Chips', 'Fish & Chips'],
    ['Fish &amp; Chips & Vinegar', 'Fish & Chips & Vinegar'],
    ['Fish&nbsp;&copy; Chips', 'Fish © Chips'],
    ['Q&A; Then Silence', 'Q&A; Then Silence'],
  ])('escapes the stray ampersands of a package titled "%s"', async (written, title) => {
    const more = '<!-- salt & pepper --><dc:subject><![CDATA[Food & Drink]]></dc:subject>';
    const file = await epubFile({ ...book(), 'OEBPS/content.opf': titled(written, more) });
    const repaired = await repairEpubContainer(file);

    await expect(titleInEpubJs(repaired)).resolves.toBeTruthy();
    expect(await namesIn(repaired)).toEqual(await namesIn(file));
    expect(await (await open(repaired)).file('OEBPS/content.opf')!.async('string')).toContain(more);
    expect(await repairEpubContainer(repaired)).toBe(repaired);
    expect(await computeContentHash(await repairEpubContainer(file))).toBe(await computeContentHash(repaired));
    // The Drive preview reads the original, the import the repaired copy.
    expect((await readRemoteEpubPreview(blobRangeReader(file))).title).toBe(title);
    expect((await readRemoteEpubPreview(blobRangeReader(repaired))).title).toBe(title);
  });

  it('leaves a package alone that is damaged in other ways, or not at all', async () => {
    for (const opf of [titled('Fish & Chips').replace('</metadata>', ''), titled('Fish &amp; Chips', '<!-- salt & pepper -->')]) {
      const file = await epubFile({ ...book(), 'OEBPS/content.opf': opf });
      expect(await repairEpubContainer(file)).toBe(file);
    }
  });
});

describe('regression: a package in GBK reads the same in the Drive preview and after the import', () => {
  it.each(['', '<?xml version="1.0" encoding="gb2312"?>', '<?xml version="1.0" encoding="utf-8"?>'])('declared as %s', async (declaration) => {
    const [before, after] = `${declaration}<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>#</dc:title><dc:publisher>A & B</dc:publisher></metadata><manifest/><spine/></package>`.split('#');
    const title = 'baa3b1dfb5c4b5c6cbfe'.match(/../g)!.map((byte) => String.fromCharCode(parseInt(byte, 16))).join('');
    const zip = new JSZip();
    zip.file('META-INF/container.xml', container('content.opf'));
    zip.file('content.opf', before + title + after, { binary: true });
    const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'a.epub');
    const repaired = await repairEpubContainer(file);
    expect((await readRemoteEpubPreview(blobRangeReader(file))).title).toBe('海边的灯塔');
    expect((await readRemoteEpubPreview(blobRangeReader(repaired))).title).toBe('海边的灯塔');
    expect(await titleInEpubJs(repaired)).toBe('海边的灯塔');
  });
});

describe('regression: files named in GBK or Big5 are found', () => {
  const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!, (byte) => parseInt(byte, 16));

  it.each([
    ['GBK', '第一章', '第二章', 'b5dad2bbd5c2', 'b5dab6fed5c2'],
    // The last character ends in the byte of a backslash.
    ['Big5', '第一章', '成功', 'b2c4a440b3b9', 'a6a8a55c'],
  ])('%s', async (_, first, second, firstBytes, secondBytes) => {
    const names: Record<string, string> = { 'x1.xhtml': firstBytes, 'x2.xhtml': secondBytes };
    const zip = new JSZip();
    const add = (name: string, text: string) => zip.file(name, text, { createFolders: false });
    add('META-INF/container.xml', container('OEBPS/content.opf'));
    add('OEBPS/content.opf', OPF);
    for (const name of Object.keys(names)) add(`OEBPS/${name}`, `<p>${name}</p>`);
    const written = await zip.generateAsync({
      type: 'uint8array',
      // JSZip takes the bytes of a name from here, though its type says a string.
      encodeFileName: (name) => {
        const hex = names[name.slice('OEBPS/'.length)];
        const plain = Array.from(new TextEncoder().encode(hex ? 'OEBPS/' : name));
        return Uint8Array.from(hex ? [...plain, ...bytes(hex), ...new TextEncoder().encode('.xhtml')] : plain) as unknown as string;
      },
    });
    const file = new File([written as BlobPart], 'a.epub');

    const repaired = await repairEpubContainer(file);
    expect(await namesIn(repaired)).toEqual(expect.arrayContaining([`OEBPS/${first}.xhtml`, `OEBPS/${second}.xhtml`]));
    expect(await (await open(repaired)).file(`OEBPS/${second}.xhtml`)!.async('string')).toBe('<p>x2.xhtml</p>');
    expect(await repairEpubContainer(repaired)).toBe(repaired);
  });
});

describe('regression: a book with links epub.js cannot decode opens', () => {
  it.each([
    ['escaped in GBK', '%B5%DA%D2%BB%D5%C2.xhtml', '第一章.xhtml'],
    ['with a bare percent sign', '进度100%.xhtml', '进度100%.xhtml'],
  ])('%s', async (_, href, name) => {
    const opf = `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>海</dc:title></metadata><manifest><item id="a" href="${href}" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`;
    const repaired = await repairEpubContainer(await epubFile({ ...book(), 'OEBPS/content.opf': opf, [`OEBPS/${name}`]: CHAPTER }));
    expect(await titleInEpubJs(repaired)).toBe('海');
    const stored = /href="([^"]*)"/.exec(await (await open(repaired)).file('OEBPS/content.opf')!.async('string'))![1];
    expect(decodeURIComponent(stored)).toBe(name);
    expect(await repairEpubContainer(repaired)).toBe(repaired);
  }, 15_000);
});
