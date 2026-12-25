/**
 * `ImportOrchestrator` — the queue, the policy fork and the register
 * flavors, over in-memory ports.
 *
 * importFlows.characterization.test.ts drives whole flows through the real
 * stores. This file isolates the decisions those flows exercise only in
 * combination: the two-class FIFO, the duplicate policy's three answers,
 * ghost adoption and its probe-failure fallback, batch accounting
 * (dedupe-by-name, progress, per-file failure reasons), the ZIP expansion's
 * byte-weighted progress, restore acceptance's hash-then-fingerprint
 * ladder, and what each register flavor preserves versus overwrites.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { BookMetadata } from '~types/book';
import type { UserInventoryItem, ReadingListEntry } from '~types/user-data';
import type { StaticManifestRow } from '@data/rows/static';
import { AppError, StorageFullError } from '~types/errors';
import { KeyedMutex } from '../mutex';
import { computeContentHash, computeLegacyFingerprint } from './identity';
import type { FullBookExtraction, BookMetadataExtraction } from './extract';
import {
  ImportOrchestrator,
  type ImportOrchestratorDeps,
} from './ImportOrchestrator';

// ── fixtures ───────────────────────────────────────────────────────────────

const epubFile = (name = 'book.epub', bytes = new Uint8Array([1, 2, 3])): File => {
  const file = new File([bytes], name, { type: 'application/epub+zip' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
  return file;
};

const extraction = (over: Record<string, unknown> = {}): FullBookExtraction =>
  ({
    depth: 'full',
    bookId: 'new-book',
    title: 'A Title',
    author: 'An Author',
    description: '',
    language: 'en',
    contentHash: 'hash-c',
    legacyFingerprint: 'hash-l',
    toc: [],
    manifest: {
      bookId: 'new-book',
      title: 'A Title',
      author: 'An Author',
      schemaVersion: 6,
      coverPalette: [1, 2, 3],
      perceptualPalette: { vibrant: [4, 5, 6] },
      language: 'en',
    },
    resource: { bookId: 'new-book', epubBlob: epubFile() },
    structure: { bookId: 'new-book', toc: [], spineItems: [] },
    sections: [],
    inventory: {
      bookId: 'new-book',
      title: 'A Title',
      author: 'An Author',
      addedAt: 1,
      sourceFilename: 'book.epub',
      tags: [],
      status: 'unread',
      lastInteraction: 1,
    },
    progress: { bookId: 'new-book', percentage: 0, lastRead: 0, completedRanges: [] },
    overrides: { bookId: 'new-book', lexicon: [] },
    readingListEntry: {
      filename: 'book.epub',
      title: 'A Title',
      author: 'An Author',
      percentage: 0,
      lastUpdated: 1,
      status: 'to-read',
    },
    ttsContentBatches: [],
    tableBatches: [],
    searchText: { extractionVersion: 3, sections: [] },
    ...over,
  }) as unknown as FullBookExtraction;

interface Harness {
  orchestrator: ImportOrchestrator;
  inventory: Record<string, UserInventoryItem>;
  readingList: Record<string, ReadingListEntry>;
  statics: Map<string, BookMetadata>;
  offloaded: Set<string>;
  calls: string[];
  errors: Array<string | null>;
  progress: Array<[number, string]>;
  uploads: Array<[number, string]>;
  summaries: unknown[];
  logs: { warn: string[]; info: string[]; error: unknown[][] };
  extract: ReturnType<typeof vi.fn>;
  listZipEpubs: ReturnType<typeof vi.fn>;
  manifests: Map<string, StaticManifestRow>;
  restored: File[];
  filenameIndex: Map<string, string>;
}

const build = (over: Partial<ImportOrchestratorDeps> = {}): Harness => {
  const inventory: Record<string, UserInventoryItem> = {};
  const readingList: Record<string, ReadingListEntry> = {};
  const statics = new Map<string, BookMetadata>();
  const offloaded = new Set<string>();
  const calls: string[] = [];
  const errors: Array<string | null> = [];
  const progress: Array<[number, string]> = [];
  const uploads: Array<[number, string]> = [];
  const summaries: unknown[] = [];
  const manifests = new Map<string, StaticManifestRow>();
  const restored: File[] = [];
  const filenameIndex = new Map<string, string>();
  const logs = { warn: [] as string[], info: [] as string[], error: [] as unknown[][] };

  vi.spyOn(console, 'info').mockImplementation((...a: unknown[]) => logs.info.push(a.map(String).join(' ')));
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => logs.warn.push(a.map(String).join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => logs.error.push(a));
  vi.spyOn(console, 'debug').mockImplementation(() => {});

  const extract = vi.fn(async () => extraction());
  const listZipEpubs = vi.fn(async () => []);

  const orchestrator = new ImportOrchestrator({
    mutex: new KeyedMutex(),
    inventory: {
      all: () => inventory,
      get: (id) => Object.values(inventory).find((b) => b.bookId === id),
      upsert: (item) => {
        calls.push(`inventory.upsert:${item.bookId}`);
        inventory[item.bookId] = item;
      },
      upsertMany: () => undefined,
      update: (id, updates) => {
        calls.push(`inventory.update:${id}:${JSON.stringify(updates)}`);
      },
      remove: (id) => {
        delete inventory[id];
      },
      subscribe: () => () => undefined,
    },
    readingList: {
      get: (filename) => readingList[filename],
      upsert: (entry) => {
        calls.push(`readingList.upsert:${entry.filename}:${entry.bookId}`);
        readingList[entry.filename] = entry;
      },
      update: (filename, updates) => {
        calls.push(`readingList.update:${filename}:${JSON.stringify(updates)}`);
        readingList[filename] = { ...readingList[filename], ...updates } as ReadingListEntry;
      },
    },
    projection: {
      staticIds: () => new Set(statics.keys()),
      getStatic: (id) => statics.get(id),
      setStatic: (id, m) => {
        calls.push(`setStatic:${id}`);
        statics.set(id, m);
      },
      setStaticMany: () => undefined,
      removeStatic: (id) => statics.delete(id),
      offloaded: () => offloaded,
      addOffloaded: (id) => offloaded.add(id),
      addOffloadedMany: () => undefined,
      removeOffloaded: (id) => {
        calls.push(`removeOffloaded:${id}`);
        offloaded.delete(id);
      },
      setHydrating: () => undefined,
      setHasHydrated: () => undefined,
      setError: (m) => errors.push(m),
      importStarted: () => calls.push('importStarted'),
      importProgress: (p, m) => progress.push([p, m]),
      uploadProgress: (p, m) => uploads.push([p, m]),
      importFinished: () => calls.push('importFinished'),
      setBatchSummary: (s) => summaries.push(s),
    },
    persistence: {
      ingest: async (e, opts) => {
        calls.push(`ingest:${e.bookId}:${opts.mode}`);
      },
      deleteBook: async () => undefined,
      offloadBook: async () => undefined,
      restoreResource: async (id, file) => {
        calls.push(`restoreResource:${id}`);
        restored.push(file);
      },
      getManifest: async (id) => manifests.get(id),
      writeContentHash: async (id, hash) => {
        calls.push(`writeContentHash:${id}:${hash}`);
      },
      getBookMetadata: async (id) => ({ id, title: 'Fresh' }) as BookMetadata,
      getOffloadedStatus: async () => new Map(),
      getBookIdByFilename: (filename) => filenameIndex.get(filename),
      reprocess: async () => ({}) as never,
    },
    extractionOptions: () => ({ minSentenceLength: 2 }) as never,
    extract: extract as unknown as ImportOrchestratorDeps['extract'],
    listZipEpubs: listZipEpubs as unknown as ImportOrchestratorDeps['listZipEpubs'],
    now: () => 5000,
    ...over,
  });

  return {
    orchestrator,
    inventory,
    readingList,
    statics,
    offloaded,
    calls,
    errors,
    progress,
    uploads,
    summaries,
    logs,
    extract,
    listZipEpubs,
    manifests,
    restored,
    filenameIndex,
  };
};

const item = (over: Partial<UserInventoryItem> = {}): UserInventoryItem =>
  ({
    bookId: 'existing',
    title: 'A Title',
    author: 'An Author',
    addedAt: 100,
    sourceFilename: 'book.epub',
    tags: ['fiction'],
    status: 'reading',
    lastInteraction: 100,
    ...over,
  }) as UserInventoryItem;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ImportOrchestrator — the two-class queue', () => {
  it('reports nothing pending when idle', () => {
    expect(build().orchestrator.pendingCount()).toEqual({ normal: 0, idle: 0 });
  });

  it('runs jobs one at a time, FIFO within a class', async () => {
    const order: string[] = [];
    const h = build();
    h.extract.mockImplementation(async (file: File) => {
      order.push(`start:${file.name}`);
      await new Promise((r) => setTimeout(r, 0));
      order.push(`end:${file.name}`);
      return extraction({ bookId: file.name });
    });

    await Promise.all([
      h.orchestrator.importFile(epubFile('a.epub'), { adoptGhosts: false }),
      h.orchestrator.importFile(epubFile('b.epub'), { adoptGhosts: false }),
    ]);

    expect(order).toEqual(['start:a.epub', 'end:a.epub', 'start:b.epub', 'end:b.epub']);
  });

  it('IDLE work waits behind every normal job', async () => {
    const order: string[] = [];
    const h = build({
      persistence: {
        ingest: async () => undefined,
        deleteBook: async () => undefined,
        offloadBook: async () => undefined,
        restoreResource: async () => undefined,
        getManifest: async () => undefined,
        writeContentHash: async () => undefined,
        getBookMetadata: async () => undefined,
        getOffloadedStatus: async () => new Map(),
        getBookIdByFilename: () => undefined,
        reprocess: async (bookId) => {
          order.push(bookId);
          return {} as never;
        },
      },
    });
    // Occupy the pump so all three queue up behind it.
    const blocker = h.orchestrator.reprocess('blocker');
    const idle = h.orchestrator.reprocess('idle-job', 'idle');
    const normal = h.orchestrator.reprocess('normal-job', 'normal');

    await Promise.all([blocker, idle, normal]);

    expect(order).toEqual(['blocker', 'normal-job', 'idle-job']);
  });

  it('a failing job rejects its own caller and never stalls the queue', async () => {
    const h = build();
    h.extract.mockRejectedValueOnce(new Error('bad file'));

    const first = await h.orchestrator.importFile(epubFile('a.epub'), { adoptGhosts: false });
    const second = await h.orchestrator.importFile(epubFile('b.epub'), { adoptGhosts: false });

    expect(first.status).toBe('failed');
    expect(second.status).toBe('imported');
  });

  it('brackets each import with started/finished, even on failure', async () => {
    const h = build();
    h.extract.mockRejectedValue(new Error('bad file'));

    await h.orchestrator.importFile(epubFile(), { adoptGhosts: false });

    expect(h.calls.filter((c) => c.startsWith('import'))).toEqual([
      'importStarted',
      'importFinished',
    ]);
  });
});

describe('ImportOrchestrator.importFile — the duplicate policy', () => {
  const withDuplicate = (): Harness => {
    const h = build();
    h.inventory['existing'] = item();
    // A true duplicate: this device HAS the book's content.
    h.statics.set('existing', { id: 'existing' } as BookMetadata);
    return h;
  };

  it("surfaces the Replace dialog under 'ask' (the default)", async () => {
    const h = withDuplicate();

    await expect(h.orchestrator.importFile(epubFile('book.epub'))).resolves.toEqual({
      status: 'duplicate',
      existingBookId: 'existing',
    });
    expect(h.extract).not.toHaveBeenCalled();
  });

  it("skips under 'skip'", async () => {
    const h = withDuplicate();

    await expect(
      h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'skip' })
    ).resolves.toEqual({ status: 'skipped', filename: 'book.epub' });
    expect(h.extract).not.toHaveBeenCalled();
  });

  describe('regression: replacing a book reports it, so analysis of the old text can be dropped', () => {
    it("fires onContentReplaced for a replace, and not for a ghost adoption", async () => {
      const replaced: string[] = [];
      const h = build({ onContentReplaced: (id: string) => replaced.push(id) });
      h.inventory['existing'] = item();
      h.statics.set('existing', { id: 'existing' } as BookMetadata);

      await h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'replace' });
      expect(replaced).toEqual(['existing']);

      h.inventory['ghost'] = item({ bookId: 'ghost', sourceFilename: 'other.epub', title: 'G', author: 'H' });
      h.extract.mockImplementation(async (_f: File, opts: { depth: string }) =>
        opts.depth === 'metadata'
          ? ({ depth: 'metadata', title: 'G', author: 'H' } as BookMetadataExtraction)
          : extraction()
      );
      await h.orchestrator.importFile(epubFile('new-name.epub'));
      expect(replaced).toEqual(['existing']);
    });
  });

  it("re-derives under the existing id under 'replace'", async () => {
    const h = withDuplicate();

    await expect(
      h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'replace' })
    ).resolves.toEqual({ status: 'replaced', bookId: 'existing' });
  });

  it('falls back to the DB filename index when the inventory has no match', async () => {
    const h = build();
    h.filenameIndex.set('book.epub', 'from-index');
    h.inventory['from-index'] = item({ bookId: 'from-index', sourceFilename: 'other.epub' });
    h.statics.set('from-index', { id: 'from-index' } as BookMetadata);

    await expect(h.orchestrator.importFile(epubFile('book.epub'))).resolves.toEqual({
      status: 'duplicate',
      existingBookId: 'from-index',
    });
  });
});

describe('regression: a synced book without its file takes the file, it is not a duplicate', () => {
  /** The metadata probe answers with `meta`; the full extraction is the default. */
  const probing = (h: Harness, meta: { title: string; author: string }) =>
    h.extract.mockImplementation(async (_f: File, opts: { depth: string }) =>
      opts.depth === 'metadata'
        ? ({ depth: 'metadata', ...meta } as BookMetadataExtraction)
        : extraction()
    );

  it('links a same-named file of the SAME book to the entry that has no local content', async () => {
    const h = build();
    h.inventory['synced'] = item({ bookId: 'synced', sourceFilename: 'book.epub' });
    probing(h, { title: ' a title ', author: 'AN AUTHOR' });

    await expect(
      h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'skip' })
    ).resolves.toEqual({ status: 'imported', bookId: 'synced', adoptedGhost: true });
    expect(h.calls).toContain('ingest:synced:overwrite');
  });

  it('gives every synced book its file in a batch instead of skipping them all', async () => {
    const h = build();
    h.inventory['a'] = item({ bookId: 'a', sourceFilename: 'a.epub' });
    h.inventory['b'] = item({ bookId: 'b', sourceFilename: 'b.epub' });
    probing(h, { title: 'A Title', author: 'An Author' });

    const summary = await h.orchestrator.importFiles([epubFile('a.epub'), epubFile('b.epub')]);

    expect(summary.skipped).toEqual([]);
    expect(h.calls).toEqual(expect.arrayContaining(['ingest:a:overwrite', 'ingest:b:overwrite']));
  });

  it('does NOT link a different book that merely shares the file name', async () => {
    const h = build();
    h.inventory['synced'] = item({ bookId: 'synced', sourceFilename: 'book.epub' });
    probing(h, { title: 'Another Book Entirely', author: 'Someone Else' });

    await expect(
      h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'skip' })
    ).resolves.toEqual({ status: 'skipped', filename: 'book.epub' });
    expect(h.calls.some((c) => c.startsWith('ingest:'))).toBe(false);
  });
});

