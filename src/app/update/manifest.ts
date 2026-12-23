/**
 * The over-the-air update manifest and the decision it feeds.
 *
 * The site publishes `ota/latest.json` with every deploy
 * (scripts/build-ota-bundle.mjs writes it; its header documents each field and
 * src/app/update/bundleContract.test.ts holds the two ends together). The Android
 * app reads it to decide whether to download the web build it describes.
 *
 * Everything here is pure: no plugin, no network, no clock.
 */

/** The manifest format this build understands. */
const MANIFEST_SCHEMA = 1;

/** Length of the commit-sha prefixes in {@link UpdateManifest.ancestors}. */
const ANCESTOR_PREFIX_LENGTH = 12;

export interface UpdateManifest {
  schema: typeof MANIFEST_SCHEMA;
  /** The published build's commit sha, also the sha its own JS reports. */
  bundleId: string;
  builtAt: string;
  /** The zip's file name, relative to the manifest's URL. */
  file: string;
  sizeBytes: number;
  /** SHA-256 of the zip, lowercase hex. */
  checksum: string;
  /** RSA-SHA256 signature of the zip, base64. Absent when the deploy had no signing key. */
  signature?: string;
  /** The lowest Android versionCode the published build may run on. */
  minNativeVersionCode: number;
  /** Commit-sha prefixes the published build descends from, itself included. */
  ancestors: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Validates a fetched manifest. Throws with the reason on anything this build
 * cannot act on, including a newer `schema`: a manifest is an instruction to
 * run code, so nothing is guessed.
 */
export function parseUpdateManifest(value: unknown): UpdateManifest {
  if (!isRecord(value)) throw new Error('The update manifest is not a JSON object.');
  if (value.schema !== MANIFEST_SCHEMA) {
    throw new Error(`Unsupported update manifest schema: ${String(value.schema)}.`);
  }
  const { bundleId, builtAt, file, sizeBytes, checksum, signature, minNativeVersionCode, ancestors } = value;
  if (typeof bundleId !== 'string' || !/^[0-9a-f]{40}$/.test(bundleId)) {
    throw new Error('The update manifest has no valid bundleId.');
  }
  if (typeof builtAt !== 'string') throw new Error('The update manifest has no builtAt.');
  // A bare file name: the zip is always published beside the manifest.
  if (typeof file !== 'string' || !/^[\w.-]+\.zip$/.test(file)) {
    throw new Error('The update manifest has no valid file name.');
  }
  if (typeof sizeBytes !== 'number' || !Number.isInteger(sizeBytes) || sizeBytes <= 0) {
    throw new Error('The update manifest has no valid sizeBytes.');
  }
  if (typeof checksum !== 'string' || !/^[0-9a-f]{64}$/.test(checksum)) {
    throw new Error('The update manifest has no valid checksum.');
  }
  if (signature !== undefined && (typeof signature !== 'string' || signature === '')) {
    throw new Error('The update manifest has an invalid signature.');
  }
  if (typeof minNativeVersionCode !== 'number' || !Number.isInteger(minNativeVersionCode) || minNativeVersionCode < 0) {
    throw new Error('The update manifest has no valid minNativeVersionCode.');
  }
  if (!Array.isArray(ancestors) || !ancestors.every((entry) => typeof entry === 'string')) {
    throw new Error('The update manifest has no valid ancestors list.');
  }
  return {
    schema: MANIFEST_SCHEMA,
    bundleId,
    builtAt,
    file,
    sizeBytes,
    checksum,
    ...(signature === undefined ? {} : { signature }),
    minNativeVersionCode,
    ancestors: ancestors as string[],
  };
}

/** What the app knows about itself when it reads a manifest. */
export interface UpdateSituation {
  /** The running web build (`__VERSICLE_BUILD__`), or null when it carries no stamp. */
  running: { sha: string; dirty: boolean } | null;
  /** The installed APK's versionCode. */
  nativeVersionCode: number;
  /** The bundle already downloaded and waiting for the next start, if any. */
  nextBundleId: string | null;
  /**
   * Bundles this device will not take again: ones that failed to start and
   * were rolled back, and ones the user went back from.
   */
  blockedBundleIds: readonly string[];
}

/**
 * Why the app is not downloading:
 *  - `local-build`       the running build has uncommitted changes or no stamp
 *  - `up-to-date`        the running build is the published one
 *  - `off-release-line`  the running build is not one the published build
 *                        descends from: a branch build, or one older than the
 *                        manifest's history. Replacing it would discard code
 *                        someone installed on purpose, or skip an unknown gap.
 *  - `native-too-old`    the published build needs a newer APK
 *  - `unsigned`          the deploy had no signing key; the app would reject
 *                        the bundle after downloading it
 *  - `blocked`           this bundle already failed to start on this device,
 *                        or the user went back from it
 *  - `staged`            already downloaded; it loads on the next start
 */
export type UpdateSkipReason =
  | 'local-build'
  | 'up-to-date'
  | 'off-release-line'
  | 'native-too-old'
  | 'unsigned'
  | 'blocked'
  | 'staged';

/**
 * `offer`: the published build is one this app should move to. Whether it is
 * downloaded is then the user's call (./liveUpdate.ts).
 */
export type UpdateDecision = { action: 'offer' } | { action: 'none'; reason: UpdateSkipReason };

const skip = (reason: UpdateSkipReason): UpdateDecision => ({ action: 'none', reason });

/**
 * Whether the published build is one to offer the user. The order matters only
 * for which reason is reported; every listed condition rules the build out on
 * its own.
 */
export function decideUpdate(manifest: UpdateManifest, situation: UpdateSituation): UpdateDecision {
  const { running } = situation;
  if (!running || running.dirty || !/^[0-9a-f]{40}$/.test(running.sha)) return skip('local-build');
  if (running.sha === manifest.bundleId) return skip('up-to-date');
  if (!manifest.ancestors.includes(running.sha.slice(0, ANCESTOR_PREFIX_LENGTH))) return skip('off-release-line');
  if (manifest.minNativeVersionCode > situation.nativeVersionCode) return skip('native-too-old');
  if (manifest.signature === undefined) return skip('unsigned');
  if (situation.blockedBundleIds.includes(manifest.bundleId)) return skip('blocked');
  if (situation.nextBundleId === manifest.bundleId) return skip('staged');
  return { action: 'offer' };
}
