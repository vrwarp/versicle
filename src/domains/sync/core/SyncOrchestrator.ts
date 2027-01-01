/**
 * `SyncOrchestrator` — the sync domain's lifecycle owner
 * (phase4-sync-strangler.md §D2): the only `start()`, the auth→connect
 * sequencing, clean-sync routing, the §D5 quarantine layers 1+3 on the
 * connect path, and the status fan-out onto the typed SyncEvent bus.
 *
 * AuthSession owns auth, ProviderConnection owns the live attachment,
 * WorkspaceService owns the workspace flows; this module owns the order they
 * run in. Everything stateful it touches arrives via the injected deps
 * (src/domains/sync/core/ports.ts) — no store imports in here. Constructed
 * ONCE by the composition root (src/app/sync/createSync.ts), which the
 * `syncInit` boot task drives.
 *
 * Architecture:
 * - y-idb persistence: primary (always active, source of truth offline)
 * - the C3 SyncBackend connection: secondary cloud overlay, active only
 *   when authenticated.
 */
import type { User } from 'firebase/auth';
import { getFirebaseApp } from '@lib/sync/firebase-config';
import type { FirebaseApp } from 'firebase/app';
import * as Y from 'yjs';
import { createLogger } from '@lib/logger';
import type { FirestoreSyncStatus } from '~types/sync';
import type { WorkspaceMetadata } from '~types/workspace';
import { WorkspaceDeletedError } from '~types/errors';
import type { PurgeReport, SyncBackend } from '../backend/SyncBackend';
import { downloadWorkspaceState } from './downloadWorkspaceState';
import { uploadMissingState, type UploadMissingStateResult } from './uploadMissingState';
import { readDocSchemaVersion } from './quarantine';
import { AuthSession, type AuthChangeCallback } from './AuthSession';
import { ProviderConnection } from './ProviderConnection';
import { WorkspaceService, type RestoreFork } from '../workspaces/WorkspaceService';
import type { SyncBackendSelection, SyncOrchestratorConfig, SyncOrchestratorDeps } from './ports';

const logger = createLogger('SyncOrchestrator');

type StatusChangeCallback = (status: FirestoreSyncStatus) => void;

const DEFAULT_CONFIG: Required<SyncOrchestratorConfig> = {
  maxWaitFirestoreTime: 2000,
  maxUpdatesThreshold: 50,
};


/**
 * Saved in place of the library's owner once a DIFFERENT account has signed
 * in on this device: no cloud library may be made or joined for it until the
 * user creates or picks one (both stamp the real owner over this).
 */
const LIBRARY_CHOICE_OWED = '(choice-owed)';

/** The owed marker, carrying the tie it replaced: which account, which library. */
function parkTie(uid: string, workspaceId: string): string {
  return `${LIBRARY_CHOICE_OWED}|${uid}|${workspaceId}`;
}

function isChoiceOwed(owner: string | null | undefined): boolean {
  return typeof owner === 'string' && owner.startsWith(LIBRARY_CHOICE_OWED);
}

function parkedTie(owner: string | null | undefined): { uid: string; workspaceId: string } | null {
  if (!isChoiceOwed(owner)) return null;
  const [, uid, workspaceId] = (owner as string).split('|');
  return uid && workspaceId ? { uid, workspaceId } : null;
}

/** One run of the connect sequence, and the target it was started for. */
interface ConnectSequence {
  backend: SyncBackend;
  workspaceId: string;
  app: FirebaseApp | null;
  ready: Promise<void>;
}

export class SyncOrchestrator {
  private readonly config: Required<SyncOrchestratorConfig>;
  private backendSelection: SyncBackendSelection;
  private backend: SyncBackend | null = null;
  private status: FirestoreSyncStatus = 'disconnected';
  private statusCallbacks: Set<StatusChangeCallback> = new Set();
  private currentApp: FirebaseApp | null = null;
  private started = false;
  /** The connect sequence still running, clean sync included (see connect). */
  private connecting: ConnectSequence | null = null;
  /** A routeUnassignedClient pass is in flight (see handleAuthStateChange). */
  private routingUnassigned = false;

  private readonly auth: AuthSession;
  private readonly provider: ProviderConnection;
  private readonly workspaces: WorkspaceService;

