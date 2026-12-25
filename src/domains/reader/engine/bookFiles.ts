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

/**
 * Markup an encrypted page does not have, though one in an encoding nobody
 * declared does. Not `<p`, which three random bytes in a page may well be.
 */
const MARKUP = /<(?:\?xml|!doctype|html|head|body|div|\/p)\b/i;

function isScrambled(text: string): boolean {
  const sample = text.slice(0, SCRAMBLED_SAMPLE);
  return !MARKUP.test(sample) && (sample.match(NOT_TEXT)?.length ?? 0) > sample.length * SCRAMBLED_SHARE;
}

/** UTF-16 by the byte order mark, or by a `<` that takes two bytes. */
function wideEncodingOf([first, second]: Uint8Array): string | undefined {
  if ((first === 0xff && second === 0xfe) || (first === 0x3c && second === 0)) return 'utf-16le';
  if ((first === 0xfe && second === 0xff) || (first === 0 && second === 0x3c)) return 'utf-16be';
  return undefined;
}

/**
 * The text of a file. Judged by its bytes, because JSZip's own decoder does not
 * say when they are no UTF-8: it swallows what follows, or makes up characters.
 * A file that is UTF-8, but for a few bad bytes, is read as such even if it
 * declares something else, since old declarations survive a conversion. Text
 * in another encoding has more bad characters than sound ones, unless it is
 * only a few words long.
 */
function decodeText(bytes: Uint8Array): string {
  const wide = wideEncodingOf(bytes);
  if (wide) return new TextDecoder(wide).decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    // Not UTF-8, or not all of it.
  }
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  const bad = text.match(/\uFFFD/g)?.length ?? 0;
  const sound = (text.match(/\P{ASCII}/gu)?.length ?? 0) - bad;
  const declared = /\b(?:encoding|charset)\s*=\s*["']?([\w-]+)/i.exec(text.slice(0, 1024))?.[1];
  if (!declared || /^(?:utf|ucs)/i.test(declared) || sound >= bad) return text;
  try {
    // Its decoder would show the UTF-8 byte order mark as three letters.
    return new TextDecoder(declared).decode(text.startsWith('\uFEFF') ? bytes.subarray(3) : bytes);
  } catch {
    logger.debug(`Unknown encoding: ${declared}`);
    return text;
  }
}

/** Pages shown blank, per book: 'lost' ones are missing or damaged, 'scrambled' ones encrypted. */
const blankPages = new WeakMap<object, Map<string, 'lost' | 'scrambled'>>();

/**
 * Throws when what the import has read is not the book: every page is blank or
 * missing from the manifest, or most of them are encrypted.
 */
export function requireReadablePages(book: unknown): void {
  const blank = [...(blankPages.get(book as object)?.values() ?? [])];
  const entries = (book as BookLike | undefined)?.spine?.spineItems ?? [];
  const total = new Set(entries.flatMap(({ url }) => url ?? [])).size;
  if (blank.filter((state) => state === 'scrambled').length > total / 2) {
    throw new AppError('This book is copy-protected: its pages are encrypted.', { code: 'INGEST_PROTECTED_FILE' });
  }
  if ((entries.length > 0 && total === 0) || (blank.length > 0 && blank.length >= total)) {
    throw new AppError('This file could not be opened as an EPUB: its pages are missing or damaged.', { code: 'INGEST_INVALID_FILE' });
  }
}

/** Applies to every file the book loads from now on; call it right after construction. */
export function tolerateBadFiles<T>(book: T): T {
  const { archive } = (book ?? {}) as BookLike;
  const { getText, getBlob, handleResponse, request } = archive ?? {};
  if (!archive || !getText || !getBlob || !handleResponse || !request) return book;

  // Every file asks, and an import reads every page of the spine; the set is
  // built again while the spine is still filling up.
  let pages: { items: readonly unknown[]; count: number; urls: Set<string | undefined> } | undefined;
  const isPage = (url: string): boolean => {
    const items = (book as BookLike).spine?.spineItems;
    if (!items) return false;
    if (pages?.items !== items || pages.count !== items.length) {
      pages = { items, count: items.length, urls: new Set(items.map((item) => item.url)) };
    }
    return pages.urls.has(url);
  };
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

  /** The text of the file `request` has just read, for the read epub.js then starts itself. */
  let readAhead: { url: string; text: string } | undefined;

  archive.getText = (url) => {
    if (readAhead?.url === url) return Promise.resolve(readAhead.text);
    const file = locate(url);
    if (file === undefined) return undefined;
    return getBlob.call(archive, file)?.then(async (blob) => decodeText(new Uint8Array(await blob.arrayBuffer())));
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
      const text = type === 'blob' ? undefined : await archive.getText?.(url);
      if (text !== undefined) readAhead = { url, text };
      try {
        // Asks for the text before it returns, so the file is inflated once.
        return request.call(archive, url, type);
      } finally {
        readAhead = undefined;
      }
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
