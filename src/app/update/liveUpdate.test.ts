import { describe, expect, it, vi } from 'vitest';
import { findDestination } from '@kernel/net';
import {
  checkForUpdate,
  confirmBundleStarted,
  createUpdateChecker,
  isMeteredConnection,
  type LiveUpdatePort,
  type UpdateCheckDeps,
} from './liveUpdate';
import otaConfig from './ota.config.json';

const PUBLISHED = 'b'.repeat(40);
const INSTALLED = 'a'.repeat(40);
const MANIFEST_URL = 'https://updates.example/ota/latest.json';

const publishedManifest = (overrides: Record<string, unknown> = {}) => ({
  schema: 1,
  bundleId: PUBLISHED,
  builtAt: '2026-12-23T00:00:00.000Z',
  file: 'versicle-bbbbbbbbbbbb.zip',
  sizeBytes: 32_000_000,
  checksum: 'c'.repeat(64),
  signature: 'c2lnbmF0dXJl',
  minNativeVersionCode: 1,
  ancestors: [PUBLISHED.slice(0, 12), INSTALLED.slice(0, 12)],
  ...overrides,
});

/** A device on the APK's own web build, with nothing downloaded. */
function fakePlugin(state: Partial<{ current: string | null; next: string | null; downloaded: string[]; blocked: string[] }> = {}) {
  const device = { current: null, next: null, downloaded: [], blocked: [], ...state } as {
    current: string | null;
    next: string | null;
    downloaded: string[];
    blocked: string[];
  };
  const plugin = {
    ready: vi.fn(async () => ({ currentBundleId: device.current, previousBundleId: null as string | null, rollback: false })),
    getCurrentBundle: vi.fn(async () => ({ bundleId: device.current })),
    getNextBundle: vi.fn(async () => ({ bundleId: device.next })),
    getDownloadedBundles: vi.fn(async () => ({ bundleIds: [...device.downloaded] })),
    getBlockedBundles: vi.fn(async () => ({ bundleIds: [...device.blocked] })),
    getVersionCode: vi.fn(async () => ({ versionCode: '1' })),
    downloadBundle: vi.fn(async ({ bundleId }: { bundleId: string }) => {
      device.downloaded.push(bundleId);
    }),
    setNextBundle: vi.fn(async ({ bundleId }: { bundleId: string | null }) => {
      device.next = bundleId;
    }),
  } satisfies LiveUpdatePort;
  return { plugin, device };
}

const quietLog = () => ({ info: vi.fn(), warn: vi.fn() });

function checkDeps(plugin: LiveUpdatePort, overrides: Partial<UpdateCheckDeps> = {}): UpdateCheckDeps {
  return {
    plugin,
    manifestUrl: MANIFEST_URL,
    fetchManifest: async () => publishedManifest(),
    running: { sha: INSTALLED, dirty: false },
    isMetered: () => false,
    log: quietLog(),
    ...overrides,
  };
}

describe('confirmBundleStarted', () => {
  it("confirms the APK's own web build", async () => {
    const { plugin } = fakePlugin();
    await expect(confirmBundleStarted(plugin, { sha: INSTALLED, dirty: false }, quietLog())).resolves.toEqual({
      confirmed: true,
      rolledBackBundleId: null,
    });
    expect(plugin.ready).toHaveBeenCalledTimes(1);
  });

  it('confirms a downloaded bundle when this page is that bundle', async () => {
    const { plugin } = fakePlugin({ current: PUBLISHED });
    const outcome = await confirmBundleStarted(plugin, { sha: PUBLISHED, dirty: false }, quietLog());
    expect(outcome).toEqual({ confirmed: true, rolledBackBundleId: null });
  });

  it('does not vouch for a downloaded bundle from a page that is some other build', async () => {
    // A cached copy of the previous build answering in place of the bundle:
    // confirming would cancel the rollback of code that has not run yet.
    const { plugin } = fakePlugin({ current: PUBLISHED });
    const log = quietLog();
    await expect(confirmBundleStarted(plugin, { sha: INSTALLED, dirty: false }, log)).resolves.toEqual({
      confirmed: false,
    });
    expect(plugin.ready).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalled();
  });

  it('does not vouch for a downloaded bundle from a page with no build stamp', async () => {
    const { plugin } = fakePlugin({ current: PUBLISHED });
    await expect(confirmBundleStarted(plugin, null, quietLog())).resolves.toEqual({ confirmed: false });
    expect(plugin.ready).not.toHaveBeenCalled();
  });

  it('reports the bundle the native side rolled back', async () => {
    const { plugin } = fakePlugin();
    plugin.ready.mockResolvedValueOnce({ currentBundleId: null, previousBundleId: PUBLISHED, rollback: true });
    const log = quietLog();
    await expect(confirmBundleStarted(plugin, { sha: INSTALLED, dirty: false }, log)).resolves.toEqual({
      confirmed: true,
      rolledBackBundleId: PUBLISHED,
    });
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining(PUBLISHED));
  });
});