  constructor(private readonly deps: SyncOrchestratorDeps) {
    this.config = { ...DEFAULT_CONFIG, ...deps.config };
    this.backendSelection = deps.backendSelection;

    this.auth = new AuthSession({
      events: deps.events,
      getMockSession: () => this.backendSelection.mockSession,
    });

    this.provider = new ProviderConnection({
      events: deps.events,
      doc: deps.doc,
      currentSchemaVersion: deps.currentSchemaVersion,
      onObsolete: deps.onObsolete,
      setStatus: (status) => this.setStatus(status),
    });

    this.workspaces = new WorkspaceService({
      events: deps.events,
      syncState: deps.syncState,
      checkpoints: deps.checkpoints,
      migrationState: deps.migrationState,
      currentSchemaVersion: deps.currentSchemaVersion,
      onObsolete: deps.onObsolete,
      debounceOverrideMs: deps.debounceOverrideMs,
      maxUpdatesThreshold: () => this.config.maxUpdatesThreshold,
      disconnect: () => this.provider.detach(),
      reconnect: (uid) => this.connect(uid),
    });
  }

  /**
   * Install the backend selection (composition root only — see
   * src/app/sync/createSync.ts).
   */
  setBackendSelection(selection: SyncBackendSelection): void {
    this.backendSelection = selection;
    this.backend = null;
  }

  /** The C3 backend bound to the authenticated uid (cached per uid). */
  private getBackend(uid: string): SyncBackend {
    if (!this.backend || this.backend.uid !== uid) {
      this.backend = this.backendSelection.factory(uid);
    }
    return this.backend;
  }

  /**
   * Start the orchestrator: evaluate the single enablement gate
   * (`(firebaseEnabled && isConfigured) || mockEnabled` — §D2), then run the
   * auth session, which drives connection through handleAuthStateChange.
   * Re-runnable: the settings UI re-initializes after enabling/configuring
   * Firebase without a reload.
   *
   * `bypassEnabledGate` exists for the explicit sign-in path: clicking
   * "Sign in" on a configured-but-not-yet-enabled client must be able to
   * register the auth listener (success then stamps `firebaseEnabled`).
   */
  async start(opts?: { bypassEnabledGate?: boolean }): Promise<void> {
    if (!opts?.bypassEnabledGate && !this.deps.isEnabled()) {
      logger.info('Sync disabled (firebaseEnabled flag off or not configured). Not starting.');
      this.auth.setAuthStatus('signed-out');
      return;
    }
    this.started = true;
    await this.auth.start((user) => {
      this.handleAuthStateChange(user);
    });
  }

  /** Handle Firebase auth state changes (incl. the synthesized mock user). */
  private async handleAuthStateChange(user: User | null): Promise<void> {
    this.auth.noteUser(user);

    if (user) {
      logger.info(`User signed in: ${user.email}`);
      this.auth.setAuthStatus('signed-in');
      // Successful sign-in stamps the persisted enablement flag (the
      // status/email mirrors ride the `auth` SyncEvent → wireSyncEvents).
      this.deps.syncState.setFirebaseEnabled(true);

      let currentWorkspace = this.getActiveWorkspaceId();

      // The saved library belongs to ANOTHER account (a different Google
      // account signed in, or the Firebase project changed). Its id would
      // resolve inside THIS account, and connecting would upload the first
      // account's library into the second. Drop the tie and stop: nothing is
      // provisioned or connected until the user picks a library for this
      // account in Sync settings.
      const owner = this.deps.syncState.getActiveWorkspaceOwner?.() ?? null;
      if (currentWorkspace && owner && owner !== user.uid) {
        logger.warn('Signed in with a different account than the active library belongs to; sync is paused until a library is chosen.');
        this.provider.detach();
        this.deps.syncState.setActiveWorkspaceId(null);
        // NOT cleared to "no owner": with neither id nor owner the next
        // start looked like a device that had never synced, and an account
        // with no library got "My Library" made for it — with the first
        // account's library uploaded into it. Remember that a choice is owed.
        // The tie itself is PARKED with its account rather than dropped: if
        // that account signs back in, the device goes back to syncing with
        // its library (below), and what was read meanwhile merges into it.
        this.deps.syncState.setActiveWorkspaceOwner?.(parkTie(owner, currentWorkspace));
        this.setStatus('disconnected');
        this.deps.events.emit({ type: 'account-changed' });
        return;
      }
      // The account a parked tie belongs to is back: pick it up again. It
      // used to be gone for good, leaving sync off with nothing said, and
      // re-picking the library by hand REPLACES the device's copy — losing
      // what was read and noted in between. A normal connect merges.
      const parked = currentWorkspace ? null : parkedTie(owner);
      if (parked && parked.uid === user.uid) {
        logger.info('The account this device was syncing with signed back in; resuming its library.');
        this.deps.syncState.setActiveWorkspaceId(parked.workspaceId);
        currentWorkspace = parked.workspaceId;
      }
      if (currentWorkspace) {
        // Stamp (or adopt, for a tie saved before owners were recorded).
        this.deps.syncState.setActiveWorkspaceOwner?.(user.uid);
      }
      currentWorkspace = this.getActiveWorkspaceId();

      // Smart Routing: Handle unassigned clients
      if (!currentWorkspace) {
        // One routing pass at a time: auth can report the same sign-in more
        // than once, and two passes that both saw "no libraries" each made
        // one — the account then had two "My Library" and devices split
        // between them.
        if (this.routingUnassigned) return;
        this.routingUnassigned = true;
        try {
          await this.routeUnassignedClient(user);
        } finally {
          this.routingUnassigned = false;
        }
        return;
      }

      // Only connect if we have a defined destination.
      // NOT awaited: connect() can throw WorkspaceDeletedError, which is
      // left unhandled on this path.
      this.connect(user.uid);
    } else {
      logger.info('User signed out');
      this.auth.setAuthStatus('signed-out');
      // A connect sequence still in flight must not attach once it resumes.
      this.connecting = null;
      this.provider.detach();
    }
  }

