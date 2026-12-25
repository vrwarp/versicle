import * as fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Download, Locator, Page } from '@playwright/test';
import * as Y from 'yjs';
import {
  test,
  expect,
  acceptConfirm,
  captureScreenshot,
  closeSettings,
  currentCfi,
  ensureLibraryWithBook,
  gotoSettingsTab,
  openSettings,
  resetApp,
  waitForCfiChange,
  waitForPersistedWrites,
  waitForReaderReady,
} from './utils';

const ALICE = "Alice's Adventures in Wonderland";

const bookCards = (page: Page): Locator => page.locator('[data-testid^="book-card-"]');

async function openRecovery(page: Page) {
  await openSettings(page);
  await gotoSettingsTab(page, 'recovery');
  await expect(page.getByRole('heading', { name: 'Disaster Recovery' })).toBeVisible();
}

/** Take a snapshot from Settings → Recovery; leaves Settings open there. */
async function createSnapshot(page: Page) {
  await openRecovery(page);
  // A second session may already have an automatic checkpoint from startup.
  const inspect = page.getByRole('button', { name: 'Inspect' });
  await expect(page.getByText('No checkpoints available.').or(inspect.first())).toBeVisible();
  const automatic = await inspect.count();
  await page.getByRole('button', { name: 'Create Snapshot' }).click();
  await expect(inspect).toHaveCount(automatic + 1);
}

/** Open the newest snapshot's restore preview; the list puts it first. */
async function inspectSnapshot(page: Page) {
  await page.getByRole('button', { name: 'Inspect' }).first().click();
  await expect(page.getByRole('heading', { name: 'Checkpoint Inspection' })).toBeVisible();
}

/** Expand one store of the restore preview and return its list of changes. */
async function expandStore(page: Page, store: string): Promise<Locator> {
  await page.getByRole('button', { name: new RegExp(`^${store}:`, 'i') }).click();
  return page.locator(`#diff-section-${store}`);
}

async function readRecoveryFile(download: Download): Promise<Record<string, unknown>> {
  const bytes = fs.readFileSync(await download.path());
  const json = download.suggestedFilename().endsWith('.gz') ? gunzipSync(bytes) : bytes;
  return JSON.parse(json.toString('utf8')) as Record<string, unknown>;
}

async function deleteOnlyBook(page: Page) {
  await bookCards(page).first().hover();
  await page.getByTestId('book-context-menu-trigger').click();
  await page.getByTestId('menu-delete').click();
  await page.getByTestId('confirm-delete').click();
  await expect(page.getByText('Your library is empty')).toBeVisible();
}

test('recovery flow', async ({ page }) => {
  await resetApp(page);
  await createSnapshot(page);

  await expect(page.getByText('manual', { exact: true })).toBeVisible();
  await inspectSnapshot(page);

  // Nothing has been restored yet: backing out returns to the list.
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Inspect' })).toHaveCount(1);
});

test('a restore brings back the deleted book and the earlier theme', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await createSnapshot(page);

  // Everything below happens after the snapshot.
  await gotoSettingsTab(page, 'general');
  await page.getByRole('button', { name: 'Select Dark theme' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await closeSettings(page);
  await deleteOnlyBook(page);

  await openRecovery(page);
  await inspectSnapshot(page);
  const changes = await expandStore(page, 'library');
  await expect(changes.getByText('To Be Recovered (Added) (1)')).toBeVisible();
  await expect(changes).toContainText(ALICE);
  await captureScreenshot(page, 'recovery_restore_preview');

  await page.getByRole('button', { name: 'Confirm Restore' }).click();

  // The app reloads itself into the restored library.
  await expect(bookCards(page)).toHaveCount(1, { timeout: 20000 });
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  await closeSettings(page);
  await expect(page.getByText(ALICE).first()).toBeVisible();

  await page.reload();
  await expect(page.getByText(ALICE).first()).toBeVisible();
  await expect(page.locator('html')).not.toHaveClass(/dark/);
});

test('the restore preview names a newer book that would be lost', async ({ page }) => {
  await resetApp(page);
  await createSnapshot(page);
  await closeSettings(page);
  await ensureLibraryWithBook(page);

  await openRecovery(page);
  await inspectSnapshot(page);
  const changes = await expandStore(page, 'library');
  await expect(changes.getByText('To Be Lost (Removed) (1)')).toBeVisible();
  await expect(changes).toContainText(ALICE);

  await page.getByRole('button', { name: 'Cancel' }).click();
  await closeSettings(page);
  await expect(bookCards(page)).toHaveCount(1);
});

test('a snapshot inspected right away shows no changes', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);

  // Read in a second session, so the library is written by two Yjs clients.
  await waitForPersistedWrites(page);
  await page.reload();
  await bookCards(page).first().click();
  await waitForReaderReady(page);
  const before = await currentCfi(page);
  await page.evaluate(() => window.__versicleTest?.reader.next());
  await waitForCfiChange(page, before);
  await waitForPersistedWrites(page);
  await page.goto('/');

  await createSnapshot(page);
  await inspectSnapshot(page);

  const preview = page.getByRole('dialog');
  for (const store of ['Library', 'Progress']) {
    await expect(preview.getByText(store, { exact: true }).locator('..')).toContainText('No changes');
  }
  await expect(page.getByRole('button', { name: /: \d+ added, \d+ removed, \d+ modified$/ })).toHaveCount(0);
});

