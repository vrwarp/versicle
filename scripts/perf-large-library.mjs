#!/usr/bin/env node
/**
 * Large-library boot reproduction: how long does the app take to reach the
 * first book card when the library is big?
 *
 * A fresh profile hides every cost that scales with the library, so this
 * script builds one: a synthetic aged library is seeded into the REAL app in
 * Chromium, and boot is then timed under CDP CPU throttling.
 *
 *   VITE_E2E=true npm run build
 *   node scripts/perf-large-library.mjs                       # seed + measure dist/
 *   node scripts/perf-large-library.mjs --profile .tmp/big    # keep the seeded profile…
 *   node scripts/perf-large-library.mjs --profile .tmp/big --dist ../other/dist   # …and reuse it
 *
 * Comparing two builds: seed once with `--profile`, then measure each build's
 * `--dist` against that same profile (seeding is skipped when the profile
 * already exists). The first boot of a build on the profile is reported
 * separately — that is where a schema upgrade or one-time rebuild shows up.
 *
 * What gets seeded (all knobs below):
 *  - The CRDT document, written through the same zustand-middleware-yjs fork
 *    and replication options the stores use (src/store/*), so the Y types
 *    have the persisted shape. "App sessions" are simulated by rotating
 *    doc.clientID — what a relaunch does to the struct store. Inventory for
 *    every book; per-device progress and reading sessions (a TTS session is
 *    one entry per sentence, capped at 500 and pruned to 300) for the read
 *    ones; annotations, AI content-analysis rows, vocabulary, lexicon.
 *  - EpubLibraryDB static rows for every book: a manifest WITH a cover
 *    thumbnail (18–80 KB, like the import path produces), a structure row
 *    (TOC + spine), a resource row, and epub.js locations for the read ones.
 *  - Recovery checkpoints: each a full copy of the document, as
 *    CheckpointService writes them (a syncing device keeps up to ten).
 *
 * The defaults produce a library whose light (JSON) backup would be ~40 MB.
 *
 * Reported per run (median of --runs): wall time to the first book card, how
 * long each loading-screen message stayed up, the app's own `boot:*` User
 * Timing measures (src/app/bootstrap.ts), the longest main-thread stall, and
 * JS heap. `--cpuprofile <file>` saves a V8 CPU profile of the first run
 * (build with `vite build --minify false` to get readable names).
 *
 * Needs a build that installs `window.__versicleTest` (VITE_E2E=true) and a
 * Chromium that matches the installed Playwright (`npx playwright install
 * chromium`, or `--chromium <path>` / CHROMIUM_PATH for a system binary).
 */
import { chromium } from '@playwright/test';
import * as Y from 'yjs';
import { createStore } from 'zustand/vanilla';
import yjs from 'zustand-middleware-yjs';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ── options ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*\n?/, '').replace(/^ \* ?/gm, ''));
  process.exit(0);
}
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const num = (name, def) => Number(opt(name, def));

const BOOKS = num('books', 3000);
const READ_BOOKS = Math.min(BOOKS, num('read-books', 88));
const SESSIONS = num('sessions', 400);
const DEVICES = num('devices', 3);
const ANNOTATIONS = num('annotations', 2500);
const CHECKPOINTS = num('checkpoints', 10);
const THROTTLE = num('throttle', 4);
const RUNS = num('runs', 3);
const PORT = num('port', 5173);
const DIST = path.resolve(opt('dist', 'dist'));
const PROFILE = opt('profile') ? path.resolve(opt('profile')) : null;
const OUT = opt('out') ? path.resolve(opt('out')) : null;
const CPUPROFILE = opt('cpuprofile') ? path.resolve(opt('cpuprofile')) : null;
const CHROMIUM = opt('chromium', process.env.CHROMIUM_PATH);

const ORIGIN = `http://localhost:${PORT}`;
const BOOK_CARD = "[data-testid^='book-card-']";
const LIBRARY_READY = `${BOOK_CARD}, button:has-text('Load Demo Book'), :text('Your library is empty')`;
const log = (...args) => console.error('[perf]', ...args);