describe('checkForUpdate', () => {
  it('downloads the published bundle from beside the manifest and sets it to load next', async () => {
    const { plugin, device } = fakePlugin();
    const fetchManifest = vi.fn(async () => publishedManifest());

    await expect(checkForUpdate(checkDeps(plugin, { fetchManifest }))).resolves.toEqual({
      status: 'staged',
      bundleId: PUBLISHED,
    });

    expect(fetchManifest).toHaveBeenCalledWith(MANIFEST_URL);
    expect(plugin.downloadBundle).toHaveBeenCalledWith({
      bundleId: PUBLISHED,
      url: 'https://updates.example/ota/versicle-bbbbbbbbbbbb.zip',
      checksum: 'c'.repeat(64),
      signature: 'c2lnbmF0dXJl',
    });
    expect(device.next).toBe(PUBLISHED);
  });

  it('skips without downloading when the decision says so', async () => {
    const { plugin } = fakePlugin();
    const result = await checkForUpdate(checkDeps(plugin, { isMetered: () => true }));
    expect(result).toEqual({ status: 'skipped', reason: 'metered' });
    expect(plugin.downloadBundle).not.toHaveBeenCalled();
    expect(plugin.setNextBundle).not.toHaveBeenCalled();
  });

  it('passes the APK versionCode to the decision as a number', async () => {
    const { plugin } = fakePlugin();
    plugin.getVersionCode.mockResolvedValue({ versionCode: '7' });
    const tooNew = checkDeps(plugin, { fetchManifest: async () => publishedManifest({ minNativeVersionCode: 8 }) });
    await expect(checkForUpdate(tooNew)).resolves.toEqual({ status: 'skipped', reason: 'native-too-old' });
    const fits = checkDeps(plugin, { fetchManifest: async () => publishedManifest({ minNativeVersionCode: 7 }) });
    await expect(checkForUpdate(fits)).resolves.toEqual({ status: 'staged', bundleId: PUBLISHED });
  });

  it('reports a bundle already waiting for the next start without touching it', async () => {
    const { plugin } = fakePlugin({ next: PUBLISHED, downloaded: [PUBLISHED] });
    await expect(checkForUpdate(checkDeps(plugin))).resolves.toEqual({ status: 'staged', bundleId: PUBLISHED });
    expect(plugin.downloadBundle).not.toHaveBeenCalled();
    expect(plugin.setNextBundle).not.toHaveBeenCalled();
  });

  it('does not download a second time a bundle that was downloaded but never set to load', async () => {
    // The plugin rejects a second download of the same id ("bundle already exists").
    const { plugin, device } = fakePlugin({ downloaded: [PUBLISHED] });
    await expect(checkForUpdate(checkDeps(plugin))).resolves.toEqual({ status: 'staged', bundleId: PUBLISHED });
    expect(plugin.downloadBundle).not.toHaveBeenCalled();
    expect(device.next).toBe(PUBLISHED);
  });

  it('leaves nothing set to load when the download fails (a bad signature, a dropped connection)', async () => {
    const { plugin, device } = fakePlugin();
    plugin.downloadBundle.mockRejectedValueOnce(new Error('Signature verification failed.'));
    await expect(checkForUpdate(checkDeps(plugin))).rejects.toThrow('Signature verification failed.');
    expect(plugin.setNextBundle).not.toHaveBeenCalled();
    expect(device.next).toBeNull();
  });

  it('rejects a manifest it cannot read before asking the device anything', async () => {
    const { plugin } = fakePlugin();
    const deps = checkDeps(plugin, { fetchManifest: async () => '<!doctype html>' });
    await expect(checkForUpdate(deps)).rejects.toThrow(/not a JSON object/);
    expect(plugin.getVersionCode).not.toHaveBeenCalled();
  });
});

