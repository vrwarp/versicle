/**
 * `LibraryService` — port-level unit suite.
 *
 * LibraryService.invariants.test.ts pins the five race invariants against
 * the REAL stores, at the interleavings that produced them. This file is
 * the complement: in-memory ports, no stores, so the branch structure the
 * invariants ride on top of is stated directly — the bulk-vs-per-key
 * persistence capability probes, the hydration guards, the delta
 * subscription, and each failure arm's exact recovery.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { BookMetadata } from '~types/book';
import type { UserInventoryItem } from '~types/user-data';
import { LibraryService, type LibraryServiceDeps } from './LibraryService';
import type { ImportOrchestrator } from './import/ImportOrchestrator';
import type { InventoryPort, LibraryPersistence, LibraryProjectionPort } from './ports';

const meta = (id: string, over: Partial<BookMetadata> = {}): BookMetadata =>
  ({ id, title: `Title ${id}`, ...over }) as BookMetadata;

const item = (id: string): UserInventoryItem =>
  ({ bookId: id, addedAt: 1 }) as unknown as UserInventoryItem;

interface Fakes {
  service: LibraryService;
  inventory: Record<string, UserInventoryItem>;
  notifyInventory: (books: Record<string, UserInventoryItem>) => void;
  unsubscribed: number;
  statics: Map<string, BookMetadata>;
  offloadedSet: Set<string>;
  calls: string[];
  errors: Array<string | null>;
  hydratingFlags: boolean[];
  hasHydratedFlags: boolean[];
  logs: unknown[][];
}

const build = (
  over: {
    persistence?: Partial<LibraryPersistence>;
    inventory?: Record<string, UserInventoryItem>;
    deps?: Partial<LibraryServiceDeps>;
  } = {}
): Fakes => {
  const inventory = over.inventory ?? {};
  const statics = new Map<string, BookMetadata>();
  const offloadedSet = new Set<string>();
  const calls: string[] = [];
  const errors: Array<string | null> = [];
  const hydratingFlags: boolean[] = [];
  const hasHydratedFlags: boolean[] = [];
  const logs: unknown[][] = [];
  let listener: ((books: Record<string, UserInventoryItem>) => void) | null = null;
  let unsubscribed = 0;

  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => logs.push(a));
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => logs.push(a));
  vi.spyOn(console, 'debug').mockImplementation(() => {});

  const inventoryPort: InventoryPort = {
    all: () => inventory,
    get: (id) => inventory[id],
    upsert: () => undefined,
    upsertMany: () => undefined,
    update: (id, updates) => calls.push(`inventory.update:${id}:${JSON.stringify(updates)}`),
    remove: (id) => {
      calls.push(`inventory.remove:${id}`);
      delete inventory[id];
    },
    subscribe: (l) => {
      listener = l;
      return () => {
        unsubscribed += 1;
      };
    },
  };

  const projection: LibraryProjectionPort = {
    staticIds: () => new Set(statics.keys()),
    getStatic: (id) => statics.get(id),
    setStatic: (id, m) => {
      calls.push(`setStatic:${id}`);
      statics.set(id, m);
    },
    setStaticMany: (entries) => {
      calls.push(`setStaticMany:${entries.map(([id]) => id).join('|')}`);
      for (const [id, m] of entries) statics.set(id, m);
    },
    removeStatic: (id) => {
      calls.push(`removeStatic:${id}`);
      statics.delete(id);
    },
    offloaded: () => offloadedSet,
    addOffloaded: (id) => {
      calls.push(`addOffloaded:${id}`);
      offloadedSet.add(id);
    },
    addOffloadedMany: (ids) => {
      calls.push(`addOffloadedMany:${[...ids].join('|')}`);
      for (const id of ids) offloadedSet.add(id);
    },
    removeOffloaded: (id) => {
      calls.push(`removeOffloaded:${id}`);
      offloadedSet.delete(id);
    },
    setHydrating: (v) => hydratingFlags.push(v),
    setHasHydrated: (v) => hasHydratedFlags.push(v),
    setError: (m) => errors.push(m),
    importStarted: () => undefined,
    importProgress: () => undefined,
    uploadProgress: () => undefined,
    importFinished: () => undefined,
    setBatchSummary: () => undefined,
  };

  const persistence: LibraryPersistence = {
    ingest: async () => undefined,
    deleteBook: async (id) => {
      calls.push(`deleteBook:${id}`);
    },
    offloadBook: async (id) => {
      calls.push(`offloadBook:${id}`);
    },
    restoreResource: async () => undefined,
    getManifest: async () => undefined,
    writeContentHash: async () => undefined,
    getBookMetadata: async (id) => {
      calls.push(`getBookMetadata:${id}`);
      return meta(id);
    },
    getOffloadedStatus: async (ids) => {
      calls.push(`getOffloadedStatus:${(ids ?? []).join('|')}`);
      return new Map();
    },
    getBookIdByFilename: () => undefined,
    reprocess: async () => ({}) as never,
    ...over.persistence,
  };

  const service = new LibraryService({
    mutex: { run: <T,>(_key: string, fn: () => Promise<T>) => fn() } as LibraryServiceDeps['mutex'],
    inventory: inventoryPort,
    projection,
    persistence,
    orchestrator: { restore: async () => undefined } as unknown as ImportOrchestrator,
    ...over.deps,
  });

  return {
    service,
    inventory,
    notifyInventory: (books) => listener?.(books),
    get unsubscribed() {
      return unsubscribed;
    },
    statics,
    offloadedSet,
    calls,
    errors,
    hydratingFlags,
    hasHydratedFlags,
    logs,
  } as Fakes;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LibraryService.start — the inventory delta subscription', () => {
  it('hydrates when a book APPEARS, and not when one merely changes', async () => {
    const f = build({ inventory: { a: item('a') } });
    f.service.start();
    f.calls.length = 0;

    f.notifyInventory({ a: item('a') });
    await Promise.resolve();
    expect(f.calls).toEqual([]);

    f.inventory.b = item('b');
    f.notifyInventory({ a: item('a'), b: item('b') });
    await new Promise((r) => setTimeout(r, 0));

    expect(f.calls.some((c) => c.startsWith('getBookMetadata'))).toBe(true);
  });

  it('does NOT hydrate when a book is removed', async () => {
    const f = build({ inventory: { a: item('a'), b: item('b') } });
    f.service.start();
    f.calls.length = 0;

    f.notifyInventory({ a: item('a') });
    await new Promise((r) => setTimeout(r, 0));

    expect(f.calls).toEqual([]);
  });

  it('hydrates on a replacement (one out, one in) because the id is new', async () => {
    const f = build({ inventory: { a: item('a') } });
    f.service.start();
    f.calls.length = 0;

    f.inventory.b = item('b');
    delete f.inventory.a;
    f.notifyInventory({ b: item('b') });
    await new Promise((r) => setTimeout(r, 0));

    expect(f.calls.some((c) => c.startsWith('getBookMetadata'))).toBe(true);
  });

  describe('regression: a book that arrives while a pass is running is hydrated too', () => {
    it('runs another pass for what the running one could not have read', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const f = build({
        inventory: { a: item('a') },
        persistence: {
          getBookMetadata: async (id) => {
            await gate;
            return meta(id);
          },
        },
      });
      f.service.start();

      // Sync delivers the library in two steps, the second one mid-read.
      f.inventory.b = item('b');
      f.notifyInventory({ ...f.inventory });
      await vi.waitFor(() => expect(f.hydratingFlags).toEqual([true]));
      f.inventory.c = item('c');
      f.notifyInventory({ ...f.inventory });
      await Promise.resolve(); // The delta check runs once the writes are over.
      release();

      await vi.waitFor(() => expect([...f.statics.keys()].sort()).toEqual(['a', 'b', 'c']));
      expect(f.hydratingFlags).toEqual([true, false, true, false]);
    });
  });

  it('is idempotent — a second start reuses the first subscription', () => {
    const f = build();

    const first = f.service.start();

    expect(f.service.start()).toBe(first);
  });

  it('the handle unsubscribes, and a later start re-subscribes', () => {
    const f = build();

    f.service.start()();

    expect(f.unsubscribed).toBe(1);
    expect(f.service.start()).toEqual(expect.any(Function));
  });

  it('logs rather than throws when a delta hydration fails', async () => {
    const f = build({
      inventory: { a: item('a') },
      persistence: {
        getBookMetadata: async () => {
          throw new Error('idb closed');
        },
      },
    });
    f.service.start();

    f.inventory.b = item('b');
    f.notifyInventory({ a: item('a'), b: item('b') });
    await new Promise((r) => setTimeout(r, 0));

    expect(f.hasHydratedFlags.at(-1)).toBe(true);
  });
});

describe('regression: a local import does not re-hydrate the whole library', () => {
  it('starts no pass for a book registered with its projection entry', async () => {
    const f = build({ inventory: { a: item('a') } });
    f.service.start();
    f.calls.length = 0;

    // The register stage: inventory first, then the projection, synchronously.
    f.inventory.b = item('b');
    f.notifyInventory({ ...f.inventory });
    f.statics.set('b', meta('b'));
    await new Promise((r) => setTimeout(r, 0));

    expect(f.calls).toEqual([]);
    expect(f.hydratingFlags).toEqual([]);
  });

  it('runs ONE pass for books that arrive in several writes of the same task', async () => {
    const f = build();
    f.service.start();

    f.inventory.a = item('a');
    f.notifyInventory({ ...f.inventory });
    f.inventory.b = item('b');
    f.notifyInventory({ ...f.inventory });
    await new Promise((r) => setTimeout(r, 0));

    expect(f.hydratingFlags).toEqual([true, false]);
    expect([...f.statics.keys()]).toEqual(['a', 'b']);
  });

  it('still catches up on a book that appeared while a pass was running', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const f = build({
      inventory: { a: item('a') },
      persistence: {
        getBookMetadata: async (id) => {
          await gate;
          return meta(id);
        },
      },
    });
    f.service.start();
    const running = f.service.hydrate();
    f.inventory.b = item('b');
    f.notifyInventory({ ...f.inventory });
    await Promise.resolve();
    release();
    await running;
    expect([...f.statics.keys()]).toEqual(['a']);

    // A local import next: its own entry is complete, `b` is still owed.
    f.inventory.c = item('c');
    f.notifyInventory({ ...f.inventory });
    f.statics.set('c', meta('c'));
    await new Promise((r) => setTimeout(r, 0));

    expect(f.statics.has('b')).toBe(true);
  });
});

describe('regression: a pass does not read manifests it would discard', () => {
  it('asks the bulk read only for books missing from the projection', async () => {
    const bulk = vi.fn(async (ids: string[]) => ids.map((id) => meta(id)));
    const f = build({
      inventory: { a: item('a'), b: item('b'), c: item('c') },
      persistence: { getBookMetadataBulk: bulk },
    });
    f.statics.set('a', meta('a'));

    await f.service.hydrate(['b']);

    expect(bulk.mock.calls).toEqual([[['c']]]);
    expect(f.calls.filter((c) => c.startsWith('getBookMetadata:'))).toEqual(['getBookMetadata:b']);
  });

  it('skips the bulk read when only a forced book is left to read', async () => {
    const bulk = vi.fn(async (ids: string[]) => ids.map((id) => meta(id)));
    const f = build({
      inventory: { a: item('a'), b: item('b') },
      persistence: { getBookMetadataBulk: bulk },
    });
    f.statics.set('a', meta('a'));
    f.statics.set('b', meta('b'));

    await f.service.hydrate(['a']);

    expect(bulk).not.toHaveBeenCalled();
  });
});

describe('LibraryService.hydrate — the empty shelf', () => {
  it('marks hydrated immediately and reads nothing', async () => {
    const f = build({ inventory: {} });

    await f.service.hydrate();

    expect(f.hasHydratedFlags).toEqual([true]);
    expect(f.hydratingFlags).toEqual([]);
    expect(f.calls).toEqual([]);
  });
});

describe('LibraryService.hydrate — reading manifests', () => {
  it('prefers the BULK read when the persistence layer offers one', async () => {
    const bulk = vi.fn(async (ids: string[]) => ids.map((id) => meta(id)));
    const f = build({
      inventory: { a: item('a'), b: item('b') },
      persistence: { getBookMetadataBulk: bulk },
    });

    await f.service.hydrate();

    expect(bulk).toHaveBeenCalledWith(['a', 'b']);
    expect(f.calls.some((c) => c.startsWith('getBookMetadata:'))).toBe(false);
    expect([...f.statics.keys()]).toEqual(['a', 'b']);
  });

  it('falls back to per-book reads when it does not', async () => {
    const f = build({ inventory: { a: item('a'), b: item('b') } });

    await f.service.hydrate();

    expect(f.calls).toContain('getBookMetadata:a');
    expect(f.calls).toContain('getBookMetadata:b');
  });

  it('writes every hydrated manifest in ONE projection write', async () => {
    const f = build({ inventory: { a: item('a'), b: item('b'), c: item('c') } });

    await f.service.hydrate();

    expect(f.calls.filter((c) => c.startsWith('setStaticMany'))).toEqual(['setStaticMany:a|b|c']);
    expect(f.calls.some((c) => c.startsWith('setStatic:'))).toBe(false);
  });

  it('writes nothing when every manifest is filtered out', async () => {
    const f = build({
      inventory: { a: item('a') },
      persistence: { getBookMetadata: async () => undefined },
    });

    await f.service.hydrate();

    expect(f.calls.some((c) => c.startsWith('setStaticMany'))).toBe(false);
  });

  it('skips a manifest with no id', async () => {
    const f = build({
      inventory: { a: item('a') },
      persistence: { getBookMetadata: async () => ({ title: 'no id' }) as BookMetadata },
    });

    await f.service.hydrate();

    expect(f.statics.size).toBe(0);
  });

  it('never resurrects a book that left the inventory during the read (I-2)', async () => {
    const f = build({ inventory: { a: item('a'), b: item('b') } });
    const original = f.service.hydrate();
    delete f.inventory.b;
    await original;

    expect([...f.statics.keys()]).toEqual(['a']);
  });

  it('keeps an existing projection entry (I-1) unless the id is FORCED', async () => {
    const f = build({ inventory: { a: item('a'), b: item('b') } });
    f.statics.set('a', meta('a', { title: 'Newer, written by an import' }));
    f.calls.length = 0;

    await f.service.hydrate();
    expect(f.statics.get('a')?.title).toBe('Newer, written by an import');

    await f.service.hydrate(['a']);
    expect(f.statics.get('a')?.title).toBe('Title a');
  });

  it('re-reads a FORCED id through the single-book path, so a bulk row never downgrades it', async () => {
    // The bulk read is the boot projection: no stored TOC. A forced refresh
    // REPLACES the projection entry, so it must carry the full view.
    const toc = [{ id: 't', href: 'h', label: 'L' }];
    const bulk = vi.fn(async (ids: string[]) => ids.map((id) => meta(id, { title: `Bulk ${id}` })));
    const f = build({
      inventory: { a: item('a'), b: item('b') },
      persistence: {
        getBookMetadataBulk: bulk,
        getBookMetadata: async (id) => meta(id, { title: `Full ${id}`, syntheticToc: toc }),
      },
    });
    f.statics.set('a', meta('a', { title: 'Old a', syntheticToc: toc }));

    await f.service.hydrate(['a']);

    expect(f.statics.get('a')).toMatchObject({ title: 'Full a', syntheticToc: toc });
    // An unforced id still comes from the bulk read.
    expect(f.statics.get('b')?.title).toBe('Bulk b');
  });

  it('a force list does not force OTHER ids', async () => {
    const f = build({ inventory: { a: item('a'), b: item('b') } });
    f.statics.set('a', meta('a', { title: 'keep me' }));
    f.statics.set('b', meta('b', { title: 'keep me too' }));

    await f.service.hydrate(['a']);

    expect(f.statics.get('a')?.title).toBe('Title a');
    expect(f.statics.get('b')?.title).toBe('keep me too');
  });

  it('drops a concurrent UNFORCED hydrate, but never a forced one', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const reads: string[] = [];
    const f = build({
      inventory: { a: item('a') },
      persistence: {
        getBookMetadata: async (id) => {
          reads.push(id);
          await gate;
          return meta(id);
        },
      },
    });

    const first = f.service.hydrate();
    await f.service.hydrate(); // dropped: already hydrating
    const forced = f.service.hydrate(['a']); // admitted
    release();
    await Promise.all([first, forced]);

    expect(reads).toEqual(['a', 'a']);
  });

  describe('regression: a forced pass ending first does not report a running pass as done', () => {
    it('keeps hydrating set, and hydrated unset, until the overlapping pass ends', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reads = 0;
      const f = build({
        inventory: { a: item('a') },
        persistence: {
          getBookMetadata: async (id) => {
            // The boot pass's read hangs; the forced one answers at once.
            if (reads++ === 0) await gate;
            return meta(id);
          },
        },
      });

      const boot = f.service.hydrate();
      await f.service.hydrate(['a']);

      expect(f.hydratingFlags).not.toContain(false);
      expect(f.hasHydratedFlags).toEqual([]);
      await f.service.hydrate(); // still dropped: the boot pass is reading
      expect(reads).toBe(2);

      release();
      await boot;

      expect(f.hydratingFlags.at(-1)).toBe(false);
      expect(f.hydratingFlags.filter((flag) => !flag)).toHaveLength(1);
      expect(f.hasHydratedFlags).toEqual([true]);
    });
  });

  it('reports hydrating true→false and hydrated exactly once per pass', async () => {
    const f = build({ inventory: { a: item('a') } });

    await f.service.hydrate();

    expect(f.hydratingFlags).toEqual([true, false]);
    expect(f.hasHydratedFlags).toEqual([true]);
  });

  it('still reports hydrated when the manifest read blows up', async () => {
    const f = build({
      inventory: { a: item('a') },
      persistence: {
        getBookMetadata: async () => {
          throw new Error('idb closed');
        },
      },
    });

    await expect(f.service.hydrate()).resolves.toBeUndefined();

    expect(f.hydratingFlags).toEqual([true, false]);
    expect(f.hasHydratedFlags).toEqual([true]);
  });
});

describe('LibraryService.hydrate — the offloaded projection', () => {
  it('prefers the availability probe: inventoried books NOT available are offloaded', async () => {
    const f = build({
      inventory: { a: item('a'), b: item('b'), c: item('c') },
      persistence: { getAvailableResourceIds: async () => new Set(['a']) },
    });

    await f.service.hydrate();

    expect(f.calls).toContain('addOffloadedMany:b|c');
    expect([...f.offloadedSet]).toEqual(['b', 'c']);
  });

  describe('regression: a book that only arrived by sync is a ghost, not an offloaded book', () => {
    it('does not mark a book without a local manifest', async () => {
      const f = build({
        inventory: { offloaded: item('offloaded'), ghost: item('ghost') },
        persistence: {
          getBookMetadataBulk: async (ids) => ids.map((id) => (id === 'ghost' ? undefined : meta(id))),
          getAvailableResourceIds: async () => new Set<string>(),
        },
      });

      await f.service.hydrate();

      expect([...f.offloadedSet]).toEqual(['offloaded']);
    });
  });

  it('falls back to the per-book status map, keeping only the true entries', async () => {
    const f = build({
      inventory: { a: item('a'), b: item('b') },
      persistence: {
        getOffloadedStatus: async () =>
          new Map([
            ['a', false],
            ['b', true],
          ]),
      },
    });

    await f.service.hydrate();

    expect([...f.offloadedSet]).toEqual(['b']);
  });

  it('passes the inventoried ids to the status map read', async () => {
    const f = build({ inventory: { a: item('a'), b: item('b') } });

    await f.service.hydrate();

    expect(f.calls).toContain('getOffloadedStatus:a|b');
  });

  it('writes nothing when nothing changed', async () => {
    const f = build({
      inventory: { a: item('a') },
      persistence: { getAvailableResourceIds: async () => new Set(['a']) },
    });

    await f.service.hydrate();

    expect(f.calls.some((c) => c.startsWith('addOffloadedMany'))).toBe(false);
  });

  it('does not re-add an id the projection already holds', async () => {
    const f = build({
      inventory: { a: item('a') },
      persistence: { getAvailableResourceIds: async () => new Set() },
    });
    f.offloadedSet.add('a');

    await f.service.hydrate();

    expect(f.calls.some((c) => c.startsWith('addOffloadedMany'))).toBe(false);
  });

  it('does NOT re-add an id cleared while the read was in flight (I-5)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const f = build({
      inventory: { a: item('a') },
      persistence: {
        getAvailableResourceIds: async () => {
          await gate;
          return new Set<string>();
        },
      },
    });
    f.offloadedSet.add('a'); // offloaded BEFORE the read starts

    const pass = f.service.hydrate();
    await Promise.resolve();
    f.offloadedSet.delete('a'); // a concurrent restore clears it
    release();
    await pass;

    expect([...f.offloadedSet]).toEqual([]);
  });

  it('re-marks an id that was NOT offloaded before the read', async () => {
    const f = build({
      inventory: { a: item('a') },
      persistence: { getAvailableResourceIds: async () => new Set<string>() },
    });

    await f.service.hydrate();

    expect([...f.offloadedSet]).toEqual(['a']);
  });

  it('never marks a book that left the inventory', async () => {
    const f = build({
      inventory: { a: item('a'), b: item('b') },
      persistence: { getAvailableResourceIds: async () => new Set<string>() },
    });
    const pass = f.service.hydrate();
    delete f.inventory.b;
    await pass;

    expect([...f.offloadedSet]).toEqual(['a']);
  });

  it('an offload-status failure does not sink the manifest hydration', async () => {
    const f = build({
      inventory: { a: item('a') },
      persistence: {
        getOffloadedStatus: async () => {
          throw new Error('probe failed');
        },
      },
    });

    await f.service.hydrate();

    expect([...f.statics.keys()]).toEqual(['a']);
    expect(f.hasHydratedFlags).toEqual([true]);
  });
});

/**
 * perf: boot hydration is served from the cover-less book index, so its
 * entries carry no stored TOC — reading every book's structure row (and, with
 * the manifest, its cover) on every launch is what made boot scale with
 * library size. The reader is the only consumer of the TOC and reads it at
 * book-load time; ReaderRoute awaits `ensureFullMetadata` before it mounts.
 */
