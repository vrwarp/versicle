import type { Page, Route } from '@playwright/test';
import JSZip from 'jszip';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  openSettings,
  gotoSettingsTab,
  closeSettings,
  waitForPersistedWrites,
  captureScreenshot,
  noWorkerPastRoutes,
} from './utils';

test.use({ serviceWorkers: noWorkerPastRoutes });

/**
 * Journeys: the Google Drive shelf (/drive), from sign-in to an imported book.
 *
 * Google is faked at the network edge, so everything on the app's side of it is
 * real: the SocialLogin provider, the token cache, the Drive client with its
 * retry policy, the persisted scan index and the import pipeline.
 */

const EPUB_MIME = 'application/epub+zip';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-expose-headers': '*',
};

const base64Url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
/** Google's id_token: the provider reads the profile out of it, unsigned. */
const ID_TOKEN = `${base64Url({ alg: 'none' })}.${base64Url({ sub: '1', email: 'reader@example.com' })}.sig`;

interface DriveEntry {
  id: string;
  name: string;
  parent: string;
  mimeType: string;
  size: number;
  modifiedTime: string;
  /** The EPUB itself. Entries without one can be listed but not downloaded. */
  body?: Buffer;
}

interface Fault {
  status: number;
  reason: string;
}

/** Drive v3, as far as the app uses it: files.list and alt=media downloads. */
class FakeDrive {
  entries: DriveEntry[] = [];
  /** Rows per files.list page. */
  pageSize = 1000;
  /** Access tokens Google still accepts. */
  readonly validTokens = new Set<string>();
  readonly lists: { parent: string; folders: boolean; pageToken: string | null }[] = [];
  /** Ids of the files downloaded whole (previews read byte ranges instead). */
  readonly downloads: string[] = [];
  /** Runs before every request; may wait, and may answer with an error. */
  before: ((url: URL) => Promise<Fault | void> | Fault | void) | undefined;

  folder(id: string, name: string, parent = 'root') {
    this.entries.push({ id, name, parent, mimeType: FOLDER_MIME, size: 0, modifiedTime: '' });
  }

  book(id: string, name: string, parent: string, extra: Partial<DriveEntry> = {}) {
    this.entries.push({
      id,
      name,
      parent,
      mimeType: EPUB_MIME,
      size: extra.body?.length ?? 1000,
      modifiedTime: '2026-01-01T00:00:00.000Z',
      ...extra,
    });
  }

  async install(page: Page) {
    await page.context().route('https://www.googleapis.com/drive/v3/**', (route) => this.answer(route));
  }

  private async answer(route: Route): Promise<void> {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });

    const fault = await this.before?.(url);
    if (fault) return this.fail(route, fault);
    const token = (request.headers()['authorization'] ?? '').replace('Bearer ', '');
    if (!this.validTokens.has(token)) return this.fail(route, { status: 401, reason: 'authError' });

    const file = /\/files\/([^/]+)$/.exec(url.pathname);
    if (file) return this.download(route, decodeURIComponent(file[1]), request.headers()['range']);

    // Read the query the way Drive does: a quote inside a value must be escaped.
    const q = /^'((?:[^'\\]|\\.)*)' in parents and (.*)$/.exec(url.searchParams.get('q') ?? '');
    if (!q) return this.fail(route, { status: 400, reason: 'invalid' });
    const parent = q[1].replace(/\\(.)/g, '$1');
    const folders = q[2].includes(`mimeType = '${FOLDER_MIME}'`);
    const pageToken = url.searchParams.get('pageToken');
    this.lists.push({ parent, folders, pageToken });

    const rows = this.entries.filter(
      (e) => e.parent === parent && e.mimeType === (folders ? FOLDER_MIME : EPUB_MIME),
    );
    const start = Number(pageToken ?? 0);
    const end = start + this.pageSize;
    return route.fulfill({
      headers: CORS,
      json: {
        nextPageToken: end < rows.length ? String(end) : undefined,
        files: rows.slice(start, end).map(({ id, name, mimeType, size, modifiedTime }) => ({
          id,
          name,
          mimeType,
          size: String(size),
          modifiedTime,
          md5Checksum: `md5-${id}`,
        })),
      },
    });
  }

  private download(route: Route, id: string, range: string | undefined) {
    const body = this.entries.find((e) => e.id === id)?.body;
    if (!body) return this.fail(route, { status: 404, reason: 'notFound' });
    const bytes = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
    if (bytes) {
      const part = body.subarray(Number(bytes[1]), Number(bytes[2]) + 1);
      return route.fulfill({ status: 206, headers: CORS, contentType: EPUB_MIME, body: part });
    }
    this.downloads.push(id);
    return route.fulfill({ headers: CORS, contentType: EPUB_MIME, body });
  }

  private fail(route: Route, { status, reason }: Fault) {
    return route.fulfill({
      status,
      headers: CORS,
      json: { error: { code: status, message: `Drive says ${reason}`, errors: [{ reason }] } },
    });
  }
}

