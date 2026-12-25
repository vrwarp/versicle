/**
 * Metadata backfill — the one-time upgrade of titles and authors stored by
 * earlier builds to what an import derives today.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { StaticManifestRow } from '@data/rows/static';
import JSZip from 'jszip';
import { readEpubIdentity, type EpubIdentity } from '@lib/epub/remoteEpub';
import { bookContent } from '@data/repos/bookContent';
import { bookRepository } from '@app/repositories/BookRepository';
import { useBookStore } from '@store/useBookStore';
import { useLibraryStore } from '@store/useLibraryStore';
import { makeInventoryItem } from '@test/harness';
import {
  METADATA_BACKFILL_FLAG,
  isPlaceholderAuthor,
  metadataBackfillTask,
  runMetadataBackfill,
  type MetadataBackfillDeps,
  type RecoveredMetadata,
} from './metadataBackfill';

const row = (bookId: string, title: string, author: string): StaticManifestRow =>
  ({ bookId, title, author, fileHash: 'h', fileSize: 1, totalChars: 1, schemaVersion: 1 }) as StaticManifestRow;

const RECOVERED = { title: 'Reasonable Faith: Christian Truth and Apologetics', author: 'William Lane Craig' };
/** What each file says: the strings as declared, and what is derived from the book. */
const JUNK = { title: 'Reasonable Faith.501159.int' };
const IDENTITY: Record<string, EpubIdentity> = {
  fine: { title: 'A Real Title', author: 'A Real Author', declared: { title: 'A Real Title', author: 'A Real Author' } },
  'no-author': { ...RECOVERED, title: 'Reasonable Faith', declared: { title: 'Reasonable Faith' } },
  'junk-title': { ...RECOVERED, declared: { ...JUNK, author: RECOVERED.author } },
  both: { ...RECOVERED, declared: JUNK },
  'still-unknown': { declared: {} },
};

function deps(over: Partial<MetadataBackfillDeps> = {}): MetadataBackfillDeps & {
  saved: Array<[string, RecoveredMetadata]>;
  extracted: string[];
} {
  const saved: Array<[string, RecoveredMetadata]> = [];
  const extracted: string[] = [];
  return {
    saved,
    extracted,
    listManifests: async () => [
      row('fine', 'A Real Title', 'A Real Author'),
      row('no-author', 'Reasonable Faith', 'Unknown Author'),
      row('junk-title', 'Reasonable Faith.501159.int', 'William Lane Craig'),
      row('both', 'Reasonable Faith.501159.int', 'Unknown Author'),
      row('still-unknown', 'Untitled', 'Unknown Author'),
      row('offloaded', 'X', 'Unknown Author'),
      row('broken', 'X', 'Unknown Author'),
    ],
    getBookFile: async (id) => (id === 'offloaded' ? undefined : new Blob([id])),
    readIdentity: async (file) => {
      const id = await file.text();
      extracted.push(id);
      if (id === 'broken') throw new Error('corrupt epub');
      return IDENTITY[id];
    },
    saveMetadata: async (r, recovered) => {
      saved.push([r.bookId, recovered]);
    },
    shouldContinue: () => true,
    ...over,
  };
}

