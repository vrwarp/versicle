import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Y from 'yjs';
import { createStore } from 'zustand/vanilla';
import yjsMiddleware from 'zustand-middleware-yjs';
import {
  CRDT_MIGRATIONS,
  MIGRATION_ORIGIN,
  MigrationError,
  readDocSchemaVersion,
  runCrdtMigrations,
  runCrdtMigrationsOnDoc,
  __resetCrdtMigrationsForTests,
} from '@app/migrations';
import { CURRENT_SCHEMA_VERSION } from '@store/yjs-provider';
import { readUpdateSchemaVersion } from '@domains/sync/core/quarantine';
import { ProviderConnection } from '@domains/sync/core/ProviderConnection';
import { getSyncEventBus } from '@domains/sync/events';
import type { SyncBackend, SyncConnection } from '@domains/sync/backend/SyncBackend';
import { DEVICE_A, DEVICE_B, BOOK_EN, BOOK_CJK } from '@test/fixtures/ydoc/seed';

/**
 * Migration coordinator suite (phase2-fork-surgery.md §5, contract cases
 * F.2/F.3 plus the coordinator invariants):
 *
 *  - F.3 fixture matrix: v1/v2/v4/v5/v6/v7/v8/v9 → v10 terminate in
 *    canonically-equal doc JSON; re-running is a no-op; two clients
 *    migrating concurrently converge (determinism + LWW).
 *  - F.2 two-client quarantine (program rule 6 — one case per bump): a
 *    pre-bump stack receiving a migrated doc fires onObsolete(version)
 *    BEFORE any store patch, halts outbound, and the known D5 residual
 *    (Y-level merge already happened on unguarded maps) is pinned. Four
 *    standing pairings: v5-vs-v6, v6-vs-v7, v7-vs-v8, v8-vs-v9, v9-vs-v10 —
 *    where the enforcement layer CHANGES: the v9 bump retired the
 *    library.__schemaVersion dual write, so the middleware per-map pill
 *    stays silent by design and the doc-level meta layers own the
 *    quarantine (both halves pinned).
 *  - Coordinator invariants: no double-apply, failure → MigrationError with
 *    the pre-migration checkpoint id, atomic transactional bump, idempotent
 *    re-run after success.
 */

// vitest's jsdom environment rewrites import.meta.url to a non-file URL;
// resolve from the repo root instead (vitest always runs from it).
const fixtureDir = join(process.cwd(), 'src', 'test', 'fixtures', 'ydoc');

const loadDoc = (era: 1 | 2 | 4 | 5 | 6 | 7 | 8 | 9): Y.Doc => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(readFileSync(join(fixtureDir, `v${era}.update.bin`))));
  return doc;
};

const drain = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Stub checkpoint factory; optionally records the doc bytes at call time. */
const stubCheckpoint =
  (id: number, capture?: (snapshot: Uint8Array) => void) =>
  (doc: Y.Doc) =>
  (): Promise<number> => {
    capture?.(Y.encodeStateAsUpdate(doc));
    return Promise.resolve(id);
  };

/**
 * Canonical full-doc JSON: every top-level shared map, sorted by name.
 * Empty maps are skipped — instantiating a root type (e.g. the version
 * read touching `meta`) is not a data change.
 */
const docJson = (doc: Y.Doc): Record<string, unknown> => {
  const json: Record<string, unknown> = {};
  for (const key of [...doc.share.keys()].sort()) {
    const map = doc.getMap(key);
    if (map.size > 0) json[key] = map.toJSON();
  }
  return json;
};

const migrate = (doc: Y.Doc, checkpointId = 1, options: { targetVersion?: number } = {}) =>
  runCrdtMigrationsOnDoc(doc, {
    createCheckpoint: stubCheckpoint(checkpointId)(doc),
    ...options,
  });

afterEach(() => {
  __resetCrdtMigrationsForTests();
});

// ─── F.3: fixture migration matrix ───────────────────────────────────────────

