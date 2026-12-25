/**
 * THE single SyncEvent subscriber (phase4-sync-strangler.md §D3):
 * presentation and store mirroring for the sync domain live HERE, nowhere
 * else.
 *
 * Ownership rule (risk R6): app/ owns intervals + presentation (toast keys,
 * useSyncStore writes); domains/sync owns transport + events. The copy
 * itself lives in the typed catalog (kernel/locale/messages.ts, `sync.*`
 * namespace) — this file maps events to keys+params, and editing copy
 * cannot touch the transport OR this mapping.
 *
 * `lastSyncTime` semantics: driven by `flushed` (a committed save) and by
 * NOTHING else. Both transports announce committed saves — the mock, and
 * the real Firestore path via the y-cinder provider's `saved` event.
 *
 * Registered by the `syncInit` boot task with ctx.addCleanup.
 */
import { getSyncEventBus } from '@domains/sync/events';
import { peekSyncOrchestrator } from './createSync';
import { stopDeviceHeartbeat } from '@app/boot/backgroundTasks';
import { useSyncStore } from '@store/useSyncStore';
import { useToastStore } from '@store/useToastStore';
import { recordSyncEvent } from './diagnostics/recorder';

export function wireSyncEvents(): () => void {
  return getSyncEventBus().on((event) => {
    // Diagnostics tap (src/app/sync/diagnostics): history only, no behavior.
    recordSyncEvent(event);
    const toast = useToastStore.getState().showToast;
    const sync = useSyncStore.getState();

    switch (event.type) {
      // The sync store is persisted: every `set`, identical values included,
      // writes localStorage and notifies subscribers. Events repeat states
      // (stop/start cycles, auth re-emits), so only changes are written.
      case 'status':
        if (sync.firestoreStatus !== event.status) sync.setFirestoreStatus(event.status);
        break;

      case 'auth':
        if (sync.firebaseAuthStatus !== event.status) sync.setFirebaseAuthStatus(event.status);
        if (sync.firebaseUserEmail !== event.email) sync.setFirebaseUserEmail(event.email);
        break;

      case 'flushed':
        sync.setLastSyncTime(event.at);
        break;

      case 'clean-sync':
        if (event.phase === 'started') {
          toast('sync.cleanSync.started', 'info');
        } else if (event.phase === 'applied') {
          toast('sync.cleanSync.applied', 'success');
        } else {
          toast('sync.cleanSync.failed', 'error');
        }
        break;

      case 'switch':
        if (event.phase === 'downloading') {
          toast('sync.switch.downloading', 'info');
        } else if (event.phase === 'failed-rolling-back') {
          toast('sync.switch.failedRollingBack', 'error');
        } else if (event.phase === 'failed-aborted') {
          toast('sync.switch.failedAborted', 'error');
        }
        break;

      case 'workspace-tombstoned':
        if (event.context === 'connect') {
          toast('sync.tombstoned.connect', 'error', 8000);
        } else {
          toast('sync.tombstoned.switch', 'error');
        }
        break;

      case 'connection-error':
        if (event.permissionDenied) {
          toast('sync.rulesOutOfDate', 'error', 10000);
        }
        break;

      case 'sync-failure':
        if (event.permissionDenied) {
          toast('sync.rulesOutOfDate', 'error', 10000);
        } else {
          toast('sync.failure.maxAttempts', 'error', 5000);
        }
        break;

      case 'save-rejected':
        if (event.permissionDenied) {
          toast('sync.rulesOutOfDate', 'error', 10000);
        } else if (event.code === 'document-too-large') {
          toast({ key: 'sync.saveRejected.tooLarge', params: { sizeBytes: String(event.sizeBytes) } }, 'error', 8000);
        } else if (event.code === 'max-retries-exceeded') {
          toast('sync.saveRejected.maxRetries', 'error', 5000);
        }
        break;

      case 'local-persistence-unavailable':
        toast('sync.persistenceUnavailable', 'error');
        break;

      case 'account-changed':
        toast('sync.accountChanged', 'info', 12000);
        break;

      case 'epoch-changed':
        // y-cinder epoch squash: the provider fenced itself; the local doc
        // must be rebuilt from the new epoch's snapshot before syncing can
        // resume. Until the staged-swap recovery flow is wired, surface it
        // — data is safe (nothing was applied or dropped), sync is simply
        // paused for this tab until reload.
        toast(
          event.self ? 'sync.epochChanged.self' : 'sync.epochChanged',
          'info',
          10000,
          { label: 'common.reload', onAction: () => window.location.reload() },
        );
        break;

      case 'workspace-purged':
        // The delete / purge maintenance action: tell the user what
        // actually got removed remotely. Params arrive pre-pluralized (the
        // catalog carries no ICU plural support yet — see kernel/locale/messages.ts).
        toast(
          {
            key: 'sync.workspacePurged',
            params: {
              docs: `${event.report.docsDeleted} document${event.report.docsDeleted === 1 ? '' : 's'}`,
              blobs: `${event.report.blobsDeleted} blob${event.report.blobsDeleted === 1 ? '' : 's'}`,
            },
          },
          'info'
        );
        break;

      case 'obsolete':
        // Quarantine (§D5): sever the provider connection (a destroy, not a
        // status label) and stop the device heartbeat — zero outbound
        // writes after the lock. The UI lock itself is set by
        // handleObsoleteClient (store/yjs-provider), which emitted this.
        // peek (not get): if sync never composed there is no connection to
        // sever, and composing the firebase chunk just to sever would be
        // absurd (the firebase code loads on first use).
        peekSyncOrchestrator()?.severObsoleteConnection();
        stopDeviceHeartbeat();
        break;

      default:
        break;
    }
  });
}