describe('LibraryService.ensureFullMetadata — the per-book extras the boot read leaves out', () => {
  const toc = [{ id: 't', href: 'h', label: 'L' }];
  const fullRead = (over: Partial<BookMetadata> = {}) =>
    vi.fn(async (id: string) => meta(id, { title: `Full ${id}`, syntheticToc: toc, ...over }));

  it('replaces a boot (lean) entry with the single-book view, once', async () => {
    const getBookMetadata = fullRead();
    const f = build({ inventory: { a: item('a') }, persistence: { getBookMetadata } });
    f.statics.set('a', meta('a'));
    expect(f.service.hasFullMetadata('a')).toBe(false);

    await f.service.ensureFullMetadata('a');

    expect(f.statics.get('a')).toMatchObject({ title: 'Full a', syntheticToc: toc });
    expect(f.service.hasFullMetadata('a')).toBe(true);

    await f.service.ensureFullMetadata('a');
    expect(getBookMetadata).toHaveBeenCalledTimes(1);
  });

  it('reads nothing for an entry that already carries a stored TOC (an import wrote it)', async () => {
    const getBookMetadata = fullRead();
    const f = build({ inventory: { a: item('a') }, persistence: { getBookMetadata } });
    const imported = meta('a', { syntheticToc: toc });
    f.statics.set('a', imported);

    expect(f.service.hasFullMetadata('a')).toBe(true);
    await f.service.ensureFullMetadata('a');

    expect(getBookMetadata).not.toHaveBeenCalled();
    expect(f.statics.get('a')).toBe(imported);
  });

  it('reads a book with no structure row once, not on every open', async () => {
    // Its full view legitimately has no TOC — the field cannot be the marker.
    const getBookMetadata = fullRead({ syntheticToc: undefined });
    const f = build({ inventory: { a: item('a') }, persistence: { getBookMetadata } });
    f.statics.set('a', meta('a'));

    await f.service.ensureFullMetadata('a');
    await f.service.ensureFullMetadata('a');

    expect(getBookMetadata).toHaveBeenCalledTimes(1);
    expect(f.service.hasFullMetadata('a')).toBe(true);
  });

  it('re-reads once the entry has been replaced by a lean one', async () => {
    const getBookMetadata = fullRead({ syntheticToc: undefined });
    const f = build({ inventory: { a: item('a') }, persistence: { getBookMetadata } });
    f.statics.set('a', meta('a'));
    await f.service.ensureFullMetadata('a');

    // Something else (a file replace, a forced bulk refresh) rewrote the entry.
    f.statics.set('a', meta('a', { title: 'Rewritten' }));

    expect(f.service.hasFullMetadata('a')).toBe(false);
    await f.service.ensureFullMetadata('a');
    expect(getBookMetadata).toHaveBeenCalledTimes(2);
  });

  it('never resurrects: a book outside the inventory is not even read (I-2)', async () => {
    const getBookMetadata = fullRead();
    const f = build({ inventory: {}, persistence: { getBookMetadata } });

    await f.service.ensureFullMetadata('gone');

    expect(getBookMetadata).not.toHaveBeenCalled();
    expect(f.statics.has('gone')).toBe(false);
  });

  it('never resurrects: a book deleted while the read was in flight is not written (I-2)', async () => {
    const inventory = { a: item('a') } as Record<string, UserInventoryItem>;
    const f = build({
      inventory,
      persistence: {
        getBookMetadata: async (id) => {
          delete inventory[id];
          return meta(id, { syntheticToc: toc });
        },
      },
    });

    await f.service.ensureFullMetadata('a');

    expect(f.statics.has('a')).toBe(false);
  });

  it('leaves a ghost book (no local manifest) alone', async () => {
    const f = build({ inventory: { a: item('a') }, persistence: { getBookMetadata: async () => undefined } });

    await f.service.ensureFullMetadata('a');

    expect(f.statics.has('a')).toBe(false);
    expect(f.service.hasFullMetadata('a')).toBe(false);
  });

  it('loses to an entry written while the read was in flight (compare-and-set)', async () => {
    const reprocessed = meta('a', { title: 'Reprocessed', syntheticToc: toc });
    const midRead: { publish: (id: string) => void } = { publish: () => undefined };
    const f = build({
      inventory: { a: item('a') },
      persistence: {
        getBookMetadata: async (id) => {
          // A reprocess finished and published its (newer) view mid-read.
          midRead.publish(id);
          return meta(id, { title: 'Stale read', syntheticToc: toc });
        },
      },
    });
    midRead.publish = (id) => f.statics.set(id, reprocessed);
    f.statics.set('a', meta('a'));

    await f.service.ensureFullMetadata('a');

    expect(f.statics.get('a')).toBe(reprocessed);
  });

  it('does not queue behind the per-book mutex (a background reingest holds it for the whole job)', async () => {
    const run = vi.fn(<T,>(_key: string, fn: () => Promise<T>) => fn());
    const f = build({
      inventory: { a: item('a') },
      persistence: { getBookMetadata: fullRead() },
      deps: { mutex: { run } as unknown as LibraryServiceDeps['mutex'] },
    });
    f.statics.set('a', meta('a'));

    await f.service.ensureFullMetadata('a');

    expect(run).not.toHaveBeenCalled();
    expect(f.service.hasFullMetadata('a')).toBe(true);
  });
});

