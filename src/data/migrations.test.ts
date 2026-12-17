/**
 * The M suite — IDB upgrade tests against captured v18/v24 fixtures, plus the
 * additive/destructive steps after v25.
 *
 * Fixture strategy: src/data/__fixtures__/schema-fixtures.ts (programmatic
 * builders with provenance, committed — master plan §3).
 *
 * v25 is the persisted-format change that introduced the versioned migration
 * registry. What it must prove:
 *
 *  - M.1 v24-fixture upgrade: zero data loss for every store's rows, the
 *    new `by_lastAccessed` index, `schemaHistory` appended, and NO recovery
 *    record (a clean v24 DB has no stragglers).
 *  - M.2 v18-fixture upgrade: the straggler guard (snapshot-BEFORE-delete)
 *    captures every legacy user-data store into
 *    `app_metadata['legacy-recovery-v25']` — with binary fields elided, not
 *    crashing — then the deletion loop converges the store set. Regenerable
 *    v17 stores are deleted WITHOUT capture.
 *  - M.3 the recovery snapshot is size-capped: oversized legacy data marks
 *    `truncated` and never blocks the upgrade.
 *  - M.4 fresh create appends `schemaHistory` from 0.
 *  - M.5 multi-tab upgrade: a v24 holder receives versionchange/blocking,
 *    closes, and the v25 open completes (the shipping two-tab scenario; the
 *    generic mechanism is pinned in connection.test.ts).
 *  - M.6 the post-open idle `size` backfill stamps pre-v25 audio rows once,
 *    preserving every other field (incl. the legacy `alignmentData` name).
 *  - M.7 / M.8 the additive v26 (`cache_search_text`) and v27
 *    (`cache_embeddings` + `cache_embed_jobs`) steps create empty stores
 *    without touching existing data.
 *  - M.9 v28 clears the legacy embedding vectors and leaves other data intact.
 *  - M.10 v32 creates the EMPTY `cache_book_index` store and adds the
 *    `by_trigger_timestamp` index to `checkpoints` (populated for existing
 *    rows) without touching a manifest or a checkpoint; the first index read
 *    after the upgrade rebuilds the rows from the manifests.
 *
 * NOTE: like connection.test.ts, this suite mutates module-level connection
 * state — every test leaves the database deleted and the cache reset.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { openDB, type IDBPDatabase } from 'idb';
import { getConnection, closeConnection } from './connection';
import {
  DB_NAME,
  DB_VERSION,
  MIGRATIONS,
  LEGACY_RECOVERY_SIZE_CAP_BYTES,
} from './schema';
import {
  APP_METADATA_KEYS,
  type LegacyRecoveryRecord,
  type SchemaHistoryEntry,
} from './rows/app';
import { audioCache } from './repos/audioCache';
import { bookContent } from './repos/bookContent';
import { checkpoints } from './repos/checkpoints';
import {
  buildV18Fixture,
  buildV24Fixture,
  v24Rows,
  v18UserRows,
  v18StaticRows,
  V18_USER_DATA_STORE_NAMES,
  V18_REGENERABLE_STORE,
} from './__fixtures__/schema-fixtures';

const CURRENT_STORE_SET = [
  'app_metadata',
  'cache_audio_blobs',
  'cache_book_index',
  'cache_drive_previews',
  'cache_embed_jobs',
  'cache_embeddings',
  'cache_query_embeddings',
  'cache_render_metrics',
  'cache_search_text',
  'cache_session_state',
  'cache_table_images',
  'cache_tts_preparation',
  'checkpoints',
  'flight_snapshots',
  'static_manifests',
  'static_resources',
  'static_structure',
  'sync_log',
];

function deleteAppDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onblocked = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

function toBytes(buffer: ArrayBuffer): number[] {
  return Array.from(new Uint8Array(buffer));
}

async function getSchemaHistory(db: IDBPDatabase<never>): Promise<SchemaHistoryEntry[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await (db as any).get('app_metadata', APP_METADATA_KEYS.schemaHistory)) as SchemaHistoryEntry[];
}

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  await closeConnection();
  await deleteAppDatabase();
  vi.restoreAllMocks();
});

describe('migration registry shape', () => {
  it('is ordered, versioned, and ends at DB_VERSION', () => {
    expect(MIGRATIONS.length).toBeGreaterThan(0);
    const versions = MIGRATIONS.map((m) => m.toVersion);
    expect([...versions].sort((a, b) => a - b)).toEqual(versions);
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions.at(-1)).toBe(DB_VERSION);
    expect(versions.every((v) => v > 24)).toBe(true);
  });
});

describe('M.1 v24 fixture → v25 (zero data loss)', () => {
  it('preserves every row in every store, byte-identical binaries included', async () => {
    await buildV24Fixture();
    const db = await getConnection();

    expect(db.version).toBe(DB_VERSION);
    expect(Array.from(db.objectStoreNames).sort()).toEqual(CURRENT_STORE_SET);

    const manifest = await db.get('static_manifests', 'bk-1');
    expect(manifest).toEqual(v24Rows.manifest);
    expect(toBytes(manifest!.coverBlob as ArrayBuffer)).toEqual(toBytes(v24Rows.manifest.coverBlob));

    expect(await db.get('static_resources', 'bk-1')).toEqual(v24Rows.resource);
    expect(await db.get('static_structure', 'bk-1')).toEqual(v24Rows.structure);
    expect(await db.get('cache_table_images', v24Rows.tableImage.id)).toEqual(v24Rows.tableImage);
    expect(await db.get('cache_render_metrics', 'bk-1')).toEqual(v24Rows.renderMetrics);
    expect(await db.get('cache_audio_blobs', 'seg-legacy')).toEqual(v24Rows.legacyAudio);
    expect(await db.get('cache_audio_blobs', 'seg-modern')).toEqual(v24Rows.modernAudio);
    expect(await db.get('cache_session_state', 'bk-1')).toEqual(v24Rows.session);
    expect(await db.get('cache_tts_preparation', v24Rows.ttsPrep.id)).toEqual(v24Rows.ttsPrep);
    expect(await db.get('checkpoints', 1)).toEqual({ id: 1, ...v24Rows.checkpoint });
    expect(await db.get('sync_log', 1)).toEqual({ id: 1, ...v24Rows.syncLog });
    expect(await db.get('flight_snapshots', 'snap-1')).toEqual(v24Rows.flightSnapshot);
  });

  it('adds the by_lastAccessed index (LRU eviction, D5.1/D7)', async () => {
    await buildV24Fixture();
    const db = await getConnection();

    const store = db.transaction('cache_audio_blobs').store;
    expect(Array.from(store.indexNames)).toContain('by_lastAccessed');

    const ordered = await db.getAllFromIndex('cache_audio_blobs', 'by_lastAccessed');
    expect(ordered.map((row) => row.key)).toEqual(['seg-legacy', 'seg-modern']);
  });

  it('appends schemaHistory and writes NO recovery record for a clean v24 DB', async () => {
    await buildV24Fixture();
    const before = Date.now();
    const db = await getConnection();

    const history = await getSchemaHistory(db as never);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ from: 24, to: DB_VERSION });
    expect(history[0].at).toBeGreaterThanOrEqual(before);

    expect(await db.get('app_metadata', APP_METADATA_KEYS.legacyRecoveryV25)).toBeUndefined();
  });
});

describe('M.2 v18 fixture → v25 (the straggler snapshot-before-delete guard)', () => {
  it('captures every legacy user-data store before deleting, then converges', async () => {
    await buildV18Fixture();
    const db = await getConnection();

    expect(db.version).toBe(DB_VERSION);
    // The deletion loop ran: legacy stores are gone, the set converged.
    expect(Array.from(db.objectStoreNames).sort()).toEqual(CURRENT_STORE_SET);

    const record = (await db.get(
      'app_metadata',
      APP_METADATA_KEYS.legacyRecoveryV25,
    )) as LegacyRecoveryRecord;
    expect(record).toBeDefined();
    expect(record.fromVersion).toBe(18);
    expect(record.truncated).toBe(false);
    expect(record.capturedAt).toBeGreaterThan(0);

    const byStore = new Map(record.stores.map((s) => [s.store, s]));
    for (const name of V18_USER_DATA_STORE_NAMES) {
      const capture = byStore.get(name);
      const fixtureRows = v18UserRows[name as keyof typeof v18UserRows];
      expect(capture, `capture for ${name}`).toBeDefined();
      expect(capture!.rowCount).toBe(fixtureRows.length);
      expect(capture!.capturedCount).toBe(fixtureRows.length);
      expect(() => JSON.parse(capture!.rowsJSON)).not.toThrow();
    }

    // Regenerable v17 stores are deleted WITHOUT capture.
    expect(byStore.has(V18_REGENERABLE_STORE)).toBe(false);

    // JSON-recoverable content: the v18 annotation row survives verbatim …
    const annotations = JSON.parse(byStore.get('user_annotations')!.rowsJSON);
    expect(annotations).toEqual([...v18UserRows.user_annotations]);

    // … and binary fields are ELIDED to a descriptor (never crash, never
    // bloat): the v17 books row's ArrayBuffer cover becomes a marker.
    const books = JSON.parse(byStore.get('books')!.rowsJSON);
    expect(books).toHaveLength(1);
    expect(books[0].title).toBe('Legacy Book');
    expect(books[0].coverBlob).toEqual({ __binary: 'ArrayBuffer', byteLength: 4 });
  });

  it('preserves the static rows and appends schemaHistory {from:18,to:25}', async () => {
    await buildV18Fixture();
    const db = await getConnection();

    const manifest = await db.get('static_manifests', 'bk-1');
    expect(manifest).toEqual(v18StaticRows.manifest);
    expect(await db.get('static_resources', 'bk-1')).toEqual(v18StaticRows.resource);
    expect(await db.get('static_structure', 'bk-1')).toEqual(v18StaticRows.structure);

    const history = await getSchemaHistory(db as never);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ from: 18, to: DB_VERSION });
  });
});

describe('M.3 the recovery snapshot is size-capped', () => {
  it('marks truncated, captures what fits, and never blocks the upgrade', async () => {
    // 3 synthetic annotation rows of ~cap/2 characters each (~1.5× the cap
    // total) on top of the regular fixture rows.
    await buildV18Fixture({
      oversizedAnnotations: { count: 3, payloadChars: LEGACY_RECOVERY_SIZE_CAP_BYTES / 2 },
    });
    const db = await getConnection();

    // The upgrade completed and the deletion loop still ran.
    expect(db.version).toBe(DB_VERSION);
    expect(Array.from(db.objectStoreNames).sort()).toEqual(CURRENT_STORE_SET);

    const record = (await db.get(
      'app_metadata',
      APP_METADATA_KEYS.legacyRecoveryV25,
    )) as LegacyRecoveryRecord;
    expect(record.truncated).toBe(true);

    const annotations = record.stores.find((s) => s.store === 'user_annotations')!;
    expect(annotations.rowCount).toBe(v18UserRows.user_annotations.length + 3);
    expect(annotations.capturedCount).toBeLessThan(annotations.rowCount);
    // What WAS captured is still valid JSON.
    expect(() => JSON.parse(annotations.rowsJSON)).not.toThrow();
  });
});

describe('M.4 fresh create', () => {
  it('records schemaHistory from 0 on a brand-new profile', async () => {
    const db = await getConnection();
    expect(db.version).toBe(DB_VERSION);
    const history = await getSchemaHistory(db as never);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ from: 0, to: DB_VERSION });
  });
});

describe('M.5 multi-tab v24 → v25 upgrade (the shipping two-tab scenario)', () => {
  it('lets the v25 open complete once the v24 holder closes on versionchange', async () => {
    await buildV24Fixture();

    let holderSawBlocking = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let holder: IDBPDatabase<any> | null = null;
    holder = await openDB(DB_NAME, 24, {
      blocking() {
        // The well-behaved old tab: close so the new version can proceed
        // (in production, connection.ts does exactly this and the app
        // prompts a reload — connection.test.ts pins that wiring).
        holderSawBlocking = true;
        holder?.close();
      },
    });

    const db = await getConnection();
    expect(db.version).toBe(DB_VERSION);
    expect(holderSawBlocking).toBe(true);

    // The upgrade actually ran (not just an open): history was appended.
    const history = await getSchemaHistory(db as never);
    expect(history[0]).toMatchObject({ from: 24, to: DB_VERSION });
  });
});

describe('M.6 post-open idle size backfill (v25 step 3)', () => {
  it('stamps size on pre-v25 rows once, preserving every other field', async () => {
    await buildV24Fixture();
    const db = await getConnection();

    const stamped = await audioCache.backfillSizesOnce();
    expect(stamped).toBe(1); // only seg-legacy lacked `size`

    const legacy = await db.get('cache_audio_blobs', 'seg-legacy');
    expect(legacy).toEqual({ ...v24Rows.legacyAudio, size: v24Rows.legacyAudio.audio.byteLength });
    // The legacy alignmentData field name survives the backfill untouched —
    // the read-shim (not the backfill) owns its normalization.
    expect(legacy!.alignmentData).toEqual([...v24Rows.legacyAudio.alignmentData]);

    // Modern rows are untouched.
    expect(await db.get('cache_audio_blobs', 'seg-modern')).toEqual(v24Rows.modernAudio);

    // Completion flag set; a second run is a no-op.
    expect(await db.get('app_metadata', APP_METADATA_KEYS.audioSizeBackfillV25)).toBe(true);
    expect(await audioCache.backfillSizesOnce()).toBe(0);
  });
});

describe('M.7 v26 search-text store (Phase 7 §F — additive, cache-domain)', () => {
  it('creates an EMPTY cache_search_text store on upgrade from v24 without touching data', async () => {
    await buildV24Fixture();
    const db = await getConnection();

    expect(Array.from(db.objectStoreNames)).toContain('cache_search_text');
    expect(await db.count('cache_search_text')).toBe(0);
    // Adjacent cache data is untouched by the additive step.
    expect(await db.get('cache_tts_preparation', v24Rows.ttsPrep.id)).toEqual(v24Rows.ttsPrep);
  });

  it('creates the store on fresh installs and keys rows by bookId', async () => {
    const db = await getConnection();
    const tx = db.transaction('cache_search_text');
    expect(tx.store.keyPath).toBe('bookId');
    await tx.done;
  });
});

describe('M.8 v27 embedding stores (Increment B — additive, cache-domain)', () => {
  it('creates EMPTY cache_embeddings + cache_embed_jobs on upgrade from v24 without touching data', async () => {
    await buildV24Fixture();
    const db = await getConnection();

    expect(Array.from(db.objectStoreNames)).toContain('cache_embeddings');
    expect(Array.from(db.objectStoreNames)).toContain('cache_embed_jobs');
    expect(await db.count('cache_embeddings')).toBe(0);
    expect(await db.count('cache_embed_jobs')).toBe(0);

    // Both are keyed by bookId.
    const embTx = db.transaction('cache_embeddings');
    expect(embTx.store.keyPath).toBe('bookId');
    await embTx.done;
    const jobTx = db.transaction('cache_embed_jobs');
    expect(jobTx.store.keyPath).toBe('bookId');
    await jobTx.done;

    // Adjacent cache data is untouched by the additive step.
    expect(await db.get('cache_tts_preparation', v24Rows.ttsPrep.id)).toEqual(v24Rows.ttsPrep);
    expect(await db.get('cache_search_text', 'bk-1')).toBeUndefined();
    expect(await db.get('cache_render_metrics', 'bk-1')).toEqual(v24Rows.renderMetrics);
  });

  it('creates both stores on fresh installs and keys rows by bookId', async () => {
    const db = await getConnection();

    const embTx = db.transaction('cache_embeddings');
    expect(embTx.store.keyPath).toBe('bookId');
    await embTx.done;
    const jobTx = db.transaction('cache_embed_jobs');
    expect(jobTx.store.keyPath).toBe('bookId');
    await jobTx.done;
  });
});

describe('M.9 v28 abandons legacy embedding vectors (model switch 001 → 2)', () => {
  it('clears cache_embeddings + cache_embed_jobs on upgrade, leaving other data intact', async () => {
    // Seed a v27 DB carrying legacy -001 vectors + an unrelated static row,
    // then let getConnection() upgrade it to v28.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v27: IDBPDatabase<any> = await openDB(DB_NAME, 27, {
      upgrade(db) {
        for (const name of ['cache_embeddings', 'cache_embed_jobs', 'static_manifests']) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name, { keyPath: 'bookId' });
          }
        }
      },
    });
    await v27.put('cache_embeddings', {
      bookId: 'bk-1',
      model: 'gemini-embedding-001',
      dims: 768,
      quant: 'int8-pervec',
      extractionVersion: 1,
      sections: [],
    });
    await v27.put('cache_embed_jobs', {
      bookId: 'bk-1',
      extractionVersion: 1,
      sections: [],
      updatedAt: 0,
    });
    await v27.put('static_manifests', { bookId: 'bk-keep', title: 'Keep me' });
    v27.close();

    const db = await getConnection();
    expect(db.version).toBe(DB_VERSION);

    // The legacy -001 vectors are gone (bytes reclaimed at upgrade) …
    expect(await db.count('cache_embeddings')).toBe(0);
    expect(await db.count('cache_embed_jobs')).toBe(0);
    // … but unrelated data survives the bump.
    expect(await db.get('static_manifests', 'bk-keep')).toMatchObject({ bookId: 'bk-keep' });

    // schemaHistory records the 27 → 28 step.
    const history = await getSchemaHistory(db as never);
    expect(history.at(-1)).toMatchObject({ from: 27, to: DB_VERSION });
  });
});

describe('M.10 v32 book index + checkpoint trigger index (large-library boot — additive)', () => {
  it('creates an EMPTY cache_book_index on upgrade from v24 without touching the manifests', async () => {
    await buildV24Fixture();
    const db = await getConnection();

    expect(Array.from(db.objectStoreNames)).toContain('cache_book_index');
    // Nothing is copied inside the versionchange transaction.
    expect(await db.count('cache_book_index')).toBe(0);
    const manifest = await db.get('static_manifests', 'bk-1');
    expect(manifest).toEqual(v24Rows.manifest);
    expect(toBytes(manifest!.coverBlob as ArrayBuffer)).toEqual(toBytes(v24Rows.manifest.coverBlob));

    const history = await getSchemaHistory(db as never);
    expect(history.at(-1)).toMatchObject({ from: 24, to: DB_VERSION });
  });

  it('the first index read after the upgrade rebuilds the rows from the manifests', async () => {
    await buildV24Fixture();
    const db = await getConnection();

    const [entry] = await bookContent.getBookIndexBulk(['bk-1']);

    const { coverBlob: _cover, ...lean } = v24Rows.manifest;
    expect(entry).toEqual({ row: { ...lean, hasCover: true }, hasResource: true });
    // …and persists them, cover-less.
    expect(await db.get('cache_book_index', 'bk-1')).toEqual({ ...lean, hasCover: true });
  });

  it('indexes EXISTING checkpoints by [trigger, timestamp] without rewriting them', async () => {
    await buildV24Fixture();
    const db = await getConnection();

    const tx = db.transaction('checkpoints');
    expect(Array.from(tx.store.indexNames).sort()).toEqual(['by_timestamp', 'by_trigger_timestamp']);
    expect(tx.store.index('by_trigger_timestamp').keyPath).toEqual(['trigger', 'timestamp']);
    await tx.done;

    // The pre-existing row is untouched and reachable through the new index.
    expect(await db.get('checkpoints', 1)).toEqual({ id: 1, ...v24Rows.checkpoint });
    expect(await checkpoints.latestTimestampByTrigger(v24Rows.checkpoint.trigger)).toBe(
      v24Rows.checkpoint.timestamp,
    );
    expect(await checkpoints.latestTimestampByTrigger('no-such-trigger')).toBeUndefined();
  });

  it('upgrades a populated v31 database in place', async () => {
    // A v31 DB as shipped: the stores v32 reads from, no book index, and
    // checkpoints carrying only the by_timestamp index.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v31: IDBPDatabase<any> = await openDB(DB_NAME, 31, {
      upgrade(db) {
        db.createObjectStore('static_manifests', { keyPath: 'bookId' });
        const cp = db.createObjectStore('checkpoints', { keyPath: 'id', autoIncrement: true });
        cp.createIndex('by_timestamp', 'timestamp');
      },
    });
    const blob = new Uint8Array([1, 2, 3]);
    await v31.put('static_manifests', { bookId: 'bk-keep', title: 'Keep me' });
    await v31.add('checkpoints', { timestamp: 100, trigger: 'pre-sync', blob, size: 1 });
    await v31.add('checkpoints', { timestamp: 300, trigger: 'pre-sync', blob, size: 1 });
    await v31.add('checkpoints', { timestamp: 200, trigger: 'pre-migration', blob, size: 1, protected: true });
    v31.close();

    const db = await getConnection();
    expect(db.version).toBe(DB_VERSION);
    expect(Array.from(db.objectStoreNames)).toContain('cache_book_index');

    expect(await db.count('checkpoints')).toBe(3);
    expect(await db.get('checkpoints', 3)).toEqual({
      id: 3, timestamp: 200, trigger: 'pre-migration', blob, size: 1, protected: true,
    });
    expect(await checkpoints.latestTimestampByTrigger('pre-sync')).toBe(300);
    expect(await checkpoints.idsByTriggerOlderThan('pre-sync', 300)).toEqual([1]);
    expect(await checkpoints.idsByTriggerOlderThan('pre-migration', 250)).toEqual([3]);
    expect(await db.get('static_manifests', 'bk-keep')).toMatchObject({ bookId: 'bk-keep' });

    const history = await getSchemaHistory(db as never);
    expect(history.at(-1)).toMatchObject({ from: 31, to: DB_VERSION });
  });

  it('creates both on fresh installs', async () => {
    const db = await getConnection();
    const index = db.transaction('cache_book_index');
    expect(index.store.keyPath).toBe('bookId');
    await index.done;
    const cp = db.transaction('checkpoints');
    expect(Array.from(cp.store.indexNames)).toContain('by_trigger_timestamp');
    await cp.done;
  });
});
