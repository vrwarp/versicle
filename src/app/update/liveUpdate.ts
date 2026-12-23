/**
 * Over-the-air web updates for the Android app: the steps, with everything
 * they touch passed in (agent.ts supplies the real plugin, network and clock).
 *
 * The app shell serves the web app from a directory on the device. A newer
 * web build published with the site (see ./manifest.ts) is downloaded into a
 * directory of its own and served from the next start on. The rules that keep
 * that safe:
 *
 *  - {@link confirmBundleStarted} runs as early as the page can run anything.
 *    If a downloaded bundle never gets that far, the native side puts the
 *    APK's own web build back (`readyTimeout`, capacitor.config.ts).
 *  - {@link checkForUpdate} only ever moves forward along the published
 *    history, and only to a signed bundle (./manifest.ts `decideUpdate`).
 *  - Nothing is downloaded until the user says so ({@link createUpdateChecker}).
 *  - {@link revertToInstalledBuild} is the way back for a build that starts
 *    but misbehaves, which the native rollback cannot see.
 */
import { decideUpdate, parseUpdateManifest, type UpdateSkipReason } from './manifest';

/** The part of `@capawesome/capacitor-live-update` this module uses. */
export interface LiveUpdatePort {
  ready(): Promise<{ currentBundleId: string | null; previousBundleId: string | null; rollback: boolean }>;
  getCurrentBundle(): Promise<{ bundleId: string | null }>;
  getNextBundle(): Promise<{ bundleId: string | null }>;
  getDownloadedBundles(): Promise<{ bundleIds: string[] }>;
  getBlockedBundles(): Promise<{ bundleIds: string[] }>;
  getVersionCode(): Promise<{ versionCode: string }>;
  downloadBundle(options: { bundleId: string; url: string; checksum?: string; signature?: string }): Promise<void>;
  setNextBundle(options: { bundleId: string | null }): Promise<void>;
  reload(): Promise<void>;
}

/** The running web build's identity (`__VERSICLE_BUILD__`). */
export interface RunningBuild {
  sha: string;
  dirty: boolean;
}

interface Log {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
}

export type BundleStartOutcome =
  /** The native side was told this bundle works. `rolledBackBundleId` names a bundle that did not. */
  | { confirmed: true; rolledBackBundleId: string | null }
  /** The page is not the bundle the app shell is serving, so it vouched for nothing. */
  | { confirmed: false };

/**
 * Tells the native side that the bundle it is serving has started, which stops
 * its rollback timer.
 *
 * The page only speaks for the bundle it was built as. If the app shell is
 * serving a downloaded bundle but this page is some other build (an old
 * service worker still answering with its cached copy), saying "ready" would
 * vouch for code that has not run yet.
 */
export async function confirmBundleStarted(
  plugin: Pick<LiveUpdatePort, 'ready' | 'getCurrentBundle'>,
  running: RunningBuild | null,
  log: Log,
): Promise<BundleStartOutcome> {
  const { bundleId } = await plugin.getCurrentBundle();
  if (bundleId !== null && bundleId !== running?.sha) {
    log.warn(`The app shell serves bundle ${bundleId} but this page is build ${running?.sha ?? 'unknown'}; not confirming it.`);
    return { confirmed: false };
  }
  const result = await plugin.ready();
  if (result.rollback) {
    log.warn(`Bundle ${result.previousBundleId ?? 'unknown'} did not start and was rolled back.`);
  }
  return { confirmed: true, rolledBackBundleId: result.rollback ? result.previousBundleId : null };
}

/**
 * Bundles the user went back from ({@link revertToInstalledBuild}), kept on the
 * device so the same build is not offered again. A later build is.
 */
export interface RejectedBundles {
  list(): string[];
  add(bundleId: string): void;
}

const REJECTED_KEY = 'versicle.ota.rejectedBundles';
/** Only the most recent matter: a rejected build is only ever offered while it is the published one. */
const REJECTED_LIMIT = 20;

/** {@link RejectedBundles} in `localStorage`. Unreadable or missing storage reads as "none". */
export function createRejectedBundles(storage: Pick<Storage, 'getItem' | 'setItem'>): RejectedBundles {
  const list = (): string[] => {
    try {
      const parsed: unknown = JSON.parse(storage.getItem(REJECTED_KEY) ?? '[]');
      return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
    } catch {
      return [];
    }
  };
  return {
    list,
    add(bundleId) {
      const next = [...list().filter((entry) => entry !== bundleId), bundleId].slice(-REJECTED_LIMIT);
      try {
        storage.setItem(REJECTED_KEY, JSON.stringify(next));
      } catch {
        // Storage full or unavailable: the build may be offered again, which the user can decline.
      }
    },
  };
}

export type UpdateCheckResult =
  | { status: 'skipped'; reason: Exclude<UpdateSkipReason, 'staged'> }
  /**
   * A newer build is published and not on the device. `download` fetches it
   * and sets it to load on the next start; nothing happens until it is called.
   */
  | { status: 'available'; bundleId: string; sizeBytes: number; download: () => Promise<void> }
  /** The published bundle is on the device and loads on the next start. */
  | { status: 'staged'; bundleId: string };

export interface UpdateCheckDeps {
  plugin: LiveUpdatePort;
  /** Where the manifest lives; the bundle's zip is published beside it. */
  manifestUrl: string;
  /** Fetches and JSON-parses the manifest. */
  fetchManifest: (url: string) => Promise<unknown>;
  running: RunningBuild | null;
  rejected: RejectedBundles;
  log: Log;
}

/**
 * Reads the published manifest and reports whether it describes a build this
 * app should move to. It downloads nothing itself.
 */