describe('regression: a synced book taking its file opens the EPUB for metadata once', () => {
  it('hands the identity probe to the full extraction', async () => {
    const h = build();
    h.inventory['synced'] = item({ bookId: 'synced', sourceFilename: 'book.epub' });
    const probe = { depth: 'metadata', title: 'A Title', author: 'An Author' } as BookMetadataExtraction;
    h.extract.mockImplementation(async (_f: File, opts: { depth: string }) =>
      opts.depth === 'metadata' ? probe : extraction()
    );

    await h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'skip' });

    const full = h.extract.mock.calls.find((c) => (c[1] as { depth: string }).depth === 'full');
    expect((full?.[1] as { preamble: unknown }).preamble).toBe(probe);
  });
});

describe('regression: a synced book with no author listed still gets its file', () => {
  const probing = (h: Harness, meta: { title: string; author: string }) =>
    h.extract.mockImplementation(async (_f: File, opts: { depth: string }) =>
      opts.depth === 'metadata'
        ? ({ depth: 'metadata', ...meta } as BookMetadataExtraction)
        : extraction()
    );
  const linked = { status: 'imported', bookId: 'synced', adoptedGhost: true };

  it.each([
    ['neither side lists an author', 'Unknown Author', 'Unknown Author'],
    ['the synced entry has none', '', 'An Author'],
    ['the file has none', 'An Author', 'Unknown Author'],
  ])('links when the titles agree and %s', async (_label, entryAuthor, fileAuthor) => {
    const h = build();
    h.inventory['synced'] = item({ bookId: 'synced', sourceFilename: 'book.epub', author: entryAuthor });
    probing(h, { title: 'A Title', author: fileAuthor });

    await expect(
      h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'skip' })
    ).resolves.toEqual(linked);
  });

  it('still refuses a different title, or two real authors that differ', async () => {
    const h = build();
    h.inventory['synced'] = item({ bookId: 'synced', sourceFilename: 'book.epub', author: '' });
    probing(h, { title: 'Another Book Entirely', author: 'Unknown Author' });
    await expect(
      h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'skip' })
    ).resolves.toEqual({ status: 'skipped', filename: 'book.epub' });

    const h2 = build();
    h2.inventory['synced'] = item({ bookId: 'synced', sourceFilename: 'book.epub' });
    probing(h2, { title: 'A Title', author: 'Someone Else' });
    await expect(
      h2.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'skip' })
    ).resolves.toEqual({ status: 'skipped', filename: 'book.epub' });
  });

  it('never links on a placeholder title', async () => {
    const h = build();
    h.inventory['synced'] = item({ bookId: 'synced', sourceFilename: 'book.epub', title: 'Untitled', author: '' });
    probing(h, { title: 'Untitled', author: 'Unknown Author' });
    await expect(
      h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'skip' })
    ).resolves.toEqual({ status: 'skipped', filename: 'book.epub' });
  });
});

