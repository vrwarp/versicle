import { deflateSync } from 'node:zlib';
import type { Page, Route } from '@playwright/test';
import JSZip from 'jszip';
import { test, expect, resetApp, captureScreenshot, waitForPersistedWrites, waitForReaderReady, noWorkerPastRoutes } from './utils';

test.use({ serviceWorkers: noWorkerPastRoutes });

/**
 * Journey: looking at a Google Drive book BEFORE importing it.
 *
 * The preview sheet reads a book's title, author and cover with a handful of
 * ranged reads instead of downloading it, then hands over to import, to the
 * copy already in the library, or to the Replace dialog. Google sign-in and the
 * Drive REST API are mocked at the network edge; everything the app does with
 * the bytes is real.
 */

// ── Fixture books ───────────────────────────────────────────────────────────

/** A solid-colour PNG: real enough for the app's cover checks to decode it. */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: width }, () => Buffer.from(rgb)))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const COVER_WIDTH = 120;

interface BookSpec {
  title: string;
  author?: string;
  /** Opening words of the only chapter, to tell two editions apart in the reader. */
  text?: string;
  cover?: [number, number, number];
  /** Bytes of incompressible ballast, so a whole-file download would stand out. */
  ballast?: number;
}

async function epub({ title, author = 'Ada Fixture', text = 'It began in the harbour.', cover, ballast = 0 }: BookSpec): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  if (ballast) {
    // Deterministic noise: stored, in front of the package files.
    let seed = 7;
    const noise = Buffer.alloc(ballast);
    for (let i = 0; i < ballast; i++) noise[i] = (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16;
    zip.file('OEBPS/ballast.bin', noise, { compression: 'STORE' });
  }
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator><dc:language>en</dc:language><dc:description>A book about ${title}.</dc:description><dc:identifier id="id">urn:fixture:${title.replace(/\W+/g, '-')}</dc:identifier></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>${cover ? '<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>' : ''}</manifest><spine><itemref idref="c1"/></spine></package>`,
  );
  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">Chapter 1</a></li></ol></nav></body></html>`,
  );
  const filler = Array.from({ length: 12 }, (_, i) => `<p>Paragraph ${i + 1}. The tide went out and came back in again.</p>`).join('');
  zip.file(
    'OEBPS/c1.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter 1</title></head><body><h1>Chapter 1</h1><p>${text}</p>${filler}</body></html>`,
  );
  if (cover) zip.file('OEBPS/cover.png', png(COVER_WIDTH, 180, cover));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ── The mocked Drive ────────────────────────────────────────────────────────

const TOKEN = 'e2e-drive-token';
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'content-range, content-length',
};

interface DriveDoc {
  id: string;
  name: string;
  bytes: Buffer;
  md5: string;
}

class FakeDrive {
  docs: DriveDoc[] = [];
  honoursRange = true;
  readonly ranges: { id: string; start: number; end: number }[] = [];
  readonly downloads: string[] = [];
  private readonly held = new Map<string, { opened: Promise<void>; open: () => void }>();

  /** Leave every request for this file's bytes hanging until `release`. */
  hold(id: string): void {
    let open = () => {};
    const opened = new Promise<void>((resolve) => { open = resolve; });
    this.held.set(id, { opened, open });
  }

  release(id: string): void {
    this.held.get(id)?.open();
    this.held.delete(id);
  }

  /** The index rows a scan of this folder produces, for a pre-scanned shelf. */
  index() {
    return this.docs.map((doc, i) => ({
      id: doc.id,
      name: doc.name,
      size: doc.bytes.length,
      md5Checksum: doc.md5,
      mimeType: 'application/epub+zip',
      // Newest first, in the order the docs are declared.
      modifiedTime: new Date(Date.UTC(2026, 5, 28 - i)).toISOString(),
    }));
  }