  /**
   * A signed-in client with no cloud library tied to it: make the first one
   * if the account has none, otherwise wait for the user to choose.
   */
  private async routeUnassignedClient(user: User): Promise<void> {
    logger.info('No active workspace assigned. Querying remote...');
    let availableWorkspaces: WorkspaceMetadata[];
    try {
      // AUTHORITATIVE: "none" must be the server's answer. A failed or
      // offline read also looks like an empty list, and provisioning on
      // that gave an account that already had a library a second one.
      availableWorkspaces = await this.getBackend(user.uid).listWorkspaces({ authoritative: true });
    } catch (error) {
      logger.warn('Could not list cloud libraries; not creating one. Will retry on the next sign-in or start.', error);
      this.setStatus('disconnected');
      return;
    }

    if (availableWorkspaces.length === 0) {
      // The library on this device came from another account (see
      // handleAuthStateChange): never upload it into this one unasked. It
      // stays paused until the user creates or picks a library themselves.
      if (isChoiceOwed(this.deps.syncState.getActiveWorkspaceOwner?.())) {
        logger.info('No cloud library in this account, and the local one came from another account: waiting for the user to choose.');
        this.setStatus('disconnected');
        this.deps.events.emit({ type: 'account-changed' });
        return;
      }
      logger.info('Zero remote workspaces found. Auto-provisioning "My Library"...');
      // createWorkspace automatically sets activeWorkspaceId and connects.
      await this.createWorkspace('My Library');
      return;
    }

    logger.info(
      `${availableWorkspaces.length} workspaces found. Halting connection until user selection.`
    );
    // Leave activeWorkspaceId as null. The UI must prompt them to choose.
    this.setStatus('disconnected');
    // Paused because the device's library came from another account: say so
    // on every start, or sync is simply off with no reason given.
    if (isChoiceOwed(this.deps.syncState.getActiveWorkspaceOwner?.())) {
      this.deps.events.emit({ type: 'account-changed' });
    }
  }

  /**
   * The connect sequence for an authenticated uid: tombstone pre-flight,
   * §D5 layer-1 pre-attach quarantine probe, pre-sync checkpoint, local
   * hydration barrier, §D5 layer-3 metadata stamp, then clean-sync routing.
   */
  async connect(uid: string): Promise<void> {
    const workspaceId = this.getActiveWorkspaceId();

    if (!workspaceId) {
      logger.info('Sync halted: No active workspace explicitly selected.');
      this.setStatus('disconnected');
      return;
    }

    // Auth reports one sign-in more than once: every start() re-registers the
    // listener, and the first sign-in flips firebaseEnabled, which starts the
    // orchestrator again. Nothing is attached until the sequence ends, so a
    // repeat joins the one in flight; run side by side they would each
    // download the library and attach a provider.
    const backend = this.getBackend(uid);
    const app = getFirebaseApp();
    const inFlight = this.connecting;
    if (
      inFlight &&
      inFlight.backend === backend &&
      inFlight.workspaceId === workspaceId &&
      inFlight.app === app
    ) {
      logger.debug('Connect already in progress, joining it');
      return inFlight.ready;
    }

    const entry: ConnectSequence = { backend, workspaceId, app, ready: Promise.resolve() };
    this.connecting = entry;
    entry.ready = this.runConnect(entry);
    return entry.ready;
  }

