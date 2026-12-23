/**
 * The cloud side of a restore, for the screens that start one (backup
 * restore, checkpoint restore).
 *
 * With sync on, a restored library goes into a NEW cloud library; the old
 * one, and the devices still using it, are left alone. (Restoring into the
 * same library does not hold: the cloud re-applies the deletions and edits
 * the restore was meant to undo — see WorkspaceService.prepareRestoreFork.)
 *
 * With sync off there is nothing to do and `runWithRestoreFork` is a plain
 * pass-through.
 */
import { useSyncStore } from '@store/useSyncStore';
import { getSyncOrchestratorAsync, isSyncEnabled } from './createSync';

/** `Restored 2026-12-23` — what the new cloud library is called. */
function restoredLibraryName(now: Date = new Date()): string {
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `Restored ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Whether a restore started now would be given a new cloud library —
 * for wording the confirmation before anything runs.
 */
export async function restoreWillUseNewCloudLibrary(): Promise<boolean> {
  if (!isSyncEnabled()) return false;
  const orchestrator = await getSyncOrchestratorAsync();
  return orchestrator.getActiveWorkspaceId() !== null;
}

/**
 * Runs `restore` with the cloud side handled around it.
 *
 * - Sync off, or no cloud library selected: just runs `restore`.
 * - Otherwise: creates the new cloud library FIRST (rejecting — nothing
 *   restored — if that cannot be done, e.g. offline or signed out), ties
 *   this device to it, then restores. If the restore fails, the tie is
 *   reverted and the unused library retired.
 *
 * @returns the new cloud library's name, or null when none was made.
 */
export async function runWithRestoreFork(restore: () => Promise<void>): Promise<string | null> {
  if (!isSyncEnabled()) {
    await restore();
    // Sync is off, but a cloud library id may still be saved from when it
    // was on. Left there, turning sync back on would reconnect the restored
    // library to that cloud library, whose deletions and edits undo the
    // restore. Forget it: the next sign-in asks which library to use.
    forgetSavedCloudLibrary();
    return null;
  }

  const orchestrator = await getSyncOrchestratorAsync();
  const fork = await orchestrator.prepareRestoreFork(restoredLibraryName());
  if (!fork) {
    await restore();
    return null;
  }

  fork.activate();
  try {
    await restore();
  } catch (error) {
    await fork.abandon();
    throw error;
  }
  return fork.name;
}

function forgetSavedCloudLibrary(): void {
  if (useSyncStore.getState().activeWorkspaceId === null) return;
  useSyncStore.getState().setActiveWorkspaceId(null);
  try {
    localStorage.removeItem('versicle-active-workspace-owner');
  } catch {
    // Unowned ties are adopted by whoever signs in next; the id is gone either way.
  }
}