  private async answer(route: Route): Promise<void> {
    const request = route.request();
    const url = new URL(request.url());
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) });

    if ((await request.headerValue('authorization')) !== `Bearer ${TOKEN}`) {
      return json(401, { error: { message: 'Invalid Credentials' } });
    }
    const id = decodeURIComponent(url.pathname.split('/files/')[1] ?? '');
    if (!id) {
      const wantsFolders = (url.searchParams.get('q') ?? '').includes("mimeType = 'application/vnd.google-apps.folder'");
      return json(200, { files: wantsFolders ? [] : this.index().map((f) => ({ ...f, size: String(f.size) })) });
    }
    const doc = this.docs.find((d) => d.id === id);
    if (!doc) return json(404, { error: { message: `File not found: ${id}.`, errors: [{ reason: 'notFound' }] } });
    if (url.searchParams.get('alt') !== 'media') return json(200, { id: doc.id, name: doc.name });

    const range = /^bytes=(\d+)-(\d+)$/.exec((await request.headerValue('range')) ?? '');
    if (range) this.ranges.push({ id, start: Number(range[1]), end: Number(range[2]) });
    else this.downloads.push(id);
    await this.held.get(id)?.opened;

    if (range && this.honoursRange) {
      const start = Number(range[1]);
      const end = Math.min(Number(range[2]), doc.bytes.length - 1);
      if (start > end) return route.fulfill({ status: 416, headers: CORS });
      return route.fulfill({
        status: 206,
        headers: { ...CORS, 'content-range': `bytes ${start}-${end}/${doc.bytes.length}` },
        contentType: 'application/epub+zip',
        body: doc.bytes.subarray(start, end + 1),
      });
    }
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/epub+zip', body: doc.bytes });
  }

  /** Link the folder, install the network mocks and open the app on the shelf. */
  async open(page: Page): Promise<void> {
    await page.route('https://www.googleapis.com/drive/v3/**', (route) =>
      // A request the app cancelled has nobody left to answer.
      this.answer(route).catch(() => {}),
    );
    await page.addInitScript(
      ({ token, index }) => {
        // Seed once: a later reload must see what the app itself persisted.
        if (!localStorage.getItem('drive-config-storage')) {
          localStorage.setItem('google-services-storage', JSON.stringify({
            state: { connectedServices: ['drive'], googleClientId: 'e2e-client', googleIosClientId: null },
            version: 0,
          }));
          localStorage.setItem('drive-config-storage', JSON.stringify({
            state: { linkedFolderId: 'folder-1', linkedFolderName: 'Books', index, lastScanTime: Date.now(), trickleEnabled: false },
            version: 0,
          }));
        }
        // Google's sign-in popup, answered at once: the plugin listens for the
        // message the OAuth redirect page posts back to its opener.
        const claims = btoa(JSON.stringify({ sub: 'e2e', email: 'reader@example.com', exp: 4102444800 }));
        window.open = (url) => {
          if (!String(url).startsWith('https://accounts.google.com/')) return null;
          setTimeout(() => window.postMessage(
            { type: 'oauth-response', provider: 'google', accessToken: { token }, idToken: `e30.${claims}.sig` },
            window.location.origin,
          ), 0);
          return Object.assign(Object.create(null), { closed: false, close() {}, focus() {} }) as Window;
        };
      },
      { token: TOKEN, index: this.index() },
    );
    await resetApp(page);
    await page.goto('/drive');
    await expect(page.getByTestId('drive-view')).toBeVisible();
  }
}

// ── Page helpers ────────────────────────────────────────────────────────────

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Preview' });
const card = (page: Page, id: string) => page.getByTestId(`drive-card-${id}`);
const cover = (page: Page) => sheet(page).locator('img');

/** Sign in the way a user does after a reload: the Refresh button. */
async function refresh(page: Page): Promise<void> {
  await page.getByTestId('drive-refresh-button').click();
  await expect(page.getByTestId('drive-refresh-button')).toHaveText('Refresh');
}

interface DialogWatch extends Window {
  dialogTexts?: string[];
  liveObjectUrls?: Set<string>;
}

/** Track which blob: URLs the app has created and not yet revoked. */
async function trackObjectUrls(page: Page): Promise<() => Promise<number>> {
  await page.addInitScript(() => {
    const live = new Set<string>();
    (window as DialogWatch).liveObjectUrls = live;
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (source) => {
      const url = create(source);
      live.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      live.delete(url);
      revoke(url);
    };
  });
  return () => page.evaluate(() => (window as DialogWatch).liveObjectUrls?.size ?? -1);
}

/** From now on, record everything any dialog says — including text shown for a single frame. */
async function watchDialogs(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as DialogWatch).dialogTexts = seen;
    const record = () => {
      for (const dialog of document.querySelectorAll('[role="dialog"]')) {
        const text = dialog.textContent ?? '';
        if (seen[seen.length - 1] !== text) seen.push(text);
      }
    };
    record();
    new MutationObserver(record).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}

const dialogTexts = (page: Page) => page.evaluate(() => (window as DialogWatch).dialogTexts ?? []);

