/** bookFiles unit suite: files epub.js would parse wrongly, or wait for without end. */
import { describe, it, expect, vi } from 'vitest';
import { requireReadablePages, tolerateBadFiles } from './bookFiles';

const NEVER = new Promise<never>(() => {});

/** A book whose archive behaves like epub.js's: parser by extension, silence on failure. */
function openBook(files: Record<string, string | Error> = {}, spine = Object.keys(files)) {
  const read = (url: string): Promise<string> | undefined => {
    const text = files[url];
    if (text === undefined) return undefined;
    return text instanceof Error ? Promise.reject(text) : Promise.resolve(text);
  };
  const archive = {
    getText: read,
    getBlob: (url: string, type?: string): Promise<Blob> | undefined => read(url)?.then((text) => new Blob([text], { type })),
    handleResponse(response: unknown, type: string): unknown {
      const mime = type === 'html' || type === 'htm' ? 'text/html' : type === 'xhtml' ? 'application/xhtml+xml' : null;
      return mime ? new DOMParser().parseFromString(response as string, mime) : response;
    },
    request(url: string, type = url.split('.').pop() ?? ''): Promise<unknown> {
      return this.getText(url)?.then((text) => this.handleResponse(text, type), () => NEVER) ?? Promise.reject(new Error('File not found'));
    },
  };
  return tolerateBadFiles({ archive, spine: { spineItems: spine.map((url) => ({ url })) } }).archive;
}
const page = (head: string, body = '<p id="a">The harbor lamp.</p>') =>
  `<html xmlns="http://www.w3.org/1999/xhtml"><head>${head}</head><body>${body}</body></html>`;
const load = async (url: string, content: string | Error) => (await openBook({ [url]: content }).request(url)) as Document;

