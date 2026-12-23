import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useToastStore } from '@store/useToastStore';

const PUBLISHED = 'b'.repeat(40);
const INSTALLED = 'a'.repeat(40);

const h = vi.hoisted(() => ({
  platform: 'android',
  publicKey: '',
  resumeListeners: [] as Array<() => void>,
  egress: vi.fn(),
  plugin: {
    ready: vi.fn(),
    getCurrentBundle: vi.fn(),
    getNextBundle: vi.fn(),
    getDownloadedBundles: vi.fn(),
    getBlockedBundles: vi.fn(),
    getVersionCode: vi.fn(),
    downloadBundle: vi.fn(),
    setNextBundle: vi.fn(),
    reload: vi.fn(),
  },
}));

vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => h.platform } }));
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async (event: string, listener: () => void) => {
      if (event === 'resume') h.resumeListeners.push(listener);
      return { remove: async () => {} };
    }),
  },
}));
vi.mock('@capawesome/capacitor-live-update', () => ({ LiveUpdate: h.plugin }));
vi.mock('@kernel/net', () => ({ egress: h.egress }));
vi.mock('./ota.config.json', () => ({
  default: {
    manifestUrl: 'https://updates.example/ota/latest.json',
    get publicKey() {
      return h.publicKey;
    },
  },
}));

import { currentDownloadedBuild, goBackToInstalledBuild, startLiveUpdates } from './agent';

const manifest = {
  schema: 1,
  bundleId: PUBLISHED,
  builtAt: '2026-12-23T00:00:00.000Z',
  file: 'versicle-bbbbbbbbbbbb.zip',
  sizeBytes: 32_000_000,
  checksum: 'c'.repeat(64),
  signature: 'c2lnbmF0dXJl',
  minNativeVersionCode: 1,
  ancestors: [PUBLISHED.slice(0, 12), INSTALLED.slice(0, 12)],
};

