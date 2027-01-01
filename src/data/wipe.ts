/**
 * Full local data wipe — the single owner of "Clear All Data" / SafeMode
 * "Reset Database". (The two writers it must stop — sync + Yjs persistence —
 * are not imported here: they register through the {@link registerWipeHook}
 * registry so the data layer never reaches upward into stores/sync.
 * Registration lives in the app composition manifest,
 * src/app/boot/registerBootTasks.ts, where importing
 * store + sync is legal. SafeMode safety argument: registration happens at
 * manifest import time, not boot success — and if the app crashed before
 * the manifest loaded, neither writer was ever started, so the missing hook
 * stops nothing that runs.)
 *
 * User data lives across four browser storage surfaces:
 *  1. The `EpubLibraryDB` IndexedDB database (static book content, caches,
 *     checkpoints, sync log, flight snapshots).
 *  2. The `versicle-yjs` IndexedDB database (the Yjs CRDT holding the entire
 *     library inventory, progress, annotations, lexicon and reading lists,
 *     persisted via y-idb).
 *  3. Versicle-owned localStorage keys (device id, persisted zustand stores,
 *     migration/repair flags).
 *  4. App-created CacheStorage caches (downloaded Piper voice models).
 *
 * A reset entry point that cleared a hand-enumerated subset would silently
 * leave the rest behind — most critically the entire `versicle-yjs`
 * database, so a "full wipe" would resurrect all user data on reload. Entry
 * points must call `wipeAllData()` and must never enumerate stores themselves.
 *
 * Ordering matters: every writer is stopped/flushed BEFORE storage is
 * deleted, so nothing re-persists in the window before the page reloads.
 */
import { createLogger } from '@lib/logger';
import { closeConnection } from './connection';
import { closeDictionaryConnection } from './repos/dictionary';
import { closeGenaiLogsConnection } from './repos/genaiLogs';
import { playbackCache } from './repos/playbackCache';

const logger = createLogger('Wipe');

/**
 * Every IndexedDB database owned by the app. `versicle-yjs-staging` is the
 * staged-workspace-switch buffer (YJS_STAGING_DB_NAME) — transient,
 * but a wipe must not leave a stale staged workspace behind. `versicle-dict`
 * is the dictionary index (rebuildable static content, but a wipe
 * must still leave nothing behind). `versicle-genai-logs` is the persisted
 * GenAI activity-log buffer (device-local diagnostics).
 */
const APP_DATABASES: readonly string[] = [
  'versicle-yjs',
  'versicle-yjs-staging',
  'EpubLibraryDB',
  'versicle-dict',
  'versicle-genai-logs',
];

/**
 * Exact localStorage keys owned by the app (persisted zustand stores).
 * `tts-settings` holds the speech provider API keys; `tts-storage` is the
 * pre-split key it was migrated from, which is never deleted by the app — a
 * wipe has to drop both, or the next boot migrates the old one back in.
 */
const APP_LOCAL_STORAGE_KEYS: readonly string[] = [
  'tts-settings',
  'tts-storage',
  'sync-storage',
  'genai-storage',
  'local-history-storage',
  'google-services-storage',
  'drive-config-storage',
];

/**
 * localStorage key prefixes owned by the app:
 * - `versicle`     → versicle-device-id, versicle_cover_blob_repair_v1,
 *                    versicle_mock_firestore_snapshot
 * - `__VERSICLE_`  → __VERSICLE_MIGRATION_STATE__, __VERSICLE_WORKSPACES__
 * - `mockGenAI`    → mockGenAIResponse / mockGenAIError — obsolete E2E keys.
 *                    No production code reads them any more (mocks install
 *                    via window.__versicleTest.genai.setMock); the prefix
 *                    stays so a wipe still scrubs stale keys from old
 *                    sessions.
 *
 * Only these are removed — never the whole origin's localStorage.
 */
