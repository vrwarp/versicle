/**
 * Opening an epub.js Book without waiting forever. The first block drives
 * the REAL epub.js over damaged archives — the failure modes are its own —
 * and the second the timeouts, over a hand-made Book.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import ePub from 'epubjs';
import JSZip from 'jszip';
import { CancellationError } from '@lib/cancellable-task-runner';
import { archiveOfEpubJsBook, disposeBook, whenBookReady } from './epubArchive';

const CONTAINER =
  '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>' +
  '<rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
const opf = (manifest: string, spine = '<spine/>') =>
  `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">` +
  `<dc:title>The Tide</dc:title></metadata><manifest>${manifest}</manifest>${spine}</package>`;

async function openBook(files: Record<string, string>) {
  const zip = new JSZip();
  for (const [name, text] of Object.entries(files)) zip.file(name, text);
  const bytes = await zip.generateAsync({ type: 'arraybuffer' });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (ePub as any)(bytes, { replacements: 'none' });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('regression: a damaged EPUB fails to open instead of hanging', () => {
  it.each([
    ['no container file', { 'OEBPS/content.opf': opf('') }],
    ['no package where the container points', { 'META-INF/container.xml': CONTAINER }],
  ])('%s', async (_, files) => {
    const book = await openBook(files as Record<string, string>);
    await expect(whenBookReady(book)).rejects.toMatchObject({ code: 'INGEST_INVALID_FILE' });
    await disposeBook(book);
  });

  it('opens a sound book', async () => {
    const book = await openBook({ 'META-INF/container.xml': CONTAINER, 'content.opf': opf('') });
    await whenBookReady(book);
    expect((await book.loaded.metadata).title).toBe('The Tide');
    await disposeBook(book);
  });
});

describe('regression: a book opens at once without its navigation document', () => {
  const NAV = '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>';
  const NCX = '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>';
  const ncx = '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint id="a"><navLabel><text>Ebb</text></navLabel><content src="a.xhtml"/></navPoint></navMap></ncx>';
  const nav = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="a.xhtml">Flow</a></li></ol></nav></body></html>';
  const both = opf(NAV + NCX, '<spine toc="ncx"/>');

  it.each([
    ['navigation document declared, not there', { 'content.opf': opf(NAV) }, []],
    ['navigation document missing, NCX sound', { 'content.opf': both, 'toc.ncx': ncx }, ['Ebb']],
    ['NCX declared, not there', { 'content.opf': opf(NCX, '<spine toc="ncx"/>') }, []],
    ['both missing', { 'content.opf': both }, []],
    ['a name that cannot be decoded', { 'content.opf': opf(NAV.replace('nav.xhtml', '100%.xhtml')) }, []],
    ['none declared', { 'content.opf': opf('') }, []],
    ['nothing wrong', { 'content.opf': both, 'toc.ncx': ncx, 'nav.xhtml': nav }, ['Flow']],
  ])('%s', async (_, files, labels) => {
    const book = await openBook({ 'META-INF/container.xml': CONTAINER, ...files } as Record<string, string>);
    const start = performance.now();
    await whenBookReady(book);
    expect(performance.now() - start).toBeLessThan(2_000);
    // What the reader waits for and reads.
    const navigation = await book.loaded.navigation;
    expect(navigation.toc.map((item: { label: string }) => item.label.trim())).toEqual(labels);
    expect(book.navigation).toBe(navigation);
    await disposeBook(book);
  });

  it('navigation document damaged in the archive', async () => {
    const book = await openBook({ 'META-INF/container.xml': CONTAINER, 'content.opf': both, 'toc.ncx': ncx, 'nav.xhtml': nav });
    const { getText } = book.archive;
    book.archive.getText = (url: string) => (url.endsWith('nav.xhtml') ? Promise.reject(new Error('bad data')) : getText.call(book.archive, url));
    await whenBookReady(book);
    expect(book.navigation.toc).toHaveLength(1);
    await disposeBook(book);
  });
});

describe('whenBookReady — timeouts', () => {
  const never = new Promise<never>(() => {});
  const fakeBook = (over: Record<string, unknown> = {}) => ({ ready: never, opened: never, on: vi.fn(), destroy: vi.fn(), ...over });

  it('gives up on a book that reports nothing at all', async () => {
    vi.useFakeTimers();
    const opening = whenBookReady(fakeBook());
    const outcome = expect(opening).rejects.toMatchObject({ code: 'INGEST_INVALID_FILE' });
    await vi.advanceTimersByTimeAsync(60_000);
    await outcome;
  });

  it('stops waiting when the job is cancelled', async () => {
    const abort = new AbortController();
    const opening = whenBookReady(fakeBook(), { signal: abort.signal });
    abort.abort();
    await expect(opening).rejects.toBeInstanceOf(CancellationError);
  });

  it('leaves no timer behind once the book is ready', async () => {
    vi.useFakeTimers();
    await whenBookReady(fakeBook({ ready: Promise.resolve() }));
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('disposeBook', () => {
  it('waits for epub.js to finish, but not forever, and not for a book that never opened', async () => {
    vi.useFakeTimers();
    const open = { ready: Promise.resolve(), opened: new Promise(() => {}), isOpen: true, destroy: vi.fn() };
    const closing = disposeBook(open);
    await vi.advanceTimersByTimeAsync(0);
    expect(open.destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    await closing;
    expect(open.destroy).toHaveBeenCalledTimes(1);

    const failed = { ...open, isOpen: false, destroy: vi.fn() };
    await disposeBook(failed);
    expect(failed.destroy).toHaveBeenCalledTimes(1);
  });
});

describe('archiveOfEpubJsBook', () => {
  it('reads the package path as zip-relative even when it is written from the root', () => {
    const archive = { getText: () => undefined, getBlob: () => undefined };
    expect(archiveOfEpubJsBook({ archive, container: { packagePath: '/OEBPS/content.opf' } })?.opfPath).toBe('OEBPS/content.opf');
    expect(archiveOfEpubJsBook({ container: { packagePath: 'content.opf' } })).toBeNull();
  });

  it('regression: finds files whose names the archive spells differently', async () => {
    const book = await openBook({
      'META-INF/container.xml': CONTAINER,
      'content.opf': opf(''),
      'text/cover.xhtml': 'cover page',
      'ch%201.xhtml': 'chapter',
      '100%.xhtml': 'percent',
      'a b.xhtml': 'space',
    });
    await whenBookReady(book);
    const { port } = archiveOfEpubJsBook(book)!;
    expect(await port.readText('Text/Cover.xhtml')).toBe('cover page');
    expect(await port.readText('ch%201.xhtml')).toBe('chapter');
    expect(await port.readText('100%.xhtml')).toBe('percent');
    expect(await port.readText('a%20b.xhtml')).toBe('space');
    expect(await port.readText('missing.xhtml')).toBeUndefined();
    expect((await port.readBlob('TEXT/cover.xhtml', 'text/html'))?.size).toBe(10);
    await disposeBook(book);
  });
});