describe('startLiveUpdates', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    h.platform = 'android';
    h.publicKey = '-----BEGIN PUBLIC KEY-----abc-----END PUBLIC KEY-----';
    h.resumeListeners.length = 0;
    h.plugin.getCurrentBundle.mockResolvedValue({ bundleId: null });
    h.plugin.ready.mockResolvedValue({ currentBundleId: null, previousBundleId: null, rollback: false });
    h.plugin.getNextBundle.mockResolvedValue({ bundleId: null });
    h.plugin.getDownloadedBundles.mockResolvedValue({ bundleIds: [] });
    h.plugin.getBlockedBundles.mockResolvedValue({ bundleIds: [] });
    h.plugin.getVersionCode.mockResolvedValue({ versionCode: '1' });
    h.plugin.downloadBundle.mockResolvedValue(undefined);
    h.plugin.setNextBundle.mockResolvedValue(undefined);
    h.plugin.reload.mockResolvedValue(undefined);
    h.egress.mockResolvedValue({ ok: true, status: 200, json: async () => manifest });
    vi.stubGlobal('__VERSICLE_BUILD__', { sha: INSTALLED, dirty: false, time: '2026-12-01T00:00:00.000Z' });
    useToastStore.setState({ toasts: [] });
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('does nothing off Android', async () => {
    h.platform = 'web';
    startLiveUpdates();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.plugin.getCurrentBundle).not.toHaveBeenCalled();
    expect(h.egress).not.toHaveBeenCalled();
  });

  it('confirms the running bundle at once, before any check', async () => {
    startLiveUpdates();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.plugin.ready).toHaveBeenCalledTimes(1);
    expect(h.egress).not.toHaveBeenCalled();
  });

  it('without a signing key it confirms the bundle but never looks for updates', async () => {
    // The plugin only enforces signatures when it has a key, so without one
    // nothing may be fetched, let alone downloaded.
    h.publicKey = '';
    startLiveUpdates();
    await vi.advanceTimersByTimeAsync(60_000);
    h.resumeListeners.forEach((listener) => listener());
    await vi.advanceTimersByTimeAsync(0);

    expect(h.plugin.ready).toHaveBeenCalledTimes(1);
    expect(h.resumeListeners).toHaveLength(0);
    expect(h.egress).not.toHaveBeenCalled();
    expect(h.plugin.downloadBundle).not.toHaveBeenCalled();
  });

  const toastWithKey = (key: string) => useToastStore.getState().toasts.find((toast) => toast.key === key);

  it('checks 20 s after start, through the gateway, and asks before downloading', async () => {
    startLiveUpdates();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(h.egress).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(h.egress).toHaveBeenCalledWith('app-updates', 'https://updates.example/ota/latest.json', {
      cache: 'no-store',
    });
    // Nothing is fetched beyond the manifest until the user says so.
    expect(h.plugin.downloadBundle).not.toHaveBeenCalled();
    const offer = toastWithKey('app.updateAvailable');
    expect(offer?.message).toContain('30.5');
    expect(offer?.message).toContain('MB');
    expect(offer?.duration).toBe(Infinity);
    expect(toastWithKey('app.updateReady')).toBeUndefined();
  });

  it('downloads when the user taps Download, then offers a Reload', async () => {
    startLiveUpdates();
    await vi.advanceTimersByTimeAsync(20_000);

    toastWithKey('app.updateAvailable')?.action?.onAction();
    await vi.advanceTimersByTimeAsync(0);

    expect(toastWithKey('app.updateDownloading')).toBeDefined();
    expect(h.plugin.downloadBundle).toHaveBeenCalledWith(expect.objectContaining({ bundleId: PUBLISHED }));
    expect(h.plugin.setNextBundle).toHaveBeenCalledWith({ bundleId: PUBLISHED });

    // Reloading is the user's call too: it would cut off anything being read aloud.
    const ready = toastWithKey('app.updateReady');
    expect(h.plugin.reload).not.toHaveBeenCalled();
    ready?.action?.onAction();
    expect(h.plugin.reload).toHaveBeenCalledTimes(1);
  });

  it('tells the user when the download fails', async () => {
    h.plugin.downloadBundle.mockRejectedValueOnce(new Error('Signature verification failed.'));
    startLiveUpdates();
    await vi.advanceTimersByTimeAsync(20_000);

    toastWithKey('app.updateAvailable')?.action?.onAction();
    await vi.advanceTimersByTimeAsync(0);

    expect(toastWithKey('app.updateDownloadFailed')?.type).toBe('error');
    expect(toastWithKey('app.updateReady')).toBeUndefined();
    expect(h.plugin.setNextBundle).not.toHaveBeenCalled();
  });

  it('treats the 404 page of a site with no published bundle as "no update", not as a manifest', async () => {
    h.egress.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
    startLiveUpdates();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.plugin.getVersionCode).not.toHaveBeenCalled();
    expect(h.plugin.downloadBundle).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it('checks again on resume, but not more than once an hour', async () => {
    startLiveUpdates();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.egress).toHaveBeenCalledTimes(1);

    h.resumeListeners.forEach((listener) => listener());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.egress).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    h.resumeListeners.forEach((listener) => listener());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.egress).toHaveBeenCalledTimes(2);
  });

  describe('going back to the installed build', () => {
    it('reports no downloaded build off Android, without asking the plugin', async () => {
      h.platform = 'web';
      await expect(currentDownloadedBuild()).resolves.toBeNull();
      expect(h.plugin.getCurrentBundle).not.toHaveBeenCalled();
    });

    it('reports the downloaded build the Android app is running', async () => {
      h.plugin.getCurrentBundle.mockResolvedValue({ bundleId: PUBLISHED });
      await expect(currentDownloadedBuild()).resolves.toBe(PUBLISHED);
    });

    it('goes back, reloads, and stops offering the build it left', async () => {
      h.plugin.getCurrentBundle.mockResolvedValue({ bundleId: PUBLISHED });

      await expect(goBackToInstalledBuild()).resolves.toBe(true);

      expect(h.plugin.setNextBundle).toHaveBeenCalledWith({ bundleId: null });
      expect(h.plugin.reload).toHaveBeenCalledTimes(1);

      // After the reload the app runs the installed build again, and the
      // published build is still the one it left: it is not offered.
      h.plugin.getCurrentBundle.mockResolvedValue({ bundleId: null });
      startLiveUpdates();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(h.egress).toHaveBeenCalledTimes(1);
      expect(toastWithKey('app.updateAvailable')).toBeUndefined();
    });
  });
});
