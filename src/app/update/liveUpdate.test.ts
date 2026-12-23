import { createPublicKey } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { findDestination } from '@kernel/net';
import {
  checkForUpdate,
  confirmBundleStarted,
  createRejectedBundles,
  createUpdateChecker,
  revertToInstalledBuild,
  type LiveUpdatePort,
  type RejectedBundles,
  type UpdateCheckDeps,
  type UpdateCheckResult,
  type UpdatePrompts,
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
    reload: vi.fn(async () => {
      device.current = device.next;
    }),
  } satisfies LiveUpdatePort;
  return { plugin, device };
}

const quietLog = () => ({ info: vi.fn(), warn: vi.fn() });

function memoryRejected(initial: string[] = []): RejectedBundles & { ids: string[] } {
  const ids = [...initial];
  return { ids, list: () => [...ids], add: (id) => void ids.push(id) };
}

function checkDeps(plugin: LiveUpdatePort, overrides: Partial<UpdateCheckDeps> = {}): UpdateCheckDeps {
  return {
    plugin,
    manifestUrl: MANIFEST_URL,
    fetchManifest: async () => publishedManifest(),
    running: { sha: INSTALLED, dirty: false },
    rejected: memoryRejected(),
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
  it('reports a newer published build without downloading it', async () => {
    const { plugin } = fakePlugin();
    const fetchManifest = vi.fn(async () => publishedManifest());

    const result = await checkForUpdate(checkDeps(plugin, { fetchManifest }));

    expect(fetchManifest).toHaveBeenCalledWith(MANIFEST_URL);
    expect(result).toMatchObject({ status: 'available', bundleId: PUBLISHED, sizeBytes: 32_000_000 });
    // Whatever the connection, the download waits for the user.
    expect(plugin.downloadBundle).not.toHaveBeenCalled();
    expect(plugin.setNextBundle).not.toHaveBeenCalled();
  });

  it('once accepted, downloads the bundle from beside the manifest and sets it to load next', async () => {
    const { plugin, device } = fakePlugin();
    const result = await checkForUpdate(checkDeps(plugin));
    if (result.status !== 'available') throw new Error(`expected an offer, got ${result.status}`);

    await result.download();

    expect(plugin.downloadBundle).toHaveBeenCalledWith({
      bundleId: PUBLISHED,
      url: 'https://updates.example/ota/versicle-bbbbbbbbbbbb.zip',
      checksum: 'c'.repeat(64),
      signature: 'c2lnbmF0dXJl',
    });
    expect(device.next).toBe(PUBLISHED);
  });

  it('leaves nothing set to load when the download fails (a bad signature, a dropped connection)', async () => {
    const { plugin, device } = fakePlugin();
    plugin.downloadBundle.mockRejectedValueOnce(new Error('Signature verification failed.'));
    const result = await checkForUpdate(checkDeps(plugin));
    if (result.status !== 'available') throw new Error(`expected an offer, got ${result.status}`);

    await expect(result.download()).rejects.toThrow('Signature verification failed.');

    expect(plugin.setNextBundle).not.toHaveBeenCalled();
    expect(device.next).toBeNull();
  });

  it('skips when the decision says so', async () => {
    const { plugin } = fakePlugin();
    const upToDate = checkDeps(plugin, { running: { sha: PUBLISHED, dirty: false } });
    await expect(checkForUpdate(upToDate)).resolves.toEqual({ status: 'skipped', reason: 'up-to-date' });
    expect(plugin.downloadBundle).not.toHaveBeenCalled();
  });

  it('passes the APK versionCode to the decision as a number', async () => {
    const { plugin } = fakePlugin();
    plugin.getVersionCode.mockResolvedValue({ versionCode: '7' });
    const tooNew = checkDeps(plugin, { fetchManifest: async () => publishedManifest({ minNativeVersionCode: 8 }) });
    await expect(checkForUpdate(tooNew)).resolves.toEqual({ status: 'skipped', reason: 'native-too-old' });
    const fits = checkDeps(plugin, { fetchManifest: async () => publishedManifest({ minNativeVersionCode: 7 }) });
    await expect(checkForUpdate(fits)).resolves.toMatchObject({ status: 'available' });
  });

  it('does not offer a bundle the native side rolled back', async () => {
    const { plugin } = fakePlugin({ blocked: [PUBLISHED] });
    await expect(checkForUpdate(checkDeps(plugin))).resolves.toEqual({ status: 'skipped', reason: 'blocked' });
  });

  it('does not offer a bundle the user went back from', async () => {
    const { plugin } = fakePlugin();
    const deps = checkDeps(plugin, { rejected: memoryRejected([PUBLISHED]) });
    await expect(checkForUpdate(deps)).resolves.toEqual({ status: 'skipped', reason: 'blocked' });
  });

  it('reports a bundle already waiting for the next start without touching it', async () => {
    const { plugin } = fakePlugin({ next: PUBLISHED, downloaded: [PUBLISHED] });
    await expect(checkForUpdate(checkDeps(plugin))).resolves.toEqual({ status: 'staged', bundleId: PUBLISHED });
    expect(plugin.downloadBundle).not.toHaveBeenCalled();
    expect(plugin.setNextBundle).not.toHaveBeenCalled();
  });

  it('finishes a download that was never set to load, without asking or downloading again', async () => {
    // The user already agreed to it, and the plugin rejects a second download
    // of the same id ("bundle already exists").
    const { plugin, device } = fakePlugin({ downloaded: [PUBLISHED] });
    await expect(checkForUpdate(checkDeps(plugin))).resolves.toEqual({ status: 'staged', bundleId: PUBLISHED });
    expect(plugin.downloadBundle).not.toHaveBeenCalled();
    expect(device.next).toBe(PUBLISHED);
  });

  it('rejects a manifest it cannot read before asking the device anything', async () => {
    const { plugin } = fakePlugin();
    const deps = checkDeps(plugin, { fetchManifest: async () => '<!doctype html>' });
    await expect(checkForUpdate(deps)).rejects.toThrow(/not a JSON object/);
    expect(plugin.getVersionCode).not.toHaveBeenCalled();
  });
});