test.describe('Drive preview sheet', () => {
  test('shows title, author and cover from a few ranged reads, and hands focus back', async ({ page }) => {
    const drive = new FakeDrive();
    const bytes = await epub({ title: 'The Lantern Keeper', cover: [30, 90, 160], ballast: 600_000 });
    drive.docs = [
      { id: 'lantern', name: 'scan-0042.epub', bytes, md5: 'v1' },
      { id: 'other', name: 'other.epub', bytes: await epub({ title: 'Another Harbour', cover: [160, 60, 30] }), md5: 'v1' },
    ];
    const liveObjectUrls = await trackObjectUrls(page);
    await drive.open(page);

    // Access tokens live in memory, so a freshly loaded shelf only has filenames.
    await expect(card(page, 'lantern')).toContainText('scan-0042.epub');

    await card(page, 'lantern').click();
    await expect(sheet(page)).toContainText('The Lantern Keeper');
    await expect(sheet(page)).toContainText('Ada Fixture');
    await expect(sheet(page)).toContainText('Language: English');
    await expect(sheet(page)).toContainText('A book about The Lantern Keeper.');
    await expect(sheet(page).getByTestId('drive-preview-dedup')).toHaveCount(0);
    await expect.poll(() => cover(page).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(COVER_WIDTH);
    await captureScreenshot(page, 'drive_preview_sheet');

    // Partial means partial: valid ranges inside the file, a fraction of it, no full download.
    const reads = drive.ranges.filter((r) => r.id === 'lantern');
    expect(reads.length).toBeGreaterThan(1);
    for (const { start, end } of reads) {
      expect(start).toBeLessThanOrEqual(end);
      expect(end).toBeLessThan(bytes.length);
    }
    expect(reads.reduce((sum, r) => sum + r.end - r.start + 1, 0)).toBeLessThan(bytes.length / 3);
    expect(drive.downloads).toEqual([]);

    // Opening the sheet signed the user in, so the shelf behind it fills in too.
    await expect(card(page, 'other')).toContainText('Another Harbour');
    await expect(card(page, 'lantern')).toContainText('The Lantern Keeper');

    // Closing keeps the contents until the sheet is gone, and returns focus to the tile.
    await watchDialogs(page);
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    expect(await dialogTexts(page)).not.toContainEqual(expect.stringContaining('Untitled'));
    await expect(card(page, 'lantern').locator('button:focus')).toHaveCount(1);

    // Each look at the sheet takes one cover image URL and gives it back.
    const before = await liveObjectUrls();
    expect(before).toBeGreaterThan(0); // The shelf's own covers.
    await page.keyboard.press('Enter');
    await expect(cover(page)).toBeVisible();
    await expect.poll(liveObjectUrls).toBe(before + 1);
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(liveObjectUrls).toBe(before);
  });

  test('imports from the sheet, then offers the copy already in the library', async ({ page }) => {
    const drive = new FakeDrive();
    drive.docs = [{ id: 'mill', name: 'mill.epub', bytes: await epub({ title: 'The Mill Road', cover: [70, 120, 60] }), md5: 'v1' }];
    await drive.open(page);

    await card(page, 'mill').click();
    await expect(sheet(page)).toContainText('The Mill Road');
    await watchDialogs(page);
    drive.hold('mill');
    await page.getByTestId('drive-preview-import').click();
    await expect(page.getByTestId('drive-preview-import')).toHaveText('Importing...');
    await expect(page.getByTestId('drive-preview-import')).toBeDisabled();
    drive.release('mill');

    await expect(page.getByText('Imported "The Mill Road"').first()).toBeVisible({ timeout: 30000 });
    await expect(sheet(page)).toHaveCount(0);
    await expect(card(page, 'mill')).toContainText('In library');
    // The book joins the library while the import is still finishing; the sheet
    // must not then announce the import as a duplicate of itself.
    const said = (await dialogTexts(page)).join('\n');
    expect(said).toContain('Importing...');
    expect(said).not.toContain('already in your library');
    expect(said).not.toContain('Replacing...');

    // The same file again: the sheet says so and opens the existing book.
    await card(page, 'mill').click();
    await expect(page.getByTestId('drive-preview-dedup')).toContainText('“The Mill Road — Ada Fixture” is already in your library');
    await expect(page.getByTestId('drive-preview-import')).toHaveCount(0);
    await page.getByTestId('drive-preview-open').click();
    await expect(page).toHaveURL(/\/read\//);
    await waitForReaderReady(page);
    expect(drive.downloads).toEqual(['mill']);
  });

  test('a file changed on Drive refreshes the shelf and replaces the library copy', async ({ page }) => {
    const drive = new FakeDrive();
    drive.docs = [{ id: 'atlas', name: 'atlas.epub', bytes: await epub({ title: 'Atlas, First Edition', cover: [200, 40, 40] }), md5: 'v1' }];
    await drive.open(page);
    await refresh(page);
    await expect(card(page, 'atlas')).toContainText('Atlas, First Edition');
    await page.getByTestId('drive-import-atlas').click();
    await expect(card(page, 'atlas')).toContainText('In library', { timeout: 30000 });

    // Same Drive file, new bytes: the tile on screen must follow the rescan.
    drive.docs[0].bytes = await epub({ title: 'Atlas, Second Edition', cover: [40, 40, 200], text: 'Now with corrected maps.' });
    drive.docs[0].md5 = 'v2';
    await refresh(page);
    await expect(card(page, 'atlas')).toContainText('Atlas, Second Edition');
    await expect(card(page, 'atlas')).not.toContainText('Atlas, First Edition');

    await card(page, 'atlas').click();
    await expect(sheet(page)).toContainText('Atlas, Second Edition');
    await expect(page.getByTestId('drive-preview-dedup')).toContainText('importing asks whether to replace it');

    // Asking is free: nothing is downloaded until the user confirms.
    const replaceDialog = page.getByRole('dialog', { name: 'Replace Book?' });
    await page.getByTestId('drive-preview-replace').click();
    await expect(replaceDialog).toContainText('"atlas.epub" already exists in your library.');
    await expect(sheet(page)).toHaveCount(0);
    await captureScreenshot(page, 'drive_preview_replace_dialog');
    await watchDialogs(page);
    await replaceDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(replaceDialog).toHaveCount(0);
    expect(await dialogTexts(page)).not.toContainEqual(expect.stringContaining('"" already exists'));
    await expect(card(page, 'atlas').locator('button:focus')).toHaveCount(1);
    expect(drive.downloads).toEqual(['atlas']);

    // A failed replace keeps the question open; the retry goes through.
    const good = drive.docs[0].bytes;
    drive.docs[0].bytes = Buffer.from('not an epub any more');
    await card(page, 'atlas').click();
    await page.getByTestId('drive-preview-replace').click();
    await page.getByTestId('confirm-replace').click();
    await expect(page.getByText(/^Failed to replace "atlas\.epub"/).first()).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('confirm-replace')).toBeEnabled();
    drive.docs[0].bytes = good;
    await page.getByTestId('confirm-replace').click();
    await expect(page.getByText(/^Replaced "/).first()).toBeVisible({ timeout: 30000 });
    await expect(replaceDialog).toHaveCount(0);

    // One book, holding the new bytes.
    await waitForPersistedWrites(page);
    await page.goto('/');
    await expect(page.locator('[data-testid^="book-card-"]')).toHaveCount(1);
    await page.locator('[data-testid^="book-card-"]').first().click();
    await waitForReaderReady(page);
    await expect(page.frameLocator('iframe').first().locator('body')).toContainText('Now with corrected maps.');
  });

  test('explains a broken file, does not keep retrying it, and survives importing it', async ({ page }) => {
    const drive = new FakeDrive();
    const whole = await epub({ title: 'Never Readable', ballast: 100_000 });
    // An interrupted upload: the front of the archive without its directory.
    drive.docs = [{ id: 'cut', name: 'cut-short.epub', bytes: whole.subarray(0, 60_000), md5: 'v1' }];
    await drive.open(page);

    await card(page, 'cut').click();
    const note = page.getByTestId('drive-preview-note');
    await expect(note).toContainText('This file has no preview. You can still try to import it.');
    await expect(sheet(page)).toContainText('cut-short.epub');

    // The verdict is remembered for these bytes.
    const reads = drive.ranges.length;
    await sheet(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet(page)).toHaveCount(0);
    await card(page, 'cut').click();
    await expect(note).toBeVisible();
    expect(drive.ranges.length).toBe(reads);

    await page.getByTestId('drive-preview-import').click();
    await expect(page.getByText(/^Failed to import "cut-short\.epub"/).first()).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('drive-preview-import')).toBeEnabled();
    await sheet(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(card(page, 'cut')).not.toContainText('In library');
  });

  test('says when the file is no longer on Drive, and a refresh drops it', async ({ page }) => {
    const drive = new FakeDrive();
    drive.docs = [
      { id: 'gone', name: 'gone.epub', bytes: await epub({ title: 'Gone Tomorrow' }), md5: 'v1' },
      { id: 'kept', name: 'kept.epub', bytes: await epub({ title: 'Kept Safe' }), md5: 'v1' },
    ];
    await drive.open(page);
    drive.docs.shift(); // Deleted on Drive after the last scan.

    await card(page, 'gone').click();
    await expect(page.getByTestId('drive-preview-note')).toContainText('This file is no longer in Google Drive.');
    await page.keyboard.press('Escape');
    await refresh(page);
    await expect(card(page, 'gone')).toHaveCount(0);
    await expect(card(page, 'kept')).toContainText('Kept Safe');
  });

  test('falls back to the filename when Range is ignored, and still imports', async ({ page }) => {
    const drive = new FakeDrive();
    drive.honoursRange = false;
    drive.docs = [{ id: 'plain', name: 'plain.epub', bytes: await epub({ title: 'Plain Sailing' }), md5: 'v1' }];
    await drive.open(page);

    await card(page, 'plain').click();
    await expect(page.getByTestId('drive-preview-note')).toContainText('This file has no preview. You can still try to import it.');
    await expect(sheet(page)).toContainText('plain.epub');
    await page.getByTestId('drive-preview-import').click();
    await expect(page.getByText('Imported "Plain Sailing"').first()).toBeVisible({ timeout: 30000 });
    await waitForPersistedWrites(page);
    await page.goto('/');
    await expect(page.locator('[data-testid^="book-card-"]', { hasText: 'Plain Sailing' })).toBeVisible();
  });

  test('closing a preview mid-load does not leak into the next one', async ({ page }) => {
    const drive = new FakeDrive();
    drive.docs = [
      { id: 'slow', name: 'slow.epub', bytes: await epub({ title: 'Slow Boat', cover: [90, 90, 20] }), md5: 'v1' },
      { id: 'fast', name: 'fast.epub', bytes: await epub({ title: 'Fast Train', cover: [20, 90, 90] }), md5: 'v1' },
    ];
    drive.hold('slow');
    await drive.open(page);

    await card(page, 'slow').click();
    await expect(sheet(page).locator('[aria-live="polite"]')).toHaveText('Loading preview');
    await expect.poll(() => drive.ranges.some((r) => r.id === 'slow')).toBe(true);
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);

    await card(page, 'fast').click();
    await expect(sheet(page)).toContainText('Fast Train');
    await watchDialogs(page);
    drive.release('slow');
    // The slow file's tile now fills in behind the sheet, which stays on its own file.
    await expect(card(page, 'slow')).toContainText('Slow Boat');
    await expect(sheet(page)).toContainText('Fast Train');
    expect(await dialogTexts(page)).not.toContainEqual(expect.stringContaining('Slow Boat'));
    await page.keyboard.press('Escape');

    await card(page, 'slow').click();
    await expect(sheet(page)).toContainText('Slow Boat');
  });

  test('on a slow connection a tapped file jumps the queue, and hidden files load when shown again', async ({ page }) => {
    // Four previews load at a time; hold those four and the rest wait in line.
    const running = ['alpha-1', 'alpha-2', 'alpha-3', 'alpha-4'];
    const waiting = ['zeta-1', 'zeta-2', 'omega'];
    const drive = new FakeDrive();
    drive.docs = await Promise.all(
      [...running, ...waiting].map(async (id) => ({
        id, name: `${id}.epub`, bytes: await epub({ title: `Story of ${id}` }), md5: 'v1',
      })),
    );
    const held = [...running, 'zeta-1', 'omega'];
    held.forEach((id) => drive.hold(id));
    await drive.open(page);
    // Compact rows, and the last one scrolled to, so all of them ask for a preview.
    await page.getByTestId('view-toggle-button').click();
    const row = (id: string) => page.getByTestId(`drive-list-item-${id}`);
    await row('omega').scrollIntoViewIfNeeded();
    await refresh(page);
    const asked = () => [...new Set(drive.ranges.map((r) => r.id))].sort();
    await expect.poll(asked).toEqual(running);

    // A file at the back of the line is tapped: it takes the next free slot.
    await row('zeta-2').getByText('zeta-2.epub').first().click();
    await expect(sheet(page).locator('[aria-live="polite"]')).toHaveText('Loading preview');
    drive.release('alpha-1');
    await expect(sheet(page)).toContainText('Story of zeta-2');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(asked).toContain('zeta-1');
    expect(asked()).not.toContain('omega');

    // A search hides a file still waiting in line. Showing it again must line
    // it up afresh, not attach it to the request that was given up.
    const search = page.getByTestId('drive-search-input');
    await search.fill('-');
    await expect(row('omega')).toHaveCount(0);
    await search.fill('');
    await expect(row('omega')).toBeVisible();
    held.forEach((id) => drive.release(id));
    for (const id of [...running, ...waiting]) await expect(row(id)).toContainText(`Story of ${id}`);
  });
});
