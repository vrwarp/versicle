import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CheckpointService } from './CheckpointService';
import { MigrationStateService } from '../workspaces/MigrationStateService';
import * as Y from 'yjs';

// Define mocks using vi.hoisted to ensure availability in vi.mock factory
const mocks = vi.hoisted(() => {
    const add = vi.fn();
    const count = vi.fn();
    const openCursor = vi.fn();
    // Key-only reads (the prune walk and the by_trigger_timestamp index).
    const openKeyCursor = vi.fn();
    const indexOpenKeyCursor = vi.fn();
    const getAllKeysFromIndex = vi.fn();
    const get = vi.fn();
    const getAll = vi.fn();
    const del = vi.fn();
    // The injected pauseSync handle — restore/apply sever sync through it.
    // (Named for the Firestore provider teardown it stands in for.)
    const firestoreDestroy = vi.fn();
    const disconnectYjs = vi.fn(async () => undefined);

    const store = {
        add,
        count,
        openCursor,
        openKeyCursor,
        index: () => ({ openKeyCursor: indexOpenKeyCursor }),
        get,
        getAll,
        delete: del
    };

    return {
        add, count, openCursor, openKeyCursor, indexOpenKeyCursor, getAllKeysFromIndex,
        get, getAll, del, store, firestoreDestroy,
        disconnectYjs,
        // null = the suite's default (soft-restore fallback). The hard-reset
        // tests install an object with a clearData spy.
        persistence: null as null | { clearData: () => Promise<void> },
        // false = the suite's default: with no live binding AND no
        // IndexedDB, restore falls back to the in-memory soft path (the
        // soft-fallback tests below pin that). The boot-path rollback tests
        // flip this to true: IndexedDB exists but no binding does — the
        // hard path must run against the database directly.
        storageSupported: false
    };
});

vi.mock('@lib/sync/support', () => ({
    isStorageSupported: () => mocks.storageSupported,
}));

vi.mock('@data/connection', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@data/connection')>()),
    getConnection: vi.fn(async () => ({
        transaction: () => ({
            store: mocks.store,
            objectStore: () => mocks.store, // fallback if .store not accessed
            done: Promise.resolve()
        }),
        get: mocks.get,
        getAll: mocks.getAll,
        getAllKeysFromIndex: mocks.getAllKeysFromIndex
    }))
}));

// Mock Yjs Provider
vi.mock('@store/yjs-provider', async () => {
    const YActual = await import('yjs');
    const doc = new YActual.Doc();
    return {
        getYDoc: () => doc,
        // Default null (soft-restore fallback); the hard-reset tests install a stub.
        getYjsPersistence: () => mocks.persistence,
        disconnectYjs: mocks.disconnectYjs,
    };
});
import { getYDoc } from '@store/yjs-provider';

const yDoc = getYDoc();

let tempDocCounter = 0;
let probeCounter = 0;

/** Drop the main Yjs database (shared by the hard-path suites). */
const deleteMainDb = () => new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase('versicle-yjs');
    request.onsuccess = () => resolve();
    request.onblocked = () => resolve();
    request.onerror = () => reject(request.error);
});

/** Raw read of the main database's update rows (fake-indexeddb). */
const readYjsUpdateRows = async (): Promise<Uint8Array[]> => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('versicle-yjs');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    try {
        return await new Promise<Uint8Array[]>((resolve, reject) => {
            const tx = db.transaction(['updates'], 'readonly');
            const request = tx.objectStore('updates').getAll();
            request.onsuccess = () => resolve(request.result as Uint8Array[]);
            request.onerror = () => reject(request.error);
        });
    } finally {
        db.close();
    }
};

/**
 * Back the `by_trigger_timestamp` index with the given rows: a 'prev' key
 * cursor over one trigger's range yields its NEWEST `[trigger, timestamp]`
 * key. Only keys are served — a test that needs a row's value must read it
 * through `mocks.get`/`mocks.getAll`, which is exactly what the service's
 * unprompted paths must never do.
 */
function seedTriggerIndex(rows: Array<{ id: number; trigger: string; timestamp: number }>): void {
    mocks.indexOpenKeyCursor.mockImplementation(async (range: IDBKeyRange, direction: string) => {
        expect(direction).toBe('prev');
        const trigger = (range.lower as [string, number])[0];
        const newest = rows
            .filter((row) => row.trigger === trigger)
            .sort((a, b) => b.timestamp - a.timestamp)[0];
        return newest ? { key: [newest.trigger, newest.timestamp], primaryKey: newest.id } : null;
    });
}

/** Back the store's row cursor with the given rows, in key order. */
function seedRowCursor(rows: object[]): void {
    const at = (i: number): object | null =>
        i < rows.length ? { value: rows[i], continue: async () => at(i + 1) } : null;
    mocks.openCursor.mockImplementation(async () => at(0));
}