declare global {
  interface Window {
    /** Playwright binding: decides one sign-in; null means the user declined. */
    e2eGoogleSignIn?: () => Promise<string | null>;
  }
}

/**
 * Google's sign-in window, answered where the app opens it: the provider gets
 * the same message the OAuth redirect page posts back to its opener.
 */
class FakeSignIn {
  attempts = 0;
  outcome: 'grant' | 'decline' = 'grant';

  constructor(private readonly drive: FakeDrive) {}

  async install(page: Page) {
    await page.exposeFunction('e2eGoogleSignIn', () => {
      this.attempts += 1;
      if (this.outcome === 'decline') return null;
      const token = `token-${this.attempts}`;
      this.drive.validTokens.add(token);
      return token;
    });
    await page.addInitScript((idToken) => {
      window.open = () => {
        const popup = {
          closed: false,
          close: () => {
            popup.closed = true;
          },
        };
        void window.e2eGoogleSignIn?.().then((token) => {
          window.postMessage(
            token
              ? { type: 'oauth-response', provider: 'google', accessToken: { token }, idToken }
              : { type: 'oauth-error', provider: 'google', error: 'access_denied' },
            window.location.origin,
          );
        });
        return popup as unknown as Window;
      };
    }, ID_TOKEN);
  }
}

interface LinkedFolder {
  id: string;
  name: string;
  /** What the last scan (just now) found. */
  index: DriveEntry[];
}

/** Boot as a user who has connected Drive before, optionally with a scanned folder. */
async function startConnected(page: Page, linked?: LinkedFolder) {
  const drive = new FakeDrive();
  const signIn = new FakeSignIn(drive);
  await drive.install(page);
  await signIn.install(page);
  await page.addInitScript(
    (link) => {
      // First boot only: after a reload the page must show what the APP saved.
      if (localStorage.getItem('google-services-storage')) return;
      const save = (key: string, state: object) =>
        localStorage.setItem(key, JSON.stringify({ state, version: 0 }));
      save('google-services-storage', { connectedServices: ['drive'], googleClientId: 'e2e-client' });
      if (!link) return;
      save('drive-config-storage', {
        linkedFolderId: link.id,
        linkedFolderName: link.name,
        index: link.index.map(({ id, name, size, modifiedTime, mimeType }) => ({
          id,
          name,
          size,
          modifiedTime,
          mimeType,
        })),
        lastScanTime: Date.now(),
        trickleEnabled: false,
      });
    },
    // The bodies stay on this side; only the index rows cross into the page.
    linked && { ...linked, index: linked.index.map((entry) => ({ ...entry, body: undefined })) },
  );
  return { drive, signIn };
}

/** A promise to hold a response behind, and the function that lets it go. */
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