// ── the synthetic library ──────────────────────────────────────────────────
function generateLibrary() {
  // Deterministic PRNG: the same options always produce the same library.
  let seed = 0x9e3779b9;
  const rnd = () => {
    seed ^= seed << 13; seed >>>= 0;
    seed ^= seed >>> 17;
    seed ^= seed << 5; seed >>>= 0;
    return seed / 0x100000000;
  };
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const WORDS = 'the of and a to in is you that it he was for on are as with his they at be this have from or one had by word but not what all were we when your can said there use an each which she do how their if will up other about out many then them these so some her would make like him into time has look two more write go see number no way could people my than first water been call who oil its now find long down day did get come made may part'.split(' ');
  const words = (n) => Array.from({ length: n }, () => WORDS[int(0, WORDS.length - 1)]).join(' ');
  const hex = (n) => {
    let s = '';
    while (s.length < n) s += Math.floor(rnd() * 0x100000000).toString(16).padStart(8, '0');
    return s.slice(0, n);
  };
  const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
  const cfi = (spine, a, b, off) => `epubcfi(/6/${spine * 2}!/4/${a * 2}/${b * 2 + 1}:${off})`;
  const cfiRange = (spine, a) =>
    `epubcfi(/6/${spine * 2}!/4/${a * 2},/${int(1, 9) * 2 + 1}:${int(0, 200)},/${int(10, 30) * 2 + 1}:${int(0, 200)})`;

  // Stores wired like src/store/* (map names, syncedKeys, scopedDiff, plain strings).
  const doc = new Y.Doc();
  const newAppSession = () => { doc.clientID = Math.floor(rnd() * 0xffffffff) >>> 0; };
  const synced = (name, syncedKeys, initial, extra = {}) =>
    createStore(yjs(doc, name, () => ({ ...initial }), {
      schemaVersion: 9, disableYText: true, syncedKeys, hydration: 'merge-defaults', scopedDiff: true, ...extra,
    }));
  const library = synced('library', ['books'], { __schemaVersion: 1, books: {} });
  const progress = synced('progress', ['progress'], { progress: {} });
  const annotations = synced('annotations', ['annotations'], { annotations: {} });
  const readingList = synced('reading-list', ['entries'], { entries: {} });
  const vocabulary = synced('vocabulary', ['knownCharacters'], { knownCharacters: {} });
  const lexicon = synced('lexicon', ['rules', 'settings'], { rules: {}, settings: {} });
  const contentAnalysis = synced('contentAnalysis', ['sections'], { sections: {} });
  const devices = synced('devices', ['devices'], { devices: {} });
  const stores = [library, progress, annotations, readingList, vocabulary, lexicon, contentAnalysis, devices];
  for (const store of stores) store.yjs.markHydrated();
  const flush = () => { for (const store of stores) store.yjs.flush(); };

  const deviceIds = Array.from({ length: DEVICES }, (_, i) => `device-${String.fromCharCode(97 + i).repeat(7)}${i}`);
  const T0 = Date.UTC(2025, 0, 1);
  let clock = T0;
  const tick = (ms) => (clock += ms);

  newAppSession();
  devices.setState({
    devices: Object.fromEntries(deviceIds.map((id, i) => [id, {
      id, name: ['Phone', 'Laptop', 'Tablet', 'Desktop'][i % 4], platform: 'Android', browser: 'Chrome', model: null,
      userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
      appVersion: '0.0.0', lastActive: T0, created: T0,
      profile: { theme: 'light', fontSize: 100, ttsVoiceURI: null, ttsRate: 1, ttsPitch: 1 },
    }])),
  });

  // Imports: one app session per batch.
  const books = Array.from({ length: BOOKS }, (_, i) => {
    const title = words(int(2, 7)).replace(/^\w/, (c) => c.toUpperCase());
    return {
      bookId: uuid(), title, read: i < READ_BOOKS,
      author: `${words(1)} ${words(1)}`.replace(/\b\w/g, (c) => c.toUpperCase()),
      filename: `${title.replace(/ /g, '_')}-${i}.epub`,
      spine: int(12, 60), totalChars: int(120_000, 900_000), description: words(int(40, 220)),
    };
  });
  for (let i = 0; i < BOOKS; i += 60) {
    newAppSession();
    tick(3_600_000);
    const inventory = { ...library.getState().books };
    const list = { ...readingList.getState().entries };
    for (const b of books.slice(i, i + 60)) {
      inventory[b.bookId] = {
        bookId: b.bookId, title: b.title, author: b.author, addedAt: clock, lastInteraction: clock,
        sourceFilename: b.filename, tags: [], status: 'unread',
        coverPalette: Array.from({ length: 5 }, () => int(0, 65535)),
        perceptualPalette: { standout: int(0, 65535), background: int(0, 65535), deltaE: rnd() * 80 },
        language: rnd() < 0.2 ? 'zh' : 'en',
      };
      list[b.filename] = {
        filename: b.filename, bookId: b.bookId, title: b.title, author: b.author,
        percentage: 0, lastUpdated: clock, status: 'to-read',
      };
    }
    library.setState({ books: inventory });
    readingList.setState({ entries: list });
    flush();
  }

  // Reading history, one CRDT transaction per commit (mirrors
  // useReadingStateStore.updateReadingSession).
  const readBooks = books.slice(0, READ_BOOKS);
  for (const b of readBooks) {
    const readers = rnd() < 0.3 ? [deviceIds[0], deviceIds[1 % DEVICES]] : [deviceIds[int(0, DEVICES - 1)]];
    for (const deviceId of readers) {
      const tts = rnd() < 0.6;
      for (let s = 0; s < SESSIONS; s++) {
        if (s % 40 === 0) { newAppSession(); tick(21_600_000); }
        tick(tts ? 6_000 : 45_000);
        const spine = 1 + Math.floor((s / SESSIONS) * b.spine);
        const state = progress.getState().progress;
        const bookProgress = state[b.bookId] ?? {};
        const existing = bookProgress[deviceId] ?? { bookId: b.bookId, percentage: 0, currentCfi: '', lastRead: clock, completedRanges: [] };
        const range = cfiRange(spine, int(1, 40));
        let sessions = [...(existing.readingSessions ?? []), {
          cfiRange: range, cfiRanges: [range], startTime: clock, endTime: clock,
          type: tts ? 'tts' : 'page',
          label: tts ? words(int(8, 26)) : `Chapter ${spine} - ${Math.round((s / SESSIONS) * 100)}%`,
        }];
        if (sessions.length > 500) sessions = sessions.slice(-300);
        progress.setState({
          progress: {
            ...state,
            [b.bookId]: {
              ...bookProgress,
              [deviceId]: {
                ...existing,
                currentCfi: cfi(spine, int(1, 40), int(0, 9), int(0, 300)),
                lastPlayedCfi: tts ? cfi(spine, int(1, 40), int(0, 9), int(0, 300)) : existing.lastPlayedCfi,
                percentage: (s + 1) / SESSIONS,
                lastRead: clock,
                completedRanges: existing.completedRanges.length > spine
                  ? existing.completedRanges
                  : [...existing.completedRanges, cfiRange(spine, 1)],
                readingSessions: sessions,
              },
            },
          },
        });
        progress.yjs.flush();
      }
      const inventory = library.getState().books;
      library.setState({ books: { ...inventory, [b.bookId]: { ...inventory[b.bookId], status: 'completed', lastInteraction: clock } } });
      const list = readingList.getState().entries;
      readingList.setState({ entries: { ...list, [b.filename]: { ...list[b.filename], percentage: 1, lastUpdated: clock, status: 'read' } } });
      flush();
    }
  }

  for (let i = 0; i < ANNOTATIONS && readBooks.length > 0; i += 50) {
    newAppSession();
    const next = { ...annotations.getState().annotations };
    for (let j = i; j < Math.min(ANNOTATIONS, i + 50); j++) {
      const b = readBooks[int(0, readBooks.length - 1)];
      const id = uuid();
      next[id] = {
        id, bookId: b.bookId, cfiRange: cfiRange(int(1, b.spine), int(1, 40)), text: words(int(8, 60)),
        type: rnd() < 0.2 ? 'note' : 'highlight', color: 'yellow', created: tick(60_000),
        ...(rnd() < 0.2 ? { note: words(int(5, 40)) } : {}),
      };
    }
    annotations.setState({ annotations: next });
    flush();
  }

  for (const b of readBooks) {
    newAppSession();
    const next = { ...contentAnalysis.getState().sections };
    for (let s = 0; s < Math.min(30, b.spine); s++) {
      next[`${b.bookId}/chapter_${s}.xhtml`] = {
        title: words(int(2, 8)), generatedAt: tick(1000), status: 'success',
        ...(rnd() < 0.3 ? { referenceStartCfi: cfi(s + 1, int(20, 60), 0, 0) } : {}),
        ...(rnd() < 0.08 ? { tableAdaptations: Array.from({ length: int(1, 4) }, () => ({ rootCfi: cfi(s + 1, int(1, 40), 0, 0), text: words(int(60, 400)) })) } : {}),
      };
    }
    contentAnalysis.setState({ sections: next });
    flush();
  }

  newAppSession();
  vocabulary.setState({ knownCharacters: Object.fromEntries(Array.from({ length: 2500 }, (_, i) => [String.fromCodePoint(0x4e00 + i), T0 + i * 1000])) });
  lexicon.setState({
    rules: Object.fromEntries(Array.from({ length: 150 }, (_, i) => {
      const id = uuid();
      return [id, { id, original: words(1), replacement: words(2), matchType: 'ignore_case', order: i, created: T0 }];
    })),
    settings: {},
  });
  flush();

  // `meta` is the schema-version authority; `library` stays frozen at 8
  // (src/app/migrations.ts) — so boot runs no CRDT migration on this doc.
  doc.transact(() => {
    doc.getMap('meta').set('schemaVersion', 9);
    doc.getMap('library').set('__schemaVersion', 8);
  });

  const update = Y.encodeStateAsUpdate(doc);
  let structs = 0;
  for (const client of doc.store.clients.values()) structs += client.length;
  return {
    update,
    spec: { deviceId: deviceIds[0], books },
    stats: { books: BOOKS, readBooks: READ_BOOKS, sessionsPerReadBook: SESSIONS, ydocBytes: update.length, ydocStructs: structs, ydocClients: doc.store.clients.size },
  };
}

