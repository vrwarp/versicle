/**
 * `FirestoreBackend` — the production C3 (`SyncBackend`) implementation:
 * the Firestore workspace directory, the y-cinder provider connection, the
 * honest delete, and the shared embedding cache's blob + head-record storage.
 *
 * This is the ONLY sync module that may import `firebase/firestore` or
 * `firebase/storage` (boundary: every other sync module talks
 * `SyncBackend`). The storage import serves the honest delete's blob purge
 * (`getStorage`/`ref`/`listAll`/`deleteObject`) and the shared embedding
 * cache's read/write (`uploadBytes`/`getBytes` for putArtifact/getArtifact).
 *
 * Paths (the live layout — `~types/workspace.ts` documents the same):
 *   - metadata directory: `users/{uid}/workspaces/{workspaceId}`
 *   - replicated doc:     `users/{uid}/versicle/{workspaceId}` (+ `updates`,
 *     `history`, `maintenance`, `metadata` subcollections, managed by
 *     y-cinder)
 *   - cached-embedding blob: `users/{uid}/versicle/{workspaceId}/embeddings/{key}.bin`
 *     (Cloud Storage; swept by purgeStoragePrefix under the workspace prefix)
 *   - cached-embedding head: `users/{uid}/versicle/{workspaceId}/embedCache/{key}`
 *     (Firestore; the tiny record probed before downloading the blob; swept by
 *     the `embedCache` PURGE_SUBCOLLECTIONS entry)
 */
import type * as Y from 'yjs';
import { FireProvider } from 'y-cinder';
import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  collection,
  getDocs,
  getDocsFromServer,
  query,
  limit,
  writeBatch,
  waitForPendingWrites,
  type Firestore,
} from 'firebase/firestore';
import {
  getStorage,
  ref,
  listAll,
  deleteObject,
  uploadBytes,
  getBytes,
  type StorageReference,
} from 'firebase/storage';
import { getFirebaseApp, getFirestoreDb } from '@lib/sync/firebase-config';
import { createLogger } from '@lib/logger';
import type { WorkspaceMetadata } from '~types/workspace';
import type {
  ArtifactHead,
  ConnectOptions,
  PurgeReport,
  SyncBackend,
  SyncConnection,
} from './SyncBackend';
import { artifactHeadTail, observeWorkspaceMetadata } from './SyncBackend';
import { createSyncConnectionEmitter } from './connectionEvents';

const logger = createLogger('FirestoreBackend');

/**
 * The Firestore subcollections an honest delete must sweep. The first four
 * are y-cinder-managed (firestore.rules documents the same). `embedCache`
 * holds the cached-embedding head records: `purgeStoragePrefix` is Storage-only
 * and sweeps the blob for free under the workspace prefix, but the Firestore
 * head record is NOT swept "for free" — it needs this explicit entry so a
 * workspace delete leaves no orphaned head records.
 */
const PURGE_SUBCOLLECTIONS = [
  'updates',
  'history',
  'maintenance',
  'metadata',
  'embedCache',
] as const;

/** Firestore's cap on the writes in one batch; also the purge page size. */
const PURGE_PAGE_SIZE = 500;

/** Cloud Storage has no bulk delete, so blob deletes overlap up to this many. */
const DELETE_CONCURRENCY = 8;

/**
 * Run `task` over `items`, at most `concurrency` at a time. After a rejection
 * no further item is started; the first error is rethrown once the tasks
 * already in flight have settled, so nothing keeps running behind the caller.
 */