async function buildEpub(title: string, author: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('mimetype', EPUB_MIME, { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:e2e:${encodeURIComponent(title)}</dc:identifier><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
  );
  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav></body></html>`,
  );
  zip.file(
    'OEBPS/c1.xhtml',
    `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>One</h1><p>The opening of ${title}. ${'It went on for some time. '.repeat(40)}</p></body></html>`,
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** Switch the library page to another context through the header dropdown. */
async function switchContext(page: Page, name: 'Google Drive' | 'My Library') {
  await page.getByRole('combobox', { name: 'Select view context' }).click();
  await page.getByRole('option', { name }).click();
}

async function openShelf(page: Page) {
  await switchContext(page, 'Google Drive');
  await expect(page.getByTestId('drive-view')).toBeVisible();
}

const cards = (page: Page) => page.locator('[data-testid^="drive-card-"]');
const cardTitles = (page: Page) => cards(page).locator('h3');
const toast = (page: Page, text: string | RegExp) => page.getByTestId('toast').filter({ hasText: text });
const picker = (page: Page) => page.getByRole('dialog', { name: 'Select Library Folder' });

/** Settings → Sync → Change Folder → a folder at the top of My Drive. */
async function changeFolder(page: Page, name: string) {
  await openSettings(page);
  await gotoSettingsTab(page, 'sync');
  await page.getByRole('button', { name: 'Change Folder' }).click();
  await picker(page).getByRole('button', { name: `Open folder ${name}` }).click();
  await picker(page).getByRole('button', { name: 'Select This Folder' }).click();
  await expect(page.getByText(`Linked to "${name}"`)).toBeVisible();
  await closeSettings(page);
}

test('a new user signs in, links a nested folder and imports a book from it', async ({ page }) => {
  const FOLDER = `O'Brien & "Søren" 小说`;
  const drive = new FakeDrive();
  drive.folder('books', 'Books');
  drive.folder("shelf'1", FOLDER, 'books');
  drive.folder('volumes', 'Volumes', "shelf'1");
  drive.book('harbour', 'harbour.epub', "shelf'1", {
    body: await buildEpub('The Quiet Harbour', 'Ada Marsh'),
    modifiedTime: '2026-02-02T00:00:00.000Z',
  });
  drive.book('lantern', `L'été "lantern" 灯.epub`, 'volumes', {
    body: await buildEpub('A Paper Lantern', 'Bo Lindqvist'),
  });
  await drive.install(page);

  // The real popup: Google sends it back to the app, which reads the tokens
  // from the URL and hands them to the window that opened it.
  const consentScreens: URL[] = [];
  await page.context().route('https://accounts.google.com/**', (route) => {
    const url = new URL(route.request().url());
    consentScreens.push(url);
    drive.validTokens.add('popup-token');
    const back = `${url.searchParams.get('redirect_uri')}#access_token=popup-token&id_token=${ID_TOKEN}`;
    return route.fulfill({
      contentType: 'text/html',
      body: `<script>location.replace(${JSON.stringify(back)})</script>`,
    });
  });

  await resetApp(page);

  // With nothing linked the shelf points at the settings that own the link.
  await openShelf(page);
  await expect(page.getByText('No Drive folder linked')).toBeVisible();
  await page.getByRole('button', { name: 'Link a folder' }).click();
  await expect(page.getByTestId('settings-tab-sync')).toHaveAttribute('aria-selected', 'true');

  await page.getByLabel('Web Client ID', { exact: true }).fill('my-client.apps.googleusercontent.com');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 20000 });
  expect(consentScreens).toHaveLength(1);
  expect(consentScreens[0].searchParams.get('client_id')).toBe('my-client.apps.googleusercontent.com');
  expect(consentScreens[0].searchParams.get('scope')).toContain('drive.readonly');

  await page.getByRole('button', { name: 'Link Folder' }).click();
  await picker(page).getByRole('button', { name: 'Open folder Books' }).click();
  await picker(page).getByRole('button', { name: `Open folder ${FOLDER}` }).click();
  await picker(page).getByRole('button', { name: 'Select This Folder' }).click();
  await expect(page.getByText(`Linked to "${FOLDER}"`)).toBeVisible();
  await closeSettings(page);

  // The first scan reaches the subfolder too, and the covers' real titles
  // replace the filenames.
  await expect(page.getByText('No indexed files yet')).toBeVisible();
  await page.getByTestId('drive-refresh-button').click();
  await expect(page.getByText(`2 files indexed in ${FOLDER}`)).toBeVisible();
  await expect(cardTitles(page)).toHaveText(['The Quiet Harbour', 'A Paper Lantern']);
  await captureScreenshot(page, 'drive_library_shelf');

  await page.getByTestId('drive-import-lantern').click();
  await expect(toast(page, 'Imported "A Paper Lantern"')).toBeVisible();
  await expect(page.getByTestId('drive-card-lantern')).toContainText('In library');
  await expect(page.getByTestId('drive-card-harbour')).not.toContainText('In library');

  // Importing it again asks first, and declining costs no download.
  await page.getByTestId('drive-import-lantern').click();
  const replace = page.getByRole('dialog', { name: 'Replace Book?' });
  await expect(replace).toContainText(`L'été "lantern" 灯.epub`);
  await replace.getByRole('button', { name: 'Cancel' }).click();
  await expect(replace).toBeHidden();
  expect(drive.downloads).toEqual(['lantern']);

  // Book, link and index all survive a reload.
  await waitForPersistedWrites(page);
  await page.reload();
  await expect(page.getByTestId('drive-card-lantern')).toContainText('In library');
  await expect(page.getByText(`2 files indexed in ${FOLDER}`)).toBeVisible();
  await switchContext(page, 'My Library');
  await expect(page.locator('[data-testid^="book-card-"]')).toContainText(['A Paper Lantern']);
});

