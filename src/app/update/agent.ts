/**
 * Starts over-the-air web updates on Android: wires ./liveUpdate.ts to the
 * real plugin, the network gateway, the app lifecycle and the update toast.
 *
 * Called once from main.tsx, before React renders, so that a downloaded bundle
 * is confirmed as soon as its entry script runs and the update channel stays
 * open even when boot fails: a bad build's repair arrives this way.
 *
 * Updates stay off until a signing key is configured (./ota.config.json): the
 * hosted site is only the transport, and the app runs nothing from it that the
 * key's owner did not sign.
 */
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { LiveUpdate } from '@capawesome/capacitor-live-update';
import { egress } from '@kernel/net';
import { formatBytes } from '@kernel/locale/format';
import { createLogger } from '@lib/logger';
import { useToastStore } from '@store/useToastStore';
import {
  checkForUpdate,
  confirmBundleStarted,
  createRejectedBundles,
  createUpdateChecker,
  revertToInstalledBuild,
  type UpdatePrompts,
} from './liveUpdate';
import otaConfig from './ota.config.json';

const logger = createLogger('LiveUpdate');

/**
 * What each check decided is logged at warn, not info: a production build
 * drops info (VITE_LOG_LEVEL defaults to 'warn'), and on a device the console
 * in logcat is the only place to see why an update did or did not arrive. One
 * or two lines per check.
 */
const breadcrumbs = {
  info: (message: string, ...args: unknown[]) => logger.warn(message, ...args),
  warn: (message: string, ...args: unknown[]) => logger.warn(message, ...args),
};

/** Let boot have the device to itself first. */
const FIRST_CHECK_DELAY_MS = 20_000;
/** The app stays alive for days; each resume may check, but not more often than this. */
const MIN_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * The user is asked before anything is downloaded, whatever the connection,
 * and again before the downloaded build replaces the running one: a reload
 * would cut off anything being read aloud.
 */
const toastPrompts: UpdatePrompts = {
  offer: ({ sizeBytes }, accept) => {
    useToastStore
      .getState()
      .showToast({ key: 'app.updateAvailable', params: { size: formatBytes(sizeBytes) } }, 'info', Infinity, {
        label: 'common.download',
        onAction: accept,
      });
  },
  downloading: () => {
    useToastStore.getState().showToast('app.updateDownloading', 'info');
  },
  ready: () => {
    // The same toast the web app shows for a new service worker.
    useToastStore.getState().showToast('app.updateReady', 'info', Infinity, {
      label: 'common.reload',
      onAction: () => {
        void LiveUpdate.reload();
      },
    });
  },
  failed: () => {
    useToastStore.getState().showToast('app.updateDownloadFailed', 'error');
  },
};

/**
 * The downloaded build the app is running, or null when it runs the build it
 * was installed with (or is not the Android app at all).
 */
export async function currentDownloadedBuild(): Promise<string | null> {
  if (Capacitor.getPlatform() !== 'android') return null;
  return (await LiveUpdate.getCurrentBundle()).bundleId;
}

/** Leaves the downloaded build for the installed one and reloads (./liveUpdate.ts). */
export function goBackToInstalledBuild(): Promise<boolean> {
  return revertToInstalledBuild(LiveUpdate, createRejectedBundles(localStorage), breadcrumbs);
}

async function fetchManifest(url: string): Promise<unknown> {
  const response = await egress('app-updates', url, { cache: 'no-store' });
  // A site without a published bundle answers with its 404 page.
  if (!response.ok) throw new Error(`The update manifest answered HTTP ${response.status}.`);
  return response.json();
}

/** What {@link updateAndroidAppNow} did. */
export type AndroidUpdateOutcome = 'reloading' | 'none' | 'unavailable' | 'failed';

/**
 * Check for, download and switch to the newest over-the-air build without
 * any further prompt. For the "Update Required" lock: the usual offer is a
 * toast, and the lock covers it — so a locked device could never accept the
 * very update that would unlock it.
 *
 * @returns 'reloading' when a newer build is being switched to; 'none' when
 *   there is nothing newer this app can take over the air; 'unavailable'
 *   off Android or without a signing key; 'failed' when the check or the
 *   download failed.
 */
export async function updateAndroidAppNow(onDownloading?: () => void): Promise<AndroidUpdateOutcome> {
  if (Capacitor.getPlatform() !== 'android' || !otaConfig.publicKey) return 'unavailable';
  const running = typeof __VERSICLE_BUILD__ === 'undefined' ? null : __VERSICLE_BUILD__;
  try {
    const result = await checkForUpdate({
      plugin: LiveUpdate,
      manifestUrl: otaConfig.manifestUrl,
      fetchManifest,
      running,
      rejected: createRejectedBundles(localStorage),
      log: breadcrumbs,
    });
    if (result.status === 'available') {
      onDownloading?.();
      await result.download();
    } else if (result.status !== 'staged') {
      return 'none';
    }
    await LiveUpdate.reload();
    return 'reloading';
  } catch (error) {
    breadcrumbs.warn('Updating from the lock screen failed:', error);
    return 'failed';
  }
}

export function startLiveUpdates(): void {
  if (Capacitor.getPlatform() !== 'android') return;
  const running = typeof __VERSICLE_BUILD__ === 'undefined' ? null : __VERSICLE_BUILD__;

  confirmBundleStarted(LiveUpdate, running, breadcrumbs).catch((error: unknown) => {
    logger.warn('Could not confirm the running bundle:', error);
  });

  if (!otaConfig.publicKey) {
    breadcrumbs.info('No signing key configured; over-the-air updates are off.');
    return;
  }

  const checker = createUpdateChecker({
    check: () =>
      checkForUpdate({
        plugin: LiveUpdate,
        manifestUrl: otaConfig.manifestUrl,
        fetchManifest,
        running,
        rejected: createRejectedBundles(localStorage),
        log: breadcrumbs,
      }),
    prompts: toastPrompts,
    now: Date.now,
    minIntervalMs: MIN_CHECK_INTERVAL_MS,
    log: breadcrumbs,
  });

  setTimeout(() => void checker.maybeCheck(), FIRST_CHECK_DELAY_MS);
  void App.addListener('resume', () => void checker.maybeCheck());
}