const APP_LOCAL_STORAGE_PREFIXES: readonly string[] = [
  'versicle',
  '__VERSICLE_',
  'mockGenAI',
];

/**
 * CacheStorage caches created by app code: Piper voice model downloads
 * (PiperRuntime's `piper-voices-v1`) and the SW runtime caches from
 * src/sw.ts — /dict/* (`versicle-dict-assets`), /fonts/*
 * (`versicle-fonts-v1`), /piper/* runtime pieces
 * (`versicle-piper-runtime-v1`). Prefix-matched so `-vN` rotations stay
 * covered. The service-worker precache is intentionally left alone: it
 * holds no user data and is managed by the SW lifecycle.
 */
export const APP_CACHE_PREFIXES: readonly string[] = [
  'piper-voices',
  'versicle-dict-assets',
  'versicle-fonts',
  'versicle-piper-runtime',
];

/** Upper bound for any single flush/close/delete step so a wipe never hangs. */
const STEP_TIMEOUT_MS = 5000;

export interface WipeOptions {
  /** Reload the page after a successful wipe. Defaults to true. */
  reload?: boolean;
}

/**
 * A writer that must be stopped before storage is deleted (e.g. the
 * Firestore sync manager, the y-idb persistence binding).
 */
export interface WipeHook {
  /** Stable name; re-registering the same name replaces the hook (idempotent). */
  name: string;
  stop(): Promise<void> | void;
}

const wipeHooks = new Map<string, WipeHook>();

/**
 * Register a writer-stopping hook. Idempotent by name so a re-imported
 * composition manifest (HMR, repeated installs in tests) cannot double-stop.
 */
export function registerWipeHook(hook: WipeHook): void {
  wipeHooks.set(hook.name, hook);
}

/** Test-only: reset the registry between cases. */
export function clearWipeHooksForTests(): void {
  wipeHooks.clear();
}

/** Awaits `promise`, but gives up (with a warning) after STEP_TIMEOUT_MS. */
const withTimeout = async (promise: Promise<unknown>, label: string): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>(resolve => {
    timer = setTimeout(() => resolve('timeout'), STEP_TIMEOUT_MS);
  });
  const result = await Promise.race([promise.then(() => 'done' as const), timeout]);
  clearTimeout(timer);
  if (result === 'timeout') {
    logger.warn(`${label} did not settle within ${STEP_TIMEOUT_MS}ms; continuing with wipe.`);
  }
};

/** Run every registered writer-stopping hook (each bounded by the step timeout). */
const runWipeHooks = async (): Promise<void> => {
  for (const hook of wipeHooks.values()) {
    try {
      await withTimeout(Promise.resolve(hook.stop()), `wipe hook '${hook.name}'`);
    } catch (error) {
      logger.warn(`Wipe hook '${hook.name}' failed (continuing):`, error);
    }
  }
};

/**
 * The wipe is incomplete because another tab holds a database open. Only the
 * user can fix that, so callers must tell them rather than report a failure.
 */
export class WipeBlockedError extends Error {
  constructor(databases: readonly string[]) {
    super(
      `Could not delete: ${databases.join(', ')}. Another Versicle tab is holding ` +
      'the database open — close all other Versicle tabs and try again.'
    );
    this.name = 'WipeBlockedError';
  }
}

type DeleteOutcome = 'deleted' | 'blocked';

/**
 * Deletes one IndexedDB database. Resolves 'blocked' when another tab still
 * holds a connection: the browser keeps the deletion queued until that tab
 * closes, but the data is still on disk right now, so the caller must surface
 * it instead of pretending the wipe succeeded.
 */
const deleteDatabase = (name: string): Promise<DeleteOutcome> =>
  new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        fn();
      }
    };
    const timer = setTimeout(() => settle(() => {
      logger.warn(`deleteDatabase('${name}') did not settle within ${STEP_TIMEOUT_MS}ms; treating as blocked.`);
      resolve('blocked');
    }), STEP_TIMEOUT_MS);
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => settle(() => resolve('deleted'));
    request.onblocked = () => settle(() => resolve('blocked'));
    request.onerror = () => settle(() => reject(request.error ?? new Error(`Failed to delete database '${name}'`)));
  });