describe('F.3 migration matrix — committed era fixtures → v10', () => {
  const eras = [1, 2, 4, 5, 6, 7, 8, 9] as const;

  it.each(eras)('v%i → v10: post-migration invariants hold', async (era) => {
    const doc = loadDoc(era);
    const result = await migrate(doc, 8);

    expect(result).toEqual({ status: 'migrated', from: era, to: 10, checkpointId: 8 });

    // meta is the sole version authority from v9 on; the library stamp is
    // FROZEN at 8 (the last dual-written bump) as the pre-meta-era
    // poison-pill tripwire — never deleted, never advanced.
    expect(doc.getMap('meta').get('schemaVersion')).toBe(10);
    expect(doc.getMap('library').get('__schemaVersion')).toBe(8);
    expect(readDocSchemaVersion(doc)).toBe(10);

    // v6 scope 1: the residual popover key is gone; annotations intact.
    expect(doc.getMap('annotations').has('popover')).toBe(false);
    const annotations = doc.getMap('annotations').get('annotations') as Y.Map<unknown>;
    expect([...annotations.keys()].sort()).toEqual([
      'fixture-annotation-1',
      'fixture-annotation-2',
    ]);

    // v6 scope 2: preferences folded to one keyed map…
    const folded = doc.getMap('preferences');
    expect([...folded.keys()].sort()).toEqual([DEVICE_A, DEVICE_B]);
    const foldedA = (folded.get(DEVICE_A) as Y.Map<unknown>).toJSON();
    expect(foldedA['fontFamily']).toBe('Literata');
    const foldedB = (folded.get(DEVICE_B) as Y.Map<unknown>).toJSON();
    expect(foldedB['fontFamily']).toBe('Bookerly');
    // …with fontProfiles present for every era (v4→v5 backfill, or doc value).
    expect(foldedA['fontProfiles']).toEqual({
      en: { fontSize: 100, lineHeight: 1.5 },
      zh: { fontSize: 120, lineHeight: 1.8 },
    });

    // v9 scope 1: the legacy per-device husks are EMPTIED (v6 copied
    // without clearing; the fleet-quarantine chain finally made the clear
    // safe — see clearHusksAndRetireDualWrite). The top-level shares
    // themselves are permanent Y.Doc structure and remain, contentless.
    for (const device of [DEVICE_A, DEVICE_B]) {
      expect(doc.getMap(`preferences/${device}`).size).toBe(0);
    }

    // v9 scope 3: the de-synced activeContext key (route state, not synced)
    // is pruned from every folded device map; nothing else was touched.
    expect('activeContext' in foldedA).toBe(false);
    expect('activeContext' in foldedB).toBe(false);

    // v1→v2 prune: the corrupt session is gone, valid sessions retained.
    const progress = doc.getMap('progress').toJSON() as {
      progress: Record<string, Record<string, { readingSessions: { startTime: unknown }[] }>>;
    };
    expect(progress.progress[BOOK_EN][DEVICE_A].readingSessions).toHaveLength(1);
    expect(progress.progress[BOOK_EN][DEVICE_A].readingSessions[0].startTime).toBeTypeOf('number');
    expect(progress.progress[BOOK_EN][DEVICE_B].readingSessions).toHaveLength(1);

    // Inventory survives, including the CJK title through the Y.Text eras.
    const books = (doc.getMap('library').toJSON() as {
      books: Record<string, { title: string }>;
    }).books;
    expect(books[BOOK_EN].title).toBe("Alice's Adventures in Wonderland");
    expect(books[BOOK_CJK].title).toBe('紅樓夢');

    // v7 scope: vocabulary keys CANONICALIZED to simplified, timestamps
    // preserved; the era-6 fixture's 紅(T0)/红(T1) duplicate pair merged
    // with min-timestamp semantics (min = T0 — equal to the older eras'
    // migrated 紅 timestamp, so all eras stay canonically equal). Book
    // TITLES are untouched: only vocabulary keys canonicalize.
    const vocab = (doc.getMap('vocabulary').toJSON() as {
      knownCharacters: Record<string, number>;
    }).knownCharacters;
    expect(vocab).toEqual({ 红: 1740000000000, 楼: 1740000600000, 梦: 1740001200000 });

    // v8 scope: the one-time reading-list bookId FK link —
    // exact filename↔sourceFilename join first ('alice.epub' links even
    // though its TITLE differs from the inventory's), fuzzy title+author
    // join second (the renamed 紅樓夢 copy), orphans left alone. Works
    // identically from the Y.Text eras (v1/v2): the linker unwraps Y.Text
    // values, since pure bumps never rewrote pre-v4 string encodings.
    const entries = (doc.getMap('reading-list').toJSON() as {
      entries: Record<string, { bookId?: string; title: string }>;
    }).entries;
    expect(entries['alice.epub'].bookId).toBe(BOOK_EN);
    expect(entries['hong-lou-meng (1).epub'].bookId).toBe(BOOK_CJK);
    expect(entries['frankenstein.epub'].bookId).toBeUndefined();
    expect(entries['alice.epub'].title).toBe('Alice in Wonderland'); // additive: nothing else touched

    // v10 scope: the finish-date backfill dates only entries that are Read.
    // None in the shared set is, so no entry gains a `finishedAt` (the
    // backfill's own cases live in src/app/migrations.finishDates.test.ts).
    expect(Object.values(entries).some((entry) => 'finishedAt' in entry)).toBe(false);
  });

  it('all eras terminate in canonically-equal doc JSON', async () => {
    const terminal: Record<string, unknown>[] = [];
    for (const era of eras) {
      const doc = loadDoc(era);
      await migrate(doc);
      terminal.push(docJson(doc));
    }
    for (let i = 1; i < terminal.length; i++) {
      expect(terminal[i]).toEqual(terminal[0]);
    }
  });

  it.each(eras)('v%i: re-running the coordinator is a no-op (idempotence)', async (era) => {
    const doc = loadDoc(era);
    await migrate(doc);
    const after = docJson(doc);

    const checkpointAgain = vi.fn();
    const second = await runCrdtMigrationsOnDoc(doc, {
      createCheckpoint: (trigger) => {
        checkpointAgain(trigger);
        return Promise.resolve(99);
      },
    });
    expect(second.status).toBe('noop');
    expect(second.from).toBe(10);
    expect(checkpointAgain).not.toHaveBeenCalled(); // no checkpoint on a no-op
    expect(docJson(doc)).toEqual(after);
  });

  it('two clients migrating concurrently converge (determinism + LWW)', async () => {
    const docA = loadDoc(5);
    const docB = loadDoc(5);

    // Both clients run the full chain independently, then exchange updates.
    await migrate(docA, 1);
    await migrate(docB, 2);
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
    Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB));

    expect(docJson(docA)).toEqual(docJson(docB));
    expect(docA.getMap('annotations').has('popover')).toBe(false);
    expect([...docA.getMap('preferences').keys()].sort()).toEqual([DEVICE_A, DEVICE_B]);
    // v7 ran in both clients concurrently: canonical keys, converged.
    expect(
      [...(docA.getMap('vocabulary').get('knownCharacters') as Y.Map<unknown>).keys()].sort(),
    ).toEqual(['梦', '楼', '红'].sort());
    // v8 ran in both clients concurrently: identical FK on both replicas.
    const entriesA = (docA.getMap('reading-list').get('entries') as Y.Map<Y.Map<unknown>>);
    expect(entriesA.get('alice.epub')?.get('bookId')).toBe(BOOK_EN);
    // v9 ran in both clients concurrently: husks cleared, prune converged.
    expect(docA.getMap(`preferences/${DEVICE_A}`).size).toBe(0);
    expect((docA.getMap('preferences').get(DEVICE_A) as Y.Map<unknown>).has('activeContext')).toBe(false);
    expect(readDocSchemaVersion(docA)).toBe(10);
  });

  it('v1 + v5 clients: staggered-era migrations merge to the same terminal state', async () => {
    // The v1 fixture and v5 fixture are era snapshots of the SAME seed; a
    // fleet where one device migrates from each era must still converge.
    const docOld = loadDoc(1);
    const docNew = loadDoc(5);
    await migrate(docOld);
    await migrate(docNew);
    Y.applyUpdate(docOld, Y.encodeStateAsUpdate(docNew));
    Y.applyUpdate(docNew, Y.encodeStateAsUpdate(docOld));
    expect(docJson(docOld)).toEqual(docJson(docNew));
  });
});

