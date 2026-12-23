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
 *  - a missing, damaged or encrypted page is blank, so that the others still
 *    open; `requireReadablePages` tells when too little is left of the book.
 * Every other page parses exactly as before, so stored positions stay valid.
 *
 * Files are found although the archive spells their names a little
 * differently, and text that is not UTF-8 is read in the encoding it declares.
 * A damaged picture or font counts as an empty file, and any other damaged
 * file as an error: epub.js would wait for it before it shows the first page.
 */
import { closeRawTextElements, parseMarkup } from '@lib/epub/structure/markup';
import { entryFinder } from '@lib/epub/structure/paths';
import { createLogger } from '@lib/logger';
import { AppError } from '~types/errors';

const logger = createLogger('BookFiles');

const XHTML = 'http://www.w3.org/1999/xhtml';
const IMAGE_FILE = /\.(?:jpe?g|png|gif|webp|avif|bmp)$/i;

/** The parts of an epub.js Book used here. Optional members are absent on test doubles. */
interface BookLike {
  archive?: {
    /** The JSZip archive, filled in while the book opens. */
    zip?: { files?: Record<string, unknown> };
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

/** What a decoder puts for bytes that are no text in its encoding, and the control characters no page contains. */
const NOT_TEXT = /[^\P{Cc}\t-\r]|\uFFFD/gu;
/** The share of such characters from which a page is encrypted, and how much of it is looked at. */
const SCRAMBLED_SHARE = 0.1;
const SCRAMBLED_SAMPLE = 4096;

const countNotText = (text: string) => text.match(NOT_TEXT)?.length ?? 0;

function isScrambled(text: string): boolean {
  const sample = text.slice(0, SCRAMBLED_SAMPLE);
  return countNotText(sample) > sample.length * SCRAMBLED_SHARE;
}

/** The encoding of a file that is not UTF-8: from its byte order mark, its first character, or its own declaration. */
function encodingOf(bytes: Uint8Array, text: string): string | undefined {
  const [first, second] = bytes;
  if ((first === 0xff && second === 0xfe) || (first === 0x3c && second === 0)) return 'utf-16le';
  if ((first === 0xfe && second === 0xff) || (first === 0 && second === 0x3c)) return 'utf-16be';
  return /\b(?:encoding|charset)\s*=\s*["']?([\w-]+)/i.exec(text.slice(0, 1024))?.[1];
}

/** `text`, which was read as UTF-8, or a better reading of the same bytes. */
async function decodeAsDeclared(text: string, readBytes: () => Promise<Blob> | undefined): Promise<string> {
  if (!text.includes('\uFFFD')) return text;
  try {
    const bytes = new Uint8Array((await (await readBytes())?.arrayBuffer()) ?? new ArrayBuffer(0));
    const encoding = encodingOf(bytes, text);
    const decoded = encoding ? new TextDecoder(encoding).decode(bytes) : text;
    return countNotText(decoded) < countNotText(text) ? decoded : text;
  } catch (error) {
    // An encoding no browser knows.
    logger.debug('Read as UTF-8 after all:', error);
    return text;
  }
}

/** Pages shown blank, per book: 'lost' ones are missing or damaged, 'scrambled' ones encrypted. */
const blankPages = new WeakMap<object, Map<string, 'lost' | 'scrambled'>>();

/** Throws when what the import has read is not the book: every page is blank, or most of them are encrypted. */
export function requireReadablePages(book: unknown): void {
  const blank = [...(blankPages.get(book as object)?.values() ?? [])];
  const total = new Set((book as BookLike | undefined)?.spine?.spineItems?.map(({ url }) => url)).size;
  if (blank.filter((state) => state === 'scrambled').length > total / 2) {
    throw new AppError('This book is copy-protected: its pages are encrypted.', { code: 'INGEST_PROTECTED_FILE' });
  }
  if (blank.length > 0 && blank.length >= total) {
    throw new AppError('This file could not be opened as an EPUB: its pages are missing or damaged.', { code: 'INGEST_INVALID_FILE' });
  }
}

/** Applies to every file the book loads from now on; call it right after construction. */
export function tolerateBadFiles<T>(book: T): T {
  const { archive } = (book ?? {}) as BookLike;
  const { getText, getBlob, handleResponse, request } = archive ?? {};
  if (!archive || !getText || !getBlob || !handleResponse || !request) return book;

  const isPage = (url: string) => !!(book as BookLike).spine?.spineItems?.some((item) => item.url === url);
  const blank = new Map<string, 'lost' | 'scrambled'>();
  blankPages.set(book as object, blank);

  let find: ((path: string) => string | undefined) | undefined;
  /** The URL epub.js finds the file under, which it percent-decodes; undefined for a file the book lacks. */
  const locate = (url: string): string | undefined => {
    const { files } = archive.zip ?? {};
    if (!files) return url;
    find ??= entryFinder(Object.keys(files));
    const name = find(url.slice(1));
    return name === undefined ? undefined : `/${name.replace(/%/g, '%25')}`;
  };

  archive.handleResponse = (response, type) =>
    handleResponse.call(archive, /^html?$/i.test(type) && typeof response === 'string' ? closeRawTextElements(response) : response, type);

  archive.getText = (url) => {
    const file = locate(url);
    if (file === undefined) return undefined;
    return getText.call(archive, file)?.then((text) => decodeAsDeclared(text, () => getBlob.call(archive, file)));
  };

  archive.getBlob = (url, mediaType) => {
    const file = locate(url);
    if (file === undefined) return undefined;
    return getBlob.call(archive, file, mediaType)?.catch((error) => {
      logger.warn(`File is damaged: ${url}`, error);
      return new Blob([], { type: mediaType });
    });
  };

  archive.request = async (url, type) => {
    if (type || !isPage(url)) {
      // Read ahead of epub.js, which does not notice when inflating fails.
      if (type !== 'blob') await archive.getText?.(url);
      return request.call(archive, url, type);
    }
    if (IMAGE_FILE.test(url)) return imagePage(url);
    try {
      const text = await archive.getText?.(url);
      if (text === undefined) {
        logger.warn(`Page is missing from the book: ${url}`);
      } else if (isScrambled(text)) {
        logger.warn(`Page is encrypted: ${url}`);
        blank.set(url, 'scrambled');
        return blankPage();
      } else {
        return /\.html?$/.test(url) ? archive.handleResponse?.(text, 'html') : parsePage(text);
      }
    } catch (error) {
      logger.warn(`Page is damaged: ${url}`, error);
    }
    blank.set(url, 'lost');
    return blankPage();
  };
  return book;
}