describe('regression: placeholder metadata is not an identity', () => {
  it('does not attach an untitled book to another untitled book\'s record', async () => {
    const h = build();
    h.inventory['ghost-1'] = item({
      bookId: 'ghost-1', title: 'Untitled', author: 'Unknown Author', sourceFilename: 'first.epub',
    });
    h.extract.mockImplementation(async (_f: File, opts: { depth: string }) =>
      opts.depth === 'metadata'
        ? ({ depth: 'metadata', title: 'Untitled', author: 'Unknown Author' } as BookMetadataExtraction)
        : extraction()
    );

    await expect(h.orchestrator.importFile(epubFile('second.epub'))).resolves.toEqual({
      status: 'imported',
      bookId: 'new-book',
    });
  });
});

describe('ImportOrchestrator.importFile — ghost adoption', () => {
  const ghostHarness = (): Harness => {
    const h = build();
    h.inventory['ghost-1'] = item({
      bookId: 'ghost-1',
      title: '  A Title  ',
      author: 'An Author ',
      sourceFilename: 'synced.epub',
    });
    h.extract.mockImplementation(async (_file: File, opts: { depth: string }) =>
      opts.depth === 'metadata'
        ? ({ depth: 'metadata', title: 'A Title', author: 'An Author' } as BookMetadataExtraction)
        : extraction()
    );
    return h;
  };

  it('adopts an inventory entry with NO local content, matched on trimmed title+author', async () => {
    const h = ghostHarness();

    await expect(h.orchestrator.importFile(epubFile('new-name.epub'))).resolves.toEqual({
      status: 'imported',
      bookId: 'ghost-1',
      adoptedGhost: true,
    });
    expect(h.calls).toContain('ingest:ghost-1:overwrite');
  });

  it('does NOT adopt a book that already has local content', async () => {
    const h = ghostHarness();
    h.statics.set('ghost-1', { id: 'ghost-1' } as BookMetadata);

    const result = await h.orchestrator.importFile(epubFile('new-name.epub'));

    expect(result).toEqual({ status: 'imported', bookId: 'new-book' });
  });

  it('does not adopt on a title-only or author-only match', async () => {
    const h = ghostHarness();
    h.inventory['ghost-1'] = item({ bookId: 'ghost-1', title: 'A Title', author: 'Someone Else' });

    await expect(h.orchestrator.importFile(epubFile('new.epub'))).resolves.toMatchObject({
      bookId: 'new-book',
    });
  });

  it('refuses to match on blank metadata', async () => {
    const h = build();
    h.inventory['ghost-1'] = item({ bookId: 'ghost-1', title: '', author: '' });
    h.extract.mockImplementation(async (_f: File, opts: { depth: string }) =>
      opts.depth === 'metadata'
        ? ({ depth: 'metadata', title: '   ', author: '' } as BookMetadataExtraction)
        : extraction()
    );

    await expect(h.orchestrator.importFile(epubFile('new.epub'))).resolves.toMatchObject({
      bookId: 'new-book',
    });
  });

  it('skips the probe entirely when adoption is off', async () => {
    const h = ghostHarness();

    await h.orchestrator.importFile(epubFile('new.epub'), { adoptGhosts: false });

    expect(h.extract.mock.calls.every((c) => (c[1] as { depth: string }).depth === 'full')).toBe(
      true
    );
  });

  it('falls through to a standard import when the PROBE fails', async () => {
    const h = build();
    h.extract.mockImplementation(async (_f: File, opts: { depth: string }) => {
      if (opts.depth === 'metadata') throw new Error('probe blew up');
      return extraction();
    });

    await expect(h.orchestrator.importFile(epubFile('new.epub'))).resolves.toEqual({
      status: 'imported',
      bookId: 'new-book',
    });
    expect(h.logs.warn.some((l) => l.includes('Smart matching check failed'))).toBe(true);
  });

  it('REUSES the probe preamble for the full extraction', async () => {
    const h = build();
    const probe = { depth: 'metadata', title: 'T', author: 'A' } as BookMetadataExtraction;
    h.extract.mockImplementation(async (_f: File, opts: { depth: string }) =>
      opts.depth === 'metadata' ? probe : extraction()
    );

    await h.orchestrator.importFile(epubFile('new.epub'));

    const full = h.extract.mock.calls.find((c) => (c[1] as { depth: string }).depth === 'full');
    expect((full?.[1] as { preamble: unknown }).preamble).toBe(probe);
  });
});