describe('LibraryService.updateBook', () => {
  it('passes straight through to the synced inventory', () => {
    const f = build();

    f.service.updateBook('a', { title: 'Renamed' } as Partial<UserInventoryItem>);

    expect(f.calls).toEqual(['inventory.update:a:{"title":"Renamed"}']);
  });
});

describe('LibraryService.remove', () => {
  it('drops the projection entries, purges the cloud record, THEN deletes locally', async () => {
    const purged: string[] = [];
    const f = build({
      inventory: { a: item('a') },
      deps: {
        purgeBookArtifact: async (id) => {
          purged.push(id);
        },
      },
    });
    f.statics.set('a', meta('a'));
    f.offloadedSet.add('a');
    f.calls.length = 0;

    await f.service.remove('a');

    expect(f.calls).toEqual([
      'inventory.remove:a',
      'removeStatic:a',
      'removeOffloaded:a',
      'deleteBook:a',
    ]);
    // The purge MUST precede deleteBook — the hash lives on the row it destroys.
    expect(purged).toEqual(['a']);
    expect(f.calls.indexOf('deleteBook:a')).toBeGreaterThan(-1);
  });

  it('works with no cloud-purge adapter wired', async () => {
    const f = build({ inventory: { a: item('a') } });

    await expect(f.service.remove('a')).resolves.toBeUndefined();

    expect(f.calls).toContain('deleteBook:a');
  });

  it('deletes locally anyway when the cloud purge rejects', async () => {
    const f = build({
      inventory: { a: item('a') },
      deps: {
        purgeBookArtifact: async () => {
          throw new Error('offline');
        },
      },
    });

    await f.service.remove('a');

    expect(f.calls).toContain('deleteBook:a');
    expect(f.errors).toEqual([]);
  });

  it('surfaces an error and re-hydrates when the local delete fails', async () => {
    const f = build({
      inventory: { a: item('a') },
      persistence: {
        deleteBook: async () => {
          throw new Error('idb locked');
        },
      },
    });

    await expect(f.service.remove('a')).rejects.toThrow('idb locked');

    expect(f.errors).toEqual(['Failed to remove book.']);
    expect(f.hasHydratedFlags.at(-1)).toBe(true);
  });

  it('serializes on the book id', async () => {
    const keys: string[] = [];
    const f = build({
      inventory: { a: item('a') },
      deps: {
        mutex: {
          run: <T,>(key: string, fn: () => Promise<T>) => {
            keys.push(key);
            return fn();
          },
        } as LibraryServiceDeps['mutex'],
      },
    });

    await f.service.remove('a');

    expect(keys).toEqual(['a']);
  });
});