test('double-clicking a folder in the picker opens it once', async ({ page }) => {
  const { drive } = await startConnected(page);
  drive.folder('fiction', 'Fiction');
  drive.folder('scifi', 'Sci-Fi', 'fiction');
  // Both clicks land before Drive has answered for the folder.
  const listing = gate();
  drive.before = async (url) => {
    if (url.searchParams.get('q')?.startsWith("'fiction'")) await listing.opened;
  };

  await resetApp(page);
  await openSettings(page);
  await gotoSettingsTab(page, 'sync');
  await page.getByRole('button', { name: 'Link Folder' }).click();
  await picker(page).getByRole('button', { name: 'Open folder Fiction' }).dblclick();
  const crumbs = picker(page).getByLabel('Folder path');
  await expect(crumbs).toHaveText(/^\W*My Drive\W*Fiction$/);
  // Nothing of the folder just left stays clickable, and it can't be selected yet.
  await expect(picker(page).getByRole('button', { name: /^Open folder / })).toHaveCount(0);
  await expect(picker(page).getByRole('button', { name: 'Select This Folder' })).toBeDisabled();

  listing.open();
  await expect(picker(page).getByRole('button', { name: 'Open folder Sci-Fi' })).toBeVisible();
  await expect(crumbs).toHaveText(/^\W*My Drive\W*Fiction$/);

  await picker(page).getByRole('button', { name: 'Navigate to My Drive' }).click();
  await expect(picker(page).getByRole('button', { name: 'Open folder Fiction' })).toBeVisible();
  await expect(crumbs).toHaveText(/^\W*My Drive$/);
});