  /**
   * End a connect sequence. Must happen before its caller resumes: a detach
   * followed by a connect has to run afresh, not join a finished sequence.
   */
  private endConnect(sequence: ConnectSequence): void {
    if (this.connecting === sequence) this.connecting = null;
  }

  /** Run one connect sequence; a clean sync it starts ends it instead. */
  private async runConnect(sequence: ConnectSequence): Promise<void> {
    let cleanSyncStarted = false;
    try {
      cleanSyncStarted = await this.connectWorkspace(sequence);
    } finally {
      if (!cleanSyncStarted) this.endConnect(sequence);
    }
  }

  /**
   * The body of {@link connect}. Resolves true when it handed over to a clean
   * sync that is still running, false when the sequence is over.
   */
  private async connectWorkspace(sequence: ConnectSequence): Promise<boolean> {
    const { backend, workspaceId } = sequence;
    // The two pre-flight reads are independent, so they share one round trip.
    // The directory read is consumed after the tombstone verdict; its
    // rejection must not go unhandled when that verdict ends the sequence.
    const directory = backend.listWorkspaces();
    directory.catch(() => undefined);

    // Check for Tombstone BEFORE connecting
    const isAlive = await backend.isWorkspaceAlive(workspaceId);

    if (!isAlive) {
      logger.warn(`Sync aborted: Workspace ${workspaceId} is tombstoned.`);
      // Sever local tie
      this.deps.syncState.setActiveWorkspaceId(null);
      this.deps.events.emit({ type: 'workspace-tombstoned', workspaceId, context: 'connect' });
      this.setStatus('disconnected');
      throw new WorkspaceDeletedError();
    }

    // Quarantine layer 1 — cheap pre-attach probe (§D5.1): a client
    // that was offline during a fleet migration is locked BEFORE any
    // remote bytes can reach the live doc. Maintained by layer 3 below.
    const workspaceMeta = (await directory).find(
      (ws) => ws.workspaceId === workspaceId
    );
    if (workspaceMeta && workspaceMeta.schemaVersion > this.deps.currentSchemaVersion) {
      logger.warn(
        `Pre-attach quarantine: workspace metadata declares schema v${workspaceMeta.schemaVersion} > supported v${this.deps.currentSchemaVersion}.`
      );
      this.deps.onObsolete(workspaceMeta.schemaVersion);
      return false;
    }

    if (this.provider.isAttached()) {
      const currentApp = getFirebaseApp();
      if (currentApp !== this.currentApp) {
        logger.debug('Firebase app changed, reconnecting...');
        this.provider.detach();
      } else {
        logger.debug('Already connected, skipping');
        return false;
      }
    }

    // Create a safety checkpoint before connecting (which triggers download)
    try {
      logger.debug('Creating pre-sync checkpoint (if needed)...');
      // Limit to once per 24 hours (86400000 ms)
      const id = await this.deps.checkpoints.createAutomaticCheckpoint('pre-sync', 86400000);
      if (id) {
        logger.info(`Created pre-sync checkpoint #${id}`);
      } else {
        logger.debug('Skipped pre-sync checkpoint (recent one exists)');
      }
    } catch (error) {
      logger.warn('Failed to create pre-sync checkpoint', error);
      // Non-blocking: proceed with sync even if checkpoint fails
    }

    const maxWaitTime = this.deps.debounceOverrideMs() || this.config.maxWaitFirestoreTime;

    await this.deps.whenLocalSynced();

    // Quarantine layer 3 — metadata maintenance (§D5.3): after a local
    // migration the doc's version is ahead of the creation-time stamp;
    // keep the workspace directory tracking it so layer 1 (and the
    // workspace-list version gate) stay honest. Non-blocking: an
    // offline stamp failure just retries on a later connect.
    const docVersion = readDocSchemaVersion(this.deps.doc());
    if (workspaceMeta && docVersion > workspaceMeta.schemaVersion) {
      backend
        .updateWorkspaceMetadata(workspaceId, { schemaVersion: docVersion })
        .then(() => {
          logger.info(
            `Stamped workspace ${workspaceId} metadata: schema v${workspaceMeta.schemaVersion} → v${docVersion}`
          );
        })
        .catch((error) => {
          logger.warn('Failed to stamp workspace metadata schemaVersion', error);
        });
    }

    if (this.deps.isCleanClient()) {
      logger.info('Clean client detected. Checking for cloud data...');
      this.performCleanSync(sequence, maxWaitTime)
        .catch((err) => {
          logger.error('Clean sync failed:', err);
          this.setStatus('error');
        })
        .finally(() => this.endConnect(sequence));
      return true;
    }
    this.attachProvider(sequence, maxWaitTime);
    return false;
  }

