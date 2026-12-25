/**
 * `ProviderConnection` — attach/detach of the ONE live `SyncConnection`
 * (phase4-sync-strangler.md §D2): wires the normalized transport events
 * onto the typed SyncEvent bus (no UX copy — wireSyncEvents presents) and
 * owns the §D5 layer-2 live quarantine observer on the `meta` map.
 *
 * Pinned by the orchestrator characterization and quarantine suites.
 */
import type { FirestoreSyncStatus } from '~types/sync';
import type * as Y from 'yjs';
import { createLogger } from '@lib/logger';
import type { ConnectOptions, SyncBackend, SyncConnection } from '../backend/SyncBackend';
import { isPermissionDeniedEvent } from '../backend/permissionDenied';
import type { SyncEventBus } from '../events';

const logger = createLogger('ProviderConnection');

export interface ProviderConnectionDeps {
  events: SyncEventBus;
  doc: () => Y.Doc;
  currentSchemaVersion: number;
  /** Quarantine handle — UI lock + `obsolete` announcement. */
  onObsolete: (incomingVersion: number) => void;
  /** The orchestrator's status fan-out. */
  setStatus: (status: FirestoreSyncStatus) => void;
}

export class ProviderConnection {
  private connection: SyncConnection | null = null;
  /** Detach handle for the live `meta` quarantine observer (§D5.2). */
  private metaQuarantineCleanup: (() => void) | null = null;
  /** Diagnostics: where/when the current connection was attached. */
  private attachedWorkspaceId: string | null = null;
  private attachedAt: number | null = null;

  constructor(private readonly deps: ProviderConnectionDeps) {}

  isAttached(): boolean {
    return this.connection !== null;
  }