const isAppLocalStorageKey = (key: string): boolean =>
  APP_LOCAL_STORAGE_KEYS.includes(key) ||
  APP_LOCAL_STORAGE_PREFIXES.some(prefix => key.startsWith(prefix));

/** Removes every Versicle-owned localStorage key; leaves other keys alone. */
const clearAppLocalStorage = (): void => {
  if (typeof localStorage === 'undefined') return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key !== null) keys.push(key);
    }
    for (const key of keys) {
      if (isAppLocalStorageKey(key)) {
        localStorage.removeItem(key);
      }
    }
  } catch (error) {
    logger.warn('Failed to clear localStorage during wipe (continuing):', error);
  }
};

/** Deletes the CacheStorage caches created by app code. */
const clearAppCaches = async (): Promise<void> => {
  if (typeof caches === 'undefined') return;
  try {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter(name => APP_CACHE_PREFIXES.some(prefix => name.startsWith(prefix)))
        .map(name => caches.delete(name))
    );
  } catch (error) {
    logger.warn('Failed to clear CacheStorage during wipe (continuing):', error);
  }
};

/**
 * Wipes ALL local Versicle data, then reloads the page.
 *
 * Throws (after clearing everything it can) when a database deletion was
 * blocked by another tab, so the UI can tell the user the wipe is incomplete.
 */
export async function wipeAllData(options: WipeOptions = {}): Promise<void> {
  logger.info('Wiping all local data...');

  // 1. Stop every writer BEFORE deleting storage, so nothing can re-persist
  //    in the window before the reload: first the registered hooks (sync
  //    manager, y-idb persistence — registered by the app's composition
  //    manifest), then the data layer's own writers.
  await runWipeHooks();
  playbackCache.dropPending(); // drop (never flush) the pending debounced session write
  try {
    await closeConnection();
  } catch (error) {
    // In SafeMode the EpubLibraryDB open itself may have failed; the wipe
    // must still proceed.
    logger.warn('Failed to close EpubLibraryDB cleanly before wipe (continuing):', error);
  }
  try {
    await closeDictionaryConnection();
  } catch (error) {
    logger.warn('Failed to close versicle-dict cleanly before wipe (continuing):', error);
  }
  try {
    await closeGenaiLogsConnection();
  } catch (error) {
    logger.warn('Failed to close versicle-genai-logs cleanly before wipe (continuing):', error);
  }

  // 2. Delete every app database outright — no store enumeration to go stale.
  //    Independent databases, deleted together: each may take seconds (a large
  //    library, or a wait up to the step timeout) while the user looks at a
  //    frozen page.
  //    allSettled, not all: one deletion that FAILS (a corrupt database is the
  //    very thing "Reset Database" is for) must not skip the others' outcomes
  //    or step 3 — the API keys in localStorage would survive the wipe.
  let blocked: string[] = [];
  let failure: { reason: unknown } | undefined;
  if (typeof indexedDB !== 'undefined') {
    const outcomes = await Promise.allSettled(APP_DATABASES.map(deleteDatabase));
    blocked = APP_DATABASES.filter((_, i) => {
      const outcome = outcomes[i];
      return outcome.status === 'fulfilled' && outcome.value === 'blocked';
    });
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    if (rejected) failure = { reason: rejected.reason };
  }

  // 3. Clear the remaining origin storage the app owns. This runs even when a
  //    database deletion was blocked or failed: clear everything we can.
  clearAppLocalStorage();
  await clearAppCaches();

  if (failure) {
    throw failure.reason;
  }
  if (blocked.length > 0) {
    throw new WipeBlockedError(blocked);
  }

  logger.info('All local data wiped. Reloading...');
  if (options.reload !== false) {
    window.location.reload();
  }
}