describe('runMetadataBackfill', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('reads every local book and writes back only what is out of date', async () => {
    const d = deps();
    const result = await runMetadataBackfill(d);
    expect(d.extracted).toEqual(['fine', 'no-author', 'junk-title', 'both', 'still-unknown', 'broken']);
    expect(d.saved).toEqual([
      ['no-author', { author: 'William Lane Craig' }],
      ['junk-title', { title: RECOVERED.title }],
      ['both', RECOVERED],
    ]);
    expect(result).toEqual({ scanned: 6, fixed: 3, failed: 1 });
  });

  describe('regression: an unreadable book does not abort the pass', () => {
    it('counts it as failed and still backfills the books after it', async () => {
      const d = deps({
        listManifests: async () => [row('unreadable', 'X', 'Unknown Author'), row('no-author', 'Reasonable Faith', 'Unknown Author')],
        getBookFile: async (id) => {
          if (id === 'unreadable') throw new Error('idb read failed');
          return new Blob([id]);
        },
      });
      const result = await runMetadataBackfill(d);
      expect(d.saved).toEqual([['no-author', { author: 'William Lane Craig' }]]);
      expect(result).toEqual({ scanned: 1, fixed: 1, failed: 1 });
    });
  });

  it('sanitizes recovered values like import does', async () => {
    const d = deps({
      listManifests: async () => [row('b', 'T', 'Unknown Author')],
      readIdentity: async () => ({ title: 'T', author: '<b>Jane</b> Doe', declared: { title: 'T' } }),
    });
    await runMetadataBackfill(d);
    expect(d.saved).toEqual([['b', { author: 'Jane Doe' }]]);
  });

  describe('regression: values of an earlier derivation are upgraded, others kept', () => {
    const identity: EpubIdentity = {
      title: 'The Tide: Its Causes',
      author: 'Ada Marsh and Bo Quill',
      declared: { title: 'The Tide : Its  Causes', author: 'Marsh, Ada' },
    };
    const upgrade = async (title: string, author: string) => {
      const d = deps({ listManifests: async () => [row('b', title, author)], readIdentity: async () => identity });
      await runMetadataBackfill(d);
      return d.saved[0]?.[1];
    };

    it('replaces the declared strings', async () => {
      expect(await upgrade('The Tide : Its Causes', 'Marsh, Ada')).toEqual({ title: identity.title, author: identity.author });
    });

    it('leaves a title or author that came from anywhere else', async () => {
      expect(await upgrade('My Tide Book', 'Marsh, Ada')).toEqual({ author: identity.author });
      expect(await upgrade('My Tide Book', 'A. Marsh')).toBeUndefined();
    });

    it('has nothing to do the second time', async () => {
      expect(await upgrade(identity.title!, identity.author!)).toBeUndefined();
    });
  });

  it('stops when told to', async () => {
    const d = deps({ shouldContinue: () => false });
    expect(await runMetadataBackfill(d)).toEqual({ scanned: 0, fixed: 0, failed: 0 });
    expect(d.saved).toEqual([]);
  });

  it('treats a blank author as a placeholder', () => {
    expect(isPlaceholderAuthor('  ')).toBe(true);
    expect(isPlaceholderAuthor('Unknown Author')).toBe(true);
    expect(isPlaceholderAuthor('Jane Doe')).toBe(false);
  });
});

