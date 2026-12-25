/**
 * `WorkspaceService` — create/switch/delete/list over the C3 `SyncBackend`
 * (phase4-sync-strangler.md §D2): the workspace flows run over injected
 * ports (no store imports — the `activeWorkspaceId` reads/writes go through
 * SyncStatePort, the connection hooks come from the orchestrator).
 *
 * `switchWorkspace` is the §D4 staged swap: pre-flight → protected backup →
 * download (pure read) → verify the download → durable staging → STAGED
 * commit → reload. The destructive apply happens on the NEXT boot, in the
 * migration interceptor's STAGED arm (stagedSwap.applyStagedSwap), which is
 * idempotent and crash-resumable. Nothing destructive — and no state-machine
 * engagement — happens before the downloaded state has been verified and
 * durably staged.
 */
import type { WorkspaceMetadata } from '~types/workspace';
import { WorkspaceDeletedError } from '~types/errors';
import { createLogger } from '@lib/logger';
import { generateSecureId } from '@lib/crypto';
import type { PurgeReport, SyncBackend } from '../backend/SyncBackend';
import type { SyncEventBus } from '../events';
import { downloadWorkspaceState } from '../core/downloadWorkspaceState';
import { readDocSchemaVersion } from '../core/quarantine';
import type { CheckpointsPort, MigrationStatePort, SyncStatePort } from '../core/ports';
import { stageWorkspaceState, pauseIfArmed } from './stagedSwap';

const logger = createLogger('WorkspaceService');

/** How long each cloud step of a restore fork may take before it is refused. */
const RESTORE_FORK_STEP_TIMEOUT_MS = 15_000;

