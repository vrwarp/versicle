/** bookFiles unit suite: files epub.js would parse wrongly, or wait for without end. */
import { describe, it, expect } from 'vitest';
import { tolerateBadFiles } from './bookFiles';

const NEVER = new Promise<never>(() => {});

/** A book whose archive behaves like epub.js's: parser by extension, silence on failure. */
function openBook(files: Record<string, string | Error> = {}, spine = Object.keys(files)) {
  const archive = {
    getText(url: string): Promise<string> | undefined {
      const text = files[url];
      if (text === undefined) return undefined;
      return text instanceof Error ? Promise.reject(text) : Promise.resolve(text);
    },
    getBlob(url: string, type?: string): Promise<Blob> | undefined {
      return this.getText(url)?.then((text) => new Blob([text], { type }));
    },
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
});