async function forEachConcurrently<T>(
  items: Iterable<T>,
  concurrency: number,
  task: (item: T) => Promise<void>
): Promise<void> {
  const queue = items[Symbol.iterator]();
  const errors: unknown[] = [];
  const worker = async (): Promise<void> => {
    while (errors.length === 0) {
      const next = queue.next();
      if (next.done) return;
      try {
        await task(next.value);
      } catch (error) {
        errors.push(error);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (errors.length > 0) throw errors[0];
}

/**
 * The provider event surface the adapter listens to. y-cinder's emitter is
 * an untyped ObservableV2 at this boundary; the provider emits `saved` after
 * every committed save, which is what feeds `lastSyncTime`-from-flush on this
 * backend.
 */
interface ProviderEmitter {
  on(event: string, cb: (...args: never[]) => void): void;
  destroy(): void;
}

export class FirestoreBackend implements SyncBackend {
  constructor(readonly uid: string) {}

  private metaPath(workspaceId: string): string {
    return `users/${this.uid}/workspaces/${workspaceId}`;
  }

  private docPath(workspaceId: string): string {
    return `users/${this.uid}/versicle/${workspaceId}`;
  }

  /**
   * The full path of a cached-embedding object (blob or head record) from its
   * in-workspace tail (`embeddings/{key}.bin` or `embedCache/{key}`):
   * `users/{uid}/versicle/{workspaceId}/{relPath}`. Both live inside the
   * workspace prefix so the blob is swept by purgeStoragePrefix and the head
   * record by the `embedCache` PURGE_SUBCOLLECTIONS entry.
   */
  private artifactPath(workspaceId: string, relPath: string): string {
    return `${this.docPath(workspaceId)}/${relPath}`;
  }

  async createWorkspace(meta: WorkspaceMetadata): Promise<void> {
    const db = getFirestoreDb();
    if (!db) throw new Error('Firestore not initialized');
    await setDoc(doc(db, this.metaPath(meta.workspaceId)), { ...meta });
  }

  async listWorkspaces(opts?: { includeDeleted?: boolean; authoritative?: boolean }): Promise<WorkspaceMetadata[]> {
    const db = getFirestoreDb();
    if (!db) {
      if (opts?.authoritative) throw new Error('Firestore not initialized');
      return [];
    }
    try {
      // getDocsFromServer rejects when the server cannot be reached, where
      // getDocs would answer from the (possibly empty) local cache.
      const read = opts?.authoritative ? getDocsFromServer : getDocs;
      const snapshot = await read(collection(db, `users/${this.uid}/workspaces`));
      const all = observeWorkspaceMetadata(
        snapshot.docs.map((d) => d.data() as WorkspaceMetadata),
        'firestore.listWorkspaces'
      );
      return opts?.includeDeleted ? all : all.filter((ws) => !ws.deletedAt);
    } catch (error) {
      logger.error('Failed to list workspaces:', error);
      if (opts?.authoritative) throw error;
      return [];
    }
  }

  async updateWorkspaceMetadata(
    workspaceId: string,
    patch: Partial<WorkspaceMetadata>
  ): Promise<void> {
    const db = getFirestoreDb();
    if (!db) throw new Error('Firestore not initialized');
    await setDoc(doc(db, this.metaPath(workspaceId)), { ...patch }, { merge: true });
  }

  async probePendingWrites(
    timeoutMs: number
  ): Promise<{ state: 'acknowledged' | 'stuck' | 'unavailable'; ms: number; error?: string }> {
    const db = getFirestoreDb();
    if (!db) return { state: 'unavailable', ms: 0, error: 'Firestore not initialized' };
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Resolves once every write this client has ALREADY issued is
      // acknowledged by the server (it never waits for later writes).
      const outcome = await Promise.race([
        waitForPendingWrites(db).then(() => 'acknowledged' as const),
        new Promise<'stuck'>((resolve) => {
          timer = setTimeout(() => resolve('stuck'), timeoutMs);
        }),
      ]);
      return { state: outcome, ms: Date.now() - started };
    } catch (error) {
      return { state: 'unavailable', ms: Date.now() - started, error: String(error) };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async isWorkspaceAlive(workspaceId: string): Promise<boolean> {
    const db = getFirestoreDb();
    if (!db) return true; // Fail-safe (let it pass to allow offline queuing if config is missing)

    try {
      const snapshot = await getDoc(doc(db, this.docPath(workspaceId)));
      if (snapshot.exists() && snapshot.data()?.isDeleted === true) {
        return false; // Tombstone found
      }
      return true; // Doc missing or not deleted
    } catch (error) {
      logger.error('Failed to validate workspace state', error);
      // If offline, let it pass to allow offline queuing
      return true;
    }
  }

  async probeHasData(workspaceId: string): Promise<boolean> {
    const db = getFirestoreDb();
    if (!db) throw new Error('Firestore not initialized');

    // Check the main document for compacted state. (`snapshotBase64` is a
    // mock-only field that never exists on real Firestore docs, so it is not
    // probed here.)
    const docSnap = await getDoc(doc(db, this.docPath(workspaceId)));
    const hasMainDocData = Boolean(
      docSnap.exists() && (docSnap.data()?.content || docSnap.data()?.stateVector)
    );
    if (hasMainDocData) return true;

    // Check the updates collection in case compaction hasn't run yet.
    const updatesSnap = await getDocs(
      query(collection(db, this.docPath(workspaceId), 'updates'), limit(1))
    );
    return !updatesSnap.empty;
  }

  async tombstoneWorkspace(workspaceId: string): Promise<void> {
    const db = getFirestoreDb();
    if (!db) throw new Error('Firestore not initialized');

    // 1. Plant the tombstone on the root document. Rules-side, this closes
    // the workspace to all new data writes (and allows this exact merge to
    // be re-asserted on a retried delete).
    await setDoc(
      doc(db, this.docPath(workspaceId)),
      { isDeleted: true, deletedAt: Date.now() },
      { merge: true }
    );

    // 2. Update the metadata index (filtered out of future lists).
    await setDoc(
      doc(db, `users/${this.uid}/workspaces`, workspaceId),
      { deletedAt: Date.now() },
      { merge: true }
    );
  }

  /** Batched (≤500) delete loop over one subcollection; returns the count. */
  private async purgeSubcollection(db: Firestore, path: string): Promise<number> {
    const subRef = collection(db, path);
    let deleted = 0;
    for (;;) {
      const snapshot = await getDocs(query(subRef, limit(PURGE_PAGE_SIZE)));
      if (snapshot.size === 0) break;
      const batch = writeBatch(db);
      snapshot.docs.forEach((docSnap) => {
        batch.delete(docSnap.ref);
      });
      await batch.commit();
      deleted += snapshot.size;
      // A short page from the server is the last one. A short page from the
      // local cache proves nothing, so the drain loop reads again.
      if (snapshot.size < PURGE_PAGE_SIZE && !snapshot.metadata.fromCache) break;
    }
    return deleted;
  }

  /**
   * Recursive Cloud Storage sweep under one prefix (`listAll` returns one
   * level of items + sub-prefixes — `large_updates/` lives one level down).
   * Already-gone objects count as deleted by someone else, not as errors.
   */
  private async purgeStoragePrefix(prefix: StorageReference): Promise<number> {
    const listing = await listAll(prefix);
    let deleted = 0;
    await forEachConcurrently(listing.items, DELETE_CONCURRENCY, async (item) => {
      try {
        await deleteObject(item);
        deleted++;
      } catch (error) {
        if ((error as { code?: string })?.code !== 'storage/object-not-found') throw error;
      }
    });
    for (const sub of listing.prefixes) {
      deleted += await this.purgeStoragePrefix(sub);
    }
    return deleted;
  }

  async purgeWorkspace(workspaceId: string): Promise<PurgeReport> {
    const db = getFirestoreDb();
    if (!db) throw new Error('Firestore not initialized');

    // 1. Sweep the residual subcollection docs (rules permit deletes in a
    // tombstoned workspace — cleanup must stay possible).
    let docsDeleted = 0;
    await forEachConcurrently(
      PURGE_SUBCOLLECTIONS,
      PURGE_SUBCOLLECTIONS.length,
      async (sub) => {
        const deleted = await this.purgeSubcollection(
          db,
          `${this.docPath(workspaceId)}/${sub}`
        );
        docsDeleted += deleted;
      }
    );

    // 2. Sweep the Cloud Storage blobs under exactly this workspace's
    // prefix (never broader: a BYO project's bucket may hold unrelated files).
    // Storage failures must not strand the delete flow: BYO projects without a
    // Storage bucket have nothing y-cinder could have uploaded — log and report
    // zero; the purge maintenance action retries any genuine residue later.
    let blobsDeleted = 0;
    try {
      const app = getFirebaseApp();
      if (app) {
        const storage = getStorage(app);
        blobsDeleted = await this.purgeStoragePrefix(
          ref(storage, this.docPath(workspaceId))
        );
      }
    } catch (error) {
      logger.warn(
        `Storage purge for ${workspaceId} failed (project without Storage?). ` +
          'Firestore residuals were still purged; re-run "Purge deleted workspaces" to retry.',
        error
      );
    }

    logger.info(
      `Purged workspace ${workspaceId}: ${docsDeleted} docs, ${blobsDeleted} blobs.`
    );
    return { docsDeleted, blobsDeleted };
  }

  async headArtifact(
    workspaceId: string,
    relPath: string
  ): Promise<ArtifactHead | null> {
    const db = getFirestoreDb();
    if (!db) throw new Error('Firestore not initialized');

    // relPath is the head-record tail (`embedCache/{key}`) — a Firestore getDoc,
    // never a Storage list.
    const snapshot = await getDoc(doc(db, this.artifactPath(workspaceId, relPath)));
    if (!snapshot.exists()) return null;
    const data = snapshot.data();
    return { exists: true, stamp: data.stamp as string, size: data.size as number };
  }

  async putArtifact(
    workspaceId: string,
    relPath: string,
    bytes: ArrayBuffer | Uint8Array,
    meta: { stamp: string; size: number }
  ): Promise<void> {
    const db = getFirestoreDb();
    if (!db) throw new Error('Firestore not initialized');

    // relPath is the blob tail (`embeddings/{key}.bin`); the companion head
    // record is the sibling `embedCache/{key}` tail.
    const headRelPath = artifactHeadTail(relPath);

    // Skip-if-present: a head hit means the bytes already landed (head is
    // written after the blob), so this is a no-op. The key is derived from the
    // embedding inputs, so re-uploading the same content is byte-identical.
    if (await this.headArtifact(workspaceId, headRelPath)) return;

    const app = getFirebaseApp();
    if (!app) throw new Error('Firebase app not available');
    const storage = getStorage(app);

    // Blob first, head second: upload the bytes FIRST, then write the head
    // record, so a head hit always implies the blob is present (a crash between
    // the two leaves a recoverable blob with no head record).
    await uploadBytes(ref(storage, this.artifactPath(workspaceId, relPath)), bytes);
    await setDoc(doc(db, this.artifactPath(workspaceId, headRelPath)), {
      stamp: meta.stamp,
      size: meta.size,
      createdAt: Date.now(),
    });
  }

  async getArtifact(
    workspaceId: string,
    relPath: string
  ): Promise<ArrayBuffer | null> {
    const app = getFirebaseApp();
    if (!app) throw new Error('Firebase app not available');
    const storage = getStorage(app);

    // relPath is the blob tail (`embeddings/{key}.bin`).
    try {
      return await getBytes(ref(storage, this.artifactPath(workspaceId, relPath)));
    } catch (error) {
      // Miss vs error (OPPOSITE polarity to isWorkspaceAlive's fail-safe): a
      // definitive miss => null (caller recomputes the embeddings);
      // transient/permission => rethrow (never mistake an offline blip for a
      // miss and pay to recompute).
      if ((error as { code?: string })?.code === 'storage/object-not-found') return null;
      throw error;
    }
  }

  async deleteArtifactHead(workspaceId: string, relPath: string): Promise<void> {
    const db = getFirestoreDb();
    if (!db) throw new Error('Firestore not initialized');

    // relPath is the head-record tail (`embedCache/{key}`). Delete the head
    // record ONLY — the shared blob is deliberately left for sweepArtifacts
    // (never destroy bytes another device may still need; the blob is keyed by
    // content so it is safe to leave). Best-effort: an already-gone record is a
    // clean no-op.
    try {
      await deleteDoc(doc(db, this.artifactPath(workspaceId, relPath)));
    } catch (error) {
      logger.warn(
        `deleteArtifactHead for ${relPath} in ${workspaceId} failed (already gone?):`,
        error
      );
    }
  }

  async sweepArtifacts(
    workspaceId: string,
    opts: { ttlMs: number; now: number; budgetBytes?: number }
  ): Promise<{ headsDeleted: number; blobsDeleted: number }> {
    const db = getFirestoreDb();
    if (!db) throw new Error('Firestore not initialized');

    // 1. List the embedCache head records (a full read, not purgeSubcollection's
    // blanket delete loop: we keep each record's createdAt/size to pick
    // victims). Each record's id is the content `{key}`.
    const headColPath = `${this.docPath(workspaceId)}/embedCache`;
    const heads: { key: string; createdAt: number; size: number }[] = [];
    {
      const subRef = collection(db, headColPath);
      const snapshot = await getDocs(subRef);
      snapshot.docs.forEach((docSnap) => {
        const data = docSnap.data();
        heads.push({
          key: docSnap.id,
          createdAt: typeof data.createdAt === 'number' ? data.createdAt : 0,
          size: typeof data.size === 'number' ? data.size : 0,
        });
      });
    }

    // 2. Past-TTL victims: createdAt older than now - ttlMs.
    const cutoff = opts.now - opts.ttlMs;
    const victims = new Set<string>();
    for (const head of heads) {
      if (head.createdAt < cutoff) victims.add(head.key);
    }

    // 3. Over-budget victims: oldest-first by createdAt until the surviving
    // total is under budgetBytes.
    if (typeof opts.budgetBytes === 'number') {
      const survivors = heads.filter((h) => !victims.has(h.key));
      let totalBytes = survivors.reduce((s, h) => s + h.size, 0);
      const oldestFirst = survivors.slice().sort((a, b) => a.createdAt - b.createdAt);
      for (const head of oldestFirst) {
        if (totalBytes <= opts.budgetBytes) break;
        victims.add(head.key);
        totalBytes -= head.size;
      }
    }

    // 4. Delete each victim's head record AND its sibling blob (reusing the
    // object-not-found-tolerant deleteObject shape from purgeStoragePrefix;
    // wrap Storage in the same getFirebaseApp() guard as purgeWorkspace so
    // projects without a Storage bucket degrade — the head records still go).
    let headsDeleted = 0;
    let blobsDeleted = 0;

    let storage: ReturnType<typeof getStorage> | null = null;
    try {
      const app = getFirebaseApp();
      if (app) storage = getStorage(app);
    } catch (error) {
      logger.warn(
        `sweepArtifacts for ${workspaceId}: Storage unavailable (project without Storage?); ` +
          'sweeping HEAD docs only.',
        error
      );
    }

    // Per key the head goes before the blob, so a head hit always implies the
    // blob is present; different keys are independent.
    await forEachConcurrently(victims, DELETE_CONCURRENCY, async (key) => {
      await deleteDoc(doc(db, this.artifactPath(workspaceId, `embedCache/${key}`)));
      headsDeleted += 1;
      if (storage) {
        try {
          await deleteObject(ref(storage, this.artifactPath(workspaceId, `embeddings/${key}.bin`)));
          blobsDeleted += 1;
        } catch (error) {
          if ((error as { code?: string })?.code !== 'storage/object-not-found') throw error;
        }
      }
    });

    logger.info(
      `Swept workspace ${workspaceId} artifacts: ${headsDeleted} heads, ${blobsDeleted} blobs.`
    );
    return { headsDeleted, blobsDeleted };
  }

  connect(ydoc: Y.Doc, workspaceId: string, opts: ConnectOptions): SyncConnection {
    const app = getFirebaseApp();
    if (!app) {
      throw new Error('Firebase app not available');
    }

    const provider = new FireProvider({
      firebaseApp: app,
      ydoc,
      path: this.docPath(workspaceId),
      maxWaitTime: opts.maxWaitTimeMs,
      maxUpdatesThreshold: opts.maxUpdatesThreshold,
    });

    const emitter = createSyncConnectionEmitter();
    const p = provider as unknown as ProviderEmitter;
    p.on('sync', ((isSynced: boolean) => {
      if (isSynced) emitter.emit('synced');
    }) as never);
    p.on('connection-error', ((event: unknown) =>
      emitter.emit('connection-error', event)) as never);
    p.on('sync-failure', ((error: unknown) => emitter.emit('sync-failure', error)) as never);
    p.on('save-rejected', ((event: never) => emitter.emit('save-rejected', event)) as never);
    p.on('corrupted-document', ((event: never) =>
      emitter.emit('corrupted-document', event)) as never);
    // Emitted after every committed save.
    p.on('saved', ((at: number) => emitter.emit('saved', at)) as never);
    // Epoch transitions (y-cinder squash — the long-lived-document floor
    // reset). Both events mean the same thing for this connection: the
    // provider has fenced itself and the local doc must be rebuilt from
    // the new epoch's snapshot before syncing can resume.
    p.on('epoch-changed', ((event: { previousEpoch: number; epoch: number }) =>
      emitter.emit('epoch-changed', {
        epoch: event.epoch,
        previousEpoch: event.previousEpoch,
        self: false,
      })) as never);
    p.on('squashed', ((event: { epoch: number }) =>
      emitter.emit('epoch-changed', {
        epoch: event.epoch,
        previousEpoch: event.epoch - 1,
        self: true,
      })) as never);

    // Diagnostics-only breadcrumbs: these y-cinder events are not part of the
    // normalized connection surface, but a silent stall is far easier to
    // explain with them in the log ring (src/lib/logger.ts).
    p.on('compaction-failed', ((event: { consecutiveFailures?: number; retryInMs?: number; error?: unknown }) =>
      logger.warn(
        `Compaction failed (${event.consecutiveFailures ?? '?'} in a row; retry in ${event.retryInMs ?? '?'}ms)`,
        event.error
      )) as never);
    p.on('sync', ((isSynced: boolean) =>
      logger.info(`Provider sync state: ${isSynced ? 'synced' : 'not synced'}`)) as never);

    const connectedAt = Date.now();
    let destroyed = false;
    return {
      on: emitter.on,
      off: emitter.off,
      describe: () => describeProvider(provider, { connectedAt, destroyed, path: this.docPath(workspaceId) }),
      destroy: () => {
        if (destroyed) return;
        destroyed = true;
        // y-cinder's destroy() drains the pending update cache (one final
        // committed save) before resolving — returned so durability-needing
        // callers can await it (optional Promise return on the C3 contract).
        return provider.destroy();
      },
    };
  }
}

/**
 * Read y-cinder's live provider state for the diagnostics export. Public
 * getters are read directly; the queue/retry internals are PRIVATE fields of
 * the y-cinder provider, read defensively through an untyped view — a field
 * that disappears in a future y-cinder simply reports `undefined`. Never
 * used for control flow.
 */
function describeProvider(
  provider: FireProvider,
  ctx: { connectedAt: number; destroyed: boolean; path: string }
): Record<string, unknown> {
  const internals = provider as unknown as Record<string, unknown>;
  const read = (key: string): unknown => {
    try {
      return internals[key];
    } catch {
      return undefined;
    }
  };
  const sizeOf = (value: unknown): number | undefined => {
    if (Array.isArray(value)) return value.length;
    if (value instanceof Set || value instanceof Map) return value.size;
    return undefined;
  };
  let pendingBytes: number | undefined;
  const pending = read('_pendingUpdates');
  if (Array.isArray(pending)) {
    pendingBytes = pending.reduce(
      (sum: number, u: unknown) => sum + (u instanceof Uint8Array ? u.byteLength : 0),
      0
    );
  }
  const safeGet = <T>(get: () => T): T | undefined => {
    try {
      return get();
    } catch {
      return undefined;
    }
  };
  return {
    transport: 'firestore',
    path: ctx.path,
    connectedAt: ctx.connectedAt,
    destroyed: ctx.destroyed,
    synced: safeGet(() => provider.synced),
    epoch: safeGet(() => provider.epoch),
    isCompacting: safeGet(() => provider.isCompacting),
    providerDestroyed: read('_isDestroyed'),
    epochFenced: read('_epochFenced'),
    initialSyncInFlight: read('_initialSyncInFlight'),
    pendingUpdates: sizeOf(pending),
    pendingBytes,
    pendingSince: read('_pendingSince'),
    saveInFlight: read('_inflightSave') != null,
    deferredUpdateBlobs: sizeOf(read('_deferredUpdateBlobs')),
    saveRetryCount: read('_saveRetryCount'),
    syncRetryCount: read('_syncRetryCount'),
    offlineRetryCount: read('_offlineRetryCount'),
    listenerRetryCount: read('_listenerRetryCount'),
    listenersAttachedAt: read('_listenersAttachedAt'),
    activeListeners: sizeOf(read('_unsubscribers')),
    corruptedDocIds: (() => {
      const ids = read('_corruptedDocIds');
      return ids instanceof Set ? [...ids].map(String).slice(0, 50) : undefined;
    })(),
    compactionFailures: read('_compactionFailures'),
    compactionBackoffUntil: read('_compactionBackoffUntil'),
    clockOffsetMs: read('_cachedClockOffset'),
    maxWaitTime: read('maxWaitTime'),
    maxUpdatesThreshold: read('maxUpdatesThreshold'),
  };
}