describe('ImportOrchestrator.importFile — failure reporting', () => {
  it('names storage exhaustion specifically', async () => {
    const h = build();
    h.extract.mockRejectedValue(new StorageFullError('quota'));

    const result = await h.orchestrator.importFile(epubFile(), { adoptGhosts: false });

    expect(result.status).toBe('failed');
    expect(h.errors).toEqual(['Device storage full. Please delete some books.']);
  });

  it('reports any other failure generically but keeps the real message on the error', async () => {
    const h = build();
    h.extract.mockRejectedValue(new Error('corrupt zip'));

    const result = await h.orchestrator.importFile(epubFile(), { adoptGhosts: false });

    expect(h.errors).toEqual(['Failed to import book.']);
    expect(result.status === 'failed' && result.error.message).toBe('corrupt zip');
  });

  it('wraps a non-Error rejection', async () => {
    const h = build();
    h.extract.mockRejectedValue('just a string');

    const result = await h.orchestrator.importFile(epubFile(), { adoptGhosts: false });

    expect(result.status === 'failed' && result.error.message).toBe('just a string');
  });
});

describe('ImportOrchestrator.importFiles — batch accounting', () => {
  it('counts every input file exactly once and reports the summary', async () => {
    const h = build();
    let n = 0;
    h.extract.mockImplementation(async () => extraction({ bookId: `book-${n++}` }));

    const summary = await h.orchestrator.importFiles([epubFile('a.epub'), epubFile('b.epub')], {
      adoptGhosts: false,
    });

    expect(summary).toEqual({ imported: 2, skipped: [], failed: [] });
    expect(h.summaries).toEqual([null, summary]);
  });

  it('skips a repeated FILENAME within the same batch', async () => {
    const h = build();
    let n = 0;
    h.extract.mockImplementation(async () => extraction({ bookId: `book-${n++}` }));

    const summary = await h.orchestrator.importFiles([epubFile('a.epub'), epubFile('a.epub')], {
      adoptGhosts: false,
    });

    expect(summary).toEqual({ imported: 1, skipped: ['a.epub'], failed: [] });
  });

  it('records a per-file failure reason without aborting the batch', async () => {
    const h = build();
    let call = 0;
    h.extract.mockImplementation(async () => {
      if (call++ === 0) throw new Error('bad first file');
      return extraction({ bookId: 'book-2' });
    });

    const summary = await h.orchestrator.importFiles([epubFile('a.epub'), epubFile('b.epub')], {
      adoptGhosts: false,
    });

    expect(summary.imported).toBe(1);
    expect(summary.failed).toEqual([{ filename: 'a.epub', reason: 'Import failed.' }]);
  });

  it("defaults duplicates to 'skip' rather than prompting mid-batch", async () => {
    const h = build();
    h.inventory['existing'] = item();
    h.statics.set('existing', { id: 'existing' } as BookMetadata); // content is on this device

    const summary = await h.orchestrator.importFiles([epubFile('book.epub')]);

    expect(summary).toEqual({ imported: 0, skipped: ['book.epub'], failed: [] });
  });

  it('warns once when the batch ends with skips or failures', async () => {
    const h = build();
    h.inventory['existing'] = item();
    h.statics.set('existing', { id: 'existing' } as BookMetadata); // content is on this device

    await h.orchestrator.importFiles([epubFile('book.epub')]);

    expect(h.logs.warn.some((l) => l.includes('Batch import finished with 1 duplicate'))).toBe(
      true
    );
  });

  it('says nothing when everything imported cleanly', async () => {
    const h = build();

    await h.orchestrator.importFiles([epubFile('a.epub')], { adoptGhosts: false });

    expect(h.logs.warn.some((l) => l.includes('Batch import finished'))).toBe(false);
  });

  it('reports per-file progress as a position in the batch', async () => {
    const h = build();
    let n = 0;
    h.extract.mockImplementation(async () => extraction({ bookId: `book-${n++}` }));

    await h.orchestrator.importFiles(
      [epubFile('a.epub'), epubFile('b.epub'), epubFile('c.epub'), epubFile('d.epub')],
      { adoptGhosts: false }
    );

    const batchLines = h.progress.filter(([, m]) => m.startsWith('Importing '));
    expect(batchLines.map(([p]) => p)).toEqual([0, 25, 50, 75]);
    expect(batchLines[0][1]).toBe('Importing 1 of 4: a.epub');
    expect(batchLines[3][1]).toBe('Importing 4 of 4: d.epub');
  });
});

describe('ImportOrchestrator — ZIP expansion', () => {
  const zipFile = (name = 'books.zip', size = 100): File => {
    const file = new File([new Uint8Array(size)], name, { type: 'application/zip' });
    return file;
  };

  /** A lazily-inflatable entry, the shape `listZipEpubEntries` returns. */
  const entry = (name: string) => ({ name, read: async () => epubFile(name) });

  it('expands a zip into its epubs', async () => {
    const h = build();
    h.listZipEpubs.mockResolvedValue([entry('inner-a.epub'), entry('inner-b.epub')]);
    let n = 0;
    h.extract.mockImplementation(async () => extraction({ bookId: `book-${n++}` }));

    const summary = await h.orchestrator.importFiles([zipFile()], { adoptGhosts: false });

    expect(summary.imported).toBe(2);
  });

  it('records the zip itself as failed when enumeration throws', async () => {
    const h = build();
    h.listZipEpubs.mockRejectedValue(new Error('corrupt archive'));

    const summary = await h.orchestrator.importFiles([zipFile('bad.zip')], { adoptGhosts: false });

    expect(summary.failed).toEqual([{ filename: 'bad.zip', reason: 'This ZIP file could not be opened.' }]);
    expect(h.logs.warn.some((l) => l.includes('Failed to extract zip bad.zip'))).toBe(true);
  });

  it('names a non-Error zip failure generically', async () => {
    const h = build();
    h.listZipEpubs.mockRejectedValue('nope');

    const summary = await h.orchestrator.importFiles([zipFile('bad.zip')], { adoptGhosts: false });

    expect(summary.failed[0].reason).toBe('This ZIP file could not be opened.');
  });

  it('rejects an unsupported extension by name', async () => {
    const h = build();

    const summary = await h.orchestrator.importFiles([new File(['x'], 'notes.txt')], {
      adoptGhosts: false,
    });

    expect(summary.failed).toEqual([
      { filename: 'notes.txt', reason: 'Unsupported file type (expected .epub or .zip).' },
    ]);
  });

  it('matches extensions case-insensitively', async () => {
    const h = build();
    h.listZipEpubs.mockResolvedValue([entry('inner.epub')]);

    const summary = await h.orchestrator.importFiles(
      [new File(['x'], 'A.EPUB'), new File(['x'], 'B.ZIP')],
      { adoptGhosts: false }
    );

    expect(summary.failed).toEqual([]);
    expect(h.listZipEpubs).toHaveBeenCalledTimes(1);
  });

  it('weights the archive READ progress by BYTES across the whole batch', async () => {
    const h = build();
    h.listZipEpubs.mockImplementation(async (_f: File, onProgress: (p: number) => void) => {
      onProgress(50);
      onProgress(100);
      return [];
    });

    await h.orchestrator.importFiles([zipFile('a.zip', 100), zipFile('b.zip', 300)], {
      adoptGhosts: false,
    });

    // a.zip is a quarter of the 400 bytes: half of it is 12.5% → 13.
    expect(h.uploads.map(([p]) => p)).toEqual([13, 25, 63, 100, 100]);
  });

  it('always finishes the expansion phase at 100%', async () => {
    const h = build();

    await h.orchestrator.importFiles([epubFile('a.epub')], { adoptGhosts: false });

    expect(h.uploads.at(-1)).toEqual([100, 'All files processed. Starting import...']);
  });

  it('reports 100% rather than dividing by zero for empty inputs', async () => {
    const h = build();
    h.listZipEpubs.mockResolvedValue([]);

    await h.orchestrator.importFiles([zipFile('empty.zip', 0)], { adoptGhosts: false });

    expect(h.uploads[0][0]).toBe(100);
  });
});

