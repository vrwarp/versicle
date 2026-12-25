/**
 * `checkpoints` repository — local Yjs recovery checkpoints. Only the IDB
 * access lives here: CheckpointService itself is in domains/sync/checkpoints.
 */
import { getConnection } from '../connection';
import { runExclusiveIdbWrite, write } from '../write-gate';
import { createLogger } from '@lib/logger';
import type { SyncCheckpointSummary } from '~types/sync';
import type { SyncCheckpointRow } from '../rows/app';

const logger = createLogger('CheckpointsRepo');

/** Rolling cap on unprotected checkpoints (the prune skips protected rows). */
const CHECKPOINT_LIMIT = 10;

/**
 * Every row of this store embeds a full copy of the CRDT document (`blob`),
 * and IndexedDB cannot project fields: reading a row reads the document. A
 * `getAll()` therefore costs (rows × document size) of I/O, deserialization
 * and heap — ten checkpoints of an 18 MB document is 180 MB. So anything that
 * runs unprompted (boot, sync connect, the prune inside `add`) answers from
 * index KEYS instead: `by_trigger_timestamp` carries `[trigger, timestamp]`
 * and the primary key is the id. Only an explicit user action (the Recovery
 * panel's list, a restore) reads rows.
 */
const triggerRange = (trigger: string, olderThan = Infinity): IDBKeyRange =>
  IDBKeyRange.bound([trigger, -Infinity], [trigger, olderThan], false, olderThan !== Infinity);

class CheckpointsRepo {
  /**
   * Persist a checkpoint. Owns BOTH protected-flag invariants inside ONE
   * gated transaction:
   *
   * - Supersede-older-protected: only one migration can be in flight at a
   *   time, so only the NEWEST protected checkpoint stays pinned — older
   *   protected rows are returned to the normal pruning rotation.
   * - Prune-skip-protected: when over CHECKPOINT_LIMIT, oldest rows are
   *   deleted first but protected rows are never pruned (rows persisted
   *   before the flag existed are treated as unprotected).
   *
   * The cursor awaits keep the transaction active via continue() requests
   * (not the inactive-across-await WebKit trap), and the whole transaction
   * holds the cross-context write gate.
   */
  async add(
    record: Omit<SyncCheckpointRow, 'id' | 'protected'>,
    opts?: { protected?: boolean },
  ): Promise<number> {
    const db = await getConnection();
    return runExclusiveIdbWrite(async () => {
      const checkpoint = {
        ...record,
        ...(opts?.protected ? { protected: true } : {}),
      };

      const tx = db.transaction('checkpoints', 'readwrite');
      // autoIncrement key: IDB assigns `id` at add-time, so the insert shape
      // legitimately lacks it — asserted to the row type, not `any`.
      const id = await tx.store.add(checkpoint as SyncCheckpointRow);

      // Supersede older protected checkpoints: only one migration can be in
      // flight at a time, so only the newest protected checkpoint stays pinned.
      if (opts?.protected) {
        let cursor = await tx.store.openCursor();
        while (cursor) {
          if (cursor.value?.protected === true && cursor.primaryKey !== id) {
            const unprotected = { ...cursor.value };
            delete unprotected.protected;
            await cursor.update(unprotected);
            logger.info(`Unprotected superseded checkpoint #${cursor.primaryKey}`);
          }
          cursor = await cursor.continue();
        }
      }

      // Prune old checkpoints
      const count = await tx.store.count();
      if (count > CHECKPOINT_LIMIT) {
        // Since keys are auto-incrementing integers, the smallest keys are the oldest.
        // Protected checkpoints (in-flight migration backups) are never pruned;
        // records persisted before the flag existed are treated as unprotected.
        //
        // perf: walk the KEYS oldest-first and read only the candidate row
        // (its `protected` flag is not indexable). A value cursor here
        // deserialized every checkpoint's document copy to delete one row.
        let deleted = 0;
        let cursor = await tx.store.openKeyCursor();
        while (cursor && deleted < count - CHECKPOINT_LIMIT) {
          const candidate = await tx.store.get(cursor.primaryKey);
          if (candidate?.protected !== true) {
            await tx.store.delete(cursor.primaryKey);
            deleted++;
          }
          cursor = await cursor.continue();
        }
      }

      await tx.done;
      return id as number;
    }, 'checkpoints.add');
  }

  /**
   * All checkpoints, newest first, without their document copies. Reading a
   * row reads its copy, so rows are taken one at a time and the copy is let go
   * of at once: a list of ten never holds more than one. {@link get} reads the
   * one that is wanted.
   */
  async list(): Promise<SyncCheckpointSummary[]> {
    const db = await getConnection();
    const summaries: SyncCheckpointSummary[] = [];
    let cursor = await db.transaction('checkpoints').store.openCursor();
    while (cursor) {
      const { blob: _blob, ...summary } = cursor.value;
      summaries.push(summary);
      cursor = await cursor.continue();
    }
    return summaries.sort((a, b) => b.timestamp - a.timestamp);
  }

  async get(id: number): Promise<SyncCheckpointRow | undefined> {
    const db = await getConnection();
    return db.get('checkpoints', id);
  }

  async remove(id: number): Promise<void> {
    await write(['checkpoints'], (tx) => {
      tx.objectStore('checkpoints').delete(id);
    });
  }

  /**
   * Timestamp of the newest checkpoint with the given trigger, or undefined
   * when there is none (createAutomaticCheckpoint's read). Answered from the
   * `by_trigger_timestamp` index keys — no row, and so no document copy, is
   * read. This runs on every sync connect.
   */
  async latestTimestampByTrigger(trigger: string): Promise<number | undefined> {
    const db = await getConnection();
    const cursor = await db
      .transaction('checkpoints')
      .store.index('by_trigger_timestamp')
      .openKeyCursor(triggerRange(trigger), 'prev');
    return cursor ? cursor.key[1] : undefined;
  }

  /**
   * Ids of the checkpoints with the given trigger created before `cutoff`
   * (the boot-time zombie sweep's read). Index keys only, like
   * {@link latestTimestampByTrigger}.
   */
  async idsByTriggerOlderThan(trigger: string, cutoff: number): Promise<number[]> {
    const db = await getConnection();
    return db.getAllKeysFromIndex('checkpoints', 'by_trigger_timestamp', triggerRange(trigger, cutoff));
  }
}

export const checkpoints = new CheckpointsRepo();
