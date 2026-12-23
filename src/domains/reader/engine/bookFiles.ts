/**
 * How epub.js loads the files of a book, corrected.
 *
 * epub.js picks the parser by file extension and expects the file to be there
 * and to parse. A page that breaks either rule is not reported but waited for:
 * the import never ends and the reader never opens. Here every page of the
 * spine yields a document:
 *  - an unknown extension (`.XHTML`, `.xhtm`, none) is read by its content;
 *  - a drawing or picture that is itself a page is put on one;
 *  - XHTML with an error in it is read by HTML rules, which show all of it,
 *    where the XML parser stops at the error and prints a message;
 *  - an `.html` page with a self-closed `<title/>` keeps its text, which HTML
 *    rules would otherwise count as part of the title;
 *  - a missing or damaged page is blank, so that the others still open.
 * Every other page parses exactly as before, so stored positions stay valid.
 * A damaged picture or font counts as an empty file for the same reason:
 * epub.js would wait for it before it shows the first page.
 */
import { closeRawTextElements, parseMarkup } from '@lib/epub/structure/markup';
import { createLogger } from '@lib/logger';

const logger = createLogger('BookFiles');

const XHTML = 'http://www.w3.org/1999/xhtml';
const IMAGE_FILE = /\.(?:jpe?g|png|gif|webp|avif|bmp)$/i;

/** The parts of an epub.js Book used here. Optional members are absent on test doubles. */
interface BookLike {
  archive?: {
    getText?(url: string): Promise<string> | undefined;
    getBlob?(url: string, mediaType?: string): Promise<Blob> | undefined;
    handleResponse?(response: unknown, type: string): unknown;
    request?(url: string, type?: string): Promise<unknown>;
  };
  spine?: { spineItems?: readonly { url?: string }[] };
}

function blankPage(): Document {
  return parseMarkup(`<html xmlns="${XHTML}"><head><title></title></head><body></body></html>`, 'application/xhtml+xml');
}

function imagePage(url: string): Document {
  const page = blankPage();
  const image = page.createElementNS(XHTML, 'img');
  image.setAttribute('src', url.slice(url.lastIndexOf('/') + 1));
  image.setAttribute('alt', '');
  page.querySelector('body')?.append(image);
  return page;
}

function parsePage(text: string): Document {
  const parsed = parseMarkup(text.replace(/^\uFEFF/, ''), 'application/xhtml+xml');
  if (parsed.documentElement.localName !== 'svg') return parsed;
  const page = blankPage();
  page.querySelector('body')?.append(page.importNode(parsed.documentElement, true));
  return page;
}

/** Applies to every file the book loads from now on; call it right after construction. */
export function tolerateBadFiles<T>(book: T): T {
  const { archive } = (book ?? {}) as BookLike;
  const { getText, getBlob, handleResponse, request } = archive ?? {};
  if (!archive || !getText || !getBlob || !handleResponse || !request) return book;

  const isPage = (url: string) => !!(book as BookLike).spine?.spineItems?.some((item) => item.url === url);

  archive.handleResponse = (response, type) =>
    handleResponse.call(archive, /^html?$/i.test(type) && typeof response === 'string' ? closeRawTextElements(response) : response, type);

  archive.getBlob = (url, mediaType) =>
    getBlob.call(archive, url, mediaType)?.catch((error) => {
      logger.warn(`File is damaged: ${url}`, error);
      return new Blob([], { type: mediaType });
    });

  archive.request = async (url, type) => {
    if (type || !isPage(url)) return request.call(archive, url, type);
    if (IMAGE_FILE.test(url)) return imagePage(url);
    try {
      const text = await getText.call(archive, url);
      if (text !== undefined) return /\.html?$/.test(url) ? archive.handleResponse?.(text, 'html') : parsePage(text);
      logger.warn(`Page is missing from the book: ${url}`);
    } catch (error) {
      logger.warn(`Page is damaged: ${url}`, error);
    }
    return blankPage();
  };
  return book;
}