describe('regression: a batch import has one progress bar and one report', () => {
  it('moves the bar through each file\'s share, and keeps naming the file', async () => {
    const h = build();
    let n = 0;
    h.extract.mockImplementation(async (_file: File, opts: { onProgress?: (p: number, m: string) => void }) => {
      opts.onProgress?.(50, 'Processing chapter 1 of 2');
      opts.onProgress?.(100, 'Ingestion complete');
      return extraction({ bookId: `book-${n++}` });
    });

    await h.orchestrator.importFiles([epubFile('a.epub'), epubFile('b.epub')], { adoptGhosts: false });

    expect(h.progress).toEqual([
      [0, 'Importing 1 of 2: a.epub'],
      [25, 'Importing 1 of 2: a.epub'],
      [50, 'Importing 1 of 2: a.epub'],
      [50, 'Importing 2 of 2: b.epub'],
      [75, 'Importing 2 of 2: b.epub'],
      [100, 'Importing 2 of 2: b.epub'],
    ]);
  });

  it('leaves a failed file to the summary, without the error banner of a single import', async () => {
    const h = build();
    h.extract.mockRejectedValue(new Error('corrupt'));

    const summary = await h.orchestrator.importFiles([epubFile('a.epub')], { adoptGhosts: false });

    expect(summary.failed).toEqual([{ filename: 'a.epub', reason: 'Import failed.' }]);
    expect(h.errors).toEqual([]);
  });

  it('retires the summary when a single import starts', async () => {
    const h = build();
    await h.orchestrator.importFiles([epubFile('a.epub')], { adoptGhosts: false });
    expect(h.summaries.at(-1)).not.toBeNull();

    await h.orchestrator.importFile(epubFile('b.epub'), { adoptGhosts: false });

    expect(h.summaries.at(-1)).toBeNull();
  });
});

describe('regression: an archive or folder is judged by its books', () => {
  /** A file as a folder picker hands it over. */
  const inFolder = (relativePath: string): File => {
    const file = epubFile(relativePath.split('/').pop());
    Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
    return file;
  };

  it('names an archive that holds no books instead of reporting nothing', async () => {
    const h = build();
    h.listZipEpubs.mockResolvedValue([]);

    const summary = await h.orchestrator.importFiles([new File(['x'], 'photos.zip')], { adoptGhosts: false });

    expect(summary).toEqual({
      imported: 0,
      skipped: [],
      failed: [{ filename: 'photos.zip', reason: 'No EPUB files found in this archive.' }],
    });
  });

  it('passes over the other files of a picked folder', async () => {
    const h = build();
    let n = 0;
    h.extract.mockImplementation(async () => extraction({ bookId: `book-${n++}` }));

    const summary = await h.orchestrator.importFiles(
      [
        inFolder('Books/One/one.epub'),
        inFolder('Books/One/._one.epub'),
        inFolder('Books/One/cover.jpg'),
        inFolder('Books/Two/TWO.EPUB'),
        inFolder('Books/.DS_Store'),
      ],
      { adoptGhosts: false },
    );

    expect(summary).toEqual({ imported: 2, skipped: [], failed: [] });
  });

  it('names a picked folder that holds no books', async () => {
    const h = build();

    const summary = await h.orchestrator.importFiles([inFolder('Papers/letter.txt'), inFolder('Papers/bill.pdf')], {
      adoptGhosts: false,
    });

    expect(summary.failed).toEqual([{ filename: 'Papers', reason: 'No EPUB files found in this folder.' }]);
  });
});

/**
 * Eagerly decompressing EVERY EPUB of EVERY zip up front would keep the whole
 * array resident for the batch's run — a 40-book archive meant 40 inflated
 * EPUBs held from the first import to the last. Entries are enumerated
 * cheaply and inflated one at a time, as their turn comes.
 */
describe('regression: ZIP entries are inflated one at a time', () => {
  const lazyZip = (names: string[], onRead: (name: string) => void) =>
    vi.fn(async () =>
      names.map((name) => ({
        name,
        read: async () => {
          onRead(name);
          return epubFile(name);
        },
      })),
    );

  it('inflates each entry only when its import starts', async () => {
    const reads: string[] = [];
    const listZipEpubs = lazyZip(['inner-a.epub', 'inner-b.epub'], (n) => reads.push(n));
    const imports: string[] = [];
    const h = build({
      listZipEpubs: listZipEpubs as unknown as ImportOrchestratorDeps['listZipEpubs'],
    });
    let n = 0;
    h.extract.mockImplementation(async () => {
      // Every earlier entry has been read; no later one has.
      imports.push(reads.join(','));
      return extraction({ bookId: `book-${n++}` });
    });

    const summary = await h.orchestrator.importFiles(
      [new File([new Uint8Array(100)], 'books.zip', { type: 'application/zip' })],
      { adoptGhosts: false },
    );

    expect(summary.imported).toBe(2);
    expect(imports).toEqual(['inner-a.epub', 'inner-a.epub,inner-b.epub']);
  });

  it('never inflates an entry whose name already imported in this batch', async () => {
    const reads: string[] = [];
    const listZipEpubs = lazyZip(['dup.epub', 'dup.epub'], (n) => reads.push(n));
    const h = build({
      listZipEpubs: listZipEpubs as unknown as ImportOrchestratorDeps['listZipEpubs'],
    });

    const summary = await h.orchestrator.importFiles(
      [new File([new Uint8Array(100)], 'books.zip', { type: 'application/zip' })],
      { adoptGhosts: false },
    );

    expect(summary.skipped).toEqual(['dup.epub']);
    expect(reads).toEqual(['dup.epub']);
  });

  it('records a failed inflation against the entry, and keeps going', async () => {
    const h = build({
      listZipEpubs: (async () => [
        { name: 'broken.epub', read: async () => { throw new Error('bad entry'); } },
        { name: 'fine.epub', read: async () => epubFile('fine.epub') },
      ]) as unknown as ImportOrchestratorDeps['listZipEpubs'],
    });

    const summary = await h.orchestrator.importFiles(
      [new File([new Uint8Array(100)], 'books.zip', { type: 'application/zip' })],
      { adoptGhosts: false },
    );

    expect(summary.failed).toEqual([{ filename: 'broken.epub', reason: 'This file could not be read.' }]);
    expect(summary.imported).toBe(1);
  });
});