// ─── Coordinator invariants ──────────────────────────────────────────────────

describe('coordinator invariants', () => {
  it('no-op on an up-to-date doc: no checkpoint, no writes', async () => {
    const doc = loadDoc(5);
    // meta is the version authority post-v9 (the library stamp froze at 8).
    doc.getMap('meta').set('schemaVersion', CURRENT_SCHEMA_VERSION);
    const before = docJson(doc);

    const checkpoint = vi.fn();
    const result = await runCrdtMigrationsOnDoc(doc, {
      createCheckpoint: (trigger) => {
        checkpoint(trigger);
        return Promise.resolve(1);
      },
    });

    expect(result.status).toBe('noop');
    expect(checkpoint).not.toHaveBeenCalled();
    expect(docJson(doc)).toEqual(before);
  });

  it('no-op on a doc from the future (quarantine belongs to the middleware, not the coordinator)', async () => {
    const doc = loadDoc(5);
    doc.getMap('library').set('__schemaVersion', CURRENT_SCHEMA_VERSION + 1);
    const before = docJson(doc);

    const result = await migrate(doc);
    expect(result.status).toBe('noop');
    expect(docJson(doc)).toEqual(before);
  });

  it('no-op on a fresh empty doc: version follows data (no premature stamp, no checkpoint)', async () => {
    const doc = new Y.Doc();
    const checkpoint = vi.fn();
    const result = await runCrdtMigrationsOnDoc(doc, {
      createCheckpoint: (trigger) => {
        checkpoint(trigger);
        return Promise.resolve(1);
      },
    });

    expect(result.status).toBe('noop');
    expect(checkpoint).not.toHaveBeenCalled();
    // Stamping an empty doc would mark later-merging cloud data as already
    // migrated; the doc must stay byte-empty.
    expect(Y.encodeStateAsUpdate(doc).byteLength).toBeLessThanOrEqual(2);
  });

  it('takes the protected pre-migration checkpoint BEFORE the first transform', async () => {
    const doc = loadDoc(5);
    const original = Y.encodeStateAsUpdate(doc);

    let snapshot: Uint8Array | undefined;
    let trigger: string | undefined;
    const result = await runCrdtMigrationsOnDoc(doc, {
      createCheckpoint: (t) => {
        trigger = t;
        snapshot = Y.encodeStateAsUpdate(doc);
        return Promise.resolve(42);
      },
    });

    expect(result.checkpointId).toBe(42);
    expect(trigger).toBe(`pre-crdt-migration-v${CURRENT_SCHEMA_VERSION}`);
    // The bytes captured at checkpoint time are the PRE-migration doc:
    // restoring them yields the original v5 state, popover and all.
    expect(snapshot).toEqual(original);
    const restored = new Y.Doc();
    Y.applyUpdate(restored, snapshot!);
    expect(restored.getMap('annotations').has('popover')).toBe(true);
    expect(restored.getMap('library').get('__schemaVersion')).toBe(5);
  });

  it('checkpoint failure aborts the run before any change', async () => {
    const doc = loadDoc(5);
    const before = docJson(doc);

    await expect(
      runCrdtMigrationsOnDoc(doc, {
        createCheckpoint: () => Promise.reject(new Error('idb exploded')),
      }),
    ).rejects.toMatchObject({
      name: 'MigrationError',
      code: 'SYNC_MIGRATION_FAILED',
      checkpointId: undefined,
    });
    expect(docJson(doc)).toEqual(before);
  });

  it('a failing step surfaces MigrationError with the checkpoint id; the bump is never applied', async () => {
    const doc = loadDoc(5);

    const failure = await runCrdtMigrationsOnDoc(doc, {
      createCheckpoint: stubCheckpoint(77)(doc),
      steps: [
        {
          from: 5,
          to: 6,
          migrate: () => {
            throw new Error('boom');
          },
        },
      ],
    }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(MigrationError);
    const migrationError = failure as MigrationError;
    expect(migrationError.checkpointId).toBe(77);
    expect(migrationError.code).toBe('SYNC_MIGRATION_FAILED');
    expect(migrationError.message).toContain('#77');

    // Transform and bump are one transaction: the throw means no bump, so a
    // re-run (after the cause is fixed) picks up from the same version.
    expect(readDocSchemaVersion(doc)).toBe(5);
    const recovery = await migrate(doc);
    expect(recovery).toMatchObject({ status: 'migrated', from: 5, to: 10 });
  });

  it('a version gap fails loudly (no silent skip)', async () => {
    const doc = loadDoc(1);
    await expect(
      runCrdtMigrationsOnDoc(doc, {
        createCheckpoint: stubCheckpoint(5)(doc),
        steps: CRDT_MIGRATIONS.filter((step) => step.from !== 2 && step.from !== 3),
      }),
    ).rejects.toMatchObject({ name: 'MigrationError', checkpointId: 5 });
  });

  it('each step is ONE transaction: transform + bump arrive atomically, tagged MIGRATION_ORIGIN', async () => {
    const doc = loadDoc(5);
    const origins: unknown[] = [];
    let popoverGoneWhenBumped = false;
    doc.on('afterTransaction', (transaction: Y.Transaction) => {
      if (transaction.origin === undefined || transaction.local === false) return;
      origins.push(transaction.origin);
    });
    doc.getMap('library').observe(() => {
      // The instant the bump lands, the same transaction must already have
      // removed the popover key — observers can never see one without the other.
      popoverGoneWhenBumped = !doc.getMap('annotations').has('popover');
    });

    await migrate(doc);

    // The v5 fixture needs five steps (5→6, 6→7, 7→8, 8→9, 9→10) → exactly
    // five transactions, each carrying its transform + bump atomically
    // (dual bump through v8; meta-only from v9).
    expect(origins).toEqual([
      MIGRATION_ORIGIN,
      MIGRATION_ORIGIN,
      MIGRATION_ORIGIN,
      MIGRATION_ORIGIN,
      MIGRATION_ORIGIN,
    ]);
    expect(popoverGoneWhenBumped).toBe(true);
  });

  it('the v9 and v10 steps never touch the library map: the dual write is retired, the stamp frozen at 8', async () => {
    const doc = loadDoc(8);
    let libraryEvents = 0;
    doc.getMap('library').observeDeep(() => {
      libraryEvents += 1;
    });

    await migrate(doc);

    // Zero library transactions across the whole v8 → v10 run: the frozen
    // stamp is untouched residue, not a rewrite — clients that predate the
    // doc-level meta layers keep their poison-pill tripwire (8 > v≤7) and
    // v8-era clients are caught by those meta layers (the F.2 v9 case pins
    // both halves).
    expect(libraryEvents).toBe(0);
    expect(doc.getMap('library').get('__schemaVersion')).toBe(8);
    expect(doc.getMap('meta').get('schemaVersion')).toBe(10);
  });

  it('runCrdtMigrations() runs once per tab: repeated calls share the same promise', async () => {
    __resetCrdtMigrationsForTests();
    const first = runCrdtMigrations();
    const second = runCrdtMigrations();
    expect(second).toBe(first);
    // The app singleton doc is empty in this suite → noop (and therefore no
    // CheckpointService traffic).
    await expect(first).resolves.toMatchObject({ status: 'noop' });

    __resetCrdtMigrationsForTests();
    expect(runCrdtMigrations()).not.toBe(first);
  });
});

// ─── F.2: two-client quarantine (vitest level) ───────────────────────────────

describe('F.2 two-client quarantine — v5 stack vs migrated v6 doc', () => {
  interface LibraryMirror {
    __schemaVersion: number;
    books: Record<string, { title: string }>;
    setBooks: (books: Record<string, { title: string }>) => void;
  }
  interface AnnotationsMirror {
    annotations: Record<string, unknown>;
  }

  it('onObsolete(6) fires before any store patch; outbound halts; D5 residual pinned', async () => {
    // Client A: the (then-)current stack migrates a v5 doc to v6. Pinned at
    // targetVersion 6 — this case documents the v6-era quarantine; the v7
    // pairing has its own describe below (program rule 6 is standing).
    const docA = loadDoc(5);
    await migrate(docA, 1, { targetVersion: 6 });
    const v6Update = Y.encodeStateAsUpdate(docA);

    // Client B: a v5-era stack — middleware configured schemaVersion: 5 —
    // hydrated from its own copy of the v5 doc.
    const docB = loadDoc(5);
    let versionInStateWhenObsoleteFired: number | undefined;
    const onObsolete = vi.fn(() => {
      versionInStateWhenObsoleteFired = libraryB.getState().__schemaVersion;
    });
    const libraryB = createStore<LibraryMirror>()(
      yjsMiddleware(
        docB,
        'library',
        (set) => ({
          __schemaVersion: 1,
          books: {},
          setBooks: (books) => set({ books }),
        }),
        { disableYText: true, schemaVersion: 5, onObsolete },
      ),
    );
    const annotationsObsolete = vi.fn();
    const annotationsB = createStore<AnnotationsMirror>()(
      yjsMiddleware(docB, 'annotations', () => ({ annotations: {} }), {
        disableYText: true,
        schemaVersion: 5,
        onObsolete: annotationsObsolete,
      }),
    );
    await drain();

    // Pre-quarantine: B hydrated the v5 doc (incl. the phantom popover key —
    // legacy middleware has no whitelist; pinned by fixtures-hydration).
    expect(libraryB.getState().__schemaVersion).toBe(5);
    expect(Object.keys(libraryB.getState().books)).toHaveLength(2);
    expect('popover' in (annotationsB.getState() as unknown as Record<string, unknown>)).toBe(true);

    // The v6 doc arrives (cloud merge / provider update).
    Y.applyUpdate(docB, v6Update);

    // Quarantine fired synchronously, with the incoming version, BEFORE any
    // store patch (state still showed v5 inside the callback).
    expect(onObsolete).toHaveBeenCalledTimes(1);
    expect(onObsolete).toHaveBeenCalledWith(6);
    expect(versionInStateWhenObsoleteFired).toBe(5);

    await drain();

    // The library store was never patched with v6 data…
    expect(libraryB.getState().__schemaVersion).toBe(5);
    expect(Object.keys(libraryB.getState().books)).toHaveLength(2);

    // …and outbound is permanently halted: local writes reach neither the
    // doc nor the wire.
    let updatesAfterQuarantine = 0;
    docB.on('update', () => {
      updatesAfterQuarantine += 1;
    });
    libraryB.getState().setBooks({});
    await drain();
    expect(updatesAfterQuarantine).toBe(0);
    expect((docB.getMap('library').get('books') as Y.Map<unknown>).size).toBe(2);

    // PINNED RESIDUAL (D5): at THIS layer the Y-level merge has already
    // happened — the local doc (and therefore y-idb) carries v6 data. That
    // stays true by design: the middleware pill cannot undo a CRDT merge.
    // The doc-level enforcement sits on top of it: the live `meta` observer
    // destroys the provider (zero further outbound), the heartbeat stops,
    // and the pre-attach/pre-apply gates lock BEFORE remote bytes reach the
    // live doc on the clean-sync/switch/reconnect paths — pinned in
    // src/domains/sync/core/SyncOrchestrator.quarantine.test.ts…
    expect(docB.getMap('library').get('__schemaVersion')).toBe(6);
    expect(docB.getMap('meta').get('schemaVersion')).toBe(6);
    expect(docB.getMap('annotations').has('popover')).toBe(false);
    // …and stores on maps WITHOUT a __schemaVersion key never quarantine:
    // the annotations mirror applied the v6 popover deletion to its state.
    expect(annotationsObsolete).not.toHaveBeenCalled();
    expect('popover' in (annotationsB.getState() as unknown as Record<string, unknown>)).toBe(false);
  });

  // Program rule 6 (standing): the Playwright two-client journey — client B
  // booted with a v5 schema override, client A migrating the v5 fixture over
  // the mock sync backend, ObsoleteLockView asserted (and persisting across
  // reload). It needs a `window.__versicleTest.overrideSchemaVersion` hook
  // feeding `defineSyncedStore`, which does not exist yet
  // (phase2-fork-surgery.md §5.4); until then the journey lives here as the
  // TODO for the emulator/nightly lane.
  it.todo(
    'Playwright journey (nightly lane): v5-overridden client locks (ObsoleteLockView) against a v6 workspace and stays locked across reload',
  );
});

// ─── F.2 (v7): two-client quarantine — v6 stack vs migrated v7 doc ──────────
// Program rule 6 is STANDING: every schema bump ships its own two-client
// upgrade test. v7 = the vocabulary simplified-key canonicalization.

describe('F.2 two-client quarantine — v6 stack vs migrated v7 doc', () => {
  interface LibraryMirror {
    __schemaVersion: number;
    books: Record<string, { title: string }>;
    setBooks: (books: Record<string, { title: string }>) => void;
  }
  interface VocabularyMirror {
    knownCharacters: Record<string, number>;
    mark: (char: string) => void;
  }

  it('onObsolete(7) fires before any store patch; outbound halts; Y-level vocab merge pinned', async () => {
    // Client A: a v7-era stack migrates a v6 doc (traditional keys + the
    // 紅/红 duplicate pair) to v7. Pinned at targetVersion 7 — this case
    // documents the v7-era quarantine; the v8 pairing has its own describe
    // below (program rule 6 is standing).
    const docA = loadDoc(6);
    await migrate(docA, 1, { targetVersion: 7 });
    const v7Update = Y.encodeStateAsUpdate(docA);

    // Client B: a v6-era stack — middleware configured schemaVersion: 6.
    const docB = loadDoc(6);
    let versionInStateWhenObsoleteFired: number | undefined;
    const onObsolete = vi.fn(() => {
      versionInStateWhenObsoleteFired = libraryB.getState().__schemaVersion;
    });
    const libraryB = createStore<LibraryMirror>()(
      yjsMiddleware(
        docB,
        'library',
        (set) => ({
          __schemaVersion: 1,
          books: {},
          setBooks: (books) => set({ books }),
        }),
        { disableYText: true, schemaVersion: 6, onObsolete },
      ),
    );
    const vocabularyB = createStore<VocabularyMirror>()(
      yjsMiddleware(
        docB,
        'vocabulary',
        (set) => ({
          knownCharacters: {},
          mark: (char) =>
            set((state) => ({ knownCharacters: { ...state.knownCharacters, [char]: 1 } })),
        }),
        { disableYText: true, schemaVersion: 6, onObsolete: vi.fn() },
      ),
    );
    await drain();

    // Pre-quarantine: B hydrated the v6 doc — traditional keys included.
    expect(libraryB.getState().__schemaVersion).toBe(6);
    expect(Object.keys(vocabularyB.getState().knownCharacters).sort()).toEqual(
      ['樓', '紅', '红', '夢'].sort(),
    );

    // The v7 doc arrives (cloud merge / provider update).
    Y.applyUpdate(docB, v7Update);

    // Quarantine fired synchronously, with the incoming version, BEFORE any
    // store patch (state still showed v6 inside the callback).
    expect(onObsolete).toHaveBeenCalledTimes(1);
    expect(onObsolete).toHaveBeenCalledWith(7);
    expect(versionInStateWhenObsoleteFired).toBe(6);

    await drain();

    // The library store was never patched with v7 data…
    expect(libraryB.getState().__schemaVersion).toBe(6);

    // …and the GUARDED store's outbound is permanently halted: a library
    // write reaches neither the doc nor the wire.
    let libraryUpdatesAfterQuarantine = 0;
    const countLibrary = () => {
      libraryUpdatesAfterQuarantine += 1;
    };
    docB.on('update', countLibrary);
    libraryB.getState().setBooks({});
    await drain();
    expect(libraryUpdatesAfterQuarantine).toBe(0);
    docB.off('update', countLibrary);

    // PINNED RESIDUAL (middleware tier, same shape as the v6 case): maps
    // WITHOUT a __schemaVersion key never quarantine — a v6 client's fresh
    // traditional-key write still lands in its LOCAL doc. What actually
    // stops it fleet-wide is the bump itself: handleObsoleteClient locks the
    // UI and the doc-level layers sever the provider (zero outbound), so
    // the local residual never reaches the v7 workspace — and if a stale
    // local copy later merges, any v7 client's read path suppresses the
    // traditional key (it canonicalizes the displayed char) even though the
    // doc key itself stays until a future sweep.
    vocabularyB.getState().mark('舊');
    await drain();
    expect(
      (docB.getMap('vocabulary').get('knownCharacters') as Y.Map<unknown>).has('舊'),
    ).toBe(true);

    // The Y-level merge has already happened — the local doc carries the
    // canonicalized v7 keys with the min-merged duplicate timestamp. The
    // middleware pill cannot undo a CRDT merge; the doc-level layers
    // gate the live sync paths.
    const mergedVocab = (
      docB.getMap('vocabulary').get('knownCharacters') as Y.Map<unknown>
    ).toJSON();
    expect(mergedVocab).toEqual({
      红: 1740000000000,
      楼: 1740000600000,
      梦: 1740001200000,
      舊: 1, // the residual local write pinned above
    });
    expect(docB.getMap('library').get('__schemaVersion')).toBe(7);
    expect(docB.getMap('meta').get('schemaVersion')).toBe(7);
  });
});

// ─── F.2 (v8): two-client quarantine — v7 stack vs migrated v8 doc ──────────
// Program rule 6 is STANDING: every schema bump ships its own two-client
// upgrade test. v8 = the reading-list bookId FK linker — and
// the pinned residual below is the EXACT hazard the bump exists for: a
// pre-v8 client's whole-entry rebuild drops the unknown `bookId` field.

describe('F.2 two-client quarantine — v7 stack vs migrated v8 doc', () => {
  interface LibraryMirror {
    __schemaVersion: number;
    books: Record<string, { title: string }>;
    setBooks: (books: Record<string, { title: string }>) => void;
  }
  interface ReadingListMirror {
    entries: Record<string, Record<string, unknown>>;
    upsertEntry: (entry: { filename: string }) => void;
  }

  it('onObsolete(8) fires before any store patch; outbound halts; the FK-dropping rebuild residual pinned', async () => {
    // Client A: a v8-era stack migrates the captured v7 doc to v8. Pinned
    // at targetVersion 8 — this case documents the v8-era quarantine; the
    // v9 pairing has its own describe below (program rule 6 is standing).
    const docA = loadDoc(7);
    await migrate(docA, 1, { targetVersion: 8 });
    const v8Update = Y.encodeStateAsUpdate(docA);

    // Client B: a v7-era stack — middleware configured schemaVersion: 7.
    const docB = loadDoc(7);
    let versionInStateWhenObsoleteFired: number | undefined;
    const onObsolete = vi.fn(() => {
      versionInStateWhenObsoleteFired = libraryB.getState().__schemaVersion;
    });
    const libraryB = createStore<LibraryMirror>()(
      yjsMiddleware(
        docB,
        'library',
        (set) => ({
          __schemaVersion: 1,
          books: {},
          setBooks: (books) => set({ books }),
        }),
        { disableYText: true, schemaVersion: 7, onObsolete },
      ),
    );
    const readingListB = createStore<ReadingListMirror>()(
      yjsMiddleware(
        docB,
        'reading-list',
        (set, get) => ({
          entries: {},
          // The pre-v8 edit shape (useReadingListStore.ts): a FRESH literal
          // replaces the whole entry — unknown fields do not survive.
          upsertEntry: (entry) =>
            set({
              entries: {
                ...get().entries,
                [entry.filename]: { filename: entry.filename, title: 'Rewritten', author: 'X', percentage: 0.5 },
              },
            }),
        }),
        { disableYText: true, schemaVersion: 7, onObsolete: vi.fn() },
      ),
    );
    await drain();

    // Pre-quarantine: B hydrated the v7 doc — three entries, none linked.
    expect(libraryB.getState().__schemaVersion).toBe(7);
    const entriesBefore = readingListB.getState().entries;
    expect(Object.keys(entriesBefore).sort()).toEqual(
      ['alice.epub', 'frankenstein.epub', 'hong-lou-meng (1).epub'].sort(),
    );
    expect(Object.values(entriesBefore).some((entry) => 'bookId' in entry)).toBe(false);

    // The v8 doc arrives (cloud merge / provider update).
    Y.applyUpdate(docB, v8Update);

    // Quarantine fired synchronously, with the incoming version, BEFORE any
    // store patch (state still showed v7 inside the callback).
    expect(onObsolete).toHaveBeenCalledTimes(1);
    expect(onObsolete).toHaveBeenCalledWith(8);
    expect(versionInStateWhenObsoleteFired).toBe(7);

    await drain();

    // The library store was never patched with v8 data…
    expect(libraryB.getState().__schemaVersion).toBe(7);

    // …and the GUARDED store's outbound is permanently halted: a library
    // write reaches neither the doc nor the wire.
    let libraryUpdatesAfterQuarantine = 0;
    const countLibrary = () => {
      libraryUpdatesAfterQuarantine += 1;
    };
    docB.on('update', countLibrary);
    libraryB.getState().setBooks({});
    await drain();
    expect(libraryUpdatesAfterQuarantine).toBe(0);
    docB.off('update', countLibrary);

    // The Y-level merge has already happened — B's LOCAL doc carries the
    // v8 links (exact, fuzzy, orphan untouched).
    const entriesY = docB.getMap('reading-list').get('entries') as Y.Map<Y.Map<unknown>>;
    expect(entriesY.get('alice.epub')?.get('bookId')).toBe(BOOK_EN);
    expect(entriesY.get('hong-lou-meng (1).epub')?.get('bookId')).toBe(BOOK_CJK);
    expect(entriesY.get('frankenstein.epub')?.get('bookId')).toBeUndefined();

    // PINNED RESIDUAL (middleware tier, same shape as the v6/v7 cases —
    // and THE reason v8 is a quarantining bump, not a plain data backfill):
    // the reading-list map carries no __schemaVersion key, so the v7
    // client's store never quarantines; its whole-entry rebuild lands in
    // its LOCAL doc and silently DROPS the freshly-linked bookId. What
    // stops this fleet-wide is the bump itself: handleObsoleteClient locks
    // the UI and the doc-level layers sever the provider (zero
    // outbound), so the dropped FK never reaches the v8 workspace.
    readingListB.getState().upsertEntry({ filename: 'alice.epub' });
    await drain();
    expect(entriesY.get('alice.epub')?.get('bookId')).toBeUndefined();
    expect(entriesY.get('alice.epub')?.get('title')).toBe('Rewritten');

    expect(docB.getMap('library').get('__schemaVersion')).toBe(8);
    expect(docB.getMap('meta').get('schemaVersion')).toBe(8);
  });
});

// ─── F.2 (v9): two-client quarantine — v8 stack vs migrated v9 doc ──────────
// Program rule 6 is STANDING: every schema bump ships its own two-client
// upgrade test. v9 = the husk-clear + dual-write-retirement bump, and
// the ENFORCEMENT LAYER CHANGES with it: the library stamp froze at 8, so a
// v8 client's middleware per-map pill is structurally blind to the v9 bump
// (8 ≤ 8 — pinned below as the designed delta, not a regression). What
// quarantines the v8 fleet is the doc-level machinery every v8-era build
// carries: the pre-apply scratch check on downloaded state and
// the live `meta` observer — both asserted here against the real
// ProviderConnection. This is exactly the N+1 verification documented on
// clearHusksAndRetireDualWrite: meta's write shipped at v6, its doc-level
// readers between the v6 and v7 releases, and no client that can pass the
// frozen library tripwire predates them.

describe('F.2 two-client quarantine — v8 stack vs migrated v9 doc', () => {
  interface LibraryMirror {
    __schemaVersion: number;
    books: Record<string, { title: string }>;
    setBooks: (books: Record<string, { title: string }>) => void;
  }

  it('the middleware pill stays silent (library frozen at 8); the P4 doc-level meta layers quarantine instead', async () => {
    // Client A: a v9 stack migrates the captured v8 doc to v9 (the target is
    // pinned: this pairing is about the v9 bump, whatever is current now).
    const docA = loadDoc(8);
    await migrate(docA, 1, { targetVersion: 9 });
    const v9Update = Y.encodeStateAsUpdate(docA);

    // §D5 layer 1 — the pre-apply scratch check: a downloaded v9 blob
    // proves its version on a throwaway doc BEFORE any byte reaches the
    // live doc. Every clean-sync/switch/reconnect path locks here first.
    expect(readUpdateSchemaVersion(v9Update)).toBe(9);

    // Client B: a v8-era stack — middleware configured schemaVersion: 8 —
    // hydrated from its own copy of the v8 doc, with the live `meta`
    // observer attached (ProviderConnection, currentSchemaVersion 8).
    const docB = loadDoc(8);
    const libraryObsolete = vi.fn();
    const libraryB = createStore<LibraryMirror>()(
      yjsMiddleware(
        docB,
        'library',
        (set) => ({
          __schemaVersion: 1,
          books: {},
          setBooks: (books) => set({ books }),
        }),
        { disableYText: true, schemaVersion: 8, onObsolete: libraryObsolete },
      ),
    );
    await drain();
    expect(libraryB.getState().__schemaVersion).toBe(8);

    const docLevelObsolete = vi.fn();
    const destroyed = vi.fn();
    const fakeConnection: SyncConnection = {
      on: () => undefined,
      off: () => undefined,
      destroy: destroyed,
    };
    const connection = new ProviderConnection({
      events: getSyncEventBus(),
      doc: () => docB,
      currentSchemaVersion: 8,
      onObsolete: docLevelObsolete,
      setStatus: () => undefined,
    });
    connection.attach(
      { connect: () => fakeConnection } as Pick<SyncBackend, 'connect'> as SyncBackend,
      'fixture-workspace',
      { maxWaitTimeMs: 100, maxUpdatesThreshold: 10 },
    );
    expect(docLevelObsolete).not.toHaveBeenCalled(); // a v8 doc attaches fine

    // The v9 doc arrives (cloud merge / provider update).
    Y.applyUpdate(docB, v9Update);

    // §D5 layer 2 — the live observer fired SYNCHRONOUSLY on the commit,
    // with the incoming version. (In production onObsolete is
    // handleObsoleteClient: UI lock + the `obsolete` bus event whose
    // subscriber severs this very connection and stops the heartbeat.)
    expect(docLevelObsolete).toHaveBeenCalledTimes(1);
    expect(docLevelObsolete).toHaveBeenCalledWith(9);

    // THE DESIGNED DELTA vs the v6/v7/v8 pairings: the per-map middleware
    // pill did NOT fire — the v9 bump never advanced library.__schemaVersion
    // (frozen at 8), so the store-tier pill is blind to it by construction.
    await drain();
    expect(libraryObsolete).not.toHaveBeenCalled();
    expect(libraryB.getState().__schemaVersion).toBe(8);

    // The Y-level merge residual (same shape as every pairing): B's LOCAL
    // doc already carries the v9 state — husks cleared, activeContext
    // pruned, meta at 9, library frozen at 8.
    expect(docB.getMap(`preferences/${DEVICE_A}`).size).toBe(0);
    expect(
      (docB.getMap('preferences').get(DEVICE_A) as Y.Map<unknown>).has('activeContext'),
    ).toBe(false);
    expect(docB.getMap('meta').get('schemaVersion')).toBe(9);
    expect(docB.getMap('library').get('__schemaVersion')).toBe(8);

    // Severing is the subscriber's job; the connection object still detaches
    // cleanly (and in production wireSyncEvents already destroyed it).
    connection.detach();
    expect(destroyed).toHaveBeenCalledTimes(1);
  });
});

// ─── F.2 (v10): two-client quarantine — v9 stack vs migrated v10 doc ────────
// Program rule 6 is STANDING: every schema bump ships its own two-client
// upgrade test. v10 = the reading-list finish date. Like v9 it is a
// meta-only bump (the library stamp stays frozen at 8), so the per-map
// middleware pill is blind to it by construction and the doc-level `meta`
// layers — carried by every build since before v7 — are what lock a v9
// client out. That lock is the point of the bump: a v9 client rebuilds whole
// reading-list entries on every page turn and would drop `finishedAt`.

describe('F.2 two-client quarantine — v9 stack vs migrated v10 doc', () => {
  it('a v9 client is quarantined by the doc-level meta layers before it can rebuild an entry without finishedAt', async () => {
    // Client A: the current stack, with a finished book in its reading list,
    // migrates the captured v9 doc to v10.
    const docA = loadDoc(9);
    const finished = 1740002000000;
    const entriesA = docA.getMap('reading-list').get('entries') as Y.Map<Y.Map<unknown>>;
    docA.transact(() => {
      entriesA.get('alice.epub')!.set('status', 'read');
      entriesA.get('alice.epub')!.set('lastUpdated', finished);
    });
    const result = await migrate(docA);
    expect(result).toMatchObject({ status: 'migrated', from: 9, to: 10 });
    expect(entriesA.get('alice.epub')!.get('finishedAt')).toBe(finished);
    const v10Update = Y.encodeStateAsUpdate(docA);

    // §D5 layer 1 — the pre-apply scratch check reads the version off a
    // throwaway doc before any byte reaches the live one.
    expect(readUpdateSchemaVersion(v10Update)).toBe(10);

    // Client B: a v9-era stack on its own copy of the v9 doc, with the live
    // `meta` observer attached (ProviderConnection, currentSchemaVersion 9).
    const docB = loadDoc(9);
    const docLevelObsolete = vi.fn();
    const destroyed = vi.fn();
    const connection = new ProviderConnection({
      events: getSyncEventBus(),
      doc: () => docB,
      currentSchemaVersion: 9,
      onObsolete: docLevelObsolete,
      setStatus: () => undefined,
    });
    connection.attach(
      {
        connect: () => ({ on: () => undefined, off: () => undefined, destroy: destroyed }),
      } as Pick<SyncBackend, 'connect'> as SyncBackend,
      'fixture-workspace',
      { maxWaitTimeMs: 100, maxUpdatesThreshold: 10 },
    );
    expect(docLevelObsolete).not.toHaveBeenCalled(); // a v9 doc attaches fine

    // The v10 doc arrives.
    Y.applyUpdate(docB, v10Update);

    // §D5 layer 2 — the live observer fires synchronously, with the version.
    expect(docLevelObsolete).toHaveBeenCalledTimes(1);
    expect(docLevelObsolete).toHaveBeenCalledWith(10);

    // The merge residual: B's local doc carries the finish date and the v10
    // stamp; the library stamp is still frozen at 8.
    const entriesB = docB.getMap('reading-list').get('entries') as Y.Map<Y.Map<unknown>>;
    expect(entriesB.get('alice.epub')!.get('finishedAt')).toBe(finished);
    expect(docB.getMap('meta').get('schemaVersion')).toBe(10);
    expect(docB.getMap('library').get('__schemaVersion')).toBe(8);

    connection.detach();
    expect(destroyed).toHaveBeenCalledTimes(1);
  });
});
