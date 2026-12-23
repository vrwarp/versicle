/**
 * Over-the-air web updates for the Android app: the steps, with everything
 * they touch passed in (agent.ts supplies the real plugin, network and clock).
 *
 * The app shell serves the web app from a directory on the device. A newer
 * web build published with the site (see ./manifest.ts) is downloaded into a
 * directory of its own and served from the next start on. Two rules keep that
 * safe:
 *
 *  - {@link confirmBundleStarted} runs as early as the page can run anything.
 *    If a downloaded bundle never gets that far, the native side puts the
 *    APK's own web build back (`readyTimeout`, capacitor.config.ts).
 *  - {@link checkForUpdate} only ever moves forward along the published
 *    history, and only to a signed bundle (./manifest.ts `decideUpdate`).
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

export type UpdateCheckResult =
  | { status: 'skipped'; reason: Exclude<UpdateSkipReason, 'staged'> }
  /** The published bundle is on the device and loads on the next start. */
  | { status: 'staged'; bundleId: string };

export interface UpdateCheckDeps {
  plugin: LiveUpdatePort;
  /** Where the manifest lives; the bundle's zip is published beside it. */
  manifestUrl: string;
  /** Fetches and JSON-parses the manifest. */
  fetchManifest: (url: string) => Promise<unknown>;
  running: RunningBuild | null;
  isMetered: () => boolean;
  log: Log;
}

/**
 * Reads the published manifest and, if it describes a build this app should
 * move to, downloads it and sets it to load on the next start.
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
    blockedBundleIds: blocked.bundleIds,
    metered: deps.isMetered(),
  });
  if (decision.action === 'none') {
    if (decision.reason === 'staged') return { status: 'staged', bundleId: manifest.bundleId };
    log.info(`No update: ${decision.reason} (published ${manifest.bundleId}).`);
    return { status: 'skipped', reason: decision.reason };
  }

  // A download that finished but was never set to load (the app was closed in
  // between) is still on the device; the plugin refuses to download it twice.
  const { bundleIds } = await plugin.getDownloadedBundles();
  if (!bundleIds.includes(manifest.bundleId)) {
    log.info(`Downloading bundle ${manifest.bundleId} (${manifest.sizeBytes} bytes).`);
    await plugin.downloadBundle({
      bundleId: manifest.bundleId,
      url: new URL(manifest.file, deps.manifestUrl).href,
      checksum: manifest.checksum,
      signature: manifest.signature,
    });
  }
  await plugin.setNextBundle({ bundleId: manifest.bundleId });
  log.info(`Bundle ${manifest.bundleId} loads on the next start.`);
  return { status: 'staged', bundleId: manifest.bundleId };
}

export interface UpdateCheckerDeps {
  check: () => Promise<UpdateCheckResult>;
  /** Called each time a check finds the published bundle waiting on the device. */
  onStaged: (bundleId: string) => void;
  now: () => number;
  /** Checks closer together than this are dropped. */
  minIntervalMs: number;
  log: Log;
}

/**
 * Runs update checks one at a time and no more often than `minIntervalMs`, so
 * every app resume can ask without each one costing a request. A failed check
 * is logged and forgotten; the next one starts from scratch.
 */
export function createUpdateChecker(deps: UpdateCheckerDeps): { maybeCheck: () => Promise<void> } {
  let lastStartedAt: number | null = null;
  let running = false;
  return {
    async maybeCheck() {
      const now = deps.now();
      if (running || (lastStartedAt !== null && now - lastStartedAt < deps.minIntervalMs)) return;
      running = true;
      lastStartedAt = now;
      try {
        const result = await deps.check();
        if (result.status === 'staged') deps.onStaged(result.bundleId);
      } catch (error) {
        deps.log.warn('Update check failed:', error);
      } finally {
        running = false;
      }
    },
  };
}

/**
 * Mobile data, or the device's data saver: a 30 MB bundle waits for something
 * better. Reads the Network Information API (`navigator.connection`), which
 * the Android WebView has and TypeScript's DOM types do not.
 */
export function isMeteredConnection(nav: object): boolean {
  const { connection } = nav as { connection?: { type?: string; saveData?: boolean } };
  return connection?.saveData === true || connection?.type === 'cellular';
}
