import { describe, expect, it } from 'vitest';
import { decideUpdate, parseUpdateManifest, type UpdateManifest, type UpdateSituation } from './manifest';

const PUBLISHED = 'b'.repeat(40);
const INSTALLED = 'a'.repeat(40);

const manifest = (overrides: Partial<UpdateManifest> = {}): UpdateManifest => ({
  schema: 1,
  bundleId: PUBLISHED,
  builtAt: '2026-12-23T00:00:00.000Z',
  file: 'versicle-bbbbbbbbbbbb.zip',
  sizeBytes: 32_000_000,
  checksum: 'c'.repeat(64),
  signature: 'c2lnbmF0dXJl',
  minNativeVersionCode: 3,
  ancestors: [PUBLISHED.slice(0, 12), INSTALLED.slice(0, 12)],
  ...overrides,
});

const situation = (overrides: Partial<UpdateSituation> = {}): UpdateSituation => ({
  running: { sha: INSTALLED, dirty: false },
  nativeVersionCode: 3,
  nextBundleId: null,
  blockedBundleIds: [],
  metered: false,
  ...overrides,
});

describe('parseUpdateManifest', () => {
  it('accepts a well-formed manifest and returns only the known fields', () => {
    const parsed = parseUpdateManifest({ ...manifest(), somethingNew: true });
    expect(parsed).toEqual(manifest());
  });

  it('accepts a manifest without a signature (an unsigned deploy)', () => {
    const unsigned: Record<string, unknown> = { ...manifest() };
    delete unsigned.signature;
    expect(parseUpdateManifest(unsigned).signature).toBeUndefined();
  });

  it('rejects the 404 page a site without a bundle answers with', () => {
    expect(() => parseUpdateManifest('<!doctype html>')).toThrow(/not a JSON object/);
    expect(() => parseUpdateManifest(null)).toThrow(/not a JSON object/);
    expect(() => parseUpdateManifest([])).toThrow(/not a JSON object/);
  });

  it('rejects a schema it does not know rather than guessing', () => {
    expect(() => parseUpdateManifest({ ...manifest(), schema: 2 })).toThrow(/schema: 2/);
  });

  it.each([
    ['bundleId', 'not-a-sha'],
    ['bundleId', PUBLISHED.toUpperCase()],
    ['builtAt', 5],
    ['sizeBytes', 0],
    ['sizeBytes', 1.5],
    ['checksum', 'abc'],
    ['signature', ''],
    ['minNativeVersionCode', '3'],
    ['minNativeVersionCode', -1],
    ['ancestors', 'aaaaaaaaaaaa'],
    ['ancestors', [1, 2]],
  ])('rejects a bad %s (%j)', (field, value) => {
    expect(() => parseUpdateManifest({ ...manifest(), [field]: value })).toThrow();
  });

  it.each(['https://evil.example/x.zip', '../x.zip', 'dir/x.zip', 'x.exe', ''])(
    'rejects file "%s": the zip is always a bare name beside the manifest',
    (file) => {
      expect(() => parseUpdateManifest({ ...manifest(), file })).toThrow(/file name/);
    },
  );
});

describe('decideUpdate', () => {
  it('downloads when the installed build is an ancestor of the published one', () => {
    expect(decideUpdate(manifest(), situation())).toEqual({ action: 'download' });
  });

  it('does nothing when the running build is the published one', () => {
    expect(decideUpdate(manifest(), situation({ running: { sha: PUBLISHED, dirty: false } }))).toEqual({
      action: 'none',
      reason: 'up-to-date',
    });
  });

  it.each([
    ['a build with uncommitted changes', { sha: INSTALLED, dirty: true }],
    ['a build with no stamp', null],
    ['a build with no commit sha', { sha: 'unknown', dirty: false }],
  ])('never replaces %s', (_label, running) => {
    expect(decideUpdate(manifest(), situation({ running }))).toEqual({ action: 'none', reason: 'local-build' });
  });

  it('never replaces a build the published one does not descend from (a branch build)', () => {
    const branchBuild = { sha: 'd'.repeat(40), dirty: false };
    expect(decideUpdate(manifest(), situation({ running: branchBuild }))).toEqual({
      action: 'none',
      reason: 'off-release-line',
    });
  });

  it('waits for a newer APK when the published build needs one', () => {
    expect(decideUpdate(manifest({ minNativeVersionCode: 4 }), situation())).toEqual({
      action: 'none',
      reason: 'native-too-old',
    });
    expect(decideUpdate(manifest({ minNativeVersionCode: 2 }), situation())).toEqual({ action: 'download' });
  });

  it('does not download an unsigned bundle', () => {
    const unsigned = manifest();
    delete unsigned.signature;
    expect(decideUpdate(unsigned, situation())).toEqual({ action: 'none', reason: 'unsigned' });
  });

  it('does not download a bundle that already failed to start here', () => {
    expect(decideUpdate(manifest(), situation({ blockedBundleIds: [PUBLISHED] }))).toEqual({
      action: 'none',
      reason: 'blocked',
    });
  });

  it('reports a bundle that is already waiting for the next start', () => {
    expect(decideUpdate(manifest(), situation({ nextBundleId: PUBLISHED }))).toEqual({
      action: 'none',
      reason: 'staged',
    });
  });

  it('waits for an unmetered connection', () => {
    expect(decideUpdate(manifest(), situation({ metered: true }))).toEqual({ action: 'none', reason: 'metered' });
  });

  it('a waiting bundle is reported even on a metered connection: nothing is left to download', () => {
    expect(decideUpdate(manifest(), situation({ nextBundleId: PUBLISHED, metered: true }))).toEqual({
      action: 'none',
      reason: 'staged',
    });
  });
});