test.describe('changing the linked folder', () => {
  async function startOnOldShelf(page: Page) {
    const old = new FakeDrive();
    old.book('old-1', 'Old One.epub', 'old');
    old.book('old-2', 'Old Two.epub', 'old');
    const started = await startConnected(page, { id: 'old', name: 'Old Shelf', index: old.entries });
    started.drive.entries.push(...old.entries);
    started.drive.folder('old', 'Old Shelf');
    started.drive.folder('new', 'New Shelf');
    started.drive.book('new-1', 'New One.epub', 'new');
    await resetApp(page);
    await openShelf(page);
    await expect(page.getByText('2 files indexed in Old Shelf')).toBeVisible();
    return started;
  }

  test("shows none of the previous folder's files", async ({ page }) => {
    await startOnOldShelf(page);
    await changeFolder(page, 'New Shelf');

    await expect(page.getByText('0 files indexed in New Shelf • Not scanned yet')).toBeVisible();
    await expect(cards(page)).toHaveCount(0);

    await page.getByTestId('drive-refresh-button').click();
    await expect(cardTitles(page)).toHaveText(['New One.epub']);
    await page.reload();
    await expect(page.getByText('1 file indexed in New Shelf')).toBeVisible();

    // Picking the folder that is already linked keeps what was scanned.
    await changeFolder(page, 'New Shelf');
    await expect(cardTitles(page)).toHaveText(['New One.epub']);
  });

  test('discards a scan of the previous folder that finishes afterwards', async ({ page }) => {
    const { drive } = await startOnOldShelf(page);
    const listing = gate();
    drive.before = async (url) => {
      if (url.searchParams.get('q')?.startsWith("'old'")) await listing.opened;
    };

    const refresh = page.getByTestId('drive-refresh-button');
    await refresh.click();
    await expect(refresh).toHaveText('Scanning...');
    await changeFolder(page, 'New Shelf');
    await expect(refresh).toBeDisabled();

    listing.open();
    await expect(refresh).toBeEnabled();
    await expect(page.getByText('0 files indexed in New Shelf')).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
  });
});

test('"Scan for New Books" looks in Drive, not in the index it already has', async ({ page }) => {
  const before = new FakeDrive();
  before.book('gone', 'Removed Since.epub', 'shelf');
  const { drive } = await startConnected(page, { id: 'shelf', name: 'Shelf', index: before.entries });
  drive.book('added', 'Added Since.epub', 'shelf');

  await resetApp(page);
  await openSettings(page);
  await gotoSettingsTab(page, 'sync');
  await page.getByRole('button', { name: 'Scan for New Books' }).click();
  await expect(toast(page, 'Found 1 new book in "Shelf".')).toBeVisible();
  expect(drive.lists.map((l) => l.parent)).toContain('shelf');

  await closeSettings(page);
  await openShelf(page);
  await expect(cardTitles(page)).toHaveText(['Added Since.epub']);
});

test('Refresh reads every page of a long folder and follows later changes', async ({ page }) => {
  const { drive } = await startConnected(page, { id: 'shelf', name: 'Shelf', index: [] });
  drive.pageSize = 2;
  for (const n of [1, 2, 3, 4, 5]) drive.book(`b${n}`, `Book ${n}.epub`, 'shelf');
  drive.folder('sub', 'Sub', 'shelf');
  drive.book('deep', 'Deep.epub', 'sub');

  await resetApp(page);
  await openShelf(page);
  await page.getByTestId('drive-refresh-button').click();
  await expect(page.getByText(/^6 files indexed in Shelf • Last scan (?!never)/)).toBeVisible();
  await expect(cards(page)).toHaveCount(6);
  expect(
    drive.lists.filter((l) => l.parent === 'shelf' && !l.folders).map((l) => l.pageToken),
  ).toEqual([null, '2', '4']);

  drive.entries = drive.entries.filter((e) => e.id !== 'b2');
  drive.book('fresh', 'Fresh.epub', 'sub', { modifiedTime: '2026-03-03T00:00:00.000Z' });
  await page.getByTestId('drive-refresh-button').click();
  await expect(page.getByTestId('drive-card-fresh')).toBeVisible();
  await expect(page.getByTestId('drive-card-b2')).toHaveCount(0);
  await expect(cardTitles(page).first()).toHaveText('Fresh.epub');
});