  private async performCleanSync(sequence: ConnectSequence, maxWaitTime: number): Promise<void> {
    const { backend, workspaceId } = sequence;
    this.setStatus('connecting');
    const events = this.deps.events;

    try {
      const hasCloudData = await backend.probeHasData(workspaceId);
      if (!hasCloudData) {
        logger.info('No cloud data found. Client is officially the first device.');
        this.attachProvider(sequence, maxWaitTime);
        return;
      }

      logger.info('Cloud data found. Initiating temporary Y.Doc sync...');
      events.emit({ type: 'clean-sync', phase: 'started' });

      // Clean-sync behavior: a connect failure or timeout resolves with
      // whatever synced (treated as "remote empty").
      let incomingVersion = 1;
      const downloaded = await downloadWorkspaceState(backend, workspaceId, {
        maxWaitTimeMs: maxWaitTime,
        maxUpdatesThreshold: this.config.maxUpdatesThreshold,
        timeoutMs: 15000,
        onAttachError: 'resolve',
        // Quarantine layer 1 — synchronous pre-apply check (§D5.1): the
        // version is read off the temp doc the update is encoded from,
        // BEFORE any byte touches the live doc.
        inspect: (doc) => {
          incomingVersion = readDocSchemaVersion(doc);
        },
      });

      // Same rule as attachProvider: the download took a while, and another
      // library's data must not be merged into the one that is active now.
      if (this.getActiveWorkspaceId() !== workspaceId || this.connecting !== sequence) {
        logger.info(`Workspace ${workspaceId} is no longer the active one; dropping its download.`);
        events.emit({ type: 'clean-sync', phase: 'cancelled' });
        this.attachProvider(sequence, maxWaitTime); // ends the sequence, attaches nothing
        return;
      }

      if (incomingVersion > this.deps.currentSchemaVersion) {
        logger.warn(
          `Clean-sync quarantine: cloud data is schema v${incomingVersion} > supported v${this.deps.currentSchemaVersion}. Nothing was applied.`
        );
        this.deps.onObsolete(incomingVersion);
        return;
      }

      logger.info('Applying downloaded cloud data to main Y.Doc...');
      Y.applyUpdate(this.deps.doc(), downloaded);

      logger.info('Clean sync complete. Connecting main provider...');
      events.emit({ type: 'clean-sync', phase: 'applied' });

      // Connect the main provider now that the initial load is done
      this.attachProvider(sequence, maxWaitTime);
    } catch (error) {
      logger.error('Failed clean sync:', error);
      this.setStatus('error');
      events.emit({ type: 'clean-sync', phase: 'failed' });
    }
  }