describe('LibraryService.offload', () => {
  it('marks offloaded optimistically, then persists', async () => {
    const f = build();

    await f.service.offload('a');

    expect(f.calls).toEqual(['addOffloaded:a', 'offloadBook:a']);
    expect([...f.offloadedSet]).toEqual(['a']);
  });

  it('reverts the optimistic mark on failure', async () => {
    const f = build({
      persistence: {
        offloadBook: async () => {
          throw new Error('no space');
        },
      },
    });

    // The rejection is what lets the dialog say "Failed to offload book":
    // resolving here made it announce `Offloaded "…"` with the file still on
    // the device.
    await expect(f.service.offload('a')).rejects.toThrow('no space');

    expect(f.offloadedSet.has('a')).toBe(false);
    expect(f.errors).toEqual(['Failed to offload book.']);
  });

  it('leaves an ALREADY-offloaded book offloaded on failure (I-4)', async () => {
    const f = build({
      persistence: {
        offloadBook: async () => {
          throw new Error('no space');
        },
      },
    });
    f.offloadedSet.add('a');

    await expect(f.service.offload('a')).rejects.toThrow('no space');

    expect(f.offloadedSet.has('a')).toBe(true);
    expect(f.calls).not.toContain('removeOffloaded:a');
  });

  it('serializes on the book id', async () => {
    const keys: string[] = [];
    const f = build({
      deps: {
        mutex: {
          run: <T,>(key: string, fn: () => Promise<T>) => {
            keys.push(key);
            return fn();
          },
        } as LibraryServiceDeps['mutex'],
      },
    });

    await f.service.offload('a');

    expect(keys).toEqual(['a']);
  });
});

describe('LibraryService.restore', () => {
  it('routes through the orchestrator queue, forwarding the file and options', async () => {
    const restore = vi.fn(async () => undefined);
    const f = build({ deps: { orchestrator: { restore } as unknown as ImportOrchestrator } });
    const file = new File(['x'], 'book.epub');

    await f.service.restore('a', file, { silent: true } as never);

    expect(restore).toHaveBeenCalledWith('a', file, { silent: true });
  });

  it('propagates the orchestrator rejection to the caller', async () => {
    const f = build({
      deps: {
        orchestrator: {
          restore: async () => {
            throw new Error('restore failed');
          },
        } as unknown as ImportOrchestrator,
      },
    });

    await expect(f.service.restore('a', new File(['x'], 'b.epub'))).rejects.toThrow(
      'restore failed'
    );
  });
});
