import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { zipSync } from 'fflate';
import type { Page } from '@playwright/test';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  openSettings,
  gotoSettingsTab,
  acceptConfirm,
  captureScreenshot,
  waitForPersistedWrites,
} from './utils';

const here = path.dirname(fileURLToPath(import.meta.url));

async function openDataTab(page: Page) {
  await openSettings(page);
  await gotoSettingsTab(page, 'data');
}

/** Overwrite one stored record of the only book, straight in IndexedDB. */
async function damageBook(page: Page, damage: 'strip-cover' | 'corrupt-file') {
  await page.evaluate(async (kind) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('EpubLibraryDB');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    // A book stored without a cover also says so in the boot-time book index.
    const storeNames =
      kind === 'strip-cover' ? ['static_manifests', 'cache_book_index'] : ['static_resources'];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeNames, 'readwrite');
      for (const storeName of storeNames) {
        const store = tx.objectStore(storeName);
        const all = store.getAll();
        all.onsuccess = () => {
          for (const row of all.result) {
            if (storeName === 'static_manifests') delete row.coverBlob;
            if (storeName === 'cache_book_index') row.hasCover = false;
            if (storeName === 'static_resources') row.epubBlob = new ArrayBuffer(10);
            store.put(row);
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, damage);
}

test.describe('Data management and General settings', () => {
  test.beforeEach(async ({ page }) => {
    await resetApp(page);
    await ensureLibraryWithBook(page);
  });

  test('storage summary shows real usage and a healthy database is reported', async ({ page }) => {
    await openDataTab(page);

    // Playwright's WebKit has no StorageManager; the line is left out there.
    const measurable = await page.evaluate(() => 'storage' in navigator);
    const usage = page.getByTestId('storage-usage-summary');
    if (!measurable) await expect(usage).toHaveCount(0);
    else await expect(usage).toHaveText(
      /^Storage used: (?!0 )[\d.,]+ (byte|kB|MB|GB) of [\d.,]+ (byte|kB|MB|GB|TB) \((less than )?\d+%\)$/,
    );

    const repair = page.getByRole('button', { name: 'Check & Repair Database' });
    await repair.click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Database is healthy. No orphans found.' }),
    ).toBeVisible();
    await expect(repair).toBeEnabled();
    await captureScreenshot(page, 'data_management_healthy');
  });

  test('a book whose file cannot be processed is reported, not called complete', async ({ page }) => {
    await waitForPersistedWrites(page);
    await page.evaluate(() => localStorage.setItem('versicle.coverBackfill.v2', '1'));
    await damageBook(page, 'corrupt-file');
    await damageBook(page, 'strip-cover');
    await page.reload();
    await expect(page.locator('[data-testid^="book-card-"]').first()).toBeVisible();
    await openDataTab(page);

    await page.getByTestId('rescan-covers-button').click();
    await expect(page.getByTestId('rescan-covers-result')).toHaveText(
      'Found 0 covers for 1 book without one. 1 book could not be checked.',
    );

    const regenerate = page.getByRole('button', { name: 'Regenerate All Metadata' });
    await regenerate.click();
    await acceptConfirm(page);
    await expect(
      page.getByRole('status').filter({ hasText: 'Regeneration complete' }),
    ).toHaveText('Regeneration complete. 1 book could not be regenerated.');
    await expect(regenerate).toBeEnabled();
    await captureScreenshot(page, 'data_management_failures');
  });

  test('regenerating a sound library completes and re-enables the button', async ({ page }) => {
    await openDataTab(page);
    await page.getByRole('button', { name: 'Regenerate All Metadata' }).click();
    await acceptConfirm(page);
    await expect(page.getByText('Regeneration complete.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Regenerate All Metadata' })).toBeEnabled();
  });

  test('reading list CSV: unrelated file is refused, one entry imports and exports', async ({ page }) => {
    await openDataTab(page);
    const input = page.getByTestId('reading-list-csv-input');

    await input.setInputFiles({
      name: 'bank.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('date,amount\n2024-01-01,12\n'),
    });
    await expect(page.getByText('Failed to import CSV.')).toBeVisible();
    await expect(page.getByText('Importing Reading List')).toBeHidden();

    await input.setInputFiles({
      name: 'list.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Title,Author,Exclusive Shelf\nMiddlemarch,George Eliot,to-read\n'),
    });
    await expect(page.getByText('Successfully imported 1 entry.')).toBeVisible();
    await page.getByRole('button', { name: 'Return to Library' }).click();

    await openDataTab(page);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export to CSV' }).click();
    const file = await (await download).path();
    const csv = fs.readFileSync(file, 'utf8');
    expect(csv).toContain('Middlemarch,George Eliot');
    expect(csv).not.toContain('Unknown Title');
  });

  test('Clear All Data does nothing on cancel and empties the library on confirm', async ({ page }) => {
    await openDataTab(page);
    const clear = page.getByRole('button', { name: 'Clear All Data' });
    await clear.click();
    await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('confirm-dialog')).toBeHidden();
    await expect(clear).toBeEnabled();

    await clear.click();
    await acceptConfirm(page);
    // The wipe reloads the app.
    await expect(page.getByRole('button', { name: 'Load Demo Book' })).toBeVisible({ timeout: 30000 });
    await expect(page.locator('[data-testid^="book-card-"]')).toHaveCount(0);
  });

  test('Clear All Data asks for the other tab to be closed when one holds the library open', async ({ page, context }) => {
    const other = await context.newPage();
    // A tab that never lets go: frozen in the background, it does not answer
    // the browser's request to release the database.
    await other.goto('/');
    await expect(other.getByTestId('header-settings-button')).toBeVisible({ timeout: 30000 });
    await other.evaluate(() => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('versicle-yjs');
      open.onsuccess = () => {
        (window as unknown as { __held: IDBDatabase }).__held = open.result;
        resolve();
      };
      open.onerror = () => reject(open.error);
    }));

    await openDataTab(page);
    await page.getByRole('button', { name: 'Clear All Data' }).click();
    await acceptConfirm(page);
    const blocked = page.getByTestId('toast').filter({ hasText: 'open in another tab' });
    await expect(blocked).toBeVisible({ timeout: 30000 });
    // It lies over the button on a phone.
    await blocked.getByRole('button', { name: 'Dismiss notification' }).click();

    // With the other tab gone, trying again finishes the job.
    await other.close();
    await page.getByRole('button', { name: 'Clear All Data' }).click();
    await acceptConfirm(page);
    await expect(page.getByRole('button', { name: 'Load Demo Book' })).toBeVisible({ timeout: 30000 });
  });

  test('a ZIP archive imported from General settings adds its book', async ({ page }) => {
    const zip = zipSync({
      'frankenstein.epub': new Uint8Array(fs.readFileSync(path.join(here, 'frankenstein.epub'))),
    });
    await openSettings(page);
    await gotoSettingsTab(page, 'general');
    await page.getByTestId('zip-import-input').setInputFiles({
      name: 'books.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zip),
    });

    await expect(page.getByTestId('batch-import-summary')).toContainText(
      'Import complete: 1 imported, 0 duplicates skipped, 0 failed',
      { timeout: 30000 },
    );
    await expect(page.locator('[data-testid^="book-card-"]')).toHaveCount(2);
  });
});