describe('createUpdateChecker', () => {
  function setup(check: () => Promise<{ status: 'staged'; bundleId: string } | { status: 'skipped'; reason: 'up-to-date' }>) {
    let clock = 1_000_000;
    const onStaged = vi.fn();
    const log = quietLog();
    const checker = createUpdateChecker({ check, onStaged, now: () => clock, minIntervalMs: 60_000, log });
    return { checker, onStaged, log, advance: (ms: number) => { clock += ms; } };
  }

  it('announces a staged bundle', async () => {
    const { checker, onStaged } = setup(async () => ({ status: 'staged', bundleId: PUBLISHED }));
    await checker.maybeCheck();
    expect(onStaged).toHaveBeenCalledWith(PUBLISHED);
  });

  it('stays quiet when there is nothing to load', async () => {
    const { checker, onStaged } = setup(async () => ({ status: 'skipped', reason: 'up-to-date' }));
    await checker.maybeCheck();
    expect(onStaged).not.toHaveBeenCalled();
  });

  it('drops checks that come sooner than the minimum interval, then checks again', async () => {
    const check = vi.fn(async () => ({ status: 'skipped' as const, reason: 'up-to-date' as const }));
    const { checker, advance } = setup(check);
    await checker.maybeCheck();
    advance(59_999);
    await checker.maybeCheck();
    expect(check).toHaveBeenCalledTimes(1);
    advance(1);
    await checker.maybeCheck();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('runs one check at a time', async () => {
    let finish: (() => void) | undefined;
    const check = vi.fn(
      () => new Promise<{ status: 'skipped'; reason: 'up-to-date' }>((resolve) => {
        finish = () => resolve({ status: 'skipped', reason: 'up-to-date' });
      }),
    );
    const { checker, advance } = setup(check);
    const first = checker.maybeCheck();
    advance(120_000);
    await checker.maybeCheck();
    expect(check).toHaveBeenCalledTimes(1);
    finish?.();
    await first;
  });

  it('logs a failed check and lets the next one run', async () => {
    const check = vi
      .fn<() => Promise<{ status: 'skipped'; reason: 'up-to-date' }>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ status: 'skipped', reason: 'up-to-date' });
    const { checker, log, advance } = setup(check);
    await expect(checker.maybeCheck()).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalled();
    advance(60_000);
    await checker.maybeCheck();
    expect(check).toHaveBeenCalledTimes(2);
  });
});

describe('isMeteredConnection', () => {
  it.each([
    [{ connection: { type: 'cellular' } }, true],
    [{ connection: { type: 'wifi', saveData: true } }, true],
    [{ connection: { type: 'wifi' } }, false],
    [{ connection: {} }, false],
    // No Network Information API: nothing says the connection is metered.
    [{}, false],
  ])('%j -> %s', (nav, expected) => {
    expect(isMeteredConnection(nav)).toBe(expected);
  });
});

describe('ota.config.json', () => {
  it('points at a host the egress registry allows for app updates', () => {
    // The manifest is fetched through the gateway, which refuses any host the
    // registry does not list for the destination (and the CSP is generated
    // from the same list).
    const host = new URL(otaConfig.manifestUrl).host;
    expect(findDestination('app-updates')?.hosts).toContain(host);
    expect(new URL(otaConfig.manifestUrl).protocol).toBe('https:');
  });
});
