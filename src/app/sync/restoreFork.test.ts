import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  enabled: true,
  prepareRestoreFork: vi.fn(),
  getActiveWorkspaceId: vi.fn(),
}));

vi.mock('./createSync', () => ({
  isSyncEnabled: () => mocks.enabled,
  getSyncOrchestratorAsync: async () => ({
    prepareRestoreFork: mocks.prepareRestoreFork,
    getActiveWorkspaceId: mocks.getActiveWorkspaceId,
  }),
}));

import { restoreWillUseNewCloudLibrary, runWithRestoreFork } from './restoreFork';
import { useSyncStore } from '@store/useSyncStore';

const makeFork = (order: string[]) => ({
  workspaceId: 'ws_new',
  name: 'Restored 2026-12-23',
  activate: vi.fn(() => order.push('activate')),
  abandon: vi.fn(async () => {
    order.push('abandon');
  }),
});

describe('regression: a restore with sync on goes into a new cloud library', () => {
  beforeEach(() => {
    mocks.enabled = true;
    mocks.prepareRestoreFork.mockReset();
    mocks.getActiveWorkspaceId.mockReset();
  });

  it('changes nothing with sync off: the restore just runs', async () => {
    mocks.enabled = false;
    const restore = vi.fn().mockResolvedValue(undefined);

    await expect(runWithRestoreFork(restore)).resolves.toBeNull();

    expect(restore).toHaveBeenCalledTimes(1);
    expect(mocks.prepareRestoreFork).not.toHaveBeenCalled();
    await expect(restoreWillUseNewCloudLibrary()).resolves.toBe(false);
  });

  it('with sync off, forgets a saved cloud library so re-enabling sync cannot undo the restore', async () => {
    mocks.enabled = false;
    useSyncStore.setState({ activeWorkspaceId: 'ws_from_when_sync_was_on' });
    localStorage.setItem('versicle-active-workspace-owner', 'uid-1');

    await runWithRestoreFork(async () => undefined);

    expect(useSyncStore.getState().activeWorkspaceId).toBeNull();
    expect(localStorage.getItem('versicle-active-workspace-owner')).toBeNull();
  });

  it('with sync off, keeps the saved cloud library when the restore itself fails', async () => {
    mocks.enabled = false;
    useSyncStore.setState({ activeWorkspaceId: 'ws_keep' });

    await expect(
      runWithRestoreFork(async () => {
        throw new Error('bad backup');
      }),
    ).rejects.toThrow('bad backup');

    expect(useSyncStore.getState().activeWorkspaceId).toBe('ws_keep');
    useSyncStore.setState({ activeWorkspaceId: null });
  });

  it('just runs the restore when no cloud library is tied to the device', async () => {
    mocks.prepareRestoreFork.mockResolvedValue(null);
    const restore = vi.fn().mockResolvedValue(undefined);

    await expect(runWithRestoreFork(restore)).resolves.toBeNull();
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it('ties the device to the new library BEFORE restoring and reports its name', async () => {
    const order: string[] = [];
    const fork = makeFork(order);
    mocks.prepareRestoreFork.mockResolvedValue(fork);

    const name = await runWithRestoreFork(async () => {
      order.push('restore');
    });

    expect(order).toEqual(['activate', 'restore']);
    expect(name).toBe('Restored 2026-12-23');
    expect(fork.abandon).not.toHaveBeenCalled();
  });

  it('names the new library after the day of the restore, in local time', async () => {
    mocks.prepareRestoreFork.mockResolvedValue(null);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 2, 7, 23, 30));
      await runWithRestoreFork(async () => undefined);
      vi.setSystemTime(new Date(2026, 11, 23, 0, 30));
      await runWithRestoreFork(async () => undefined);
    } finally {
      vi.useRealTimers();
    }

    expect(mocks.prepareRestoreFork.mock.calls).toEqual([['Restored 2026-03-07'], ['Restored 2026-12-23']]);
  });

  it('does NOT restore when the new library cannot be made (offline)', async () => {
    mocks.prepareRestoreFork.mockRejectedValue(new Error('offline'));
    const restore = vi.fn();

    await expect(runWithRestoreFork(restore)).rejects.toThrow('offline');

    expect(restore).not.toHaveBeenCalled();
  });

  it('puts the old library back when the restore itself fails', async () => {
    const order: string[] = [];
    mocks.prepareRestoreFork.mockResolvedValue(makeFork(order));

    await expect(
      runWithRestoreFork(async () => {
        order.push('restore');
        throw new Error('bad backup');
      }),
    ).rejects.toThrow('bad backup');

    expect(order).toEqual(['activate', 'restore', 'abandon']);
  });

  it('tells the confirmation whether a new cloud library will be used', async () => {
    mocks.getActiveWorkspaceId.mockReturnValue('ws_old');
    await expect(restoreWillUseNewCloudLibrary()).resolves.toBe(true);
    mocks.getActiveWorkspaceId.mockReturnValue(null);
    await expect(restoreWillUseNewCloudLibrary()).resolves.toBe(false);
  });
});
