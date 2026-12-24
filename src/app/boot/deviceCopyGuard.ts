/**
 * Device-copy guard (Android app).
 *
 * Android's backup and phone-to-phone transfer copy the app's storage to a
 * new phone — which is how the library moves with the user, and is kept. But
 * the device ID lives in that storage, so the new phone woke up with the OLD
 * phone's ID and the two then overwrote each other's reading places.
 *
 * Detection needs something the copy does NOT carry. That is a small marker
 * file in the app's files directory, excluded from backup and transfer by
 * android/app/src/main/res/xml/{backup_rules,data_extraction_rules}.xml,
 * paired with a flag in ordinary (copied) storage that says "a marker was
 * written for this data":
 *
 *   marker present                → this device's own data. Nothing to do.
 *   marker absent, flag absent    → an install from before the guard existed
 *                                   (or a brand-new one). NOT a copy: write
 *                                   the marker and the flag.
 *   marker absent, flag present   → the data came from a device that had a
 *                                   marker, and the marker did not come with
 *                                   it: a copied phone. Take a new device ID.
 *
 * Every uncertain case (the marker cannot be read, or written) leaves the ID
 * alone: a wrongly replaced ID orphans this device's own reading places,
 * which is worse than the bug.
 */
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { createLogger } from '@lib/logger';
import { getDeviceId, replaceDeviceId } from '@lib/device-id';
import type { BootTask } from '../bootstrap';

const logger = createLogger('DeviceCopyGuard');

/** Excluded from Android backup/transfer — keep in step with the two XML rule files. */
export const DEVICE_MARKER_FILE = 'versicle-device-marker.txt';
const MARKER_FLAG_KEY = 'versicle-device-marker-written';

export interface DeviceCopyGuardPorts {
  /** The marker file's content, or null when the file does not exist. Rejects on any other failure. */
  readMarker(): Promise<string | null>;
  writeMarker(deviceId: string): Promise<void>;
  hasMarkerFlag(): boolean;
  setMarkerFlag(): void;
  currentDeviceId(): string;
  replaceDeviceId(): string;
}

export type DeviceCopyVerdict = 'own-device' | 'first-run' | 'copied' | 'unknown';

/** The decision table above. Pure over its ports. */
export async function checkForCopiedDevice(ports: DeviceCopyGuardPorts): Promise<DeviceCopyVerdict> {
  let marker: string | null;
  try {
    marker = await ports.readMarker();
  } catch (error) {
    logger.warn('Could not read the device marker; leaving the device ID alone', error);
    return 'unknown';
  }

  if (marker !== null) {
    ports.setMarkerFlag(); // heal a flag lost with a storage hiccup
    return 'own-device';
  }

  if (!ports.hasMarkerFlag()) {
    try {
      await ports.writeMarker(ports.currentDeviceId());
      ports.setMarkerFlag();
    } catch (error) {
      // No flag without a marker: a later boot simply tries again.
      logger.warn('Could not write the device marker', error);
      return 'unknown';
    }
    return 'first-run';
  }

  // Marker first, ID second: if the marker cannot be written the ID stays,
  // and the next boot reaches this branch again.
  const previous = ports.currentDeviceId();
  try {
    await ports.writeMarker('pending');
  } catch (error) {
    logger.warn('Copied data detected, but the device marker could not be written; keeping the device ID', error);
    return 'unknown';
  }
  const next = ports.replaceDeviceId();
  try {
    await ports.writeMarker(next);
  } catch {
    // The 'pending' marker already marks this data as the device's own.
  }
  logger.info(`This app's data was copied from another device (${previous}); now ${next}.`);
  return 'copied';
}

const androidPorts: DeviceCopyGuardPorts = {
  readMarker: async () => {
    try {
      const { data } = await Filesystem.readFile({
        path: DEVICE_MARKER_FILE,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      return typeof data === 'string' ? data : '';
    } catch (error) {
      // Only "it is not there" means absent; anything else is unknown.
      try {
        await Filesystem.stat({ path: DEVICE_MARKER_FILE, directory: Directory.Data });
      } catch {
        return null;
      }
      throw error;
    }
  },
  writeMarker: async (deviceId) => {
    await Filesystem.writeFile({
      path: DEVICE_MARKER_FILE,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      data: deviceId,
    });
  },
  hasMarkerFlag: () => {
    try {
      return localStorage.getItem(MARKER_FLAG_KEY) === '1';
    } catch {
      return false;
    }
  },
  setMarkerFlag: () => {
    try {
      localStorage.setItem(MARKER_FLAG_KEY, '1');
    } catch {
      // Without the flag a copy of this data cannot be told apart; nothing worse.
    }
  },
  currentDeviceId: getDeviceId,
  replaceDeviceId,
};

/**
 * First boot task. On a copied phone it swaps the device ID and reloads:
 * stores keyed by the device ID are created at startup and must be rebuilt.
 */
export const deviceCopyGuardTask: BootTask = {
  name: 'device/copy-guard',
  run: async (ctx) => {
    if (Capacitor.getPlatform() !== 'android') return;
    const verdict = await checkForCopiedDevice(androidPorts);
    if (verdict !== 'copied') return;
    ctx.setStatusMessage('Setting up this device...');
    ctx.halt('adopting-device-id');
    window.location.reload();
  },
};