// ── servers ────────────────────────────────────────────────────────────────
async function startPreview() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    throw new Error(`No build at ${DIST} — run \`VITE_E2E=true npm run build\` first (or pass --dist).`);
  }
  const child = spawn('npx', ['vite', 'preview', '--outDir', DIST, '--port', String(PORT), '--strictPort'], {
    env: { ...process.env, VITE_HTTPS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const stop = () => { try { process.kill(-child.pid); } catch { /* already gone */ } };
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(ORIGIN)).ok) return stop;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  // The child is detached (its own process group), so it outlives this script
  // unless it is stopped here: the caller never gets a handle on this path.
  stop();
  throw new Error(`vite preview did not come up on ${ORIGIN}:\n${output}`);
}

/** Hands the generated fixture to the page (cross-origin, CORS-open, loopback only). */
function startFixtureServer(payloads) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const body = payloads[req.url.slice(1)];
      if (!body) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/octet-stream' });
      res.end(body);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const launch = (profile, extra = {}) => chromium.launchPersistentContext(profile, {
  headless: true,
  ...(CHROMIUM ? { executablePath: CHROMIUM } : {}),
  viewport: { width: 412, height: 915 },
  isMobile: true,
  hasTouch: true,
  ...extra,
});

// ── seed ───────────────────────────────────────────────────────────────────
async function seedProfile(profile) {
  log(`generating a ${BOOKS}-book library (${READ_BOOKS} read, ${SESSIONS} sessions each)…`);
  const { update, spec, stats } = generateLibrary();
  log(`document: ${(stats.ydocBytes / 1e6).toFixed(1)} MB, ${stats.ydocStructs} structs, ${stats.ydocClients} clients`);

  const fixture = await startFixtureServer({ 'ydoc.bin': Buffer.from(update), 'spec.json': Buffer.from(JSON.stringify(spec)) });
  const fixtureUrl = `http://127.0.0.1:${fixture.address().port}`;
  try {
    // bypassCSP: the page fetches the fixture from the loopback server above,
    // which the app's connect-src (rightly) does not list.
    let context = await launch(profile, { bypassCSP: true });
    let page = context.pages()[0] ?? (await context.newPage());
    await page.addInitScript((id) => {
      if (!localStorage.getItem('versicle-device-id')) localStorage.setItem('versicle-device-id', id);
    }, spec.deviceId);
    // First boot on the empty profile: both databases now exist with the
    // schema of THIS build.
    await page.goto(ORIGIN, { timeout: 120_000 });
    await page.waitForSelector(LIBRARY_READY, { timeout: 120_000 });
    await page.waitForFunction(() => !!window.__versicleTest, null, { timeout: 30_000 }).catch(() => {
      throw new Error('window.__versicleTest is missing — build with VITE_E2E=true.');
    });
    // Stop the app's own writers before touching their databases.
    await page.evaluate(async () => {
      await window.__versicleTest.flushPersistence();
      await window.__versicleTest.disconnectYjs();
    });

    const seeded = await page.evaluate(async ({ fixtureUrl, checkpoints }) => {
      const open = (name) => new Promise((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const done = (tx) => new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      const update = new Uint8Array(await (await fetch(`${fixtureUrl}/ydoc.bin`)).arrayBuffer());
      const spec = await (await fetch(`${fixtureUrl}/spec.json`)).json();

      // The CRDT document → y-idb's update log, as one consolidated row.
      const ydb = await open('versicle-yjs');
      const ytx = ydb.transaction(['updates', 'custom'], 'readwrite');
      ytx.objectStore('updates').clear();
      ytx.objectStore('custom').clear();
      ytx.objectStore('updates').add(update);
      await done(ytx);
      ydb.close();

      const db = await open('EpubLibraryDB');
      let s = 0x12345678;
      const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 0x100000000; };
      const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
      const hex = (n) => { let o = ''; while (o.length < n) o += Math.floor(rnd() * 0x100000000).toString(16).padStart(8, '0'); return o.slice(0, n); };
      let coverBytes = 0;
      for (let i = 0; i < spec.books.length; i += 100) {
        const tx = db.transaction(['static_manifests', 'static_structure', 'static_resources', 'cache_render_metrics'], 'readwrite');
        for (const b of spec.books.slice(i, i + 100)) {
          // A cover thumbnail: incompressible bytes, sized like the import path's webp.
          const cover = new Uint8Array(int(18_000, 80_000));
          for (let k = 0; k < cover.length; k += 65536) crypto.getRandomValues(cover.subarray(k, Math.min(cover.length, k + 65536)));
          coverBytes += cover.length;
          tx.objectStore('static_manifests').put({
            bookId: b.bookId, title: b.title, author: b.author, description: b.description,
            fileHash: `${b.filename}-${b.title}-${b.author}-${hex(16)}`, contentHash: hex(64),
            fileSize: int(300_000, 4_000_000), totalChars: b.totalChars, schemaVersion: 11,
            coverBlob: cover.buffer,
            coverPalette: Array.from({ length: 5 }, () => int(0, 65535)),
            perceptualPalette: { standout: int(0, 65535), background: int(0, 65535), deltaE: rnd() * 80 },
            language: 'en', baseFontSize: 16, baseLineHeight: 24,
          });
          tx.objectStore('static_structure').put({
            bookId: b.bookId,
            toc: Array.from({ length: b.spine }, (_, k) => ({
              id: `nav-${k}`, href: `OEBPS/chapter_${k}.xhtml`, label: `Chapter ${k + 1}: ${b.title}`,
              ...(k % 5 === 0 ? { subitems: Array.from({ length: 3 }, (_, j) => ({ id: `nav-${k}-${j}`, href: `OEBPS/chapter_${k}.xhtml#s${j}`, label: `Section ${j + 1}` })) } : {}),
            })),
            spineItems: Array.from({ length: b.spine }, (_, k) => ({ id: `OEBPS/chapter_${k}.xhtml`, characterCount: Math.floor(b.totalChars / b.spine), index: k })),
          });
          // The EPUB is megabytes in reality; boot only tests this store for presence.
          tx.objectStore('static_resources').put({ bookId: b.bookId, epubBlob: new ArrayBuffer(2048) });
          if (b.read) {
            const n = Math.ceil(b.totalChars / 150);
            tx.objectStore('cache_render_metrics').put({
              bookId: b.bookId,
              locations: JSON.stringify(Array.from({ length: n }, (_, k) => `epubcfi(/6/${(1 + Math.floor((k / n) * b.spine)) * 2}!/4/${(k % 40) * 2}/1:${k % 300})`)),
            });
          }
        }
        await done(tx);
      }
      // Recovery checkpoints: one a day, each a full copy of the document.
      for (let i = 0; i < checkpoints; i++) {
        const tx = db.transaction('checkpoints', 'readwrite');
        tx.objectStore('checkpoints').add({
          timestamp: Date.now() - (checkpoints - i) * 86_400_000, trigger: 'pre-sync',
          blob: update, size: Math.round(update.byteLength / 1024),
        });
        await done(tx);
      }
      db.close();
      return { coverBytes };
    }, { fixtureUrl, checkpoints: CHECKPOINTS });
    log(`seeded ${BOOKS} books, ${(seeded.coverBytes / 1e6).toFixed(0)} MB of covers, ${CHECKPOINTS} checkpoints`);
    await context.close();

    // Settle: let the first boots with data do their one-time work
    // (service-worker takeover, one-time repairs) outside the measurement.
    for (let i = 0; i < 2; i++) {
      context = await launch(profile);
      page = context.pages()[0] ?? (await context.newPage());
      await page.goto(ORIGIN, { timeout: 300_000 });
      await page.waitForSelector(BOOK_CARD, { timeout: 300_000 });
      await page.waitForTimeout(i === 0 ? 15_000 : 4_000);
      await page.evaluate(() => window.__versicleTest?.flushPersistence());
      await context.close();
    }
    return stats;
  } finally {
    fixture.close();
  }
}

// ── measure ────────────────────────────────────────────────────────────────
/** Injected before the app: main-thread stalls and what the loading screen says. */
const TRACE = `(() => {
  const trace = { messages: [], gaps: [] };
  window.__bootTrace = trace;
  let last = performance.now();
  const frame = (now) => {
    if (now - last > 50) trace.gaps.push(Math.round(now - last));
    last = now;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  let current = null;
  new MutationObserver(() => {
    const root = document.querySelector('#root');
    const text = document.querySelector("${BOOK_CARD}")
      ? '<library>'
      : (root && root.innerText ? root.innerText.trim().split('\\n')[0].slice(0, 60) : '<blank>');
    if (text !== current) { current = text; trace.messages.push({ at: Math.round(performance.now()), text }); }
  }).observe(document, { subtree: true, childList: true, characterData: true });
})();`;

const copyProfile = (profile, prefix) => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.cpSync(profile, copy, { recursive: true });
  return copy;
};