test('the shelf filters, searches and sorts what it has indexed', async ({ page }) => {
  const shelf = new FakeDrive();
  // The demo book is imported under this filename.
  shelf.book('alice', 'Alice in Wonderland.epub', 'shelf', { size: 300, modifiedTime: '2026-01-02T00:00:00.000Z' });
  shelf.book('ten', 'Volume 10.epub', 'shelf', { size: 100, modifiedTime: '2026-01-03T00:00:00.000Z' });
  shelf.book('two', 'Volume 2.epub', 'shelf', { size: 200, modifiedTime: '2026-01-01T00:00:00.000Z' });
  shelf.book('camus', `L'Étranger "poche".epub`, 'shelf', { size: 50, modifiedTime: '2025-01-01T00:00:00.000Z' });
  await startConnected(page, { id: 'shelf', name: 'Shelf', index: shelf.entries });

  await resetApp(page);
  await ensureLibraryWithBook(page);
  await openShelf(page);
  const ALICE = 'Alice in Wonderland.epub';
  const CAMUS = `L'Étranger "poche".epub`;
  await expect(cardTitles(page)).toHaveText(['Volume 10.epub', ALICE, 'Volume 2.epub', CAMUS]);

  const sortBy = async (option: string) => {
    await page.getByTestId('drive-sort-select').click();
    await page.getByRole('option', { name: option, exact: true }).click();
  };
  await sortBy('Name');
  await expect(cardTitles(page)).toHaveText([ALICE, CAMUS, 'Volume 2.epub', 'Volume 10.epub']);
  await sortBy('Size');
  await expect(cardTitles(page)).toHaveText([ALICE, 'Volume 2.epub', 'Volume 10.epub', CAMUS]);

  // The filter says which of its two sides is on, to a screen reader as well.
  const filter = page.getByRole('group', { name: 'Filter Drive files' });
  await expect(filter.getByRole('button', { pressed: true })).toHaveText('All Files');
  await expect(page.getByTestId('drive-card-alice')).toContainText('In library');
  await page.getByTestId('drive-filter-new').click();
  await expect(filter.getByRole('button', { pressed: true })).toHaveText('Not Imported');
  await expect(cardTitles(page)).toHaveText(['Volume 2.epub', 'Volume 10.epub', CAMUS]);

  const search = page.getByTestId('drive-search-input');
  await search.fill('étranger "p');
  await expect(cardTitles(page)).toHaveText([CAMUS]);
  await search.fill('alice');
  await expect(page.getByText('No files left to import match "alice"')).toBeVisible();
  await page.getByTestId('drive-view').getByText('Clear search').click();
  await expect(cards(page)).toHaveCount(3);

  // The list layout shows the same rows in the same order.
  await page.getByTestId('drive-filter-all').click();
  await page.getByTestId('view-toggle-button').click();
  await expect(page.locator('[data-testid^="drive-list-item-"] h3')).toHaveText([
    ALICE,
    'Volume 2.epub',
    'Volume 10.epub',
    CAMUS,
  ]);
  await expect(page.getByTestId('drive-list-item-alice')).toContainText('In library');
});

test('a long shelf pages in as it is scrolled', async ({ page }) => {
  const shelf = new FakeDrive();
  for (let n = 1; n <= 60; n++) {
    shelf.book(`n${n}`, `Book ${n}.epub`, 'shelf', {
      modifiedTime: new Date(Date.UTC(2026, 0, 1) - n * 60_000).toISOString(),
    });
  }
  await startConnected(page, { id: 'shelf', name: 'Shelf', index: shelf.entries });
  await resetApp(page);
  await openShelf(page);

  const sentinel = page.getByTestId('drive-scroll-sentinel');
  await expect(sentinel).toHaveText('Showing 24 of 60 files');
  await expect(cards(page)).toHaveCount(24);
  await sentinel.scrollIntoViewIfNeeded();
  await expect(sentinel).toHaveText('Showing 48 of 60 files');
  await sentinel.scrollIntoViewIfNeeded();
  await expect(sentinel).toHaveCount(0);
  await expect(cards(page)).toHaveCount(60);
  await expect(cardTitles(page).last()).toHaveText('Book 60.epub');
});