describe('tolerateBadFiles', () => {
  it('regression: a self-closed title no longer swallows an .html page', async () => {
    for (const head of ['<title/>', '<title />', '<TITLE lang="en"/>', '<title/><script src="a/b.js" type="text/javascript"/><style/>']) {
      for (const type of ['html', 'htm']) {
        const outside = openBook().handleResponse(page(head), type) as Document;
        for (const doc of [outside, await load(`/a.${type}`, page(head))]) {
          expect(doc.body.textContent, head).toBe('The harbor lamp.');
          expect(doc.getElementById('a'), head).not.toBeNull();
        }
      }
    }
    const framed = openBook().handleResponse(page('<title>One</title>', '<iframe title="a > b" src="x.html"/><p>After.</p>'), 'html') as Document;
    expect(framed.body.lastElementChild?.textContent).toBe('After.');
  });

  it('leaves sound pages and other files as they were', async () => {
    const source = page('<title>One</title><meta charset="utf-8"/>', '<p>a<br/>b</p><title-page/>');
    const html = new DOMParser().parseFromString(source, 'text/html').documentElement.outerHTML;
    const xhtml = new DOMParser().parseFromString(source, 'application/xhtml+xml').documentElement.outerHTML;
    expect((openBook().handleResponse(source, 'html') as Document).documentElement.outerHTML).toBe(html);
    expect((await load('/a.html', source)).documentElement.outerHTML).toBe(html);
    expect((await load('/a.xhtml', source)).documentElement.outerHTML).toBe(xhtml);
    expect((await load('/a.xhtml', `\uFEFF${source}`)).documentElement.outerHTML).toBe(xhtml);

    const blob = new Blob(['x']);
    expect(openBook().handleResponse(blob, 'html-blob')).toBe(blob);
    const book = openBook({ '/a.css': 'p {}', '/n.xhtml': source }, []);
    await expect(book.request('/a.css')).resolves.toBe('p {}');
    await expect(book.request('/gone.xhtml')).rejects.toThrow('File not found');
    expect(tolerateBadFiles({ archive: undefined })).toEqual({ archive: undefined });
  });

  it('regression: a file that is no page is inflated once, not twice', async () => {
    const inflated: string[] = [];
    const book = tolerateBadFiles({
      archive: {
        getText: (url: string): Promise<string> | undefined => Promise.resolve(url),
        getBlob: (url: string): Promise<Blob> | undefined => {
          inflated.push(url);
          return url === '/gone.ncx' ? undefined : Promise.resolve(new Blob([`text of ${url}`]));
        },
        handleResponse: (response: unknown): unknown => response,
        request(url: string): Promise<unknown> {
          return this.getText(url)?.then((text) => this.handleResponse(text)) ?? Promise.reject(new Error('File not found'));
        },
      },
    }).archive;

    // Files are read side by side, and one read again is read afresh.
    await expect(Promise.all(['/book.opf', '/toc.ncx'].map((url) => book.request(url)))).resolves.toEqual([
      'text of /book.opf',
      'text of /toc.ncx',
    ]);
    expect(inflated).toEqual(['/book.opf', '/toc.ncx']);
    await book.getText('/book.opf');
    expect(inflated).toHaveLength(3);
    await expect(book.request('/gone.ncx')).rejects.toThrow('File not found');
  });

  it('regression: reading every page does not go through the whole spine for each', async () => {
    let looked = 0;
    const urls = Array.from({ length: 40 }, (_, i) => `/p${i}.xhtml`);
    const spineItems = urls.map((url) => ({
      get url() {
        looked += 1;
        return url;
      },
    }));
    const { archive, spine } = tolerateBadFiles({ archive: openBook(Object.fromEntries(urls.map((url) => [url, page('')]))), spine: { spineItems } });
    for (const url of urls) expect(((await archive.request(url)) as Document).body.textContent).toBe('The harbor lamp.');
    expect(looked).toBe(urls.length);

    // A section the spine gains later counts as a page, so its absence is a blank one.
    spine.spineItems.push({ url: '/late.xhtml' });
    expect(((await archive.request('/late.xhtml')) as Document).body.textContent).toBe('');
  });

  it('regression: a missing or damaged page is blank instead of blocking the book', async () => {
    for (const url of ['/a.xhtml', '/a.html', '/a.xml']) {
      const gone = (await openBook({}, [url]).request(url)) as Document;
      for (const doc of [gone, await load(url, new Error('Corrupted zip')), await load(url, '')]) {
        expect(doc.querySelector('body')?.textContent, url).toBe('');
        expect(doc.querySelector('head'), url).not.toBeNull();
      }
    }
  });

  it('regression: a damaged picture is an empty file, a missing one is still reported as missing', async () => {
    const book = openBook({ '/bad.png': new Error('Corrupted zip'), '/good.png': 'pixels' }, []);
    const bad = await book.getBlob('/bad.png', 'image/png');
    expect([bad?.size, bad?.type]).toEqual([0, 'image/png']);
    expect((await book.getBlob('/good.png', 'image/png'))?.size).toBe(6);
    expect(book.getBlob('/gone.png')).toBeUndefined();
  });

  it('regression: XHTML with an error in it shows its text, not the parser message', async () => {
    for (const body of ['<p>One<br>two</p><p>End.</p>', '<p>One &nbsp; caf&eacute;</p><p>End.</p>', '<p>One & two</p><p>End.</p>']) {
      const doc = await load('/a.xhtml', page('<title/>', body));
      expect(doc.body.lastElementChild?.textContent, body).toBe('End.');
      expect(doc.body.textContent, body).not.toMatch(/error/i);
    }
    expect((await load('/a.xhtml', `\n<?xml version="1.0"?>${page('<title>t</title>')}`)).body.textContent).toBe('The harbor lamp.');
  });

  it('regression: pages with an unusual extension are read by their content', async () => {
    for (const url of ['/A.XHTML', '/A.HTML', '/a.xhtm', '/a.php', '/a']) {
      expect((await load(url, page('<title>t</title>'))).querySelector('#a')?.textContent, url).toBe('The harbor lamp.');
    }
    expect((await load('/a.txt', 'Plain words.')).body.textContent).toBe('Plain words.');
  });

  it('regression: a drawing or picture in the spine is put on a page', async () => {
    const drawing = await load('/art/a.svg', '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><text>Plate one</text></svg>');
    expect(drawing.querySelector('head')).not.toBeNull();
    expect(drawing.querySelector('body > svg > text')?.textContent).toBe('Plate one');
    const picture = await load('/art/plate%201.JPG', new Error('never read as text'));
    expect(picture.querySelector('body > img')?.getAttribute('src')).toBe('plate%201.JPG');
  });

  /** A book over a zip: its archive looks names up exactly, after decoding the URL, as epub.js does. */
  function openZip(entries: Record<string, BlobPart | Error>, spine: string[] = []) {
    const inflate = async (url: string) => {
      const content = entries[decodeURIComponent(url.slice(1))];
      if (content instanceof Error) throw content;
      return new Uint8Array(await new Response(content as BodyInit).arrayBuffer());
    };
    const has = (url: string) => decodeURIComponent(url.slice(1)) in entries;
    const archive = {
      zip: { files: entries },
      // In a browser JSZip makes up characters for bytes that are no UTF-8, and does not say so.
      getText: (url: string): Promise<string> | undefined => (has(url) ? inflate(url).then(() => 'misread') : undefined),
      getBlob: (url: string, type?: string): Promise<Blob> | undefined => (has(url) ? inflate(url).then((bytes) => new Blob([bytes], { type })) : undefined),
      handleResponse: (response: unknown) => response,
      request(url: string): Promise<unknown> {
        return this.getText(url)?.catch(() => NEVER) ?? Promise.reject(new Error('File not found'));
      },
    };
    return tolerateBadFiles({ archive, spine: { spineItems: spine.map((url) => ({ url })) } });
  }
  const read = async (book: ReturnType<typeof openZip>, url: string) => ((await book.archive.request(url)) as Document).body.textContent;

  it('regression: finds files whose names the archive spells differently', async () => {
    const named = (word: string) => page('<title>t</title>', `<p>${word}</p>`);
    const book = openZip({
      'OEBPS/text/ch1.xhtml': named('case'),
      'OEBPS/e\u0301pi\u0302tre.xhtml': named('accents'),
      'OEBPS/ch%201.xhtml': named('escapes'),
      'OEBPS/50%.png': 'pixels',
      'OEBPS/A.xhtml': named('one'),
      'OEBPS/a.XHTML': named('two'),
    }, ['/OEBPS/Text/Ch1.xhtml', '/OEBPS/\u00e9p%C3%AEtre.xhtml', '/OEBPS/ch%201.xhtml', '/OEBPS/a.xhtml']);
    expect(await read(book, '/OEBPS/Text/Ch1.xhtml')).toBe('case');
    expect(await read(book, '/OEBPS/\u00e9p%C3%AEtre.xhtml')).toBe('accents');
    expect(await read(book, '/OEBPS/ch%201.xhtml')).toBe('escapes');
    expect((await book.archive.getBlob('/OEBPS/50%.png'))?.size).toBe(6);
    expect(book.archive.getBlob('/OEBPS/70%.png')).toBeUndefined();
    // Two files differ only in case: neither is certain to be the one meant.
    expect(await read(book, '/OEBPS/a.xhtml')).toBe('');
  });

  it('regression: a damaged file that is no page is an error rather than an endless wait', async () => {
    await expect(openZip({ 'toc.ncx': new Error('Corrupted zip') }).archive.request('/toc.ncx')).rejects.toThrow('Corrupted zip');
  });

  it('regression: reads a page in the encoding it declares', async () => {
    const utf16 = (text: string, little: boolean) => {
      const bytes = new DataView(new ArrayBuffer(text.length * 2));
      for (let i = 0; i < text.length; i++) bytes.setUint16(i * 2, text.charCodeAt(i), little);
      return bytes.buffer;
    };
    const source = page('<title>t</title>', '<p>caf\u00e9</p>');
    const latin = `<?xml version="1.0" encoding="windows-1252"?>${source}`;
    const book = openZip({
      'little.xhtml': utf16(`\uFEFF${source}`, true),
      'big.xhtml': utf16(source, false),
      'latin.xhtml': new Uint8Array(Array.from(latin, (c) => c.charCodeAt(0))),
      'unknown.xhtml': new Uint8Array(Array.from(latin.replace('windows-1252', 'x-harbor'), (c) => c.charCodeAt(0))),
    }, ['/little.xhtml', '/big.xhtml', '/latin.xhtml', '/unknown.xhtml']);
    expect(await read(book, '/little.xhtml')).toBe('caf\u00e9');
    expect(await read(book, '/big.xhtml')).toBe('caf\u00e9');
    expect(await read(book, '/latin.xhtml')).toBe('caf\u00e9');
    expect(await read(book, '/unknown.xhtml')).toBe('caf\uFFFD');
  });

  it('regression: a stylesheet in GBK keeps its Chinese font names, and no longer states GBK', async () => {
    const name = 'bfaccce5'.match(/../g)!.map((byte) => parseInt(byte, 16));
    const css = '@charset "gb2312";\np { font-family: "#" }'.split('#').map((part) => Array.from(new TextEncoder().encode(part)));
    const book = openZip({ 'main.css': new Uint8Array([...css[0], ...name, ...css[1]]) });
    // epub.js writes this text to a UTF-8 file, where the old rule would have it misread.
    expect(await book.archive.getText('/main.css')).toBe('\np { font-family: "楷体" }');
  });

  it('regression: a UTF-8 page is read as one, whatever it declares and however it was damaged', async () => {
    const text = 'Le caf\u00e9 est ferm\u00e9. La mar\u00e9e monte \u00e0 c\u00f4t\u00e9 du phare, \u00e0 l\u2019\u00e9t\u00e9, d\u00e9j\u00e0.';
    const old = (body: string) => new TextEncoder().encode(page('<meta http-equiv="Content-Type" content="text/html; charset=windows-1252"/>', `<p>${body}</p>`));
    const stray = old(`${text}#`);
    stray[stray.lastIndexOf(0x23)] = 0x92;
    const book = openZip({ '1.xhtml': old(`${text}\uFFFD`), '2.xhtml': stray }, ['/1.xhtml', '/2.xhtml']);
    expect(await read(book, '/1.xhtml')).toBe(`${text}\uFFFD`);
    expect(await read(book, '/2.xhtml')).toBe(`${text}\uFFFD`);
  });

  it('regression: the byte order mark of a page is not shown as text', async () => {
    const source = `\uFEFF${page('<title>t</title><meta charset="windows-1252"/>', '<p>Caf#, th#.</p>')}`;
    const bytes = new TextEncoder().encode(source).map((byte) => (byte === 0x23 ? 0xe9 : byte));
    const opened = (await openZip({ '1.xhtml': bytes }, ['/1.xhtml']).archive.request('/1.xhtml')) as Document;
    expect(opened.body.textContent).toBe('Caf\u00e9, th\u00e9.');
    expect(opened.title).toBe('t');
  });

  it('regression: a page in an encoding nobody declared is not taken for an encrypted one', async () => {
    const kana = Uint8Array.from({ length: 3000 }, (_, i) => (i % 2 ? 0xa1 + (i % 80) : 0xa4));
    const wrap = page('<title>t</title>', '<p>#</p>').split('#').map((part) => new TextEncoder().encode(part));
    const book = openZip({ '1.xhtml': new Uint8Array([...wrap[0], ...kana, ...wrap[1]]) }, ['/1.xhtml']);
    expect(await read(book, '/1.xhtml')).not.toBe('');
    expect(() => requireReadablePages(book)).not.toThrow();
  });

  it('regression: encrypted pages are blank, and a book made of them is refused', async () => {
    const noise = () => Uint8Array.from({ length: 2000 }, (_, i) => (i * 7919 + (i >> 3) * 104729) % 251);
    const spine = ['/1.xhtml', '/2.xhtml', '/3.xhtml'];
    const open = async (entries: Record<string, BlobPart>) => {
      const book = openZip(entries, spine);
      const texts = [];
      for (const url of spine) texts.push(await read(book, url));
      return { book, texts };
    };
    const sound = page('<title>t</title>', '<p>Sound.</p>');
    // Three random bytes may well read as the start of a paragraph.
    const lookalike = noise();
    lookalike.set(new TextEncoder().encode('<P~'), 900);
    expect((await open({ '1.xhtml': lookalike })).texts[0]).toBe('');
    const locked = await open({ '1.xhtml': sound, '2.xhtml': noise(), '3.xhtml': noise() });
    expect(locked.texts).toEqual(['Sound.', '', '']);
    expect(() => requireReadablePages(locked.book)).toThrow(expect.objectContaining({ code: 'INGEST_PROTECTED_FILE' }));
    expect(() => requireReadablePages(openZip({}))).not.toThrow();

    const partly = await open({ '1.xhtml': sound, '2.xhtml': noise() });
    expect(() => requireReadablePages(partly.book)).not.toThrow();
    const empty = await open({});
    expect(() => requireReadablePages(empty.book)).toThrow(expect.objectContaining({ code: 'INGEST_INVALID_FILE' }));
    const blank = await open({ '1.xhtml': page(''), '2.xhtml': page('', ''), '3.xhtml': page('', '') });
    expect(() => requireReadablePages(blank.book)).not.toThrow();
  });

  it('regression: entries without a manifest item are not pages, and a book of nothing else is refused', async () => {
    expect(() => requireReadablePages({ spine: { spineItems: [{}, {}] } })).toThrow(expect.objectContaining({ code: 'INGEST_INVALID_FILE' }));

    const open = async (entries: Record<string, BlobPart>, pages: string[]) => {
      const book = openZip(entries, pages);
      for (const url of pages) await read(book, url);
      (book as unknown as { spine: { spineItems: { url?: string }[] } }).spine.spineItems.unshift({});
      return book;
    };
    const sound = page('<title>t</title>', '<p>Sound.</p>');
    expect(requireReadablePages(await open({ '1.xhtml': sound }, ['/1.xhtml', '/2.xhtml']))).toBeUndefined();
    const lost = await open({}, ['/1.xhtml', '/2.xhtml']);
    expect(() => requireReadablePages(lost)).toThrow(expect.objectContaining({ code: 'INGEST_INVALID_FILE' }));
  });

  it('needs every part of the archive it corrects, and otherwise leaves the book alone', () => {
    const parts = { getText: () => undefined, getBlob: () => undefined, handleResponse: () => undefined, request: () => Promise.resolve() };
    for (const missing of Object.keys(parts)) {
      const archive = { ...parts, [missing]: undefined };
      const before = { ...archive };
      expect(tolerateBadFiles({ archive }).archive, missing).toEqual(before);
    }
  });

  it('gives epub.js a page of its own for a picture: titled, with a body, and no words', async () => {
    const picture = await load('/art/plate.png', '');
    expect([...picture.documentElement.children].map((child) => child.localName)).toEqual(['head', 'body']);
    expect(picture.querySelector('head > title')).not.toBeNull();
    expect(picture.querySelector('img')?.getAttribute('alt')).toBe('');
    // Only the ending counts: this one is a page.
    expect((await load('/plate.png.xhtml', page('<title>t</title>'))).body.textContent).toBe('The harbor lamp.');
  });

  it('drops only the charset rule that opens a stylesheet', async () => {
    const sheets = {
      '/spaced.css': '@charset  "gb2312"  ;p {}',
      '/late.css': 'p {} @charset "gb2312";',
      '/notes.css.txt': '@charset "gb2312";p {}',
    };
    const book = openBook(sheets, []);
    expect(await book.getText('/spaced.css')).toBe('p {}');
    expect(await book.getText('/late.css')).toBe(sheets['/late.css']);
    expect(await book.getText('/notes.css.txt')).toBe(sheets['/notes.css.txt']);
  });

  it('says in words why a book cannot be opened', async () => {
    const scrambled = openZip({ '1.xhtml': Uint8Array.from({ length: 2000 }, (_, i) => (i * 7919 + (i >> 3) * 104729) % 251) }, ['/1.xhtml']);
    await read(scrambled, '/1.xhtml');
    expect(() => requireReadablePages(scrambled)).toThrow('This book is copy-protected: its pages are encrypted.');
    const lost = openZip({}, ['/1.xhtml']);
    await read(lost, '/1.xhtml');
    expect(() => requireReadablePages(lost)).toThrow('This file could not be opened as an EPUB: its pages are missing or damaged.');
    expect(() => requireReadablePages(undefined)).not.toThrow();
    expect(() => requireReadablePages({})).not.toThrow();
  });

  it('hands a picture over without reading it as text', async () => {
    const { archive } = openZip({ 'a.png': 'pixels' });
    const asText = vi.spyOn(archive, 'getText');
    await (archive.request as (url: string, type?: string) => Promise<unknown>)('/a.png', 'blob');
    // Once by the stand-in for epub.js itself, never ahead of it.
    expect(asText).toHaveBeenCalledTimes(1);
  });
});