test('a restore that fails says so and leaves the library alone', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await createSnapshot(page);
  await inspectSnapshot(page);

  // The snapshot disappears while its preview is open (pruned by another tab).
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('EpubLibraryDB');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('checkpoints', 'readwrite');
          tx.objectStore('checkpoints').clear();
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.getByRole('button', { name: 'Confirm Restore' }).click();

  await expect(page.getByRole('alert').filter({ hasText: 'Restore failed.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm Restore' })).toBeEnabled();
  await captureScreenshot(page, 'recovery_restore_failed');

  await page.reload();
  await expect(bookCards(page)).toHaveCount(1);
});

test('the raw recovery tool saves everything, not only the book list', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await openSettings(page);
  await gotoSettingsTab(page, 'general');
  await page.getByRole('button', { name: 'Select Dark theme' }).click();
  await closeSettings(page);
  await bookCards(page).first().click();
  await waitForReaderReady(page);
  const before = await currentCfi(page);
  await page.evaluate(() => window.__versicleTest?.reader.next());
  await waitForCfiChange(page, before);
  await waitForPersistedWrites(page);
  await page.goto('/');

  await openRecovery(page);
  await page.getByRole('button', { name: 'Open Data Recovery Tool' }).click();
  await page.getByRole('button', { name: 'Load Data' }).click();
  await expect(page.getByRole('button', { name: 'Reload Data' })).toBeVisible();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON' }).click();
  const saved = await readRecoveryFile(await downloading);

  const library = saved['library'] as { books: Record<string, { title: string }> };
  const [bookId] = Object.keys(library.books);
  expect(library.books[bookId].title).toBe(ALICE);

  const reading = saved['progress'] as {
    progress: Record<string, Record<string, { currentCfi?: string }>>;
  };
  const positions = Object.values(reading.progress[bookId]);
  expect(positions.some((position) => position.currentCfi?.startsWith('epubcfi('))).toBe(true);

  const preferences = Object.entries(saved).find(([root]) => root.startsWith('preferences'));
  // Preferences are kept per device, under this device's id.
  expect(Object.values(preferences?.[1] ?? {})).toEqual([expect.objectContaining({ currentTheme: 'dark' })]);
});

test.describe('a page that crashes', () => {
  // The worker would serve the reader from its cache and the page would load.
  test.use({ serviceWorkers: 'block' });

  test('the library stays reachable, by button and by the browser back button', async ({ page }) => {
    await page.route('**/assets/ReaderShell-*.js', (route) => route.abort());
    // The one automatic reload a failed chunk gets (src/lib/chunkReload.ts) is
    // already spent, so the page stays and shows the error.
    await page.addInitScript(() => {
      sessionStorage.setItem('versicle:chunk-reload-at', String(Date.now()));
    });
    await resetApp(page);
    await ensureLibraryWithBook(page);

    await bookCards(page).first().click();
    const crashed = page.getByRole('heading', { name: 'This page could not be loaded' });
    await expect(crashed).toBeVisible({ timeout: 20000 });
    await captureScreenshot(page, 'recovery_page_crashed');

    // The error belongs to the page that failed, not to the one gone back to.
    await page.goBack();
    await expect(page.getByTestId('library-view')).toBeVisible();
    await expect(crashed).toHaveCount(0);

    await bookCards(page).first().click();
    await expect(crashed).toBeVisible({ timeout: 20000 });
    await page.getByRole('link', { name: 'Go to library' }).click();
    await expect(bookCards(page)).toHaveCount(1);
    expect(new URL(page.url()).pathname).toBe('/');
  });
});