const bootMeasures = () => Object.fromEntries(
  performance.getEntriesByType('measure')
    .filter((m) => /^(app|boot):/.test(m.name))
    .map((m) => [m.name, Math.round(m.duration)]),
);

/**
 * A seeded profile carries the service worker (and precache) of the build it
 * was last used with; another dist at the same origin would be served from
 * that stale precache. Drop it and boot once so THIS dist's worker takes
 * control — which is also this dist's first boot on the data: a schema
 * upgrade or one-time rebuild shows up here, not in the measured runs.
 */
async function primeProfile(profile) {
  const primed = copyProfile(profile, 'versicle-primed-');
  let context;
  try {
    context = await launch(primed);
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(ORIGIN, { timeout: 300_000 });
    await page.evaluate(async () => {
      await Promise.all((await navigator.serviceWorker.getRegistrations()).map((r) => r.unregister()));
      await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
    });
    await page.goto('about:blank');
    const start = Date.now();
    await page.goto(ORIGIN, { timeout: 300_000 });
    await page.waitForSelector(BOOK_CARD, { timeout: 300_000 });
    const firstBoot = { wallToFirstBookCard: Date.now() - start, measures: await page.evaluate(bootMeasures) };
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 60_000 }).catch(() => {});
    await page.waitForTimeout(4_000);
    await page.evaluate(() => window.__versicleTest?.flushPersistence());
    return { primed, firstBoot };
  } catch (error) {
    // The caller learns the copy's path only from the return value, so a
    // failed prime has to remove the copy itself.
    await context?.close().catch(() => {});
    context = undefined;
    fs.rmSync(primed, { recursive: true, force: true });
    throw error;
  } finally {
    await context?.close();
  }
}