  /**
   * Attach the live doc to the workspace's replicated document and report
   * `connected` — unless the synchronous pre-attach `meta` check quarantined
   * the doc, in which case the connection is already torn down again by the
   * time this returns (the `obsolete` event's subscriber severs through the
   * orchestrator re-entrantly).
   */
  attach(backend: SyncBackend, workspaceId: string, opts: ConnectOptions): void {
    const deps = this.deps;
    const events = deps.events;
    // Two connect sequences can overlap when the active library changes while
    // the first is still in flight. The provider the later one replaces would
    // otherwise keep its listeners and go on saving with no owner left to
    // destroy it.
    this.releaseConnection();
    deps.setStatus('connecting');

    try {
      const connection = backend.connect(deps.doc(), workspaceId, opts);
      this.connection = connection;
      this.attachedWorkspaceId = workspaceId;
      this.attachedAt = Date.now();

      // The transport recovers by itself, and only announces it through its
      // success events: a re-sync after a listener failure ends in `synced`,
      // and a rejected batch stays queued and goes out with the next `saved`.
      // Without clearing the status there, one failed save left "Sync Error"
      // up until a reload while everything was syncing again. Each side only
      // clears its own failure (a save going through says nothing about the
      // listeners).
      let listening = true;
      let saving = true;
      const reportRecovered = (): void => {
        if (listening && saving && this.connection === connection) deps.setStatus('connected');
      };

      // Transport error events, normalized by the backend adapter.
      // No UX here: the transport announces, wireSyncEvents presents.
      connection.on('connection-error', (event) => {
        logger.error('Firestore connection error:', event);
        listening = false;
        deps.setStatus('error');
        events.emit({
          type: 'connection-error',
          permissionDenied: isPermissionDeniedEvent(event),
        });
      });

      connection.on('sync-failure', (error) => {
        logger.error('Firestore sync failure after max retries:', error);
        listening = false;
        deps.setStatus('error');
        events.emit({
          type: 'sync-failure',
          permissionDenied: isPermissionDeniedEvent(error),
        });
      });

      connection.on('save-rejected', (event) => {
        logger.error('Firestore save rejected:', event);
        saving = false;
        deps.setStatus('error');
        events.emit({
          type: 'save-rejected',
          code: event.code,
          sizeBytes: event.sizeBytes,
          permissionDenied: isPermissionDeniedEvent(event),
        });
      });

      connection.on('synced', () => {
        logger.info(`Initial sync complete for workspace: ${workspaceId}`);
        if (!listening) {
          listening = true;
          reportRecovered();
        }
      });

      connection.on('corrupted-document', (event) => {
        logger.error('Firestore reported a corrupted document (quarantined by the provider):', event);
      });

      // A committed save → lastSyncTime (the `flushed` semantics).
      connection.on('saved', (at) => {
        events.emit({ type: 'flushed', at });
        if (!saving) {
          saving = true;
          reportRecovered();
        }
      });

      // Epoch transition (y-cinder squash): the provider has fenced
      // itself — nothing syncs in either direction until the local doc is
      // rebuilt from the new epoch's snapshot. Surface it and report the
      // connection down; the recovery flow (staged swap + reload) is the
      // subscriber's decision.
      connection.on('epoch-changed', (event) => {
        logger.warn(
          `Replicated document moved to epoch ${event.epoch} ` +
            `(local epoch ${event.previousEpoch}${event.self ? ', squashed by this device' : ''}). ` +
            'Sync is fenced until the local doc is rebuilt from the new snapshot.'
        );
        deps.setStatus('disconnected');
        events.emit({
          type: 'epoch-changed',
          epoch: event.epoch,
          previousEpoch: event.previousEpoch,
          self: event.self,
        });
      });

      // Quarantine layer 2 — live observer (§D5.2): y-cinder applies
      // remote updates to the doc internally, so the guard sits on the
      // `meta` map and fires synchronously on transaction commit. The
      // local Y-merge of that one transaction has happened (accepted
      // residual, pinned by the F.2 contract test); enforcement
      // destroys the provider so nothing further flows either way.
      const metaMap = deps.doc().getMap('meta');
      const checkMetaVersion = (): void => {
        const incoming = metaMap.get('schemaVersion');
        if (typeof incoming === 'number' && incoming > deps.currentSchemaVersion) {
          logger.warn(
            `Live quarantine: meta.schemaVersion v${incoming} > supported v${deps.currentSchemaVersion}.`
          );
          deps.onObsolete(incoming);
        }
      };
      metaMap.observe(checkMetaVersion);
      this.metaQuarantineCleanup = () => metaMap.unobserve(checkMetaVersion);
      // A doc already past CURRENT must not attach at all.
      checkMetaVersion();
      if (!this.connection) {
        // checkMetaVersion → onObsolete → severObsoleteConnection already
        // tore the connection down; do not report connected.
        return;
      }

      // The provider connects automatically in the background
      logger.info(`Connected to workspace: ${workspaceId}`);
      deps.setStatus('connected');
    } catch (error) {
      logger.error('Failed to connect:', error);
      deps.setStatus('error');
    }
  }

  /**
   * Read-only snapshot for the sync diagnostics export: whether a
   * connection is attached, to which workspace, since when, and whatever
   * the transport itself reports (SyncConnection.describe).
   */
  describe(): Record<string, unknown> {
    let transport: Record<string, unknown> | null = null;
    try {
      transport = this.connection?.describe?.() ?? null;
    } catch (error) {
      transport = { describeError: String(error) };
    }
    return {
      attached: this.connection !== null,
      workspaceId: this.connection ? this.attachedWorkspaceId : null,
      attachedAt: this.connection ? this.attachedAt : null,
      liveQuarantineObserver: this.metaQuarantineCleanup !== null,
      transport,
    };
  }

  /** Detach the provider (flush + destroy) and report `disconnected`. */
  detach(): void {
    this.releaseConnection();
    this.deps.setStatus('disconnected');
  }

  private releaseConnection(): void {
    if (this.metaQuarantineCleanup) {
      this.metaQuarantineCleanup();
      this.metaQuarantineCleanup = null;
    }
    if (this.connection) {
      try {
        // destroy() may be async (the final commit of a real provider); a
        // rejection must be logged, not escape as an unhandled rejection.
        Promise.resolve(this.connection.destroy()).catch((error) => {
          logger.error('Error destroying provider:', error);
        });
        logger.debug('Provider destroyed');
      } catch (error) {
        logger.error('Error destroying provider:', error);
      }
      this.connection = null;
    }
  }
}