/**
 * An eager `expandZip` seam that defaulted to null would be unreachable in
 * production, yet ZIP tests injecting it would pin dead code (failure
 * attribution, case-insensitive matching, byte-weighted progress, the
 * divide-by-zero guard) while breaking the real lazy path left the suite
 * green. There is ONE seam: `listZipEpubs`.
 */
describe('regression: the only zip seam is the lazy one production uses', () => {
  const zipFile = (name = 'books.zip', size = 100): File =>
    new File([new Uint8Array(size)], name, { type: 'application/zip' });

  it('has no eager expansion seam left to route around the lazy path', async () => {
    const expandZip = vi.fn(async () => [epubFile('eager.epub')]);
    const h = build({ expandZip } as unknown as Partial<ImportOrchestratorDeps>);
    h.listZipEpubs.mockResolvedValue([
      { name: 'lazy.epub', read: async () => epubFile('lazy.epub') },
    ]);

    const summary = await h.orchestrator.importFiles([zipFile()], { adoptGhosts: false });

    expect(expandZip).not.toHaveBeenCalled();
    expect(h.listZipEpubs).toHaveBeenCalledTimes(1);
    expect(summary.imported).toBe(1);
  });

  it('hands the enumerator a read-progress callback so the bar still moves', async () => {
    const h = build();
    h.listZipEpubs.mockImplementation(async (_f: File, onProgress?: (p: number) => void) => {
      onProgress?.(50);
      return [];
    });

    await h.orchestrator.importFiles([zipFile('a.zip', 100)], { adoptGhosts: false });

    expect(typeof h.listZipEpubs.mock.calls[0][1]).toBe('function');
    // Half of the batch's only file: the read is visible while it happens.
    expect(h.uploads.map(([p]) => p)).toEqual([50, 100]);
  });
});

describe('ImportOrchestrator.restore — acceptance and registration', () => {
  const fileWith = (bytes: Uint8Array) =>
    epubFile('book.epub', bytes as Uint8Array<ArrayBuffer>);

  it('accepts a matching contentHash and restores the binary in place', async () => {
    const bytes = new Uint8Array([9, 9, 9]);
    const file = fileWith(bytes);
    const h = build();
    h.inventory['b1'] = item({ bookId: 'b1' });
    h.manifests.set('b1', { contentHash: await computeContentHash(file) } as StaticManifestRow);

    await h.orchestrator.restore('b1', file);

    expect(h.calls).toContain('restoreResource:b1');
    expect(h.calls).toContain('removeOffloaded:b1');
    expect(h.extract).not.toHaveBeenCalled();
  });

  it('REFUSES a content-hash mismatch', async () => {
    const h = build();
    h.inventory['b1'] = item({ bookId: 'b1' });
    h.manifests.set('b1', { contentHash: 'something-else' } as StaticManifestRow);

    await expect(h.orchestrator.restore('b1', epubFile())).rejects.toThrow(
      'content hash mismatch'
    );
    expect(h.errors).toEqual(['The file does not match the expected book.']);
  });

  describe('regression: a mismatched restore replaces the text, so analysis of the old text is dropped', () => {
    it('fires onContentReplaced for the override only', async () => {
      const replaced: string[] = [];
      const file = fileWith(new Uint8Array([7, 7, 7]));
      const h = build({ onContentReplaced: (id: string) => replaced.push(id) });
      h.inventory['b1'] = item({ bookId: 'b1' });
      h.manifests.set('b1', { contentHash: await computeContentHash(file) } as StaticManifestRow);

      // The book's own file: nothing derived from its text went stale.
      await h.orchestrator.restore('b1', file);
      // A synced book's first download: there was no local text before it.
      h.inventory['synced'] = item({ bookId: 'synced' });
      await h.orchestrator.restore('synced', file);
      expect(replaced).toEqual([]);

      await h.orchestrator.restore('b1', epubFile(), { allowContentMismatch: true });
      expect(replaced).toEqual(['b1']);
    });
  });

  it('accepts a RENAMED file against a pre-P7 fingerprint and upgrades the manifest', async () => {
    const file = fileWith(new Uint8Array([4, 5, 6]));
    const h = build();
    h.inventory['b1'] = item({ bookId: 'b1' });
    h.manifests.set('b1', {
      fileHash: await computeLegacyFingerprint(file, {
        title: 'Old',
        author: 'Old',
        filename: 'old-name.epub',
      }),
    } as StaticManifestRow);

    await h.orchestrator.restore('b1', file);

    expect(h.calls).toContain('restoreResource:b1');
    expect(h.calls.some((c) => c.startsWith('writeContentHash:b1:'))).toBe(true);
  });

  it('refuses a fingerprint mismatch', async () => {
    const h = build();
    h.inventory['b1'] = item({ bookId: 'b1' });
    h.manifests.set('b1', { fileHash: 'nope-nope' } as StaticManifestRow);

    await expect(h.orchestrator.restore('b1', epubFile())).rejects.toThrow(
      'fingerprint mismatch'
    );
  });

  it('a failed lazy upgrade never fails the restore', async () => {
    const file = fileWith(new Uint8Array([7, 7]));
    const h = build({
      persistence: {
        ingest: async () => undefined,
        deleteBook: async () => undefined,
        offloadBook: async () => undefined,
        restoreResource: async () => undefined,
        getManifest: async () =>
          ({
            fileHash: await computeLegacyFingerprint(file, {
              title: 'x',
              author: 'y',
              filename: 'z.epub',
            }),
          }) as StaticManifestRow,
        writeContentHash: async () => {
          throw new Error('idb closed');
        },
        getBookMetadata: async () => undefined,
        getOffloadedStatus: async () => new Map(),
        getBookIdByFilename: () => undefined,
        reprocess: async () => ({}) as never,
      },
    });
    h.inventory['b1'] = item({ bookId: 'b1' });

    await expect(h.orchestrator.restore('b1', file)).resolves.toBeUndefined();
    expect(h.logs.warn.some((l) => l.includes('Lazy contentHash manifest upgrade failed'))).toBe(
      true
    );
  });

  it('re-derives under the existing id when the user overrides a mismatch', async () => {
    const h = build();
    h.inventory['b1'] = item({ bookId: 'b1' });
    h.manifests.set('b1', { contentHash: 'something-else' } as StaticManifestRow);

    await h.orchestrator.restore('b1', epubFile(), { allowContentMismatch: true });

    expect(h.calls).toContain('ingest:b1:overwrite');
    expect(h.logs.info.some((l) => l.includes('content-mismatched file (user override)'))).toBe(
      true
    );
  });

  it('re-derives for a synced book with NO local manifest', async () => {
    const h = build();
    h.inventory['b1'] = item({ bookId: 'b1' });

    await h.orchestrator.restore('b1', epubFile());

    expect(h.calls).toContain('ingest:b1:overwrite');
    expect(h.logs.info.some((l) => l.includes('has no local manifest'))).toBe(true);
  });

  it('does NOT resurrect a book removed while the restore was running', async () => {
    const bytes = new Uint8Array([3, 3, 3]);
    const file = fileWith(bytes);
    const h = build();
    h.inventory['b1'] = item({ bookId: 'b1' });
    h.manifests.set('b1', { contentHash: await computeContentHash(file) } as StaticManifestRow);
    h.offloaded.add('b1');

    const pending = h.orchestrator.restore('b1', file);
    delete h.inventory['b1'];
    await pending;

    expect(h.calls).not.toContain('removeOffloaded:b1');
    expect(h.statics.has('b1')).toBe(false);
  });
});