export async function checkForUpdate(deps: UpdateCheckDeps): Promise<UpdateCheckResult> {
  const { plugin, log } = deps;
  const manifest = parseUpdateManifest(await deps.fetchManifest(deps.manifestUrl));
  const [versionCode, next, blocked] = await Promise.all([
    plugin.getVersionCode(),
    plugin.getNextBundle(),
    plugin.getBlockedBundles(),
  ]);
  const decision = decideUpdate(manifest, {
    running: deps.running,
    nativeVersionCode: Number(versionCode.versionCode),
    nextBundleId: next.bundleId,
    blockedBundleIds: [...blocked.bundleIds, ...deps.rejected.list()],
  });
  if (decision.action === 'none') {
    if (decision.reason === 'staged') return { status: 'staged', bundleId: manifest.bundleId };
    log.info(`No update: ${decision.reason} (published ${manifest.bundleId}).`);
    return { status: 'skipped', reason: decision.reason };
  }

  const setToLoadNext = async () => {
    await plugin.setNextBundle({ bundleId: manifest.bundleId });
    log.info(`Bundle ${manifest.bundleId} loads on the next start.`);
  };

  // A download that finished but was never set to load (the app was closed in
  // between) is still on the device. The user already agreed to it, and the
  // plugin refuses to download the same bundle twice.
  const { bundleIds } = await plugin.getDownloadedBundles();
  if (bundleIds.includes(manifest.bundleId)) {
    await setToLoadNext();
    return { status: 'staged', bundleId: manifest.bundleId };
  }

  return {
    status: 'available',
    bundleId: manifest.bundleId,
    sizeBytes: manifest.sizeBytes,
    download: async () => {
      log.info(`Downloading bundle ${manifest.bundleId} (${manifest.sizeBytes} bytes).`);
      await plugin.downloadBundle({
        bundleId: manifest.bundleId,
        url: new URL(manifest.file, deps.manifestUrl).href,
        checksum: manifest.checksum,
        signature: manifest.signature,
      });
      await setToLoadNext();
    },
  };
}

/** What the user is shown as an update moves along. */
export interface UpdatePrompts {
  /** A newer build is published. Calling `accept` starts the download; otherwise nothing happens. */
  offer(update: { bundleId: string; sizeBytes: number }, accept: () => void): void;
  downloading(bundleId: string): void;
  /** The build is on the device and loads on the next start. */
  ready(bundleId: string): void;
  failed(bundleId: string, error: unknown): void;
}

export interface UpdateCheckerDeps {
  check: () => Promise<UpdateCheckResult>;
  prompts: UpdatePrompts;
  now: () => number;
  /** Checks closer together than this are dropped. */
  minIntervalMs: number;
  log: Log;
}

/**
 * Runs update checks one at a time and no more often than `minIntervalMs`, so
 * every app resume can ask without each one costing a request, and turns what
 * a check finds into prompts.
 *
 * A build is downloaded only after the user accepts the offer. Each build is
 * offered once per app start: a user who let the offer go is not asked again
 * an hour later, and is asked again the next time the app starts.
 *
 * A failed check is logged and forgotten; the next one starts from scratch.
 */
export function createUpdateChecker(deps: UpdateCheckerDeps): { maybeCheck: () => Promise<void> } {
  let lastStartedAt: number | null = null;
  let checking = false;
  let downloading = false;
  let offeredBundleId: string | null = null;

  const accept = (update: { bundleId: string; download: () => Promise<void> }) => {
    if (downloading) return;
    downloading = true;
    deps.prompts.downloading(update.bundleId);
    update
      .download()
      .then(
        () => deps.prompts.ready(update.bundleId),
        (error: unknown) => {
          deps.log.warn(`Downloading bundle ${update.bundleId} failed:`, error);
          // Let the next check offer it again.
          offeredBundleId = null;
          deps.prompts.failed(update.bundleId, error);
        },
      )
      .finally(() => {
        downloading = false;
      });
  };

  return {
    async maybeCheck() {
      const now = deps.now();
      if (checking || downloading || (lastStartedAt !== null && now - lastStartedAt < deps.minIntervalMs)) return;
      checking = true;
      lastStartedAt = now;
      try {
        const result = await deps.check();
        if (result.status === 'staged') {
          deps.prompts.ready(result.bundleId);
        } else if (result.status === 'available' && result.bundleId !== offeredBundleId) {
          offeredBundleId = result.bundleId;
          deps.prompts.offer({ bundleId: result.bundleId, sizeBytes: result.sizeBytes }, () => accept(result));
        }
      } catch (error) {
        deps.log.warn('Update check failed:', error);
      } finally {
        checking = false;
      }
    },
  };
}

/**
 * Goes back from a downloaded build to the one the installed APK came with,
 * and reloads into it. The build left behind is not offered again; the next
 * published one is.
 *
 * This is for a build that starts and then misbehaves. The installed build is
 * older, so if the newer one already changed how data is stored, the older one
 * may not be able to open it. Callers say so before calling.
 *
 * @returns whether there was a downloaded build to go back from
 */
export async function revertToInstalledBuild(
  plugin: Pick<LiveUpdatePort, 'getCurrentBundle' | 'setNextBundle' | 'reload'>,
  rejected: RejectedBundles,
  log: Log,
): Promise<boolean> {
  const { bundleId } = await plugin.getCurrentBundle();
  if (bundleId === null) return false;
  log.warn(`Going back from bundle ${bundleId} to the installed build.`);
  rejected.add(bundleId);
  await plugin.setNextBundle({ bundleId: null });
  await plugin.reload();
  return true;
}