describe('CheckpointService', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    beforeEach(() => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});

        vi.clearAllMocks();
        mocks.get.mockReset();
        mocks.getAll.mockReset();
        mocks.add.mockReset();
        mocks.count.mockReset();
        mocks.openCursor.mockReset();
        mocks.openKeyCursor.mockReset();
        mocks.indexOpenKeyCursor.mockReset();
        mocks.getAllKeysFromIndex.mockReset();
        mocks.del.mockReset();
        mocks.firestoreDestroy.mockReset();
        mocks.disconnectYjs.mockClear();
        mocks.persistence = null;
        mocks.storageSupported = false;

        // Clear yDoc
        yDoc.transact(() => {
            const keys = Array.from(yDoc.share.keys());
            for (const key of keys) {
                const type = yDoc.share.get(key);
                if (type instanceof Y.Map) {
                    Array.from(type.keys()).forEach(k => type.delete(k));
                } else if (type instanceof Y.Array) {
                    type.delete(0, type.length);
                }
            }
        });
    });

    it('should create a checkpoint with current yDoc state', async () => {
        mocks.add.mockResolvedValue(1); // ID
        mocks.count.mockResolvedValue(1);

        // Put some data in yDoc
        yDoc.getMap('library').set('test', 'data');

        const id = await CheckpointService.createCheckpoint('manual');

        expect(mocks.add).toHaveBeenCalledWith(expect.objectContaining({
            trigger: 'manual',
            blob: expect.any(Uint8Array),
            size: expect.any(Number)
        }));
        expect(id).toBe(1);
    });

    it('should prune old checkpoints if limit exceeded', async () => {
        mocks.add.mockResolvedValue(11);
        mocks.count.mockResolvedValue(11); // Limit is 10

        // The prune walks KEYS oldest-first and reads only the candidate row.
        mocks.openKeyCursor.mockResolvedValueOnce({
            primaryKey: 1,
            continue: vi.fn().mockResolvedValue(null) // Stop after one
        });
        mocks.get.mockResolvedValue({ id: 1, trigger: 'auto' });

        await CheckpointService.createCheckpoint('auto');

        expect(mocks.del).toHaveBeenCalledTimes(1);
        expect(mocks.del).toHaveBeenCalledWith(1);
    });

    it('should list checkpoints sorted by timestamp', async () => {
        const cp1 = { id: 1, timestamp: 100 };
        const cp2 = { id: 2, timestamp: 200 };
        seedRowCursor([cp1, cp2]);

        const list = await CheckpointService.listCheckpoints();
        expect(list[0].id).toBe(2); // Newest first
        expect(list[1].id).toBe(1);
    });

    it('regression: the list does not hold every checkpoint\'s document copy', async () => {
        seedRowCursor([
            { id: 1, timestamp: 100, trigger: 'manual', size: 3, blob: new Uint8Array(3) },
            { id: 2, timestamp: 200, trigger: 'pre-sync', size: 4, protected: true, blob: new Uint8Array(4) },
        ]);

        expect(await CheckpointService.listCheckpoints()).toEqual([
            { id: 2, timestamp: 200, trigger: 'pre-sync', size: 4, protected: true },
            { id: 1, timestamp: 100, trigger: 'manual', size: 3 },
        ]);
        expect(mocks.getAll).not.toHaveBeenCalled();
    });

    it('should restore a checkpoint by applying update and disconnecting firestore', async () => {
        // Setup checkpoint
        const tempDoc = new Y.Doc();
        // Prevent collision if Math.random is mocked
        tempDoc.clientID = yDoc.clientID + (++tempDocCounter);

        tempDoc.getMap('library').set('restored', true);
        const blob = Y.encodeStateAsUpdate(tempDoc);

        mocks.get.mockResolvedValue({ blob });

        // Setup current state
        yDoc.getMap('library').set('current', true);

        await CheckpointService.restoreCheckpoint(1, { pauseSync: mocks.firestoreDestroy });

        // Verify firestore is disconnected
        expect(mocks.firestoreDestroy).toHaveBeenCalledTimes(1);

        // Expect current state to be wiped and replaced
        const lib = yDoc.getMap('library');
        expect(lib.has('current')).toBe(false);
        expect(lib.get('restored')).toBe(true);
    });

    it('should clear both Map and Array types during restore', async () => {
        // Setup checkpoint with different data
        const tempDoc = new Y.Doc();
        // Prevent collision if Math.random is mocked
        tempDoc.clientID = yDoc.clientID + (++tempDocCounter);

        tempDoc.getMap('library').set('restored', true);
        const blob = Y.encodeStateAsUpdate(tempDoc);
        mocks.get.mockResolvedValue({ blob });

        // Setup current state with MIXED types
        yDoc.getMap('library').set('current', true);
        const lexiconArr = yDoc.getArray('lexicon'); // Force Array for test
        lexiconArr.push(['rule1']);
        yDoc.getMap('preferences').set('theme', 'dark');

        await CheckpointService.restoreCheckpoint(1, { pauseSync: mocks.firestoreDestroy });

        // Verify everything is cleared/replaced
        const lib = yDoc.getMap('library');
        expect(lib.has('current')).toBe(false);
        expect(lib.get('restored')).toBe(true);

        const lex = yDoc.getArray('lexicon');
        expect(lex.length).toBe(0); // Should be cleared (and empty in checkpoint)

        const prefs = yDoc.getMap('preferences');
        expect(prefs.size).toBe(0);
    });

    it('should create automatic checkpoint if no previous one exists', async () => {
        seedTriggerIndex([]);
        mocks.add.mockResolvedValue(1);
        mocks.count.mockResolvedValue(1);

        const id = await CheckpointService.createAutomaticCheckpoint('auto', 1000);

        expect(id).toBe(1);
        expect(mocks.add).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'auto' }));
    });

    it('should skip automatic checkpoint if recent one exists', async () => {
        const now = Date.now();
        const recentCp = { id: 1, timestamp: now - 500, trigger: 'auto' }; // 500ms ago
        seedTriggerIndex([recentCp]);

        const id = await CheckpointService.createAutomaticCheckpoint('auto', 1000); // Limit 1000ms

        expect(id).toBeNull();
        expect(mocks.add).not.toHaveBeenCalled();
    });

    it('should create automatic checkpoint if previous one is old enough', async () => {
        const now = Date.now();
        const oldCp = { id: 1, timestamp: now - 2000, trigger: 'auto' }; // 2s ago
        seedTriggerIndex([oldCp]);
        mocks.add.mockResolvedValue(2);
        mocks.count.mockResolvedValue(2);

        const id = await CheckpointService.createAutomaticCheckpoint('auto', 1000); // Limit 1000ms

        expect(id).toBe(2);
        expect(mocks.add).toHaveBeenCalled();
    });

    it('should ignore checkpoints with different triggers', async () => {
        const now = Date.now();
        const otherCp = { id: 1, timestamp: now - 100, trigger: 'manual' }; // Recent but different trigger
        seedTriggerIndex([otherCp]);
        mocks.add.mockResolvedValue(2);
        mocks.count.mockResolvedValue(2);

        const id = await CheckpointService.createAutomaticCheckpoint('auto', 1000);

        expect(id).toBe(2);
        expect(mocks.add).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'auto' }));
    });

    describe('regression: migration checkpoint pinning (protected flag)', () => {
        /**
         * Builds a linked chain of mock IDB cursors over the given records
         * (oldest first, matching auto-increment key order) and records
         * which keys get deleted/updated.
         */
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        function makeCursorChain(records: Array<{ key: number; value: any }>) {
            const deletedKeys: number[] = [];
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const updates: Array<{ key: number; value: any }> = [];
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const cursors: any[] = records.map(r => ({
                value: r.value,
                primaryKey: r.key,
                delete: vi.fn(async () => { deletedKeys.push(r.key); }),
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                update: vi.fn(async (v: any) => { updates.push({ key: r.key, value: v }); }),
                continue: vi.fn()
            }));
            cursors.forEach((c, i) => c.continue.mockResolvedValue(cursors[i + 1] ?? null));

            // The prune's view of the same rows: a KEY cursor (no values), a
            // by-key read of each candidate, and a by-key delete.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const keyCursors: any[] = records.map(r => ({ primaryKey: r.key, continue: vi.fn() }));
            keyCursors.forEach((c, i) => c.continue.mockResolvedValue(keyCursors[i + 1] ?? null));
            mocks.openKeyCursor.mockResolvedValue(keyCursors[0] ?? null);
            const readKeys: number[] = [];
            mocks.get.mockImplementation(async (key: number) => {
                readKeys.push(key);
                return records.find(r => r.key === key)?.value;
            });
            mocks.del.mockImplementation(async (key: number) => { deletedKeys.push(key); });

            return { first: cursors[0] ?? null, deletedKeys, updates, cursors, readKeys };
        }

        it('stores protected: true when requested (pre-migration backup)', async () => {
            mocks.add.mockResolvedValue(42);
            mocks.count.mockResolvedValue(3); // Under limit, no pruning
            const chain = makeCursorChain([
                { key: 40, value: { trigger: 'pre-sync' } },
                { key: 41, value: { trigger: 'manual' } },
                { key: 42, value: { trigger: 'pre-migration', protected: true } }
            ]);
            mocks.openCursor.mockResolvedValue(chain.first);

            const id = await CheckpointService.createCheckpoint('pre-migration', { protected: true });

            expect(id).toBe(42);
            expect(mocks.add).toHaveBeenCalledWith(expect.objectContaining({
                trigger: 'pre-migration',
                protected: true
            }));
            // Nothing else was protected, and the new checkpoint itself is untouched
            expect(chain.updates).toEqual([]);
            expect(chain.deletedKeys).toEqual([]);
        });

        it('does not store the protected field for normal checkpoints', async () => {
            mocks.add.mockResolvedValue(1);
            mocks.count.mockResolvedValue(1);

            await CheckpointService.createCheckpoint('manual');

            expect(mocks.add).toHaveBeenCalledWith(expect.not.objectContaining({
                protected: expect.anything()
            }));
        });

        it('never prunes a protected checkpoint under pruning pressure', async () => {
            // 13 stored (limit 10) → pruning wants 3 deletions
            mocks.add.mockResolvedValue(13);
            mocks.count.mockResolvedValue(13);
            const chain = makeCursorChain([
                { key: 1, value: { trigger: 'pre-migration', protected: true } }, // Oldest, pinned
                { key: 2, value: { trigger: 'pre-sync' } },
                { key: 3, value: { trigger: 'pre-sync' } },
                { key: 4, value: { trigger: 'pre-sync' } },
                { key: 5, value: { trigger: 'pre-sync' } }
            ]);
            mocks.openCursor.mockResolvedValue(chain.first);

            await CheckpointService.createCheckpoint('pre-sync');

            // The protected rollback target is skipped; the oldest unprotected go
            expect(chain.deletedKeys).toEqual([2, 3, 4]);
        });

        /**
         * perf: every checkpoint row embeds a full copy of the CRDT document.
         * The prune used to walk a VALUE cursor, deserializing every stored
         * copy (ten 18 MB documents) to delete one row — on every checkpoint,
         * i.e. daily right after boot for a syncing user.
         */
        it('regression: the prune reads only the rows it considers deleting', async () => {
            mocks.add.mockResolvedValue(12);
            mocks.count.mockResolvedValue(12); // 2 over the limit
            const chain = makeCursorChain([
                { key: 1, value: { trigger: 'pre-migration', protected: true } },
                { key: 2, value: { trigger: 'pre-sync' } },
                { key: 3, value: { trigger: 'pre-sync' } },
                { key: 4, value: { trigger: 'pre-sync' } },
                { key: 5, value: { trigger: 'pre-sync' } },
                { key: 6, value: { trigger: 'pre-sync' } }
            ]);

            await CheckpointService.createCheckpoint('pre-sync');

            expect(chain.deletedKeys).toEqual([2, 3]);
            // Rows 4-6 (and every newer one) were never read.
            expect(chain.readKeys).toEqual([1, 2, 3]);
            expect(mocks.openCursor).not.toHaveBeenCalled();
            expect(mocks.getAll).not.toHaveBeenCalled();
        });

        it('unprotects older protected checkpoints when a new protected one is created', async () => {
            mocks.add.mockResolvedValue(20);
            mocks.count.mockResolvedValue(3); // Under limit, no pruning
            const chain = makeCursorChain([
                { key: 10, value: { trigger: 'pre-migration', protected: true, timestamp: 1 } },
                { key: 15, value: { trigger: 'pre-sync', timestamp: 2 } },
                { key: 20, value: { trigger: 'pre-migration', protected: true, timestamp: 3 } } // The new one
            ]);
            mocks.openCursor.mockResolvedValue(chain.first);

            await CheckpointService.createCheckpoint('pre-migration', { protected: true });

            // Only the superseded protected checkpoint is rewritten, flag removed
            expect(chain.updates).toHaveLength(1);
            expect(chain.updates[0].key).toBe(10);
            expect(chain.updates[0].value.protected).toBeUndefined();
            expect(chain.updates[0].value.trigger).toBe('pre-migration'); // Rest preserved
            // The newly created checkpoint stays pinned
            expect(chain.cursors[2].update).not.toHaveBeenCalled();
        });

        it('treats legacy records without the protected field as prunable', async () => {
            mocks.add.mockResolvedValue(11);
            mocks.count.mockResolvedValue(11); // 1 over limit
            const chain = makeCursorChain([
                { key: 1, value: { trigger: 'pre-sync', timestamp: 100 } }, // Legacy record: no field
                { key: 2, value: { trigger: 'manual', timestamp: 200 } }
            ]);
            mocks.openCursor.mockResolvedValue(chain.first);

            await CheckpointService.createCheckpoint('auto');

            expect(chain.deletedKeys).toEqual([1]);
        });

        it('loads legacy records without the protected field', async () => {
            const legacy = { id: 1, timestamp: 100, trigger: 'manual', blob: new Uint8Array(), size: 1 };
            seedRowCursor([legacy]);
            mocks.get.mockResolvedValue(legacy);

            const list = await CheckpointService.listCheckpoints();
            expect(list).toHaveLength(1);
            expect(list[0].protected).toBeUndefined();

            const single = await CheckpointService.getCheckpoint(1);
            expect(single?.id).toBe(1);
        });
    });

    describe('regression: migration state kept until restore succeeds', () => {
        afterEach(() => {
            MigrationStateService.clear();
        });

        it('clears RESTORING_BACKUP state only after a successful restore', async () => {
            MigrationStateService.setState({
                status: 'RESTORING_BACKUP',
                targetWorkspaceId: 'ws_target',
                backupCheckpointId: 1
            });

            const tempDoc = new Y.Doc();
            tempDoc.clientID = yDoc.clientID + (++tempDocCounter);
            tempDoc.getMap('library').set('restored', true);
            mocks.get.mockResolvedValue({ blob: Y.encodeStateAsUpdate(tempDoc) });

            await CheckpointService.restoreCheckpoint(1, { pauseSync: mocks.firestoreDestroy });

            expect(MigrationStateService.getState()).toBeNull();
        });

        it('keeps the migration state when the rollback checkpoint is missing', async () => {
            MigrationStateService.setState({
                status: 'RESTORING_BACKUP',
                targetWorkspaceId: 'ws_target',
                backupCheckpointId: 99
            });

            mocks.get.mockResolvedValue(undefined); // Pruned/corrupted checkpoint

            await expect(
                CheckpointService.restoreCheckpoint(99, { pauseSync: mocks.firestoreDestroy })
            ).rejects.toThrow('Checkpoint corrupted');

            // State survives, so the boot interceptor handles the failure
            // explicitly instead of silently booting into the target workspace.
            expect(MigrationStateService.getState()?.status).toBe('RESTORING_BACKUP');
        });
    });

    /**
     * The hard-reset restore path, through YjsSnapshotService.applySnapshot
     * (the vendored fork's commit-awaited writeSnapshot). These tests run the
     * REAL snapshot service against fake-indexeddb; only the provider handle
     * and the checkpoint store are mocked.
     */
    describe('regression: hard-reset restore via YjsSnapshotService (S.2)', () => {
        let clearData: ReturnType<typeof vi.fn<() => Promise<void>>>;

        beforeEach(async () => {
            await deleteMainDb();
            clearData = vi.fn<() => Promise<void>>(async () => undefined);
            mocks.persistence = { clearData };
        });

        afterEach(() => {
            MigrationStateService.clear();
        });

        it('restoreCheckpoint persists the snapshot durably, then clears migration state, in order', async () => {
            const tempDoc = new Y.Doc();
            tempDoc.clientID = yDoc.clientID + (++tempDocCounter);
            tempDoc.getMap('library').set('restored', 'hard');
            const blob = Y.encodeStateAsUpdate(tempDoc);
            tempDoc.destroy();
            mocks.get.mockResolvedValue({ blob });

            MigrationStateService.setState({
                status: 'RESTORING_BACKUP',
                targetWorkspaceId: 'ws_target',
                backupCheckpointId: 1
            });

            await CheckpointService.restoreCheckpoint(1, { pauseSync: mocks.firestoreDestroy });

            // Destructive sequence ran: sync severed, persistence wiped and
            // disconnected (clearData before disconnectYjs).
            expect(mocks.firestoreDestroy).toHaveBeenCalledTimes(1);
            expect(clearData).toHaveBeenCalledTimes(1);
            expect(mocks.disconnectYjs).toHaveBeenCalledTimes(1);
            expect(clearData.mock.invocationCallOrder[0])
                .toBeLessThan(mocks.disconnectYjs.mock.invocationCallOrder[0]);

            // The snapshot is durably in versicle-yjs: exactly one row,
            // byte-identical, hydrating a fresh doc to the checkpoint state.
            const rows = await readYjsUpdateRows();
            expect(rows).toHaveLength(1);
            expect(Array.from(rows[0])).toEqual(Array.from(blob));
            const fresh = new Y.Doc();
            Y.applyUpdate(fresh, rows[0]);
            expect(fresh.getMap('library').get('restored')).toBe('hard');
            fresh.destroy();

            // Ordering: migration state is cleared only AFTER the snapshot
            // was fully persisted.
            expect(MigrationStateService.getState()).toBeNull();
        });

        it('restoreCheckpoint rejects a corrupted blob BEFORE anything destructive runs', async () => {
            mocks.get.mockResolvedValue({
                blob: new TextEncoder().encode('garbage, not a yjs update')
            });
            MigrationStateService.setState({
                status: 'RESTORING_BACKUP',
                targetWorkspaceId: 'ws_target',
                backupCheckpointId: 1
            });

            await expect(
                CheckpointService.restoreCheckpoint(1, { pauseSync: mocks.firestoreDestroy })
            ).rejects.toMatchObject({
                code: 'BACKUP_SNAPSHOT_INVALID'
            });

            // Validate-before-destroy: nothing was severed or wiped, and the
            // migration state machine survives for the boot interceptor.
            expect(mocks.firestoreDestroy).not.toHaveBeenCalled();
            expect(clearData).not.toHaveBeenCalled();
            expect(mocks.disconnectYjs).not.toHaveBeenCalled();
            expect(MigrationStateService.getState()?.status).toBe('RESTORING_BACKUP');
        });
    });

    /**
     * The boot-path rollback. The RESTORING_BACKUP interceptor arm runs
     * BEFORE `startYjsPersistence`, so no live binding exists — the
     * hard-reset restore must still persist durably (falling into the
     * in-memory soft path would write nothing, clear the state anyway, and
     * the next manual reload would silently boot the TARGET workspace).
     */
    describe('regression: boot-time rollback persists durably without a live binding (P4-5)', () => {
        const deleteMainDb = () => new Promise<void>((resolve, reject) => {
            const request = indexedDB.deleteDatabase('versicle-yjs');
            request.onsuccess = () => resolve();
            request.onblocked = () => resolve();
            request.onerror = () => reject(request.error);
        });

        beforeEach(async () => {
            await deleteMainDb();
            mocks.persistence = null;        // boot: no binding constructed yet
            mocks.storageSupported = true;   // …but IndexedDB exists
        });

        afterEach(() => {
            MigrationStateService.clear();
        });

        const seedCheckpoint = (): Uint8Array => {
            const tempDoc = new Y.Doc();
            tempDoc.clientID = yDoc.clientID + (++tempDocCounter);
            tempDoc.getMap('library').set('restored', 'boot-hard');
            const blob = Y.encodeStateAsUpdate(tempDoc);
            tempDoc.destroy();
            mocks.get.mockResolvedValue({ blob });
            return blob;
        };

        it('writes the snapshot into versicle-yjs and clears the state machine, in order', async () => {
            const blob = seedCheckpoint();
            MigrationStateService.setState({
                status: 'RESTORING_BACKUP',
                targetWorkspaceId: 'ws_target',
                backupCheckpointId: 1
            });

            await CheckpointService.restoreCheckpoint(1, { pauseSync: mocks.firestoreDestroy });

            // No binding to wipe/disconnect — the database was replaced directly.
            expect(mocks.disconnectYjs).not.toHaveBeenCalled();
            const rows = await readYjsUpdateRows();
            expect(rows).toHaveLength(1);
            expect(Array.from(rows[0])).toEqual(Array.from(blob));
            expect(MigrationStateService.getState()).toBeNull();
        });

        it('reverts activeWorkspaceId to previousWorkspaceId when the state carries it (staged swaps)', async () => {
            seedCheckpoint();
            MigrationStateService.setState({
                status: 'RESTORING_BACKUP',
                targetWorkspaceId: 'ws_target',
                backupCheckpointId: 1,
                previousWorkspaceId: 'ws_before'
            });
            const setActiveWorkspaceId = vi.fn();

            await CheckpointService.restoreCheckpoint(1, {
                pauseSync: mocks.firestoreDestroy,
                setActiveWorkspaceId,
            });

            expect(setActiveWorkspaceId).toHaveBeenCalledWith('ws_before');
            expect(MigrationStateService.getState()).toBeNull();
        });

        it('leaves activeWorkspaceId alone for legacy states without previousWorkspaceId', async () => {
            seedCheckpoint();
            MigrationStateService.setState({
                status: 'RESTORING_BACKUP',
                targetWorkspaceId: 'ws_target',
                backupCheckpointId: 1
            });
            const setActiveWorkspaceId = vi.fn();

            await CheckpointService.restoreCheckpoint(1, {
                pauseSync: mocks.firestoreDestroy,
                setActiveWorkspaceId,
            });

            expect(setActiveWorkspaceId).not.toHaveBeenCalled();
        });
    });

    describe('size, cadence and teardown details', () => {
        it('reports a MINIMUM of 1KB for a tiny snapshot', async () => {
            mocks.add.mockResolvedValue(1);
            mocks.count.mockResolvedValue(1);
            // An almost-empty doc encodes to well under 1KiB.

            await CheckpointService.createCheckpoint('manual');

            expect(mocks.add.mock.calls[0][0].size).toBe(1);
            expect(mocks.add.mock.calls[0][0].blob.byteLength).toBeLessThan(1024);
        });

        it('reports the real KiB size once the snapshot is large enough', async () => {
            mocks.add.mockResolvedValue(1);
            mocks.count.mockResolvedValue(1);
            yDoc.getMap('library').set('big', 'x'.repeat(40_000));

            await CheckpointService.createCheckpoint('manual');

            const { blob, size } = mocks.add.mock.calls[0][0];
            expect(size).toBe(Math.round(blob.byteLength / 1024));
            expect(size).toBeGreaterThan(1);
        });

        it('records the trigger and a real timestamp', async () => {
            mocks.add.mockResolvedValue(1);
            mocks.count.mockResolvedValue(1);

            await CheckpointService.createCheckpoint('pre-migration');

            expect(mocks.add.mock.calls[0][0].trigger).toBe('pre-migration');
            expect(mocks.add.mock.calls[0][0].timestamp).toBeGreaterThan(0);
        });

        it('deletes a checkpoint through the repo', async () => {
            const info = vi.spyOn(console, 'info').mockImplementation(() => {});
            info.mockClear();
            mocks.getAll.mockResolvedValue([{ id: 7, timestamp: 1 }]);

            await CheckpointService.deleteCheckpoint(7);

            expect(mocks.del).toHaveBeenCalledWith(7);
            expect(info.mock.calls.map((c) => c.map(String).join(' ')).join('\n')).toContain(
                'Deleted checkpoint #7'
            );
        });

        it('logs under the CheckpointService namespace', async () => {
            const info = vi.spyOn(console, 'info').mockImplementation(() => {});
            info.mockClear();
            mocks.getAll.mockResolvedValue([]);

            await CheckpointService.deleteCheckpoint(1);

            expect(info.mock.calls.map((c) => c.map(String).join(' ')).join('\n')).toContain(
                '[CheckpointService]'
            );
        });

        it('reads one checkpoint through the repo', async () => {
            mocks.get.mockResolvedValue({ id: 3, timestamp: 1 });

            await expect(CheckpointService.getCheckpoint(3)).resolves.toMatchObject({ id: 3 });
        });
    });

    describe('createAutomaticCheckpoint — the cadence gate', () => {
        beforeEach(() => {
            mocks.add.mockResolvedValue(99);
            mocks.count.mockResolvedValue(1);
        });

        it('creates one when no prior checkpoint carries the trigger', async () => {
            seedTriggerIndex([]);

            await expect(CheckpointService.createAutomaticCheckpoint('pre-sync', 1000)).resolves.toBe(99);
            expect(mocks.add).toHaveBeenCalledTimes(1);
        });

        it('SKIPS while the interval has not elapsed', async () => {
            seedTriggerIndex([
                { id: 1, trigger: 'pre-sync', timestamp: Date.now() - 500 },
            ]);

            await expect(CheckpointService.createAutomaticCheckpoint('pre-sync', 1000)).resolves.toBeNull();
            expect(mocks.add).not.toHaveBeenCalled();
        });

        it('creates one once the interval has been REACHED, not merely passed', async () => {
            const interval = 1000;
            seedTriggerIndex([
                { id: 1, trigger: 'pre-sync', timestamp: Date.now() - interval },
            ]);

            await expect(
                CheckpointService.createAutomaticCheckpoint('pre-sync', interval)
            ).resolves.toBe(99);
        });

        it('creates one when the interval is well past', async () => {
            seedTriggerIndex([
                { id: 1, trigger: 'pre-sync', timestamp: Date.now() - 5000 },
            ]);

            await expect(CheckpointService.createAutomaticCheckpoint('pre-sync', 1000)).resolves.toBe(99);
        });

        it('judges the NEWEST checkpoint of the trigger, whatever the insertion order', async () => {
            seedTriggerIndex([
                { id: 3, trigger: 'pre-sync', timestamp: Date.now() - 500 },
                { id: 1, trigger: 'pre-sync', timestamp: Date.now() - 50_000 },
                { id: 2, trigger: 'manual', timestamp: Date.now() - 1 },
            ]);

            await expect(CheckpointService.createAutomaticCheckpoint('pre-sync', 1000)).resolves.toBeNull();
        });
    });

    /**
     * perf: a checkpoint row embeds a full copy of the CRDT document and
     * IndexedDB cannot project fields, so reading a row reads the document.
     * The cadence gate (every sync connect) and the boot interceptor's zombie
     * sweep (every boot) each used to `getAll()` the store to look at two
     * scalar fields — ten checkpoints of an 18 MB document is 180 MB of I/O,
     * deserialization and heap on every launch.
     */
    describe('regression: unprompted checkpoint lookups never read a checkpoint row', () => {
        const expectNoRowRead = () => {
            expect(mocks.getAll).not.toHaveBeenCalled();
            expect(mocks.get).not.toHaveBeenCalled();
            expect(mocks.openCursor).not.toHaveBeenCalled();
        };

        it('the cadence gate answers from the trigger index keys', async () => {
            seedTriggerIndex([{ id: 1, trigger: 'pre-sync', timestamp: Date.now() - 500 }]);

            await expect(CheckpointService.createAutomaticCheckpoint('pre-sync', 1000)).resolves.toBeNull();

            expect(mocks.indexOpenKeyCursor).toHaveBeenCalledTimes(1);
            expectNoRowRead();
        });

        it('the zombie sweep asks the index for one trigger, bounded by age', async () => {
            vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
            mocks.getAllKeysFromIndex.mockResolvedValue([4, 7]);

            await expect(CheckpointService.listExpiredCheckpointIds('pre-migration', 250_000)).resolves.toEqual([4, 7]);

            const [store, index, range] = mocks.getAllKeysFromIndex.mock.calls[0] as [string, string, IDBKeyRange];
            expect(store).toBe('checkpoints');
            expect(index).toBe('by_trigger_timestamp');
            expect(range.lower).toEqual(['pre-migration', -Infinity]);
            // Strictly older than the cutoff: the bound itself is excluded.
            expect(range.upper).toEqual(['pre-migration', 750_000]);
            expect(range.upperOpen).toBe(true);
            expectNoRowRead();
        });
    });

    describe('restoreCheckpoint — the injected pauseSync handle', () => {
        /**
         * The soft path clears every root type before applying, and the
         * shared yDoc carries history from earlier tests — so each case
         * probes its OWN key rather than a shared one.
         */
        let probeKey = '';
        const blobOf = (value: string): Uint8Array => {
            probeKey = `probe-${probeCounter++}`;
            const doc = new Y.Doc();
            doc.getMap('library').set(probeKey, value);
            const update = Y.encodeStateAsUpdate(doc);
            doc.destroy();
            return update;
        };

        it('runs the handle and says so, before touching anything', async () => {
            const info = vi.spyOn(console, 'info').mockImplementation(() => {});
            info.mockClear();
            const order: string[] = [];
            mocks.get.mockResolvedValue({ id: 1, blob: blobOf('restored') });

            await CheckpointService.restoreCheckpoint(1, {
                pauseSync: () => {
                    order.push('pauseSync');
                },
            });

            expect(order).toEqual(['pauseSync']);
            expect(info.mock.calls.map((c) => c.map(String).join(' ')).join('\n')).toContain(
                'Sync disconnected for restore'
            );
        });

        it('does not block the restore when the handle REJECTS', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            warn.mockClear();
            mocks.get.mockResolvedValue({ id: 1, blob: blobOf('restored') });

            await expect(
                CheckpointService.restoreCheckpoint(1, {
                    pauseSync: async () => {
                        throw new Error('orchestrator gone');
                    },
                })
            ).resolves.toBeUndefined();

            expect(warn.mock.calls.map((c) => c.map(String).join(' ')).join('\n')).toContain(
                'Failed to disconnect sync during restore'
            );
            expect(yDoc.getMap('library').get(probeKey)).toBe('restored');
        });

        it('is a no-op when no handle was injected', async () => {
            mocks.get.mockResolvedValue({ id: 1, blob: blobOf('restored') });

            await expect(CheckpointService.restoreCheckpoint(1)).resolves.toBeUndefined();
            expect(yDoc.getMap('library').get(probeKey)).toBe('restored');
        });

        it('refuses a missing or blob-less checkpoint before anything destructive', async () => {
            const pauseSync = vi.fn();
            mocks.get.mockResolvedValue(undefined);
            await expect(CheckpointService.restoreCheckpoint(1, { pauseSync })).rejects.toThrow(
                'Checkpoint corrupted'
            );

            mocks.get.mockResolvedValue({ id: 1 });
            await expect(CheckpointService.restoreCheckpoint(1, { pauseSync })).rejects.toThrow(
                'Checkpoint corrupted'
            );

            expect(pauseSync).not.toHaveBeenCalled();
        });
    });

    describe('restoreCheckpoint — the in-memory soft fallback', () => {
        const blobWithEveryRootType = (): Uint8Array => {
            const doc = new Y.Doc();
            doc.getMap('library').set('kept', 'map-value');
            doc.getArray('queue').insert(0, ['restored-item']);
            doc.getText('notes').insert(0, 'restored text');
            doc.getXmlFragment('body').insert(0, [new Y.XmlText('restored xml')]);
            const update = Y.encodeStateAsUpdate(doc);
            doc.destroy();
            return update;
        };

        it('CLEARS every root type before applying, whatever its kind', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            warn.mockClear();
            // Stale local content in each root type the clearing loop handles.
            yDoc.getMap('library').set('stale', 'gone');
            yDoc.getArray('queue').insert(0, ['stale-item']);
            yDoc.getText('notes').insert(0, 'stale text');
            yDoc.getXmlFragment('body').insert(0, [new Y.XmlText('stale xml')]);
            mocks.get.mockResolvedValue({ id: 1, blob: blobWithEveryRootType() });

            await CheckpointService.restoreCheckpoint(1);

            expect(yDoc.getMap('library').get('stale')).toBeUndefined();
            expect(yDoc.getMap('library').get('kept')).toBe('map-value');
            expect(yDoc.getArray('queue').toJSON()).toEqual(['restored-item']);
            expect(yDoc.getText('notes').toString()).toBe('restored text');
            expect(yDoc.getXmlFragment('body').toString()).toBe('restored xml');
            expect(warn.mock.calls.map((c) => c.map(String).join(' ')).join('\n')).toContain(
                'Yjs Persistence not active'
            );
        });

        it('applies the whole swap in ONE transaction, tagged for observers', async () => {
            const origins: unknown[] = [];
            const listener = (_u: Uint8Array, origin: unknown) => origins.push(origin);
            yDoc.on('update', listener);
            mocks.get.mockResolvedValue({ id: 1, blob: blobWithEveryRootType() });

            try {
                await CheckpointService.restoreCheckpoint(1);
            } finally {
                yDoc.off('update', listener);
            }

            expect(origins).toEqual(['restore-checkpoint']);
        });

        it('clears the migration state machine once the swap landed', async () => {
            MigrationStateService.setStaged('ws_target', 3, 'ws_before');
            mocks.get.mockResolvedValue({ id: 1, blob: blobWithEveryRootType() });

            await CheckpointService.restoreCheckpoint(1);

            expect(MigrationStateService.getState()).toBeNull();
        });
    });
});