describe('regression: a correct stored author stays, whatever the file adds to it', () => {
  /** What the pass writes for a real EPUB whose row holds `stored`, the first creator as declared. */
  const written = async (stored: string, metadata: string, pages: string[][] = [], title = 'The Lantern') => {
    const zip = new JSZip();
    pages.forEach((lines, i) => zip.file(`p${i}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><body>${lines.map((l) => `<p>${l}</p>`).join('')}</body></html>`));
    const items = pages.map((_, i) => `<item id="p${i}" href="p${i}.xhtml" media-type="application/xhtml+xml"/>`).join('');
    const refs = pages.map((_, i) => `<itemref idref="p${i}"/>`).join('');
    zip.file(
      'content.opf',
      `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">` +
        `<dc:title>${title}</dc:title>${metadata}</metadata><manifest>${items}</manifest><spine>${refs}</spine></package>`,
    );
    const epub = new Blob([await zip.generateAsync({ type: 'arraybuffer' })]);
    const d = deps({ listManifests: async () => [row('b', title, stored)], getBookFile: async () => epub, readIdentity: readEpubIdentity });
    expect(await runMetadataBackfill(d)).toMatchObject({ scanned: 1, failed: 0 });
    return d.saved[0]?.[1];
  };
  const creator = (name: string, attributes = '') => `<dc:creator${attributes}>${name}</dc:creator>`;
  const AUT = ' opf:role="aut"';

  const notice = '<dc:rights>Copyright © 2015 by Ada Marsh</dc:rights>';
  const editor = '<dc:contributor opf:role="edt">Ada Marsh</dc:contributor>';
  it.each([
    ['the editor holds the copyright', AUT, editor + notice, [['The Lantern', 'Bo Quill', 'Edited by Ada Marsh']]],
    ['the same, with no role on the creator', '', editor + notice, [['The Lantern', 'Bo Quill', 'Edited by Ada Marsh']]],
    ['the author writes under another name', AUT, notice, [['The Lantern', 'by Bo Quill'], ['Copyright © 2015 by Ada Marsh', 'Names: Marsh, Ada, 1970- author.']]],
    ['the same, with no role on the creator', '', notice, [['The Lantern', 'by Bo Quill'], ['Copyright © 2015 by Ada Marsh', 'Names: Marsh, Ada, 1970- author.']]],
    ['the pages name nobody', '', notice, [['The Lantern', 'Grand Rapids, Michigan']]],
    ['only the cover names the author', '', notice, [['<img src="c.jpg" alt="The Lantern, Bo Quill"/>'], ['The Lantern', 'Edited by Ada Marsh']]],
    ['the title page is a picture', '', notice, [
      ['<img src="c.jpg" alt="Cover: The Lantern - Bo Quill"/>'],
      ['<img src="t.jpg" alt="Title page"/>'],
      ['Copyright © 2015 by Ada Marsh', 'Library of Congress Cataloging-in-Publication Data', 'Names: Marsh, Ada, author.', 'Title: The lantern : a novel'],
    ]],
  ])('%s', async (_, role, more, pages) => {
    expect(await written('Bo Quill', creator('Bo Quill', role) + more, pages)).toBeUndefined();
  });

  it.each([
    ['The Essential Quill', ['Edited by Ada Marsh']],
    ["Quill's Lantern", ['A Modern Abridgment', 'by Ada Marsh']],
  ])('the title names the author: %s', async (title, lines) => {
    expect(await written('Bo Quill', creator('Bo Quill') + notice, [[title, ...lines]], title)).toBeUndefined();
  });

  it.each([
    'English translation by Bo Quill', 'Translated from the German by Bo Quill', 'Translator: Bo Quill', 'Bo Quill (foreword by)',
    'Cover design by Bo Quill', 'et al.',
  ])('a later creator that says "%s" adds nobody', async (text) => {
    expect(await written('Ada Marsh', creator('Ada Marsh') + creator(text))).toBeUndefined();
  });

  it.each([
    'Ada Marsh, MPH', 'Ada Marsh, RN, BSN', 'Ada Marsh, PharmD', 'Ada Marsh, M.Ed.', 'Ada Marsh, MS',
    'Marsh, Quill, and Stone', 'Marsh, Quill &amp; Stone', 'Ada Marsh, Quill, and Bo Stone',
    'Marsh Quill, Ada Bell', 'Marsh Quill, Ada', 'Marsh, Ada, 1950-2001', 'Marsh, Ada, 1950-', 'Marsh, Ed.', 'Lantern, Inc.',
    'Ada Q. Marsh, Senior Pastor', 'Captain Ada Marsh, U.S. Navy', 'Ada Marsh, Registered Nurse, Licensed Midwife', 'Ada B. Marsh, Bo Quill',
    'Ward, JR', 'Ada Marsh, MD/PhD', 'Homer, Bo Ellis Quill', 'Voltaire, Bo Quill',
    'Ada Marsh, translated by Bo Quill', 'Ada Marsh (Author), Bo Quill (Illustrator)',
  ])('leaves "%s" as the package has it', async (name) => {
    expect(await written(name.replace('&amp;', '&'), creator(name, AUT))).toBeUndefined();
  });

  it.each([
    ['Marsh, Jr., Ada', 'Ada Marsh Jr.'],
    ['Marsh Jr., Ada Bell', 'Ada Bell Marsh Jr.'],
    ['Marsh, Ed', 'Ed Marsh'],
    ['Ada Marsh; Bo Quill, translator', 'Ada Marsh'],
  ])('only reorders or shortens "%s", to "%s"', async (name, author) => {
    expect(await written(name, creator(name, AUT))).toEqual({ author });
  });

  it('keeps everyone, once', async () => {
    expect(await written('Marsh, Ed', creator('Marsh, Ed', AUT) + creator('Quill, Amy', AUT))).toEqual({ author: 'Ed Marsh and Amy Quill' });
    expect(await written('Ada Marsh', creator('Ada Marsh', AUT) + creator('Ada R. Marsh', AUT))).toBeUndefined();
  });

  it.each(['Grand Rapids, Michigan', 'Colorado Springs', 'Large Print', 'Student Workbook', 'New Testament', 'Vintage Classics'])(
    'does not trade the publisher for "%s"',
    async (line) => {
      const metadata = creator('Lantern House') + '<dc:publisher>Lantern House</dc:publisher>';
      expect(await written('Lantern House', metadata, [['The Lantern', 'Lantern House', line]])).toBeUndefined();
    },
  );

  it.each([
    ['a subtitle the cover repeats', [['<img src="c.jpg" alt="The Lantern: Finding Hope"/>'], ['The Lantern', 'Finding Hope', 'Lantern House']]],
    ['an award', [['The Lantern', 'by', 'New York Times Bestselling Author', 'Ada Marsh']]],
    ['another imprint', [['The Lantern', 'Ada Marsh', 'Published', 'by', 'Harper Quill']]],
  ])('does not trade the publisher for %s', async (_, pages) => {
    const metadata = creator('Lantern House') + '<dc:publisher>Lantern House</dc:publisher>';
    expect(await written('Lantern House', metadata, pages)).toBeUndefined();
  });
});