  private attachProvider(sequence: ConnectSequence, maxWaitTime: number): void {
    const { backend, workspaceId } = sequence;
    // Abandoned while in flight (sign-out, stop(), or a newer sequence took
    // over): attaching now would sync the live doc with no owner left to
    // detach the provider.
    const abandoned = this.connecting !== sequence;
    // From here isAttached() answers a repeated connect, also one made from
    // inside the status fan-out below.
    this.endConnect(sequence);
    if (abandoned) {
      logger.info(`Connect to ${workspaceId} was abandoned while in flight; not attaching.`);
      if (!this.provider.isAttached() && !this.connecting) this.setStatus('disconnected');
      return;
    }
    // The active library changed while this sequence was in flight: a provider
    // for the old one would keep syncing the live doc into it.
    if (this.getActiveWorkspaceId() !== workspaceId) {
      logger.info(`Workspace ${workspaceId} is no longer the active one; not attaching.`);
      if (!this.provider.isAttached() && !this.connecting) this.setStatus('disconnected');
      return;
    }
    this.provider.attach(backend, workspaceId, {
      maxWaitTimeMs: maxWaitTime,
      maxUpdatesThreshold: this.config.maxUpdatesThreshold,
    });
    if (this.provider.isAttached()) {
      this.currentApp = getFirebaseApp();
    }
  }

  /**
   * Quarantine severing (§D5): called by wireSyncEvents on the `obsolete`
   * SyncEvent. A real provider destroy — zero outbound writes afterwards —
   * not just a status-label flip. Idempotent.
   */
  severObsoleteConnection(): void {
    if (this.provider.isAttached()) {
      logger.warn('Obsolete client: destroying provider connection.');
    }
    this.provider.detach();
  }

  /**
   * Sign in with Google. Ensures the auth session is started first: a
   * configured client whose `firebaseEnabled` flag is still off never ran
   * start() at boot (the §D2 gate), but an explicit sign-in click is the
   * enabling act — success stamps the flag via handleAuthStateChange.
   */
  async signIn(): Promise<void> {
    if (!this.started) {
      await this.start({ bypassEnabledGate: true });
    }
    await this.auth.signIn();
  }

  /** Sign out (the auth state change handler disconnects the provider). */
  async signOut(): Promise<void> {
    await this.auth.signOut();
  }

  /** Stop the orchestrator and release every resource. */
  stop(): void {
    // A connect sequence still in flight must not attach after the stop.
    this.connecting = null;
    this.provider.detach();
    this.auth.stop();
    this.statusCallbacks.clear();
    this.started = false;
    logger.debug('Orchestrator stopped');
  }

  // ── Workspace management (delegated to WorkspaceService) ──────────────────

  getActiveWorkspaceId(): string | null {
    return this.deps.syncState.getActiveWorkspaceId();
  }

  async createWorkspace(name: string): Promise<string> {
    const user = this.getCurrentUser();
    if (!user) throw new Error('Must be signed in to create a workspace');
    const workspaceId = await this.workspaces.create(this.getBackend(user.uid), user.uid, name);
    this.deps.syncState.setActiveWorkspaceOwner?.(user.uid);
    return workspaceId;
  }

  /**
   * The cloud side of a restore: a fresh workspace for the restored library
   * (WorkspaceService.prepareRestoreFork has the why).
   *
   * - `null` when no cloud library is in play (sync off, or none selected):
   *   the restore proceeds exactly as it does without sync.
   * - Rejects when a cloud library IS tied to this device but the new one
   *   cannot be made (signed out, offline) — the caller must not restore,
   *   or the next sync would undo it.
   */
  async prepareRestoreFork(name: string): Promise<RestoreFork | null> {
    if (!this.deps.isEnabled() || !this.getActiveWorkspaceId()) return null;
    const user = this.getCurrentUser();
    if (!user) {
      throw new Error('Cloud sync is on but you are not signed in. Sign in, or turn sync off, before restoring.');
    }
    return this.workspaces.prepareRestoreFork(this.getBackend(user.uid), user.uid, name);
  }

  async switchWorkspace(targetWorkspaceId: string): Promise<void> {
    const user = this.getCurrentUser();
    if (!user) throw new Error('Must be signed in to switch workspaces');
    // Stamped up front: the switch commits by reloading the page.
    this.deps.syncState.setActiveWorkspaceOwner?.(user.uid);
    return this.workspaces.switch(this.getBackend(user.uid), targetWorkspaceId);
  }

  async listWorkspaces(): Promise<WorkspaceMetadata[]> {
    const user = this.getCurrentUser();
    if (!user) return [];
    // Tombstoned workspaces are filtered by the backend.
    return this.workspaces.list(this.getBackend(user.uid));
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    const user = this.getCurrentUser();
    if (!user) throw new Error('Must be authenticated to delete workspace');
    return this.workspaces.delete(this.getBackend(user.uid), workspaceId);
  }