test('a failed refresh says why, keeps the shelf, and can be retried', async ({ page }) => {
  const uncaught: string[] = [];
  page.on('pageerror', (error) => uncaught.push(error.message));
  const shelf = new FakeDrive();
  shelf.book('kept', 'Kept.epub', 'shelf');
  const { drive, signIn } = await startConnected(page, { id: 'shelf', name: 'Shelf', index: shelf.entries });
  drive.book('kept', 'Kept.epub', 'shelf');
  await resetApp(page);
  await openShelf(page);
  const refresh = page.getByTestId('drive-refresh-button');

  drive.before = () => ({ status: 500, reason: 'backendError' });
  await refresh.click();
  await expect(toast(page, 'Could not refresh the list. Something went wrong')).toBeVisible();
  await expect(cardTitles(page)).toHaveText(['Kept.epub']);
  drive.before = undefined;

  await page.context().setOffline(true);
  await refresh.click();
  await expect(toast(page, 'Could not refresh the list. You appear to be offline.')).toBeVisible();
  await expect(refresh).toBeEnabled();
  await page.context().setOffline(false);

  // An expired token is renewed on the way, without troubling the user twice.
  drive.validTokens.clear();
  drive.book('second', 'Second.epub', 'shelf');
  await refresh.click();
  await expect(cards(page)).toHaveCount(2);
  expect(signIn.attempts).toBe(2);

  // Signing in again is declined: the shelf offers it, and says so when that
  // is declined as well.
  drive.validTokens.clear();
  signIn.outcome = 'decline';
  await refresh.click();
  const reconnect = toast(page, 'Google Drive needs to be reconnected');
  await reconnect.getByTestId('toast-action').click();
  await expect(toast(page, 'Google Drive was not reconnected. Try again.')).toBeVisible();
  await expect(cards(page)).toHaveCount(2);

  signIn.outcome = 'grant';
  drive.book('third', 'Third.epub', 'shelf');
  await refresh.click();
  await expect(cards(page)).toHaveCount(3);
  expect(uncaught).toEqual([]);
});

test('imports run one at a time, and a failed one can be retried', async ({ page }) => {
  const shelf = new FakeDrive();
  shelf.book('first', 'first.epub', 'shelf', {
    body: await buildEpub('The First Import', 'Ada Marsh'),
    modifiedTime: '2026-02-02T00:00:00.000Z',
  });
  shelf.book('other', 'other.epub', 'shelf', { body: await buildEpub('The Other Import', 'Bo Lindqvist') });
  const { drive } = await startConnected(page, { id: 'shelf', name: 'Shelf', index: shelf.entries });
  drive.entries = shelf.entries;
  await resetApp(page);
  await openShelf(page);
  const importFirst = page.getByTestId('drive-import-first');
  const importOther = page.getByTestId('drive-import-other');

  drive.before = (url) =>
    url.searchParams.get('alt') === 'media' ? { status: 500, reason: 'backendError' } : undefined;
  await importFirst.click();
  await expect(toast(page, 'Failed to import "first.epub"')).toBeVisible();
  await expect(importFirst).toBeEnabled();
  await expect(importOther).toBeEnabled();

  // While the retry downloads, the other file can be looked at but not imported.
  const download = gate();
  drive.before = async (url) => {
    if (url.pathname.endsWith('/files/first')) await download.opened;
  };
  await importFirst.click();
  await expect(importOther).toBeDisabled();
  await page.getByTestId('drive-card-other').locator('h3').click();
  const preview = page.getByRole('dialog', { name: 'Preview' });
  await expect(preview).toContainText('The Other Import');
  const importFromPreview = preview.getByTestId('drive-preview-import');
  await expect(importFromPreview).toBeDisabled();

  download.open();
  await expect(toast(page, 'Imported "The First Import"')).toBeVisible();
  await expect(importFromPreview).toBeEnabled();
  await importFromPreview.click();
  await expect(toast(page, 'Imported "The Other Import"')).toBeVisible();
  await expect(preview).toBeHidden();
  await expect(cards(page).filter({ hasText: 'In library' })).toHaveCount(2);
  expect(drive.downloads).toEqual(['first', 'other']);
});
