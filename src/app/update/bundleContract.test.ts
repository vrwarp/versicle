// @vitest-environment node
/**
 * The bundle packager (scripts/build-ota-bundle.mjs, run by the Pages deploy)
 * and the app's manifest reader (./manifest.ts) are written in different
 * places and only meet on a user's device. This runs the real script on a
 * small stand-in build and reads its output with the real parser.
 */
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decideUpdate, parseUpdateManifest } from './manifest';

const repoRoot = process.cwd();
const script = path.join(repoRoot, 'scripts/build-ota-bundle.mjs');

function headSha(): string | null {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

// The script reads the commit history; a source tree without .git (some
// container builds) has none to read.
const sha = headSha();

describe.skipIf(sha === null)('OTA bundle: packager output read by the app', () => {
  let workDir: string;
  let distDir: string;

  const runScript = (env: Record<string, string> = {}, extraArgs: string[] = []) =>
    execFileSync('node', [script, '--dist', distDir, '--history', '1', ...extraArgs], {
      cwd: repoRoot,
      env: { ...process.env, OTA_SIGNING_PRIVATE_KEY: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString();

  const writeBuild = (stamp: Record<string, unknown>) => {
    rmSync(distDir, { recursive: true, force: true });
    mkdirSync(path.join(distDir, 'assets'), { recursive: true });
    mkdirSync(path.join(distDir, 'ota'), { recursive: true });
    writeFileSync(path.join(distDir, 'index.html'), '<script type="module" src="/assets/index-abc.js"></script>');
    writeFileSync(path.join(distDir, 'assets/index-abc.js'), 'console.log("app")');
    writeFileSync(path.join(distDir, 'assets/index-abc.js.map'), '{"mappings":""}');
    writeFileSync(path.join(distDir, '404.html'), 'site only');
    writeFileSync(path.join(distDir, 'ota/versicle-000000000000.zip'), 'a previous bundle');
    writeFileSync(path.join(distDir, 'build.json'), JSON.stringify(stamp));
  };

  beforeAll(() => {
    workDir = mkdtempSync(path.join(tmpdir(), 'versicle-ota-'));
    distDir = path.join(workDir, 'dist');
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('writes a manifest the app parses, describing the zip beside it', () => {
    writeBuild({ sha, dirty: false, time: '2026-12-23T00:00:00.000Z' });
    runScript();

    const manifest = parseUpdateManifest(JSON.parse(readFileSync(path.join(distDir, 'ota/latest.json'), 'utf8')));
    expect(manifest.bundleId).toBe(sha);
    expect(manifest.builtAt).toBe('2026-12-23T00:00:00.000Z');
    expect(manifest.ancestors[0]).toBe(sha!.slice(0, 12));
    expect(manifest.signature).toBeUndefined();

    const zip = readFileSync(path.join(distDir, 'ota', manifest.file));
    expect(zip.length).toBe(manifest.sizeBytes);
    expect(createHash('sha256').update(zip).digest('hex')).toBe(manifest.checksum);

    // What the app will serve: the build, without source maps, the site's
    // 404 page, or the previous bundle.
    expect(Object.keys(unzipSync(zip)).sort()).toEqual(['assets/index-abc.js', 'build.json', 'index.html']);

    // The app at this very build has nothing to do; the unsigned bundle is
    // not offered to anyone else either.
    expect(
      decideUpdate(manifest, {
        running: { sha: sha!, dirty: false },
        nativeVersionCode: manifest.minNativeVersionCode,
        nextBundleId: null,
        blockedBundleIds: [],
        metered: false,
      }),
    ).toEqual({ action: 'none', reason: 'up-to-date' });
  });

  it('signs the zip so that the public key verifies it the way the app does', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    writeBuild({ sha, dirty: false, time: '2026-12-23T00:00:00.000Z' });
    runScript({ OTA_SIGNING_PRIVATE_KEY: privateKey });

    const manifest = parseUpdateManifest(JSON.parse(readFileSync(path.join(distDir, 'ota/latest.json'), 'utf8')));
    const zip = readFileSync(path.join(distDir, 'ota', manifest.file));
    // The plugin verifies SHA256withRSA over the file with an X.509 public key.
    expect(verify('sha256', zip, createPublicKey(publicKey), Buffer.from(manifest.signature!, 'base64'))).toBe(true);
  });

  it('refuses a build made from uncommitted changes', () => {
    writeBuild({ sha, dirty: true, time: '2026-12-23T00:00:00.000Z' });
    expect(() => runScript()).toThrow(/uncommitted changes/);
    expect(() => runScript({}, ['--allow-dirty'])).not.toThrow();
  });

  it('refuses a build with no commit sha', () => {
    writeBuild({ sha: 'unknown', dirty: false, time: '2026-12-23T00:00:00.000Z' });
    expect(() => runScript()).toThrow(/no commit sha/);
  });

  it('refuses a build made for a sub-path, which the app cannot serve from its root', () => {
    writeBuild({ sha, dirty: false, time: '2026-12-23T00:00:00.000Z' });
    writeFileSync(path.join(distDir, 'index.html'), '<script type="module" src="/versicle/assets/index-abc.js"></script>');
    expect(() => runScript()).toThrow(/default base path/);
  });
});