describe('createUpdateChecker', () => {
  const available = (download: () => Promise<void>, bundleId = PUBLISHED): UpdateCheckResult => ({
    status: 'available',
    bundleId,
    sizeBytes: 32_000_000,
    download,
  });

  function setup(check: () => Promise<UpdateCheckResult>) {
    let clock = 1_000_000;
    const accepts: Array<() => void> = [];
    const prompts = {
      offer: vi.fn((_update: { bundleId: string; sizeBytes: number }, accept: () => void) => void accepts.push(accept)),
      downloading: vi.fn(),
      ready: vi.fn(),
      failed: vi.fn(),
    } satisfies UpdatePrompts;
    const log = quietLog();
    const checker = createUpdateChecker({ check, prompts, now: () => clock, minIntervalMs: 60_000, log });
    return { checker, prompts, accepts, log, advance: (ms: number) => { clock += ms; } };
  }

  /** Lets the promise chain behind an accepted download run to its end. */
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it('asks before downloading: an offer that is not accepted downloads nothing', async () => {
    const download = vi.fn(async () => {});
    const { checker, prompts } = setup(async () => available(download));

    await checker.maybeCheck();

    expect(prompts.offer).toHaveBeenCalledWith({ bundleId: PUBLISHED, sizeBytes: 32_000_000 }, expect.any(Function));
    expect(download).not.toHaveBeenCalled();
    expect(prompts.downloading).not.toHaveBeenCalled();
  });

  it('downloads once the offer is accepted, then says the build is ready', async () => {
    const download = vi.fn(async () => {});
    const { checker, prompts, accepts } = setup(async () => available(download));
    await checker.maybeCheck();

    accepts[0]();
    await settle();

    expect(prompts.downloading).toHaveBeenCalledWith(PUBLISHED);
    expect(download).toHaveBeenCalledTimes(1);
    expect(prompts.ready).toHaveBeenCalledWith(PUBLISHED);
    expect(prompts.failed).not.toHaveBeenCalled();
  });

  it('a second tap on the same offer does not start a second download', async () => {
    let finish: (() => void) | undefined;
    const download = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const { checker, accepts } = setup(async () => available(download));
    await checker.maybeCheck();

    accepts[0]();
    accepts[0]();

    expect(download).toHaveBeenCalledTimes(1);
    finish?.();
    await settle();
  });

  it('says so when the download fails, and offers the build again at the next check', async () => {
    const download = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue();
    const { checker, prompts, accepts, log, advance } = setup(async () => available(download));
    await checker.maybeCheck();
    accepts[0]();
    await settle();

    expect(prompts.failed).toHaveBeenCalledWith(PUBLISHED, expect.any(Error));
    expect(prompts.ready).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalled();

    advance(60_000);
    await checker.maybeCheck();
    expect(prompts.offer).toHaveBeenCalledTimes(2);
  });

  it('offers a build once per app start, not at every check', async () => {
    const { checker, prompts, advance } = setup(async () => available(async () => {}));
    await checker.maybeCheck();
    advance(60_000);
    await checker.maybeCheck();
    expect(prompts.offer).toHaveBeenCalledTimes(1);
  });

  it('offers a newer build that is published later', async () => {
    const NEWER = 'c'.repeat(40);
    const check = vi
      .fn<() => Promise<UpdateCheckResult>>()
      .mockResolvedValueOnce(available(async () => {}))
      .mockResolvedValue(available(async () => {}, NEWER));
    const { checker, prompts, advance } = setup(check);
    await checker.maybeCheck();
    advance(60_000);
    await checker.maybeCheck();
    expect(prompts.offer).toHaveBeenLastCalledWith({ bundleId: NEWER, sizeBytes: 32_000_000 }, expect.any(Function));
    expect(prompts.offer).toHaveBeenCalledTimes(2);
  });

  it('announces a build that is already on the device', async () => {
    const { checker, prompts } = setup(async () => ({ status: 'staged', bundleId: PUBLISHED }));
    await checker.maybeCheck();
    expect(prompts.ready).toHaveBeenCalledWith(PUBLISHED);
    expect(prompts.offer).not.toHaveBeenCalled();
  });

  it('stays quiet when there is nothing to load', async () => {
    const { checker, prompts } = setup(async () => ({ status: 'skipped', reason: 'up-to-date' }));
    await checker.maybeCheck();
    expect(prompts.offer).not.toHaveBeenCalled();
    expect(prompts.ready).not.toHaveBeenCalled();
  });

  it('drops checks that come sooner than the minimum interval, then checks again', async () => {
    const check = vi.fn(async (): Promise<UpdateCheckResult> => ({ status: 'skipped', reason: 'up-to-date' }));
    const { checker, advance } = setup(check);
    await checker.maybeCheck();
    advance(59_999);
    await checker.maybeCheck();
    expect(check).toHaveBeenCalledTimes(1);
    advance(1);
    await checker.maybeCheck();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('runs one check at a time, and none while a download is in flight', async () => {
    let finishDownload: (() => void) | undefined;
    const download = () => new Promise<void>((resolve) => { finishDownload = resolve; });
    const check = vi.fn(async () => available(download));
    const { checker, accepts, advance } = setup(check);
    await checker.maybeCheck();
    accepts[0]();

    advance(120_000);
    await checker.maybeCheck();
    expect(check).toHaveBeenCalledTimes(1);

    finishDownload?.();
    await settle();
    advance(120_000);
    await checker.maybeCheck();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('logs a failed check and lets the next one run', async () => {
    const check = vi
      .fn<() => Promise<UpdateCheckResult>>()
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

describe('revertToInstalledBuild', () => {
  it('goes back to the installed build, reloads, and remembers the build it left', async () => {
    const { plugin, device } = fakePlugin({ current: PUBLISHED, next: PUBLISHED });
    const rejected = memoryRejected();

    await expect(revertToInstalledBuild(plugin, rejected, quietLog())).resolves.toBe(true);

    expect(plugin.setNextBundle).toHaveBeenCalledWith({ bundleId: null });
    expect(plugin.reload).toHaveBeenCalledTimes(1);
    expect(device.current).toBeNull();
    expect(rejected.ids).toEqual([PUBLISHED]);
  });

  it('the build that was left is not offered again; the next one is', async () => {
    const { plugin } = fakePlugin({ current: PUBLISHED, next: PUBLISHED });
    const rejected = memoryRejected();
    await revertToInstalledBuild(plugin, rejected, quietLog());

    const same = await checkForUpdate(checkDeps(plugin, { rejected }));
    expect(same).toEqual({ status: 'skipped', reason: 'blocked' });

    const NEWER = 'c'.repeat(40);
    const newer = checkDeps(plugin, {
      rejected,
      fetchManifest: async () =>
        publishedManifest({ bundleId: NEWER, ancestors: [NEWER.slice(0, 12), PUBLISHED.slice(0, 12), INSTALLED.slice(0, 12)] }),
    });
    await expect(checkForUpdate(newer)).resolves.toMatchObject({ status: 'available', bundleId: NEWER });
  });

  it('does nothing when the app already runs the installed build', async () => {
    const { plugin } = fakePlugin();
    const rejected = memoryRejected();
    await expect(revertToInstalledBuild(plugin, rejected, quietLog())).resolves.toBe(false);
    expect(plugin.setNextBundle).not.toHaveBeenCalled();
    expect(plugin.reload).not.toHaveBeenCalled();
    expect(rejected.ids).toEqual([]);
  });
});

describe('createRejectedBundles', () => {
  function memoryStorage(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return {
      data,
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    };
  }

  it('remembers bundles across instances, without duplicates', () => {
    const storage = memoryStorage();
    createRejectedBundles(storage).add(PUBLISHED);
    createRejectedBundles(storage).add(PUBLISHED);
    createRejectedBundles(storage).add(INSTALLED);
    expect(createRejectedBundles(storage).list()).toEqual([PUBLISHED, INSTALLED]);
  });

  it('keeps only the most recent twenty', () => {
    const storage = memoryStorage();
    const rejected = createRejectedBundles(storage);
    for (let i = 0; i < 25; i++) rejected.add(`bundle-${i}`);
    expect(rejected.list()).toHaveLength(20);
    expect(rejected.list()[0]).toBe('bundle-5');
    expect(rejected.list().at(-1)).toBe('bundle-24');
  });

  it.each([['not json'], ['{"a":1}'], ['[1,"x",null]']])('reads damaged storage (%s) as far as it can', (stored) => {
    const storage = memoryStorage({ 'versicle.ota.rejectedBundles': stored });
    expect(createRejectedBundles(storage).list()).toEqual(stored === '[1,"x",null]' ? ['x'] : []);
  });

  it('survives storage that refuses to write', () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(() => createRejectedBundles(storage).add(PUBLISHED)).not.toThrow();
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

  it('holds a signing key the plugin can read, or none at all', () => {
    // An empty key turns updates off. A damaged one is worse: every download
    // would be refused on the device ("Invalid public key"), with nothing
    // here to say why.
    if (otaConfig.publicKey === '') return;
    expect(otaConfig.publicKey).not.toMatch(/\s*\n/);
    // What the plugin does with it: strip the PEM armour, base64-decode,
    // read an X.509 RSA public key.
    const body = otaConfig.publicKey.replace('-----BEGIN PUBLIC KEY-----', '').replace('-----END PUBLIC KEY-----', '');
    const key = createPublicKey({ key: Buffer.from(body, 'base64'), format: 'der', type: 'spki' });
    expect(key.asymmetricKeyType).toBe('rsa');
    expect(key.asymmetricKeyDetails?.modulusLength).toBeGreaterThanOrEqual(2048);
  });
});
