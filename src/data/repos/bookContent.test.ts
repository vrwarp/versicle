/**
 * bookContent repo contract suite.
 *
 * Pins the duplicate-add rejection through write() (a failed add surfaces as
 * a DatabaseError rather than an unhandled tx.done rejection),
 * replaceDerivedContent, the bulk restore writers, the orphan scan/prune, and
 * the ingest→read round-trip characterization.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { bookContent } from './bookContent';
import { getConnection } from '../connection';
import { idbWriteLockIdle } from '../write-gate';
import { DatabaseError } from '~types/errors';
import type { BookIngestData } from './bookContent';

function makeIngestData(bookId: string, title = 'Ingested Book'): BookIngestData {
  return {
    bookId,
    manifest: {
      bookId,
      title,
      author: 'Author',
      schemaVersion: 1,
      fileHash: `hash-${bookId}`,
      fileSize: 6,
      totalChars: 42,
      coverBlob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }),
    },
    resource: {
      bookId,
      epubBlob: new Blob([new Uint8Array([80, 75, 3, 4])], { type: 'application/epub+zip' }),
    },
    structure: {
      bookId,
      toc: [{ id: 'toc-1', href: 'ch1.html', label: 'Chapter 1' }],
      spineItems: [{ id: 'ch1.html', characterCount: 22, index: 0 }],
    },
    ttsContentBatches: [
      {
        id: `${bookId}-ch1.html`,
        bookId,
        sectionId: 'ch1.html',
        sentences: [{ text: 'Hello world.', cfi: 'epubcfi(/6/2!/4/2/1:0)' }],
      },
    ],
    tableBatches: [
      {
        id: `${bookId}-table-cfi`,
        bookId,
        sectionId: 'ch1.html',
        cfi: 'epubcfi(/6/2!/4/8)',
        imageBlob: new Blob([new Uint8Array([82, 73, 70, 70])], { type: 'image/webp' }),
      },
    ],
  };
}

describe('data/repos/bookContent', () => {
  beforeEach(async () => {
    const db = await getConnection();
    const storeNames = Array.from(db.objectStoreNames);
    for (const store of storeNames) {
      await db.clear(store);
    }
    await idbWriteLockIdle();
  });

  describe("ingest mode 'add' duplicate rejection (pinned through write(), per the P3-1 NOTE)", () => {
    it('rejects a duplicate add with DatabaseError and leaves the original rows intact', async () => {
      await bookContent.ingest(makeIngestData('dup-1', 'Original'), 'add');
      await expect(bookContent.ingest(makeIngestData('dup-1', 'Imposter'), 'add'))
        .rejects.toBeInstanceOf(DatabaseError);

      // write() awaited tx.done inside the gate: no unhandled rejection, and
      // the aborted transaction left the original ingest untouched.
      const bundle = await bookContent.getManifestBundle('dup-1');
      expect(bundle?.manifest.title).toBe('Original');
      expect(bundle?.hasResource).toBe(true);
    });
  });

  describe('replaceDerivedContent (absorbed from ingestion.ts reprocess)', () => {
    it('atomically replaces structure + derived cache rows, dropping stale section rows', async () => {
      await bookContent.ingest(makeIngestData('rep-1'), 'add');

      // Old derived rows exist.
      expect((await bookContent.getTTSPreparation('rep-1', 'ch1.html'))?.sentences).toHaveLength(1);
      expect(await bookContent.getTableImages('rep-1')).toHaveLength(1);

      const manifest = await bookContent.getManifest('rep-1');
      manifest!.totalChars = 99;

      await bookContent.replaceDerivedContent('rep-1', {
        manifest,
        structure: {
          bookId: 'rep-1',
          toc: [{ id: 'toc-new', href: 'ch2.html', label: 'New Chapter' }],
          spineItems: [{ id: 'ch2.html', characterCount: 50, index: 0 }],
        },
        ttsPrep: [
          {
            id: 'rep-1-ch2.html',
            bookId: 'rep-1',
            sectionId: 'ch2.html',
            sentences: [{ text: 'New text.', cfi: 'epubcfi(/6/4!/4/2/1:0)' }],
          },
        ],
        tableImages: [
          {
            id: 'rep-1-new-table',
            bookId: 'rep-1',
            sectionId: 'ch2.html',
            cfi: 'epubcfi(/6/4!/4/8)',
            imageBlob: new Blob([new Uint8Array([9, 9])], { type: 'image/webp' }),
          },
        ],
      });

      // Manifest updated, structure swapped.
      expect((await bookContent.getManifest('rep-1'))?.totalChars).toBe(99);
      expect((await bookContent.getBookStructure('rep-1'))?.toc[0].id).toBe('toc-new');

      // Old per-section rows are GONE; new ones are present.
      expect(await bookContent.getTTSPreparation('rep-1', 'ch1.html')).toBeUndefined();
      expect((await bookContent.getTTSPreparation('rep-1', 'ch2.html'))?.sentences[0].text).toBe('New text.');
      const tables = await bookContent.getTableImages('rep-1');
      expect(tables).toHaveLength(1);
      expect(tables[0].id).toBe('rep-1-new-table');

      // Table image normalized to ArrayBuffer on disk (WebKit policy).
      const db = await getConnection();
      const rawTable = await db.get('cache_table_images', 'rep-1-new-table');
      expect(rawTable?.imageBlob).toBeInstanceOf(ArrayBuffer);
    });

    describe('regression: a re-prepared book is not read from its old text', () => {
      it('drops the saved read-aloud queue, which is a copy of the old prepared text', async () => {
        const db = await getConnection();
        await db.put('cache_session_state', {
          bookId: 'rep-q',
          playbackQueue: [{ text: 'About 10 cells.', cfi: 'old' }],
          updatedAt: 1,
        } as never);
        await db.put('cache_session_state', { bookId: 'other', playbackQueue: [], updatedAt: 1 } as never);
        await idbWriteLockIdle();

        await bookContent.replaceDerivedContent('rep-q', {
          manifest: undefined,
          structure: { bookId: 'rep-q', toc: [], spineItems: [] },
          ttsPrep: [],
          tableImages: [],
        });

        expect(await db.get('cache_session_state', 'rep-q')).toBeUndefined();
        expect(await db.get('cache_session_state', 'other')).toBeDefined();
      });
    });

    it('skips the manifest write when the book has no manifest row', async () => {
      await bookContent.replaceDerivedContent('ghost-1', {
        manifest: undefined,
        structure: { bookId: 'ghost-1', toc: [], spineItems: [] },
        ttsPrep: [],
        tableImages: [],
      });
      expect(await bookContent.getManifest('ghost-1')).toBeUndefined();
      expect(await bookContent.getBookStructure('ghost-1')).toBeDefined();
    });
  });

  describe('bulk restore writers (backup restore path)', () => {
    it('putManifests/putLocations write rows readable through the repo', async () => {
      await bookContent.putManifests([
        { bookId: 'pm-1', title: 'T', author: 'A', fileHash: 'h', fileSize: 1, totalChars: 1, schemaVersion: 1 },
      ]);
      await bookContent.putLocations([{ bookId: 'pm-1', locations: '{"x":1}' }]);

      expect((await bookContent.listManifests()).map(m => m.bookId)).toContain('pm-1');
      expect((await bookContent.getLocations('pm-1'))?.locations).toBe('{"x":1}');
      expect((await bookContent.listLocations()).map(l => l.bookId)).toContain('pm-1');
    });
  });

  describe('orphan scan/prune (moved from MaintenanceService raw IDB)', () => {
    it('counts and prunes records whose parent book is unknown', async () => {
      await bookContent.ingest(makeIngestData('keep-1'), 'add');
      await bookContent.ingest(makeIngestData('orphan-1'), 'add');
      await bookContent.saveLocations('orphan-1', 'loc');
      await bookContent.saveLocations('keep-1', 'loc');

      const valid = new Set(['keep-1']);
      const scan = await bookContent.scanOrphans(valid);
      expect(scan).toEqual({ files: 1, locations: 1, tts_prep: 1 });

      await bookContent.pruneOrphans(valid);

      const after = await bookContent.scanOrphans(valid);
      expect(after).toEqual({ files: 0, locations: 0, tts_prep: 0 });

      // The kept book is untouched.
      expect(await bookContent.getBookFile('keep-1')).toBeDefined();
      expect((await bookContent.getLocations('keep-1'))?.locations).toBe('loc');
      expect((await bookContent.getTTSPreparation('keep-1', 'ch1.html'))).toBeDefined();
    });
  });

  describe('regression: the orphan scan reads keys, not sentence rows', () => {
    it('finds every orphaned preparation row without opening a value cursor', async () => {
      const orphan = makeIngestData('scan-orphan');
      orphan.ttsContentBatches.push({
        id: 'scan-orphan-ch2.html',
        bookId: 'scan-orphan',
        sectionId: 'ch2.html',
        sentences: [{ text: 'More.', cfi: 'epubcfi(/6/4!/4/2/1:0)' }],
      });
      await bookContent.ingest(makeIngestData('scan-keep'), 'add');
      await bookContent.ingest(orphan, 'add');

      const storeCursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor');
      const indexCursor = vi.spyOn(IDBIndex.prototype, 'openCursor');
      try {
        const valid = new Set(['scan-keep']);
        expect(await bookContent.scanOrphans(valid)).toEqual({ files: 1, locations: 0, tts_prep: 2 });
        await bookContent.pruneOrphans(valid);
        expect(storeCursor).not.toHaveBeenCalled();
        expect(indexCursor).not.toHaveBeenCalled();
      } finally {
        storeCursor.mockRestore();
        indexCursor.mockRestore();
      }

      const db = await getConnection();
      expect(await db.getAllKeys('cache_tts_preparation')).toEqual(['scan-keep-ch1.html']);
    });
  });

  describe('regression: independent reads of one book share a round trip', () => {
    it('issues every getManifestBundle request before the first one answers', async () => {
      await bookContent.ingest(makeIngestData('bundle-1'), 'add');
      const events: string[] = [];
      const track = (request: IDBRequest) => {
        events.push('issued');
        request.addEventListener('success', () => events.push('answered'));
        return request;
      };
      const { get, getKey } = IDBObjectStore.prototype;
      const getSpy = vi.spyOn(IDBObjectStore.prototype, 'get')
        .mockImplementation(function (this: IDBObjectStore, key) { return track(get.call(this, key)); });
      const getKeySpy = vi.spyOn(IDBObjectStore.prototype, 'getKey')
        .mockImplementation(function (this: IDBObjectStore, key) {
          return track(getKey.call(this, key)) as IDBRequest<IDBValidKey | undefined>;
        });
      try {
        const bundle = await bookContent.getManifestBundle('bundle-1');
        expect(bundle?.manifest.bookId).toBe('bundle-1');
        expect(bundle?.structure?.bookId).toBe('bundle-1');
        expect(bundle?.hasResource).toBe(true);
      } finally {
        getSpy.mockRestore();
        getKeySpy.mockRestore();
      }
      expect(events).toEqual(['issued', 'issued', 'issued', 'answered', 'answered', 'answered']);
    });

    it('collects a deleted book\'s derived row keys in one readonly transaction', async () => {
      await bookContent.ingest(makeIngestData('del-1'), 'add');
      const db = await getConnection();
      const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction');
      try {
        await bookContent.deleteBook('del-1');
        expect(transactions.mock.calls.filter(([, mode]) => mode !== 'readwrite')).toHaveLength(1);
      } finally {
        transactions.mockRestore();
      }
      expect(await db.count('cache_tts_preparation')).toBe(0);
      expect(await db.count('cache_table_images')).toBe(0);
    });
  });

  // Characterization of the ingest→read round-trip through the repo's public
  // surface.
  describe('characterization: ingest→read round-trip (absorbed from db/DBService.test.ts, P3-1 entry gate)', () => {
    const COVER_BYTES = [1, 2, 3, 250, 255];
    const EPUB_BYTES = [80, 75, 3, 4, 0, 200];
    const TABLE_IMG_BYTES = [82, 73, 70, 70, 9, 9];

    function makeExtractionData(bookId: string, title = 'Ingested Book'): BookIngestData {
      return {
        bookId,
        manifest: {
          bookId,
          title,
          author: 'Char Author',
          schemaVersion: 1,
          fileHash: `hash-${bookId}`,
          fileSize: EPUB_BYTES.length,
          totalChars: 42,
          coverBlob: new Blob([new Uint8Array(COVER_BYTES)], { type: 'image/jpeg' }),
        },
        resource: {
          bookId,
          epubBlob: new Blob([new Uint8Array(EPUB_BYTES)], { type: 'application/epub+zip' }),
        },
        structure: {
          bookId,
          toc: [{ id: 'toc-1', href: 'ch1.html', label: 'Chapter 1' }],
          spineItems: [
            { id: 'ch2.html', characterCount: 20, index: 1 },
            { id: 'ch1.html', characterCount: 22, index: 0 },
          ],
        },
        ttsContentBatches: [
          {
            id: `${bookId}-ch1.html`,
            bookId,
            sectionId: 'ch1.html',
            sentences: [{ text: 'Hello world.', cfi: 'epubcfi(/6/2!/4/2/1:0)' }],
          },
        ],
        tableBatches: [
          {
            id: `${bookId}-table-cfi`,
            bookId,
            sectionId: 'ch1.html',
            cfi: 'epubcfi(/6/2!/4/8)',
            imageBlob: new Blob([new Uint8Array(TABLE_IMG_BYTES)], { type: 'image/webp' }),
          },
        ],
      };
    }

    it('ingests a 5-store payload and reads every artifact back', async () => {
      const id = 'ingest-rt-1';
      await bookContent.ingest(makeExtractionData(id), 'add');

      // Manifest bundle: manifest row + structure + resource presence.
      const bundle = await bookContent.getManifestBundle(id);
      expect(bundle).toBeDefined();
      expect(bundle!.manifest.title).toBe('Ingested Book');
      expect(bundle!.hasResource).toBe(true);
      expect(bundle!.structure?.toc).toEqual([{ id: 'toc-1', href: 'ch1.html', label: 'Chapter 1' }]);
      expect(bundle!.structure?.spineItems).toHaveLength(2);

      // Bulk read preserves input-index mapping (missing ids stay undefined).
      const bulk = await bookContent.getBookIndexBulk(['missing-id', id]);
      expect(bulk[0]).toBeUndefined();
      expect(bulk[1]?.row.bookId).toBe(id);
      expect(bulk[1]?.hasResource).toBe(true);

      // TTS preparation row readable via the composite key.
      const tts = await bookContent.getTTSPreparation(id, 'ch1.html');
      expect(tts?.sentences).toEqual([{ text: 'Hello world.', cfi: 'epubcfi(/6/2!/4/2/1:0)' }]);

      // Sections are derived from spineItems sorted by play order.
      const sections = await bookContent.getSections(id);
      expect(sections.map(s => s.sectionId)).toEqual(['ch1.html', 'ch2.html']);
      expect(sections.map(s => s.playOrder)).toEqual([0, 1]);
    });

    it('normalizes every Blob to ArrayBuffer at write time and back to Blob where reads want one', async () => {
      const id = 'ingest-rt-norm';
      await bookContent.ingest(makeExtractionData(id), 'add');
      const db = await getConnection();

      // Raw rows: covers, EPUB binaries, and table images are stored as
      // ArrayBuffer (never Blob), byte-identical to the source.
      const rawManifest = await db.get('static_manifests', id);
      expect(rawManifest?.coverBlob).toBeInstanceOf(ArrayBuffer);
      expect(Array.from(new Uint8Array(rawManifest!.coverBlob as ArrayBuffer))).toEqual(COVER_BYTES);

      const rawResource = await db.get('static_resources', id);
      expect(rawResource?.epubBlob).toBeInstanceOf(ArrayBuffer);
      expect(Array.from(new Uint8Array(rawResource!.epubBlob as ArrayBuffer))).toEqual(EPUB_BYTES);

      const rawTable = await db.get('cache_table_images', `${id}-table-cfi`);
      expect(rawTable?.imageBlob).toBeInstanceOf(ArrayBuffer);

      // getBookFile returns the stored ArrayBuffer as-is.
      const file = await bookContent.getBookFile(id);
      expect(file).toBeInstanceOf(ArrayBuffer);
      expect(Array.from(new Uint8Array(file as ArrayBuffer))).toEqual(EPUB_BYTES);

      // getTableImages re-wraps the stored ArrayBuffer as a Blob for the UI.
      const tables = await bookContent.getTableImages(id);
      expect(tables).toHaveLength(1);
      expect(tables[0].imageBlob).toBeInstanceOf(Blob);
      const tableBytes = new Uint8Array(await tables[0].imageBlob.arrayBuffer());
      expect(Array.from(tableBytes)).toEqual(TABLE_IMG_BYTES);
    });

    it("mode 'overwrite' replaces a previously ingested book in place", async () => {
      const id = 'ingest-rt-dup';
      await bookContent.ingest(makeExtractionData(id), 'add');
      expect((await bookContent.getManifestBundle(id))?.manifest.title).toBe('Ingested Book');

      await bookContent.ingest(makeExtractionData(id, 'Overwritten'), 'overwrite');
      expect((await bookContent.getManifestBundle(id))?.manifest.title).toBe('Overwritten');
    });

    describe('regression: overwriting a book drops what was derived from the old file', () => {
      it('clears the location registry, the saved audio queue and sections the new edition lacks', async () => {
        const id = 'ingest-rt-edition';
        const first = makeExtractionData(id);
        first.ttsContentBatches.push({
          id: `${id}-gone.html`,
          bookId: id,
          sectionId: 'gone.html',
          sentences: [{ text: 'Only in the first edition.', cfi: 'epubcfi(/6/8!/4/2/1:0)' }],
        });
        await bookContent.ingest(first, 'add');
        await bookContent.saveLocations(id, 'old-edition-locations');
        const db = await getConnection();
        await db.put('cache_session_state', {
          bookId: id,
          playbackQueue: [{ text: 'Old sentence.', cfi: 'old' }],
          updatedAt: 1,
        } as never);
        await idbWriteLockIdle();

        await bookContent.ingest(makeExtractionData(id, 'Second Edition'), 'overwrite');

        expect(await bookContent.getLocations(id)).toBeUndefined();
        expect(await db.get('cache_session_state', id)).toBeUndefined();
        expect(await bookContent.getTTSPreparation(id, 'gone.html')).toBeUndefined();
        // …while the new edition's own rows are there.
        expect((await bookContent.getTTSPreparation(id, 'ch1.html'))?.sentences).toHaveLength(1);
        expect(await bookContent.getTableImages(id)).toHaveLength(1);
      });
    });

    it('offload deletes the binary resource; restore writes the new bytes back', async () => {
      const id = 'ingest-rt-off';
      await bookContent.ingest(makeExtractionData(id), 'add');

      await bookContent.offloadBook(id);
      expect((await bookContent.getManifestBundle(id))?.hasResource).toBe(false);
      expect((await bookContent.getAvailableResourceIds()).has(id)).toBe(false);
      expect(await bookContent.getBookFile(id)).toBeUndefined();

      const restoredBytes = new Uint8Array([7, 7, 7, 7]).buffer;
      await bookContent.restoreResource(id, restoredBytes);
      expect((await bookContent.getManifestBundle(id))?.hasResource).toBe(true);
      const file = await bookContent.getBookFile(id);
      expect(Array.from(new Uint8Array(file as ArrayBuffer))).toEqual([7, 7, 7, 7]);
    });

    it('saveLocations/getLocations round-trips (last write wins)', async () => {
      const id = 'ingest-rt-loc';
      await bookContent.saveLocations(id, 'first');
      await bookContent.saveLocations(id, 'second');
      expect((await bookContent.getLocations(id))?.locations).toBe('second');
    });

    it('deleteBook deletes static and cache rows for the book', async () => {
      const db = await getConnection();
      const id = 'del-1';
      await bookContent.ingest(makeExtractionData(id), 'add');
      await db.put('cache_render_metrics', { bookId: id, locations: 'loc' });
      await db.put('cache_session_state', { bookId: id, playbackQueue: [], updatedAt: 0 });

      await bookContent.deleteBook(id);

      expect(await db.get('static_manifests', id)).toBeUndefined();
      expect(await db.get('static_resources', id)).toBeUndefined();
      expect(await db.get('static_structure', id)).toBeUndefined();
      expect(await db.get('cache_render_metrics', id)).toBeUndefined();
      expect(await db.get('cache_session_state', id)).toBeUndefined();
      expect(await db.get('cache_tts_preparation', `${id}-ch1.html`)).toBeUndefined();
      expect(await db.get('cache_table_images', `${id}-table-cfi`)).toBeUndefined();
    });

    it('updateToc throws DatabaseError when the book structure is missing', async () => {
      await expect(bookContent.updateToc('non-existent-book', []))
        .rejects.toThrow('Book structure not found for non-existent-book');
    });

    it('updateToc updates the toc when the structure exists', async () => {
      const id = 'struct-1';
      await bookContent.ingest(makeExtractionData(id), 'add');

      const newToc = [{ id: '1', href: 'h', label: 'L' }];
      await bookContent.updateToc(id, newToc);

      expect((await bookContent.getBookStructure(id))?.toc).toEqual(newToc);
    });
  });

  /**
   * getTableImages(bookId) `getAll`s every table row of the book and wraps
   * each stored ArrayBuffer in a NEW Blob — and the TTS driver called it on
   * every section load and every prewarm just to read `cfi`/`sectionId`
   * (10–25 MB of Blob churn per chapter boundary on a table-heavy book).
   */
  describe('regression: listTableLocations does not materialize image blobs', () => {
    it('returns id/cfi/sectionId for the book and constructs no Blob', async () => {
      await bookContent.ingest(makeIngestData('loc-1'), 'add');
      await bookContent.ingest(makeIngestData('loc-2'), 'add');

      const BlobCtor = globalThis.Blob;
      let constructed = 0;
      class CountingBlob extends BlobCtor {
        constructor(...args: ConstructorParameters<typeof BlobCtor>) {
          super(...args);
          constructed += 1;
        }
      }
      globalThis.Blob = CountingBlob as unknown as typeof Blob;
      try {
        const locations = await bookContent.listTableLocations('loc-1');
        expect(locations).toEqual([
          { id: 'loc-1-table-cfi', cfi: 'epubcfi(/6/2!/4/8)', sectionId: 'ch1.html' },
        ]);
        expect(constructed).toBe(0);
      } finally {
        globalThis.Blob = BlobCtor;
      }
    });

    it('returns an empty list for a book with no tables', async () => {
      expect(await bookContent.listTableLocations('nope')).toEqual([]);
    });

    it('getTableImages(bookId, sectionId) wraps only that section\'s image', async () => {
      const data = makeIngestData('loc-3');
      data.tableBatches.push({
        id: 'loc-3-other-cfi',
        bookId: 'loc-3',
        sectionId: 'ch2.html',
        cfi: 'epubcfi(/6/4!/4/8)',
        imageBlob: new Blob([new Uint8Array([9, 9])], { type: 'image/webp' }),
      });
      await bookContent.ingest(data, 'add');

      expect(await bookContent.getTableImages('loc-3')).toHaveLength(2);

      const scoped = await bookContent.getTableImages('loc-3', 'ch2.html');
      expect(scoped.map(t => t.id)).toEqual(['loc-3-other-cfi']);
      expect(scoped[0].imageBlob.type).toBe('image/webp');
    });
  });

  describe('regression: table lookups read one image row per section', () => {
    const PER_SECTION = 5;

    async function ingestTableHeavyBook(bookId: string): Promise<void> {
      const data = makeIngestData(bookId);
      data.tableBatches = [];
      for (const [sectionId, step] of [['ch1.html', '2'], ['ch2.html', '4[ch2]']]) {
        for (let i = 0; i < PER_SECTION; i++) {
          const cfi = `epubcfi(/6/${step}!/4/${(i + 1) * 2})`;
          data.tableBatches.push({
            id: `${bookId}-${cfi}`,
            bookId,
            sectionId,
            cfi,
            imageBlob: new Blob([new Uint8Array([i])], { type: 'image/webp' }),
          });
        }
      }
      await bookContent.ingest(data, 'add');
    }

    async function countRowReads(work: () => Promise<void>): Promise<number> {
      const get = vi.spyOn(IDBObjectStore.prototype, 'get');
      const getAll = vi.spyOn(IDBIndex.prototype, 'getAll');
      const cursor = vi.spyOn(IDBIndex.prototype, 'openCursor');
      try {
        await work();
        expect(getAll).not.toHaveBeenCalled();
        expect(cursor).not.toHaveBeenCalled();
        return get.mock.calls.length;
      } finally {
        get.mockRestore();
        getAll.mockRestore();
        cursor.mockRestore();
      }
    }

    it('listTableLocations deserializes one row per section, and matches the stored rows', async () => {
      await ingestTableHeavyBook('tab-1');
      const stored = await bookContent.getTableImages('tab-1');
      const reads = await countRowReads(async () => {
        expect(await bookContent.listTableLocations('tab-1')).toEqual(
          stored.map(({ id, cfi, sectionId }) => ({ id, cfi, sectionId })),
        );
      });
      expect(stored).toHaveLength(2 * PER_SECTION);
      expect(reads).toBe(2);
    });

    it('getTableImages(bookId, sectionId) skips the other section\'s images', async () => {
      await ingestTableHeavyBook('tab-2');
      const stored = await bookContent.getTableImages('tab-2');
      const reads = await countRowReads(async () => {
        const scoped = await bookContent.getTableImages('tab-2', 'ch2.html');
        expect(scoped.map((t) => t.id)).toEqual(
          stored.filter((t) => t.sectionId === 'ch2.html').map((t) => t.id),
        );
      });
      expect(reads).toBe(2 + PER_SECTION);
    });
  });

  /**
   * restoreResource read the WHOLE existing row (the old EPUB, tens of MB)
   * only to overwrite both of its fields — N times over during a full
   * backup restore.
   */
  describe('regression: restoreResource does not read the old binary', () => {
    it('writes the new bytes without a readonly get of the old row', async () => {
      const id = 'restore-1';
      await bookContent.ingest(makeIngestData(id), 'add');
      const db = await getConnection();
      const getSpy = vi.spyOn(db, 'get');

      try {
        await bookContent.restoreResource(id, new Uint8Array([5, 5, 5]).buffer);
        const resourceReads = getSpy.mock.calls.filter(([store]) => store === 'static_resources');
        expect(resourceReads).toHaveLength(0);
      } finally {
        getSpy.mockRestore();
      }

      const raw = await db.get('static_resources', id);
      expect(raw).toEqual({ bookId: id, epubBlob: expect.any(ArrayBuffer) });
      expect(Array.from(new Uint8Array(raw!.epubBlob as ArrayBuffer))).toEqual([5, 5, 5]);
    });

    it('writes a row for a book that has none (offloaded restore)', async () => {
      const id = 'restore-2';
      await bookContent.ingest(makeIngestData(id), 'add');
      await bookContent.offloadBook(id);

      await bookContent.restoreResource(id, new Uint8Array([9]).buffer);

      expect((await bookContent.getManifestBundle(id))?.hasResource).toBe(true);
    });
  });

  describe('offload drops only the resource (P13d: no useless manifest lock)', () => {
    it('offloadBook removes the resource record; manifest/structure stay', async () => {
      await bookContent.ingest(makeIngestData('off-1'), 'add');
      await bookContent.offloadBook('off-1');

      expect(await bookContent.getBookFile('off-1')).toBeUndefined();
      expect((await bookContent.getManifestBundle('off-1'))?.hasResource).toBe(false);
      expect((await bookContent.getAvailableResourceIds()).has('off-1')).toBe(false);
      expect(await bookContent.getManifest('off-1')).toBeDefined();
    });
  });

  /**
   * perf: a `static_manifests` row embeds the book's cover thumbnail, and
   * IndexedDB cannot project fields — so hydrating the library from that store
   * read every cover (plus every stored TOC from `static_structure`) on EVERY
   * launch: ~150 MB through the IDB bridge for a 3,000-book library, most of
   * the time the boot screen was up. The boot read is now `getBookIndexBulk`,
   * served from `cache_book_index` (the manifest minus its cover) and two
   * key-only reads.
   */
  describe('regression: the library boot read does not touch cover bytes', () => {
    /** Wrap the connection's store reads so a test can see what crossed the bridge. */
    async function spyOnManifestReads() {
      const db = await getConnection();
      const original = db.transaction.bind(db);
      const valueReads: string[] = [];
      const spy = vi.spyOn(db, 'transaction').mockImplementation(((...args: Parameters<typeof original>) => {
        const tx = original(...args);
        const objectStore = tx.objectStore.bind(tx);
        (tx as unknown as { objectStore: unknown }).objectStore = (name: string) => {
          const store = objectStore(name as never);
          if (name !== 'static_manifests' && name !== 'static_structure') return store;
          return new Proxy(store, {
            get(target, prop, receiver) {
              if (prop === 'get' || prop === 'getAll' || prop === 'openCursor') valueReads.push(`${name}.${String(prop)}`);
              const value = Reflect.get(target, prop, receiver) as unknown;
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
        };
        return tx;
      }) as typeof db.transaction);
      return { valueReads, restore: () => spy.mockRestore() };
    }

    it('ingest writes the cover-less projection of the manifest in the same transaction', async () => {
      await bookContent.ingest(makeIngestData('idx-1', 'Indexed'), 'add');
      const db = await getConnection();

      const row = await db.get('cache_book_index', 'idx-1');
      expect(row).toMatchObject({
        bookId: 'idx-1',
        title: 'Indexed',
        author: 'Author',
        schemaVersion: 1,
        fileHash: 'hash-idx-1',
        fileSize: 6,
        totalChars: 42,
        hasCover: true,
      });
      expect(row).not.toHaveProperty('coverBlob');
    });

    it('a duplicate add leaves the existing index row untouched (the transaction aborts as a whole)', async () => {
      await bookContent.ingest(makeIngestData('idx-dup', 'First'), 'add');
      await expect(bookContent.ingest(makeIngestData('idx-dup', 'Second'), 'add')).rejects.toBeInstanceOf(DatabaseError);

      const db = await getConnection();
      expect((await db.get('cache_book_index', 'idx-dup'))?.title).toBe('First');
    });

    it('serves the steady-state read without reading a manifest or structure row', async () => {
      await bookContent.ingest(makeIngestData('idx-a'), 'add');
      await bookContent.ingest(makeIngestData('idx-b'), 'add');
      await bookContent.offloadBook('idx-b');

      const { valueReads, restore } = await spyOnManifestReads();
      try {
        const [a, b, missing] = await bookContent.getBookIndexBulk(['idx-a', 'idx-b', 'nope']);

        expect(a).toMatchObject({ hasResource: true, row: { bookId: 'idx-a', hasCover: true } });
        expect(b).toMatchObject({ hasResource: false, row: { bookId: 'idx-b' } });
        expect(missing).toBeUndefined();
        expect(valueReads).toEqual([]);
      } finally {
        restore();
      }
    });

    it('every manifest writer keeps the index row in step', async () => {
      await bookContent.ingest(makeIngestData('idx-w', 'v1'), 'add');
      const db = await getConnection();
      const manifest = (await bookContent.getManifest('idx-w'))!;

      // Bulk restore/repair writer — here also stripping the cover.
      const { coverBlob: _cover, ...coverless } = manifest;
      await bookContent.putManifests([{ ...coverless, title: 'v2' }]);
      expect(await db.get('cache_book_index', 'idx-w')).toMatchObject({ title: 'v2', hasCover: false });

      // Reprocess.
      await bookContent.replaceDerivedContent('idx-w', {
        manifest: { ...manifest, title: 'v3', schemaVersion: 7 },
        structure: { bookId: 'idx-w', toc: [], spineItems: [] },
        ttsPrep: [],
        tableImages: [],
      });
      expect(await db.get('cache_book_index', 'idx-w')).toMatchObject({ title: 'v3', schemaVersion: 7, hasCover: true });

      // Overwrite ingest.
      await bookContent.ingest(makeIngestData('idx-w', 'v4'), 'overwrite');
      expect((await db.get('cache_book_index', 'idx-w'))?.title).toBe('v4');

      // Delete.
      await bookContent.deleteBook('idx-w');
      expect(await db.get('cache_book_index', 'idx-w')).toBeUndefined();
    });

    it('rebuilds missing rows from the manifests and persists them (first read after the v32 upgrade)', async () => {
      await bookContent.ingest(makeIngestData('idx-old-1', 'Old One'), 'add');
      await bookContent.ingest(makeIngestData('idx-old-2', 'Old Two'), 'add');
      const db = await getConnection();
      // A database upgraded from before the store existed: manifests, no index.
      await db.clear('cache_book_index');

      const rebuild = await spyOnManifestReads();
      let first: Awaited<ReturnType<typeof bookContent.getBookIndexBulk>>;
      try {
        first = await bookContent.getBookIndexBulk(['idx-old-1', 'idx-old-2']);
        // The one-time rebuild is the ONLY thing that reads manifest rows.
        expect(rebuild.valueReads).toEqual(['static_manifests.get', 'static_manifests.get']);
      } finally {
        rebuild.restore();
      }
      expect(first.map((e) => e?.row.title)).toEqual(['Old One', 'Old Two']);
      expect(first.map((e) => e?.row.hasCover)).toEqual([true, true]);
      expect(await db.count('cache_book_index')).toBe(2);
      expect(await db.get('cache_book_index', 'idx-old-1')).not.toHaveProperty('coverBlob');

      // …after which the read is index-only again.
      const { valueReads, restore } = await spyOnManifestReads();
      try {
        const second = await bookContent.getBookIndexBulk(['idx-old-1', 'idx-old-2']);
        expect(second.map((e) => e?.row.title)).toEqual(['Old One', 'Old Two']);
        expect(valueReads).toEqual([]);
      } finally {
        restore();
      }
    });

    it('rebuilds only the rows that are missing, and never overwrites a live one', async () => {
      await bookContent.ingest(makeIngestData('idx-keep', 'Keep'), 'add');
      await bookContent.ingest(makeIngestData('idx-lost', 'Lost'), 'add');
      const db = await getConnection();
      await db.delete('cache_book_index', 'idx-lost');
      // A row the repair must not touch (stand-in for one a concurrent
      // ingest wrote after the repair's read).
      await db.put('cache_book_index', { ...(await db.get('cache_book_index', 'idx-keep'))!, title: 'Newer' });

      const [keep, lost] = await bookContent.getBookIndexBulk(['idx-keep', 'idx-lost']);

      expect(keep?.row.title).toBe('Newer');
      expect(lost?.row.title).toBe('Lost');
      expect((await db.get('cache_book_index', 'idx-keep'))?.title).toBe('Newer');
      expect((await db.get('cache_book_index', 'idx-lost'))?.title).toBe('Lost');
    });

    it('a repair that loses the race to a concurrent writer keeps the newer row and still commits the rest', async () => {
      await bookContent.ingest(makeIngestData('idx-race', 'Stale'), 'add');
      await bookContent.ingest(makeIngestData('idx-other', 'Other'), 'add');
      const db = await getConnection();
      await db.delete('cache_book_index', 'idx-other');
      // The repair decided `idx-race` was missing, then a concurrent ingest
      // wrote its (newer) row before the repair's write ran.
      await db.put('cache_book_index', { ...(await db.get('cache_book_index', 'idx-race'))!, title: 'Newer' });

      const repair = (bookContent as unknown as {
        repairBookIndex(missing: string[], orphaned: string[]): Promise<{ bookId: string }[]>;
      }).repairBookIndex.bind(bookContent);
      await repair(['idx-race', 'idx-other'], []);

      // The ConstraintError on `idx-race` neither overwrote it nor aborted the
      // transaction that also restored `idx-other`.
      expect((await db.get('cache_book_index', 'idx-race'))?.title).toBe('Newer');
      expect((await db.get('cache_book_index', 'idx-other'))?.title).toBe('Other');
    });

    it('drops index rows whose manifest is gone', async () => {
      await bookContent.ingest(makeIngestData('idx-live'), 'add');
      const db = await getConnection();
      await db.put('cache_book_index', {
        bookId: 'idx-orphan', title: 'Orphan', author: 'A', schemaVersion: 1,
        fileHash: 'h', fileSize: 1, totalChars: 1, hasCover: false,
      });

      const [live, orphan] = await bookContent.getBookIndexBulk(['idx-live', 'idx-orphan']);

      expect(live?.row.bookId).toBe('idx-live');
      expect(orphan).toBeUndefined();
      expect(await db.get('cache_book_index', 'idx-orphan')).toBeUndefined();
    });

    it('pages through an index larger than one page', async () => {
      const db = await getConnection();
      const tx = db.transaction(['static_manifests', 'cache_book_index'], 'readwrite');
      const ids: string[] = [];
      // 2,001 rows: one more than a page, so the continuation range is exercised.
      for (let i = 0; i < 2001; i++) {
        const bookId = `page-${String(i).padStart(4, '0')}`;
        ids.push(bookId);
        const row = { bookId, title: `T${i}`, author: 'A', schemaVersion: 1, fileHash: 'h', fileSize: 1, totalChars: 1 };
        void tx.objectStore('static_manifests').put(row);
        void tx.objectStore('cache_book_index').put({ ...row, hasCover: false });
      }
      await tx.done;

      const entries = await bookContent.getBookIndexBulk(ids);

      expect(entries.every((e) => e !== undefined)).toBe(true);
      expect(entries[0]?.row.title).toBe('T0');
      expect(entries[2000]?.row.title).toBe('T2000');
    });
  });
});