describe('ImportOrchestrator — the register flavors', () => {
  it('REPLACE overwrites title/author/filename but preserves status, tags and addedAt', async () => {
    const h = build();
    h.inventory['existing'] = item({ status: 'reading', tags: ['fiction'], addedAt: 100 });

    await h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'replace' });

    expect(h.inventory['existing']).toMatchObject({
      title: 'A Title',
      author: 'An Author',
      sourceFilename: 'book.epub',
      lastInteraction: 5000,
      status: 'reading',
      tags: ['fiction'],
      addedAt: 100,
      coverPalette: [1, 2, 3],
    });
  });

  it('REPLACE refreshes an existing reading-list entry, keeping its FK', async () => {
    const h = build();
    h.inventory['existing'] = item();
    h.readingList['book.epub'] = {
      filename: 'book.epub',
      title: 'Old',
      bookId: 'existing',
    } as ReadingListEntry;

    await h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'replace' });

    expect(h.readingList['book.epub']).toMatchObject({
      title: 'A Title',
      author: 'An Author',
      lastUpdated: 5000,
      bookId: 'existing',
    });
  });

  it('REPLACE backfills a missing FK on the existing entry', async () => {
    const h = build();
    h.inventory['existing'] = item();
    h.readingList['book.epub'] = { filename: 'book.epub', title: 'Old' } as ReadingListEntry;

    await h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'replace' });

    expect(h.readingList['book.epub'].bookId).toBe('existing');
  });

  it('REPLACE creates a reading-list entry when none exists', async () => {
    const h = build();
    h.inventory['existing'] = item();

    await h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'replace' });

    expect(h.readingList['book.epub']).toMatchObject({ bookId: 'existing' });
  });

  it('GHOST leaves the inventory item alone and only backfills the FK', async () => {
    const h = build();
    h.inventory['ghost-1'] = item({ bookId: 'ghost-1', sourceFilename: 'synced.epub' });
    h.readingList['synced.epub'] = { filename: 'synced.epub', title: 'Synced' } as ReadingListEntry;
    h.extract.mockImplementation(async (_f: File, opts: { depth: string }) =>
      opts.depth === 'metadata'
        ? ({ depth: 'metadata', title: 'A Title', author: 'An Author' } as BookMetadataExtraction)
        : extraction()
    );

    await h.orchestrator.importFile(epubFile('downloaded.epub'));

    expect(h.inventory['ghost-1'].title).toBe('A Title'); // untouched original
    expect(h.calls.some((c) => c.startsWith('inventory.upsert'))).toBe(false);
    expect(h.readingList['synced.epub'].bookId).toBe('ghost-1');
  });

  it('GHOST does not overwrite an FK the entry already carries', async () => {
    const h = build();
    h.inventory['ghost-1'] = item({ bookId: 'ghost-1', sourceFilename: 'synced.epub' });
    h.readingList['synced.epub'] = {
      filename: 'synced.epub',
      bookId: 'someone-else',
    } as ReadingListEntry;
    h.extract.mockImplementation(async (_f: File, opts: { depth: string }) =>
      opts.depth === 'metadata'
        ? ({ depth: 'metadata', title: 'A Title', author: 'An Author' } as BookMetadataExtraction)
        : extraction()
    );

    await h.orchestrator.importFile(epubFile('downloaded.epub'));

    expect(h.readingList['synced.epub'].bookId).toBe('someone-else');
  });

  it('does not register a book removed mid-import', async () => {
    const h = build();
    h.inventory['existing'] = item();
    h.extract.mockImplementation(async () => {
      delete h.inventory['existing'];
      return extraction();
    });

    await h.orchestrator.importFile(epubFile('book.epub'), { onDuplicate: 'replace' });

    expect(h.statics.has('existing')).toBe(false);
    expect(h.logs.warn.some((l) => l.includes('was removed while importing'))).toBe(true);
  });

  it('NEW registers the extractor inventory item and an FK-carrying list entry', async () => {
    const h = build();

    await h.orchestrator.importFile(epubFile('book.epub'), { adoptGhosts: false });

    expect(h.inventory['new-book']).toMatchObject({ bookId: 'new-book', status: 'unread' });
    expect(h.readingList['book.epub']).toMatchObject({ bookId: 'new-book' });
    expect(h.statics.get('new-book')).toMatchObject({ id: 'new-book', addedAt: 5000 });
    expect(h.calls).toContain('removeOffloaded:new-book');
  });

  it('NEW refreshes a pre-existing reading-list entry instead of duplicating it', async () => {
    const h = build();
    h.readingList['book.epub'] = { filename: 'book.epub', title: 'Stale' } as ReadingListEntry;

    await h.orchestrator.importFile(epubFile('book.epub'), { adoptGhosts: false });

    expect(h.readingList['book.epub']).toMatchObject({
      title: 'A Title',
      bookId: 'new-book',
      lastUpdated: 5000,
    });
  });
});

describe('ImportOrchestrator.reprocess', () => {
  const reprocessHarness = (result: Record<string, unknown>): Harness =>
    build({
      persistence: {
        ingest: async () => undefined,
        deleteBook: async () => undefined,
        offloadBook: async () => undefined,
        restoreResource: async () => undefined,
        getManifest: async () => undefined,
        writeContentHash: async () => undefined,
        getBookMetadata: async () => ({ id: 'b1', title: 'Fresh' }) as BookMetadata,
        getOffloadedStatus: async () => new Map(),
        getBookIdByFilename: () => undefined,
        reprocess: async () => result as never,
      },
    });

  it('refreshes the projection from the re-derived metadata', async () => {
    const h = reprocessHarness({});
    h.inventory['b1'] = item({ bookId: 'b1' });

    await h.orchestrator.reprocess('b1');

    expect(h.statics.get('b1')).toMatchObject({ id: 'b1', title: 'Fresh' });
  });

  it('writes back a re-derived palette', async () => {
    const h = reprocessHarness({ coverPalette: [7, 8], perceptualPalette: { vibrant: [1] } });
    h.inventory['b1'] = item({ bookId: 'b1' });

    await h.orchestrator.reprocess('b1');

    expect(h.calls).toContain(
      'inventory.update:b1:{"coverPalette":[7,8],"perceptualPalette":{"vibrant":[1]}}'
    );
  });

  it('leaves the inventory alone when no palette was derived', async () => {
    const h = reprocessHarness({});
    h.inventory['b1'] = item({ bookId: 'b1' });

    await h.orchestrator.reprocess('b1');

    expect(h.calls.some((c) => c.startsWith('inventory.update'))).toBe(false);
  });

  it('does not write the projection for a book that left the inventory', async () => {
    const h = reprocessHarness({});

    await h.orchestrator.reprocess('b1');

    expect(h.statics.has('b1')).toBe(false);
  });
});

describe('regression: a freshly imported book carries its stored TOC', () => {
  // A projection built from the manifest alone would show the stored TOC
  // (resolved and label-repaired at extraction) only after the next boot
  // hydrated it from static_structure: the "Generated Titles" toggle would be
  // empty and the reader could not repair junk labels from it.
  it('projects structure.toc as syntheticToc on NEW registration', async () => {
    const toc = [{ id: 'a', href: 'Text/a.xhtml', label: 'The Beginning' }];
    const h = build({
      extract: vi.fn(async () =>
        extraction({ structure: { bookId: 'new-book', toc, spineItems: [] } }),
      ) as unknown as ImportOrchestratorDeps['extract'],
    });

    await h.orchestrator.importFile(epubFile('book.epub'), { adoptGhosts: false });

    expect(h.statics.get('new-book')).toMatchObject({ id: 'new-book', syntheticToc: toc });
  });
});