describe('metadataBackfillTask — the live writes', () => {
  const OPF =
    '<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf"><dc:title>The Tide</dc:title>' +
    '<dc:creator opf:role="aut">Marsh, Ada</dc:creator><dc:creator opf:role="aut">Bo Quill</dc:creator></metadata><manifest/><spine/></package>';

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem(METADATA_BACKFILL_FLAG);
    useBookStore.setState({ books: {} });
  });

  it('merges into the current manifest row and upgrades only a snapshot that still agrees', async () => {
    localStorage.removeItem(METADATA_BACKFILL_FLAG);
    const zip = new JSZip();
    zip.file('content.opf', OPF);
    const epub = new Blob([await zip.generateAsync({ type: 'arraybuffer' })]);
    const stored = [row('b1', 'The Tide', 'Marsh, Ada'), row('b2', 'The Tide', 'Marsh, Ada')];
    vi.spyOn(bookContent, 'listManifests').mockResolvedValue(stored);
    vi.spyOn(bookContent, 'getBookFile').mockResolvedValue(epub);
    // Something else wrote the row after the pass listed it.
    vi.spyOn(bookContent, 'getManifest').mockImplementation(async (id) => ({ ...stored.find((r) => r.bookId === id)!, fileSize: 77 }));
    const put = vi.spyOn(bookContent, 'putManifests').mockResolvedValue();
    vi.spyOn(bookRepository, 'getBookMetadata').mockImplementation(async (id) => ({ id }) as never);
    const refreshed = vi.spyOn(useLibraryStore.getState(), 'setStaticMetadataMany').mockImplementation(() => {});
    useBookStore.setState({
      books: {
        b1: makeInventoryItem({ bookId: 'b1', title: 'The Tide', author: 'Marsh, Ada', customTitle: 'Mine' }),
        b2: makeInventoryItem({ bookId: 'b2', title: 'The Tide', author: 'Edited Elsewhere' }),
      },
    });

    metadataBackfillTask.run({ addCleanup: () => {} } as never);
    await vi.waitFor(() => expect(localStorage.getItem(METADATA_BACKFILL_FLAG)).toBe('1'));

    expect(put.mock.calls.map(([rows]) => rows[0])).toEqual([
      expect.objectContaining({ bookId: 'b1', title: 'The Tide', author: 'Ada Marsh and Bo Quill', fileSize: 77 }),
      expect.objectContaining({ bookId: 'b2', author: 'Ada Marsh and Bo Quill', fileSize: 77 }),
    ]);
    const { books } = useBookStore.getState();
    expect(books.b1).toMatchObject({ author: 'Ada Marsh and Bo Quill', customTitle: 'Mine' });
    expect(books.b2.author).toBe('Edited Elsewhere');
    // One write for the batch: each one makes the library re-sort every book.
    expect(refreshed.mock.calls.map(([entries]) => entries.map(([id]) => id))).toEqual([['b1', 'b2']]);
  });
});