  /** The "Purge deleted workspaces" maintenance action. */
  async purgeDeletedWorkspaces(): Promise<PurgeReport> {
    const user = this.getCurrentUser();
    if (!user) throw new Error('Must be authenticated to purge workspaces');
    return this.workspaces.purgeDeleted(this.getBackend(user.uid));
  }

  // ── Status management ──────────────────────────────────────────────────────

  private setStatus(status: FirestoreSyncStatus): void {
    this.status = status;
    this.statusCallbacks.forEach((cb) => cb(status));
    // The useSyncStore mirror is written by the ONE subscriber
    // (wireSyncEvents) off this event — §D3 single-writer rule.
    this.deps.events.emit({ type: 'status', status });
  }

  /** Subscribe to sync status changes; fires immediately with the current. */
  onStatusChange(callback: StatusChangeCallback): () => void {
    this.statusCallbacks.add(callback);
    callback(this.status);
    return () => this.statusCallbacks.delete(callback);
  }

  /** Subscribe to auth status changes; fires immediately with the current. */
  onAuthChange(callback: AuthChangeCallback): () => void {
    return this.auth.onAuthChange(callback);
  }

  // ── Diagnostics (read-only; the sync diagnostics export) ─────────────────

  /**
   * Synchronous snapshot of the orchestrator's live state for the sync
   * diagnostics export (src/app/sync/diagnostics). Never mutates anything.
   */
  getDiagnostics(): Record<string, unknown> {
    const user = this.getCurrentUser();
    return {
      started: this.started,
      status: this.status,
      authStatus: this.getAuthStatus(),
      uid: user?.uid ?? null,
      email: user?.email ?? null,
      activeWorkspaceId: this.getActiveWorkspaceId(),
      backendUid: this.backend?.uid ?? null,
      mockBackend: Boolean(this.backendSelection.mockSession),
      firebaseAppName: this.currentApp?.name ?? null,
      firebaseAppMatchesCurrent: this.currentApp ? this.currentApp === getFirebaseApp() : null,
      config: { ...this.config },
      debounceOverrideMs: this.deps.debounceOverrideMs(),
      currentSchemaVersion: this.deps.currentSchemaVersion,
      provider: this.provider.describe(),
    };
  }

  /**
   * Ask the backend what the REMOTE side looks like for the signed-in user:
   * every workspace in the directory (tombstoned included), plus liveness
   * and has-data probes for the active one. Uses only existing C3 methods;
   * every probe is individually time-bounded and failure-tolerant so the
   * export works offline (it then records the error instead).
   */
  async probeRemoteDiagnostics(timeoutMs = 8000): Promise<Record<string, unknown>> {
    const user = this.getCurrentUser();
    if (!user) return { skipped: 'not signed in' };
    const backend = this.getBackend(user.uid);
    const workspaceId = this.getActiveWorkspaceId();

    const bounded = async <T>(label: string, run: () => Promise<T>): Promise<
      { ok: true; value: T; ms: number } | { ok: false; error: string; ms: number }
    > => {
      const started = Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const value = await Promise.race([
          run(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
          }),
        ]);
        return { ok: true, value, ms: Date.now() - started };
      } catch (error) {
        const code = (error as { code?: unknown })?.code;
        return {
          ok: false,
          error: `${String(error)}${code !== undefined ? ` (code=${String(code)})` : ''}`,
          ms: Date.now() - started,
        };
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };

    const [workspaces, alive, hasData, pendingWrites] = await Promise.all([
      bounded('listWorkspaces', () => backend.listWorkspaces({ includeDeleted: true })),
      workspaceId
        ? bounded('isWorkspaceAlive', () => backend.isWorkspaceAlive(workspaceId))
        : Promise.resolve(null),
      workspaceId
        ? bounded('probeHasData', () => backend.probeHasData(workspaceId))
        : Promise.resolve(null),
      // Do this device's issued writes reach the server? 'stuck' while reads
      // work = receives but never sends.
      backend.probePendingWrites
        ? backend.probePendingWrites(Math.min(timeoutMs, 8000))
        : Promise.resolve(null),
    ]);
    return { uid: user.uid, activeWorkspaceId: workspaceId, workspaces, alive, hasData, pendingWrites };
  }

  /**
   * Download the REMOTE replicated document for the active workspace into a
   * throwaway doc and return its full state — the "what does Firestore
   * actually hold?" half of the diagnostics library cross-check. Reuses the
   * clean-sync/switch temp-provider path (downloadWorkspaceState), with two
   * diagnostics-specific settings: a timeout REJECTS (an unreachable remote
   * must not read as an empty one), and an effectively infinite flush
   * threshold so the temp provider never forces a threshold compaction.
   * The live connection and the live doc are untouched.
   */
  async downloadRemoteStateForDiagnostics(timeoutMs = 20000): Promise<
    | { ok: true; workspaceId: string; update: Uint8Array; ms: number }
    | { ok: false; error: string; ms: number }
  > {
    const started = Date.now();
    const user = this.getCurrentUser();
    const workspaceId = this.getActiveWorkspaceId();
    if (!user || !workspaceId) {
      return { ok: false, error: !user ? 'not signed in' : 'no active workspace', ms: 0 };
    }
    try {
      const update = await downloadWorkspaceState(this.getBackend(user.uid), workspaceId, {
        maxWaitTimeMs: this.config.maxWaitFirestoreTime,
        maxUpdatesThreshold: 1_000_000_000,
        timeoutMs,
        onAttachError: 'reject',
        onTimeout: 'reject',
      });
      return { ok: true, workspaceId, update, ms: Date.now() - started };
    } catch (error) {
      return { ok: false, error: String(error), ms: Date.now() - started };
    }
  }

  /**
   * MANUAL repair (Settings → Diagnostics): upload whatever this device holds
   * that the cloud copy does not actually integrate — including a gap in
   * some client's edit history that y-cinder's metadata hides, which
   * otherwise leaves every later edit of that client parked on every other
   * device. See uploadMissingState. Uses a throwaway doc + temp provider;
   * the live doc and connection are untouched. Idempotent.
   */
  async repairUploadMissing(timeoutMs = 30000): Promise<UploadMissingStateResult> {
    const user = this.getCurrentUser();
    const workspaceId = this.getActiveWorkspaceId();
    if (!user || !workspaceId) {
      return { ok: false, error: !user ? 'not signed in' : 'no active workspace', ms: 0 };
    }
    return uploadMissingState(this.getBackend(user.uid), workspaceId, this.deps.doc(), {
      maxWaitTimeMs: this.config.maxWaitFirestoreTime,
      timeoutMs,
    });
  }

  // ── Getters ────────────────────────────────────────────────────────────────

  getStatus(): FirestoreSyncStatus {
    return this.status;
  }

  getAuthStatus(): ReturnType<AuthSession['getAuthStatus']> {
    return this.auth.getAuthStatus();
  }

  getCurrentUser(): User | null {
    return this.auth.getCurrentUser();
  }

  isConnected(): boolean {
    return this.status === 'connected';
  }

  isSignedIn(): boolean {
    return this.getAuthStatus() === 'signed-in';
  }

  /**
   * Hand the app layer the backend + workspace it needs to look up a cached
   * embedding set before recomputing one. Read-only — it exposes ONLY the
   * `{ backend, workspaceId }` pair the lookup needs to call headArtifact /
   * getArtifact.
   *
   * Returns `null` unless the orchestrator is live on a definite destination:
   * connected AND signed-in (a current user) AND an active workspace selected.
   * The null-gate is deliberate — it ensures the returned backend is bound to
   * the right uid and the path is scoped to the right workspace, so a lookup
   * can never read a cached embedding under the wrong account/workspace. Adds NO
   * new backend method (the sync backend contract suites stay green); it only
   * re-exposes the existing {@link getBackend} + {@link getActiveWorkspaceId}
   * the connect path already uses. (design: plan/shared-ai-cache-design.md)
   */
  getConnectedArtifactBackend(): { backend: SyncBackend; workspaceId: string } | null {
    if (!this.isConnected()) return null;
    const user = this.getCurrentUser();
    if (!user) return null;
    const workspaceId = this.getActiveWorkspaceId();
    if (!workspaceId) return null;
    return { backend: this.getBackend(user.uid), workspaceId };
  }
}

/**
 * Construct an orchestrator over the injected deps. No singleton here: the
 * composition root (src/app/sync/createSync.ts) owns the one production
 * instance.
 */
export function createSyncOrchestrator(deps: SyncOrchestratorDeps): SyncOrchestrator {
  return new SyncOrchestrator(deps);
}