test('safe mode: save the data, try again, or reset', async ({ page }) => {
  // The database refuses to open while the flag is set.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('e2e-fail-db') !== '1') return;
    const real = window.indexedDB;
    const originalOpen = real.open.bind(real);
    real.open = (name: string, version?: number) => {
      if (name === 'EpubLibraryDB') throw new Error('Simulated DB Failure');
      return originalOpen(name, version);
    };
    // WebKit hands out a fresh wrapper per read (see test_safe_mode.spec.ts).
    Object.defineProperty(window, 'indexedDB', { configurable: true, get: () => real });
  });
  const setDbFailing = (failing: boolean) =>
    page.evaluate((on) => sessionStorage.setItem('e2e-fail-db', on ? '1' : '0'), failing);
  const safeMode = page.getByRole('heading', { name: 'Safe Mode' });

  await resetApp(page);
  await ensureLibraryWithBook(page);
  await waitForPersistedWrites(page);
  await setDbFailing(true);
  await page.reload();
  await expect(safeMode).toBeVisible({ timeout: 20000 });

  // The library's own data can still be saved from here.
  await page.getByRole('button', { name: 'Open Recovery Tool' }).click();
  await page.getByRole('button', { name: 'Load Data' }).click();
  await expect(page.getByRole('button', { name: 'Reload Data' })).toBeVisible();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON' }).click();
  expect(JSON.stringify(await readRecoveryFile(await downloading))).toContain(ALICE);
  await captureScreenshot(page, 'recovery_safe_mode_tool');
  await page.getByRole('button', { name: 'Back to Safe Mode' }).click();

  // Backing out of the reset keeps everything.
  await page.getByRole('button', { name: 'Reset Database' }).click();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(safeMode).toBeVisible();

  await setDbFailing(false);
  await page.getByRole('button', { name: 'Try Again' }).click();
  await expect(bookCards(page)).toHaveCount(1, { timeout: 20000 });

  await setDbFailing(true);
  await page.reload();
  await expect(safeMode).toBeVisible({ timeout: 20000 });
  await setDbFailing(false);
  await page.getByRole('button', { name: 'Reset Database' }).click();
  await acceptConfirm(page);
  await expect(page.getByText('Your library is empty')).toBeVisible({ timeout: 20000 });
});

test('a library from a newer version locks the app, also for the keyboard', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await waitForPersistedWrites(page);

  // What another device on a newer version would have synced here. The highest
  // client id wins the key over the version this device wrote.
  const newer = new Y.Doc();
  newer.clientID = 0xffffffff;
  newer.getMap('library').set('__schemaVersion', 999);
  newer.getMap('meta').set('schemaVersion', 999);
  const update = Array.from(Y.encodeStateAsUpdate(newer));
  await page.evaluate(async (bytes) => {
    await window.__versicleTest?.disconnectYjs();
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('versicle-yjs');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction('updates', 'readwrite');
        tx.objectStore('updates').add(new Uint8Array(bytes));
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  }, update);
  await page.reload();

  const lock = page.getByRole('alertdialog', { name: 'Update Required' });
  await expect(lock).toBeVisible({ timeout: 20000 });
  await captureScreenshot(page, 'recovery_obsolete_lock');

  // Tab must not walk into the library behind the lock.
  for (let press = 0; press < 5; press++) {
    await page.keyboard.press('Tab');
    const behindTheLock = await page.evaluate(
      () => document.getElementById('root')?.contains(document.activeElement) ?? false,
    );
    expect(behindTheLock).toBe(false);
  }

  // The server has no newer build in this test: the button must say so. (Only
  // once the first install is over: a worker still installing IS an update.)
  await page.waitForFunction(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return !!registration?.active && !registration.installing && !registration.waiting;
  });
  await page.getByTestId('obsolete-lock-update-button').click();
  await expect(lock.getByRole('status')).toContainText('No newer version is available yet');
  await expect(page.getByTestId('obsolete-lock-update-button')).toBeEnabled();
});