describe('regression: ghosts are recognized across title/author derivations', () => {
  const probe = (over: Partial<BookMetadataExtraction> = {}) =>
    ({
      depth: 'metadata',
      title: 'Neap (Harbor Light Novella 1)',
      author: 'Ada Marsh and Bo Quill',
      declared: { title: 'Neap (Harbor Light', author: 'Marsh, Ada' },
      ...over,
    }) as BookMetadataExtraction;
  const importWith = async (ghosts: Array<Partial<UserInventoryItem>>, over: Partial<BookMetadataExtraction> = {}, filename = 'neap.epub') => {
    const h = build();
    for (const g of ghosts) h.inventory[g.bookId!] = item({ sourceFilename: undefined, ...g });
    h.extract.mockImplementation(async (_f: File, opts: { depth: string }) => (opts.depth === 'metadata' ? probe(over) : extraction()));
    return h.orchestrator.importFile(epubFile(filename));
  };

  it.each([
    ['this build', 'Neap (Harbor Light Novella 1)', 'Ada Marsh and Bo Quill'],
    ['an earlier build', 'Neap (Harbor Light', 'Marsh, Ada'],
    ['a source that names only the first author', 'Neap (Harbor Light Novella 1)', 'Ada Marsh'],
  ])('adopts an entry written by %s', async (_, title, author) => {
    await expect(importWith([{ bookId: 'ghost', title, author }])).resolves.toMatchObject({ bookId: 'ghost', adoptedGhost: true });
  });

  it('prefers the entry carrying the current strings over a looser match', async () => {
    const ghosts = [
      { bookId: 'loose', title: 'Neap (Harbor Light', author: 'Ada Marsh' },
      { bookId: 'exact', title: 'Neap (Harbor Light Novella 1)', author: 'Ada Marsh and Bo Quill' },
    ];
    await expect(importWith(ghosts)).resolves.toMatchObject({ bookId: 'exact' });
  });

  it('does not adopt a different author, or a title that merely starts the same', async () => {
    const ghosts = [
      { bookId: 'g1', title: 'Neap (Harbor Light', author: 'Bo Quill' },
      { bookId: 'g2', title: 'Neap', author: 'Ada Marsh' },
    ];
    await expect(importWith(ghosts)).resolves.toMatchObject({ bookId: 'new-book' });
  });

  it('links nothing by a title that names no book', async () => {
    const declared = { title: 'Untitled', author: 'Unknown Author' };
    const other = { bookId: 'other', ...declared };
    const found = { title: 'The Lantern', author: 'Ada Marsh', declared };
    await expect(importWith([other], found)).resolves.toMatchObject({ bookId: 'new-book' });
    await expect(importWith([other], { ...declared, declared })).resolves.toMatchObject({ bookId: 'new-book' });
    // The book's own entry is still found, by the title its pages gave it.
    const own = { bookId: 'own', title: 'The Lantern', author: 'Unknown Author' };
    await expect(importWith([other, own], found)).resolves.toMatchObject({ bookId: 'own' });
    await expect(importWith([own], { ...own, declared: { ...declared, title: 'The Lantern' } })).resolves.toMatchObject({ bookId: 'own' });
  });

  it('still recognizes a file name an earlier build stored as the title', async () => {
    const declared = { title: 'Harbor_Interior_v3.indd', author: 'Ada Marsh' };
    await expect(importWith([{ bookId: 'ghost', ...declared }], { title: 'Harbor', author: 'Ada Marsh', declared })).resolves.toMatchObject({ bookId: 'ghost' });
  });

  it('keeps volumes labeled alike apart by their file names', async () => {
    const labels = { title: 'Harbor', author: 'Ada Marsh' };
    const same = { ...labels, declared: labels };
    const volumeOne = { bookId: 'v1', ...labels, sourceFilename: 'Harbor - Book 1.epub' };
    const volumeTwo = { bookId: 'v2', ...labels, sourceFilename: 'Harbor - Book 2.epub' };
    await expect(importWith([volumeOne], same, 'Harbor (Book 2).epub')).resolves.toMatchObject({ bookId: 'new-book' });
    await expect(importWith([volumeOne, volumeTwo], same, 'Harbor (Book 2).epub')).resolves.toMatchObject({ bookId: 'v2' });
  });
});

describe('regression: the container is repaired once, at the boundary', () => {
  const original = () => epubFile('book.epub', new Uint8Array([1, 1, 1]));
  const repaired = epubFile('book.epub', new Uint8Array([2, 2, 2]));
  const repairing = () => {
    const repairContainer = vi.fn(async () => repaired);
    return { h: build({ repairContainer }), repairContainer };
  };

  it('extracts and hashes the repaired file, for single and batch imports', async () => {
    for (const run of [
      (h: Harness) => h.orchestrator.importFile(original()),
      (h: Harness) => h.orchestrator.importFiles([original()]),
    ]) {
      const { h, repairContainer } = repairing();
      await run(h);
      expect(repairContainer).toHaveBeenCalledTimes(1);
      expect(h.extract.mock.calls.map(([file]) => file)).toEqual([repaired, repaired]);
    }
  });

  it('restores from the original the user still has', async () => {
    const { h } = repairing();
    h.inventory['b1'] = item({ bookId: 'b1' });
    h.manifests.set('b1', { contentHash: await computeContentHash(repaired) } as StaticManifestRow);
    await h.orchestrator.restore('b1', original());
    expect(h.calls).toContain('restoreResource:b1');
  });

  it('restores the original as it is when it was imported before it could be repaired', async () => {
    const { h } = repairing();
    const file = original();
    h.inventory['b1'] = item({ bookId: 'b1' });
    h.manifests.set('b1', { contentHash: await computeContentHash(file) } as StaticManifestRow);
    await h.orchestrator.restore('b1', file);

    h.manifests.set('b1', { fileHash: await computeLegacyFingerprint(file, { title: 't', author: 'a', filename: 'f' }) } as StaticManifestRow);
    await h.orchestrator.restore('b1', file);
    expect(h.restored).toEqual([file, file]);
    expect(h.restored).not.toContain(repaired);
    expect(h.calls).toContain(`writeContentHash:b1:${await computeContentHash(file)}`);

    h.manifests.set('b1', { contentHash: 'something-else' } as StaticManifestRow);
    await expect(h.orchestrator.restore('b1', original())).rejects.toMatchObject({ code: 'INGEST_FILE_MISMATCH' });
  });

  it('does not touch a file it is going to skip', async () => {
    const { h, repairContainer } = repairing();
    h.inventory['b1'] = item({ bookId: 'b1', sourceFilename: 'book.epub' });
    await h.orchestrator.importFile(original());
    expect(repairContainer).not.toHaveBeenCalled();
  });

  it('a book that cannot be opened fails alone; the queue moves on', async () => {
    const h = build();
    h.extract.mockImplementation(async (file: File) => {
      if (file.name === 'broken.epub') throw new AppError('This file could not be opened as an EPUB.', { code: 'INGEST_INVALID_FILE' });
      return extraction();
    });
    const summary = await h.orchestrator.importFiles([epubFile('broken.epub'), epubFile('fine.epub')]);
    expect(summary).toMatchObject({ imported: 1, failed: [{ filename: 'broken.epub', reason: 'This file is not a valid EPUB.' }] });
  });
});
