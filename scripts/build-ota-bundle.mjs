#!/usr/bin/env node
/**
 * Packages the built web app as an over-the-air update for the Android app.
 *
 * The Android app serves the web app from files on the device. With this
 * bundle published next to the hosted site, an installed app can download a
 * newer web build and switch to it without a new APK (docs/comprehensive/
 * 62-capacitor-native.md, "Over-the-air web updates"). Native code still needs
 * a new APK.
 *
 * Reads a finished build in `dist/` and writes two files into `dist/ota/`:
 *
 *   versicle-<sha12>.zip   the web app, as the app unpacks and serves it
 *   latest.json            what the app reads to decide whether to update
 *
 * `latest.json` fields (the contract with src/app/update/manifest.ts, checked
 * by src/app/update/bundleContract.test.ts):
 *
 *   schema                1
 *   bundleId              the build's commit sha; it is also the sha compiled
 *                         into the bundle's own JS (`__VERSICLE_BUILD__.sha`)
 *   builtAt               the build's timestamp
 *   file                  the zip's name, relative to latest.json
 *   sizeBytes, checksum   the zip's size and SHA-256 (lowercase hex)
 *   signature             RSA-SHA256 signature of the zip (base64), present
 *                         only when OTA_SIGNING_PRIVATE_KEY is set
 *   minNativeVersionCode  the Android versionCode at this commit: an app with
 *                         a lower versionCode must not load this bundle
 *   ancestors             12-character prefixes of the commits this build
 *                         descends from, newest first, itself included. An app
 *                         only updates when its own build is in this list, so
 *                         a build from a branch, or one with local changes, is
 *                         never replaced by the published one.
 *
 * Left out of the zip: source maps (not needed to run, a sixth of the size),
 * the `ota/` directory itself, and files that only make sense on the hosted
 * site (`404.html`, bundle-analysis reports).
 *
 * Usage:
 *   node scripts/build-ota-bundle.mjs [--dist dist] [--out dist/ota]
 *                                     [--history 1000] [--allow-dirty]
 *
 * Environment:
 *   OTA_SIGNING_PRIVATE_KEY   PEM-encoded RSA private key. When set, the zip
 *                             is signed. The app verifies the signature only
 *                             if the matching public key is in
 *                             capacitor.config.ts (LiveUpdate.publicKey).
 */
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Files the app never needs. Paths are relative to dist, with forward slashes. */
function isExcluded(relPath) {
  return (
    relPath.endsWith('.map') ||
    relPath === 'ota' ||
    relPath.startsWith('ota/') ||
    relPath === '404.html' ||
    relPath === 'stats.html' ||
    relPath === 'stats-worker.html'
  );
}

/** Formats that are already compressed: stored as they are. */
const STORED = new Set(['.png', '.jpg', '.jpeg', '.webp', '.ico', '.epub', '.webm', '.ogg', '.mp3', '.woff2']);

function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (isExcluded(rel)) continue;
    if (entry.isDirectory()) out.push(...listFiles(path.join(dir, entry.name), rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
}

function parseArgs(argv) {
  const args = { dist: 'dist', out: null, history: 1000, allowDirty: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dist') args.dist = argv[++i];
    else if (arg === '--out') args.out = argv[++i];
    else if (arg === '--history') args.history = Number(argv[++i]);
    else if (arg === '--allow-dirty') args.allowDirty = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!Number.isInteger(args.history) || args.history < 1) throw new Error('--history must be a positive integer');
  args.out ??= path.join(args.dist, 'ota');
  return args;
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
}

/**
 * The commits the build descends from, newest first. A shallow checkout would
 * list only the newest few, and every installed app older than that would stop
 * updating without a word, so a truncated history is an error.
 */
function readAncestors(cwd, sha, limit) {
  const list = git(cwd, 'rev-list', `--max-count=${limit}`, sha).split('\n').filter(Boolean);
  const shallow = git(cwd, 'rev-parse', '--is-shallow-repository') === 'true';
  if (shallow && list.length < limit) {
    throw new Error(
      `The checkout is shallow (${list.length} commit(s) of history). Installed apps only update ` +
        'from a build listed in the bundle\'s history, so fetch the full history first ' +
        '(actions/checkout with fetch-depth: 0).',
    );
  }
  return list.map((commit) => commit.slice(0, 12));
}

function readVersionCode(root) {
  const gradle = readFileSync(path.join(root, 'android/app/build.gradle'), 'utf8');
  const match = /^\s*versionCode\s+(\d+)\s*$/m.exec(gradle);
  if (!match) throw new Error('Could not find versionCode in android/app/build.gradle');
  return Number(match[1]);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const distDir = path.resolve(args.dist);
  const outDir = path.resolve(args.out);

  let stamp;
  try {
    stamp = JSON.parse(readFileSync(path.join(distDir, 'build.json'), 'utf8'));
  } catch (error) {
    throw new Error(`${path.join(args.dist, 'build.json')} is missing or unreadable. Run \`npm run build\` first.`, {
      cause: error,
    });
  }
  if (!/^[0-9a-f]{40}$/.test(stamp.sha ?? '')) {
    throw new Error(`The build has no commit sha (build.json says "${stamp.sha}"), so it cannot be identified.`);
  }
  if (stamp.dirty && !args.allowDirty) {
    throw new Error('The build was made from a working tree with uncommitted changes. Commit them, or pass --allow-dirty.');
  }
  const index = readFileSync(path.join(distDir, 'index.html'), 'utf8');
  if (!index.includes('src="/assets/')) {
    throw new Error(
      'dist/index.html does not load its scripts from /assets/. The app serves the bundle from the ' +
        'root of its own origin, so the bundle must be built with the default base path (VITE_BASE unset or "/").',
    );
  }

  const files = listFiles(distDir);
  const mtime = new Date(stamp.time);
  const entries = {};
  let unpackedBytes = 0;
  for (const rel of files) {
    const data = readFileSync(path.join(distDir, rel));
    unpackedBytes += data.length;
    entries[rel] = [data, { level: STORED.has(path.extname(rel).toLowerCase()) ? 0 : 9, mtime }];
  }
  const zip = Buffer.from(zipSync(entries));

  const manifest = {
    schema: 1,
    bundleId: stamp.sha,
    builtAt: stamp.time,
    file: `versicle-${stamp.sha.slice(0, 12)}.zip`,
    sizeBytes: zip.length,
    checksum: createHash('sha256').update(zip).digest('hex'),
    minNativeVersionCode: readVersionCode(repoRoot),
    ancestors: readAncestors(repoRoot, stamp.sha, args.history),
  };
  const signingKey = process.env.OTA_SIGNING_PRIVATE_KEY;
  if (signingKey) {
    manifest.signature = sign('sha256', zip, createPrivateKey(signingKey)).toString('base64');
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, manifest.file), zip);
  writeFileSync(path.join(outDir, 'latest.json'), `${JSON.stringify(manifest)}\n`);

  const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  console.log(
    `OTA bundle ${manifest.file}: ${files.length} files, ${mb(unpackedBytes)} unpacked, ${mb(zip.length)} zipped` +
      `${manifest.signature ? ', signed' : ', not signed'}; requires Android versionCode >= ` +
      `${manifest.minNativeVersionCode}; ${manifest.ancestors.length} commit(s) of history.`,
  );
  console.log(`Wrote ${path.relative(process.cwd(), outDir) || '.'}/latest.json (${statSync(path.join(outDir, 'latest.json')).size} bytes).`);
}

try {
  main();
} catch (error) {
  console.error(`build-ota-bundle: ${error.message}`);
  process.exit(1);
}
