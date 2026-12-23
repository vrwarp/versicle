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