/** Rejects with `message` if `step` has not settled within `timeoutMs`. */
function withinTimeLimit<T>(step: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    step.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export interface WorkspaceServiceDeps {
  events: SyncEventBus;
  syncState: SyncStatePort;
  checkpoints: CheckpointsPort;
  migrationState: MigrationStatePort;
  currentSchemaVersion: number;
  onObsolete: (incomingVersion: number) => void;
  /** Test-flag debounce override in ms; 0 when unset. */
  debounceOverrideMs: () => number;
  maxUpdatesThreshold: () => number;
  // ── Orchestrator hooks (the connection lifecycle stays its property) ──
  /**
   * Sever the live provider connection — SCOPED, not a full manager
   * destroy (createWorkspace reconnect prep; delete-of-the-active
   * workspace).
   */
  disconnect: () => void;
  /** Re-run the connect sequence for the given uid (after create). */
  reconnect: (uid: string) => Promise<void>;
}

/** A new workspace prepared for a restore — see {@link WorkspaceService.prepareRestoreFork}. */
export interface RestoreFork {
  workspaceId: string;
  name: string;
  /** Sever the live connection and tie this device to the new workspace. */
  activate(): void;
  /** Undo `activate()` and retire the unused workspace (the restore failed). */
  abandon(): Promise<void>;
}

export class WorkspaceService {
  constructor(private readonly deps: WorkspaceServiceDeps) {}

  /**
   * Create a new workspace.
   * Flow A: Generates ID, writes metadata to the backend, switches active
   * workspace, reconnects (empty remote = local becomes source of truth).
   */
  async create(backend: SyncBackend, uid: string, name: string): Promise<string> {
    const workspaceId = generateSecureId('ws');

    const metadata: WorkspaceMetadata = {
      workspaceId,
      name,
      createdAt: Date.now(),
      schemaVersion: this.deps.currentSchemaVersion,
    };

    await backend.createWorkspace(metadata);
    logger.info(`Created workspace: ${name} (${workspaceId})`);

    // Update active workspace
    this.deps.syncState.setActiveWorkspaceId(workspaceId);

    // Reconnect with new path (empty remote = local becomes source of truth)
    this.deps.disconnect();
    await this.deps.reconnect(uid);

    return workspaceId;
  }

  /**
   * Prepare a FRESH workspace for a restore (a backup or a checkpoint).
   *
   * Restoring an older snapshot into the workspace it came from does not
   * hold: the restored items are the very CRDT items the cloud already
   * marked deleted or overwrote, so the first sync re-applies those changes
   * and the restore is silently undone. A new, empty workspace has no such
   * history — the restored library becomes its source of truth, and the old
   * workspace (which the other devices keep using) is left untouched.
   *
   * Two-phase so nothing is switched until the caller is committed to the
   * restore, and a failed restore puts everything back:
   *  - the workspace is created HERE, and a failure (offline) rejects before
   *    anything destructive ran — the restore must not go ahead and then
   *    quietly reconnect to the old workspace;
   *  - `activate()` severs the live connection and points this device at the
   *    new workspace (call it right before the restore);
   *  - `abandon()` reverts the tie, retires the unused workspace and
   *    reconnects (call it if the restore then fails).
   */
  async prepareRestoreFork(backend: SyncBackend, uid: string, name: string): Promise<RestoreFork> {
    const previousWorkspaceId = this.deps.syncState.getActiveWorkspaceId();
    const workspaceId = generateSecureId('ws');

    // Prove the server is reachable FIRST, and bound every step in time.
    // An offline write does not fail — it queues and resolves whenever the
    // connection returns — so an unbounded await here left the restore
    // hanging with no error and then ran it minutes or hours later, over
    // whatever had been done in between. A server READ rejects when offline;
    // after the limit the restore is refused for good (the caller never
    // gets a fork to activate).
    await withinTimeLimit(
      backend.listWorkspaces({ authoritative: true }),
      RESTORE_FORK_STEP_TIMEOUT_MS,
      'The cloud could not be reached, so the restore was not started. Check your connection and try again.',
    );
    await withinTimeLimit(
      backend.createWorkspace({
        workspaceId,
        name,
        createdAt: Date.now(),
        schemaVersion: this.deps.currentSchemaVersion,
      }),
      RESTORE_FORK_STEP_TIMEOUT_MS,
      'A new cloud library could not be created in time, so the restore was not started. Check your connection and try again.',
    );
    logger.info(`Created workspace for restore: ${name} (${workspaceId})`);

    return {
      workspaceId,
      name,
      activate: () => {
        this.deps.disconnect();
        this.deps.syncState.setActiveWorkspaceId(workspaceId);
      },
      abandon: async () => {
        this.deps.syncState.setActiveWorkspaceId(previousWorkspaceId);
        try {
          await withinTimeLimit(
            backend.tombstoneWorkspace(workspaceId),
            RESTORE_FORK_STEP_TIMEOUT_MS,
            'timed out',
          );
        } catch (e) {
          logger.warn(`Could not retire the unused restore workspace ${workspaceId}`, e);
        }
        try {
          await this.deps.reconnect(uid);
        } catch (e) {
          logger.warn('Could not reconnect after an abandoned restore', e);
        }
      },
    };
  }

  /**
   * Switch to an existing workspace — the §D4 staged swap.
   *
   * Everything before the STAGED commit is a PURE READ of live state: no
   * state-machine engagement, no `activeWorkspaceId` write, no wipe.
   * (Locking the state machine or flipping the id BEFORE the download would
   * leave a dangling AWAITING state after a crash during download; this
   * ordering shrinks the pre-commit crash window to zero.) The
   * destructive apply runs on the next boot, idempotently, from durable
   * staging (stagedSwap.applyStagedSwap).
   */
  async switch(backend: SyncBackend, targetWorkspaceId: string): Promise<void> {
    const { events, syncState, checkpoints, migrationState } = this.deps;

    const currentWorkspaceId = syncState.getActiveWorkspaceId();
    if (targetWorkspaceId === currentWorkspaceId) {
      logger.info('Already on the target workspace, no switch needed');
      return;
    }

    logger.info(`Switching workspace: ${currentWorkspaceId} → ${targetWorkspaceId}`);

    // Step 1: Pre-flight validation.
    const isAlive = await backend.isWorkspaceAlive(targetWorkspaceId);
    if (!isAlive) {
      events.emit({
        type: 'workspace-tombstoned',
        workspaceId: targetWorkspaceId,
        context: 'switch',
      });
      throw new WorkspaceDeletedError();
    }

    try {
      // Step 2: Backup current state.
      // Protected: the rolling checkpoint prune must not delete the
      // rollback target while the migration state machine is unresolved.
      logger.info('Creating pre-migration checkpoint...');
      const backupId = await checkpoints.createCheckpoint('pre-migration', { protected: true });
      logger.info(`Pre-migration checkpoint created: #${backupId}`);

      // Step 3: Download — a pure read into a temp doc. A synchronous
      // connect failure rejects, and so does a timeout (both routed to the
      // non-destructive catch below). Resolving on timeout "with whatever
      // synced" staged a PARTIAL library on a slow connection, and the
      // switch then committed to it as if it were the whole workspace.
      logger.info('Downloading remote workspace state...');
      events.emit({ type: 'switch', phase: 'downloading' });

      const maxWaitTime = this.deps.debounceOverrideMs() || 2000;
      let incomingVersion = 1;
      const remoteBlob = await downloadWorkspaceState(backend, targetWorkspaceId, {
        maxWaitTimeMs: maxWaitTime,
        maxUpdatesThreshold: this.deps.maxUpdatesThreshold(),
        timeoutMs: 15000,
        onAttachError: 'reject',
        onTimeout: 'reject',
        // Read off the temp doc the blob is encoded from, so the library is
        // not integrated into a second doc just for its version.
        inspect: (doc) => {
          incomingVersion = readDocSchemaVersion(doc);
        },
      });

      // Step 4: Verify — quarantine layer 1 for the
      // switch path (§D4 step 4 / §D5.1): the schema-version gate runs
      // BEFORE anything is staged or applied.
      events.emit({ type: 'switch', phase: 'verifying' });
      if (incomingVersion > this.deps.currentSchemaVersion) {
        this.deps.onObsolete(incomingVersion);
        throw new Error(
          `Workspace ${targetWorkspaceId} requires schema v${incomingVersion}; this app supports v${this.deps.currentSchemaVersion}`
        );
      }

      // Step 5: Stage durably. Still non-destructive — the staging
      // database is scratch space until the state machine commits.
      await stageWorkspaceState(remoteBlob);
      events.emit({ type: 'switch', phase: 'staged' });

      // Step 6: THE commit point. From here the switch is resolvable on
      // every subsequent boot: STAGED → idempotent apply → the existing
      // AWAITING_CONFIRMATION flow. Order per §D4: state machine first —
      // the apply reconciles `activeWorkspaceId` itself, so a kill between
      // these lines cannot strand the id.
      migrationState.setStaged(
        targetWorkspaceId,
        backupId,
        currentWorkspaceId ?? undefined
      );
      syncState.setActiveWorkspaceId(targetWorkspaceId);

      await pauseIfArmed('swap:staged');
      window.location.reload();
    } catch (error) {
      logger.error('Workspace switch failed:', error);
      // Nothing destructive has run and the state machine was never
      // engaged (the STAGED commit is the last fallible step), so abort
      // is a pure cleanup: drop any partial state-machine write and keep
      // the user exactly where they were.
      migrationState.clear();
      syncState.setActiveWorkspaceId(currentWorkspaceId);
      events.emit({ type: 'switch', phase: 'failed-aborted' });
      throw error;
    }
  }

  /**
   * List available workspaces (tombstoned filtered by the backend). Rejects when
   * the server cannot be reached: an empty list would read as "no workspaces yet".
   */
  async list(backend: SyncBackend): Promise<WorkspaceMetadata[]> {
    return backend.listWorkspaces({ authoritative: true });
  }

  /**
   * The honest delete: tombstone → purge → conditional sever.
   *
   * Real and mock backends share these semantics: deleting
   * the ACTIVE workspace first detaches the live provider (a connection
   * must not keep syncing into a workspace being tombstoned) and severs
   * the local tie afterwards; deleting a NON-active workspace touches
   * neither — the active connection stays up throughout.
   *
   * Order matters for crash-safety (§D1): the tombstone lands first, so
   * server rules immediately deny new data writes and a crash mid-purge
   * leaves a re-runnable tombstoned husk (the purge maintenance action
   * cleans those).
   */
  async delete(backend: SyncBackend, workspaceId: string): Promise<void> {
    const activeWorkspaceId = this.deps.syncState.getActiveWorkspaceId();
    const wasActive = activeWorkspaceId === workspaceId;

    if (wasActive) {
      // Scoped sever, not a full destroy: only the live attachment to the
      // workspace being deleted comes down.
      this.deps.disconnect();
    }

    await backend.tombstoneWorkspace(workspaceId);
    const report = await backend.purgeWorkspace(workspaceId);
    this.deps.events.emit({ type: 'workspace-purged', report });

    if (wasActive) {
      this.deps.syncState.setActiveWorkspaceId(null);
    }

    logger.info(
      `Workspace deleted: ${workspaceId} (tombstoned; purged ${report.docsDeleted} docs, ` +
        `${report.blobsDeleted} blobs; active tie ${wasActive ? 'severed' : 'kept'})`
    );
  }

  /**
   * The one-time "Purge deleted workspaces" maintenance action:
   * walk the full directory (tombstoned entries included) and purge the
   * residuals that earlier deletes left behind — `history`/`maintenance`/
   * `metadata` docs and Storage blobs survived an updates-only purge.
   * Re-asserts each tombstone first (idempotent; also closes any
   * crash-mid-delete husk), then sweeps. Safe to run repeatedly.
   */
  async purgeDeleted(backend: SyncBackend): Promise<PurgeReport> {
    const all = await backend.listWorkspaces({ includeDeleted: true });
    const deleted = all.filter((ws) => ws.deletedAt);
    const total: PurgeReport = { docsDeleted: 0, blobsDeleted: 0 };

    for (const ws of deleted) {
      await backend.tombstoneWorkspace(ws.workspaceId);
      const report = await backend.purgeWorkspace(ws.workspaceId);
      total.docsDeleted += report.docsDeleted;
      total.blobsDeleted += report.blobsDeleted;
    }

    logger.info(
      `Purged ${deleted.length} deleted workspace(s): ${total.docsDeleted} docs, ` +
        `${total.blobsDeleted} blobs.`
    );
    this.deps.events.emit({ type: 'workspace-purged', report: total });
    return total;
  }
}