describe('metadataBackfillTask', () => {
  const ctx = () => {
    const cleanups: Array<() => void> = [];
    return {
      cleanups,
      ctx: {
        setStatusMessage: () => {},
        syncAllowed: true,
        pendingMigration: null,
        halt: () => {},
        addCleanup: (fn: () => void) => cleanups.push(fn),
      },
    };
  };

  beforeEach(() => {
    localStorage.removeItem(METADATA_BACKFILL_FLAG);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.removeItem(METADATA_BACKFILL_FLAG);
  });

  it('runs once on idle and then sets the per-device flag', async () => {
    const list = vi.spyOn(bookContent, 'listManifests').mockResolvedValue([]);
    const { ctx: c } = ctx();
    metadataBackfillTask.run(c as never);
    await vi.waitFor(() => expect(localStorage.getItem(METADATA_BACKFILL_FLAG)).toBe('1'));
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('does nothing once the flag is set', () => {
    localStorage.setItem(METADATA_BACKFILL_FLAG, '1');
    const list = vi.spyOn(bookContent, 'listManifests').mockResolvedValue([]);
    const { ctx: c, cleanups } = ctx();
    metadataBackfillTask.run(c as never);
    expect(cleanups).toHaveLength(0);
    expect(list).not.toHaveBeenCalled();
  });

  it('a teardown before idle cancels the pass and leaves the flag unset', async () => {
    vi.useFakeTimers();
    const list = vi.spyOn(bookContent, 'listManifests').mockResolvedValue([]);
    const { ctx: c, cleanups } = ctx();
    metadataBackfillTask.run(c as never);
    cleanups.forEach((fn) => fn());
    await vi.runAllTimersAsync();
    expect(list).not.toHaveBeenCalled();
    expect(localStorage.getItem(METADATA_BACKFILL_FLAG)).toBeNull();
  });

  describe('regression: an interrupted pass goes on where it stopped', () => {
    it('does not open the books an earlier boot already examined', async () => {
      vi.spyOn(bookContent, 'listManifests').mockResolvedValue([row('b1', 'T', 'A'), row('b2', 'T', 'A'), row('b3', 'T', 'A')]);
      const first = ctx();
      const opened: string[] = [];
      vi.spyOn(bookContent, 'getBookFile').mockImplementation(async (id) => {
        opened.push(id);
        if (id === 'b2') first.cleanups.forEach((fn) => fn()); // the app closes here
        return new Blob([id]);
      });
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      metadataBackfillTask.run(first.ctx as never);
      await vi.waitFor(() => expect(localStorage.getItem(`${METADATA_BACKFILL_FLAG}.after`)).toBe('b2'));
      expect(localStorage.getItem(METADATA_BACKFILL_FLAG)).toBeNull();

      metadataBackfillTask.run(ctx().ctx as never);
      await vi.waitFor(() => expect(localStorage.getItem(METADATA_BACKFILL_FLAG)).toBe('1'));
      expect(opened).toEqual(['b1', 'b2', 'b3']);
      expect(localStorage.getItem(`${METADATA_BACKFILL_FLAG}.after`)).toBeNull();
    });
  });
});