async function measureBoot(profile, cpuprofile) {
  const copy = copyProfile(profile, 'versicle-run-');
  const context = await launch(copy);
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    const cdp = await context.newCDPSession(page);
    if (THROTTLE > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
    await page.addInitScript({ content: TRACE });
    if (cpuprofile) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
      await cdp.send('Profiler.start');
    }
    const start = Date.now();
    await page.goto(ORIGIN, { timeout: 600_000 });
    await page.waitForSelector(BOOK_CARD, { timeout: 600_000 });
    const wall = Date.now() - start;
    if (cpuprofile) fs.writeFileSync(cpuprofile, JSON.stringify((await cdp.send('Profiler.stop')).profile));
    const page_ = await page.evaluate(() => ({
      trace: window.__bootTrace,
      heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null,
      cards: document.querySelectorAll("[data-testid^='book-card-']").length,
    }));
    return { wall, measures: await page.evaluate(bootMeasures), ...page_ };
  } finally {
    await context.close();
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

// ── main ───────────────────────────────────────────────────────────────────
const profile = PROFILE ?? fs.mkdtempSync(path.join(os.tmpdir(), 'versicle-large-library-'));
const stopPreview = await startPreview();
let primed;
try {
  let fixture = null;
  if (PROFILE && fs.existsSync(path.join(PROFILE, 'Default'))) {
    log(`reusing the seeded profile at ${PROFILE}`);
  } else {
    fs.rmSync(profile, { recursive: true, force: true });
    fixture = await seedProfile(profile);
  }

  const prime = await primeProfile(profile);
  primed = prime.primed;
  log(`first boot of this build on the profile: ${prime.firstBoot.wallToFirstBookCard} ms (1x CPU)`);

  const runs = [];
  for (let i = 0; i < RUNS; i++) {
    runs.push(await measureBoot(primed, i === 0 ? CPUPROFILE : null));
    log(`run ${i + 1}/${RUNS}: ${runs[i].wall} ms to the first book card`);
  }

  // How long each loading-screen message was on screen.
  const screens = {};
  for (const run of runs) {
    const messages = run.trace.messages;
    const shown = {};
    for (let i = 0; i + 1 < messages.length; i++) {
      shown[messages[i].text] = (shown[messages[i].text] ?? 0) + (messages[i + 1].at - messages[i].at);
    }
    for (const [text, ms] of Object.entries(shown)) (screens[text] ??= []).push(ms);
  }
  const measureNames = [...new Set(runs.flatMap((run) => Object.keys(run.measures)))];
  const summary = {
    dist: DIST,
    cpuThrottle: THROTTLE,
    runs: RUNS,
    ...(fixture ? { fixture } : {}),
    firstBootOnProfile: prime.firstBoot,
    wallToFirstBookCardMs: median(runs.map((run) => run.wall)),
    loadingScreenMs: Object.fromEntries(Object.entries(screens).map(([text, ms]) => [text, median(ms)])),
    longestMainThreadStallMs: median(runs.map((run) => Math.max(0, ...run.trace.gaps))),
    heapMB: median(runs.map((run) => run.heapMB ?? 0)),
    bookCardsMounted: median(runs.map((run) => run.cards)),
    measuresMs: Object.fromEntries(
      measureNames
        .map((name) => [name, median(runs.map((run) => run.measures[name] ?? 0))])
        .filter(([, ms]) => ms >= 5),
    ),
  };
  console.log(JSON.stringify(summary, null, 2));
  if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify({ summary, runs }, null, 2));
  }
} finally {
  stopPreview();
  if (primed) fs.rmSync(primed, { recursive: true, force: true });
  if (!PROFILE) fs.rmSync(profile, { recursive: true, force: true });
}
