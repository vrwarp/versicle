/**
 * Backup and restore beyond the happy path of test_journey_backup.spec.ts:
 * what a backup must bring back, what a bad file must NOT touch, and what a
 * half-failed restore leaves behind.
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import JSZip from 'jszip';
import * as Y from 'yjs';
import type { Page } from '@playwright/test';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  waitForReaderReady,
  waitForPersistedWrites,
  waitForCfiChange,
  currentCfi,
  navigateToChapter,
  openSettings,
  gotoSettingsTab,
  closeSettings,
  acceptConfirm,
  captureScreenshot,
} from './utils';

const here = path.dirname(fileURLToPath(import.meta.url));
const SECOND_BOOK = path.join(here, 'frankenstein.epub');

interface BackupFile {
  name: string;
  buffer: Buffer;
}

const cards = (page: Page) => page.locator('[data-testid^="book-card-"]');
const statusLine = (page: Page, text: string | RegExp) => page.getByRole('status').filter({ hasText: text });

async function openDataTab(page: Page) {
  await openSettings(page);
  await gotoSettingsTab(page, 'data');
}

async function exportBackup(page: Page, button: 'Full ZIP Export' | 'Quick JSON Export'): Promise<BackupFile> {
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: button }).click();
  const download = await downloading;
  return { name: download.suggestedFilename(), buffer: fs.readFileSync(await download.path()) };
}

/** Pick the file; the restore itself waits for the confirm dialog. */
async function chooseBackup(page: Page, { name, buffer }: BackupFile) {
  await page.getByTestId('backup-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
}

/** From the open Data tab: wipe, and wait for the empty app that comes back. */
async function clearAllData(page: Page) {
  await page.getByRole('button', { name: 'Clear All Data' }).click();
  await acceptConfirm(page);
  await expect(page.getByText('Your library is empty')).toBeVisible({ timeout: 30000 });
  await expect(cards(page)).toHaveCount(0);
  await closeSettings(page);
}

/** Whether any value in this origin's localStorage contains `text`. */
const localStorageHolds = (page: Page, text: string) =>
  page.evaluate((needle) => Object.values(localStorage).some((value) => String(value).includes(needle)), text);

test.describe('Backup and restore edges', () => {
  test.beforeEach(async ({ page }) => {
    await resetApp(page);
    await ensureLibraryWithBook(page);
  });

  test('notes, reading list, lexicon, position and theme all come back after Clear All Data', async ({ page }) => {
    const book = cards(page).first();
    const bookId = ((await book.getAttribute('data-testid')) ?? '').replace('book-card-', '');

    // A reading position and a note…
    await book.click();
    await waitForReaderReady(page, { locations: true });
    const start = await currentCfi(page);
    await navigateToChapter(page);
    await waitForCfiChange(page, start);
    const position = await currentCfi(page);
    await page.evaluate(
      ({ id, cfi }) => {
        const { useAnnotationStore } = window as unknown as {
          useAnnotationStore: { getState(): { add(annotation: Record<string, unknown>): string } };
        };
        useAnnotationStore.getState().add({
          bookId: id,
          cfiRange: cfi,
          text: 'Curiouser and curiouser',
          type: 'note',
          color: 'yellow',
          note: 'a note worth keeping',
        });
      },
      { id: bookId, cfi: position },
    );
    await waitForPersistedWrites(page);
    await page.getByTestId('reader-back-button').click();
    const progress = book.getByTestId('progress-container');
    await expect(progress).toBeVisible();
    const percent = await progress.getAttribute('aria-valuenow');
    expect(Number(percent)).toBeGreaterThan(0);

    // …a reading-list entry for a book that is not in the library…
    await openDataTab(page);
    await page.getByTestId('reading-list-csv-input').setInputFiles({
      name: 'list.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Title,Author,Exclusive Shelf\nMiddlemarch,George Eliot,to-read\n'),
    });
    await page.getByRole('button', { name: 'Return to Library' }).click();

    // …a pronunciation rule and a theme.
    await openSettings(page);
    await gotoSettingsTab(page, 'dictionary');
    await page.getByRole('button', { name: 'Manage Rules' }).click();
    await page.getByTestId('lexicon-add-rule-btn').click();
    await page.getByTestId('lexicon-input-original').fill('Rabbit');
    await page.getByTestId('lexicon-input-replacement').fill('Bunny');
    await page.getByTestId('lexicon-save-rule-btn').click();
    await expect(page.getByTestId('lexicon-rule-original')).toHaveText('Rabbit');
    await page.getByTestId('lexicon-close-btn').click();
    await gotoSettingsTab(page, 'general');
    await page.getByRole('button', { name: 'Select Dark theme' }).click();
    const html = page.locator('html');
    await expect(html).toHaveClass(/\bdark\b/);

    await gotoSettingsTab(page, 'data');
    const backup = await exportBackup(page, 'Full ZIP Export');
    expect(backup.name).toMatch(/^versicle_backup_full_\d{4}-\d{2}-\d{2}\.zip$/);

    await clearAllData(page);
    await expect(html).not.toHaveClass(/\bdark\b/);

    await openDataTab(page);
    await chooseBackup(page, backup);
    await acceptConfirm(page);
    await expect(cards(page)).toHaveCount(1, { timeout: 30000 });
    await closeSettings(page);

    // The wipe gave this device a new id; its theme still comes back.
    await expect(html).toHaveClass(/\bdark\b/);
    await expect(progress).toHaveAttribute('aria-valuenow', percent ?? '');
    await captureScreenshot(page, 'backup_restore_after_clear');

    await openSettings(page);
    await gotoSettingsTab(page, 'dictionary');
    await page.getByRole('button', { name: 'Manage Rules' }).click();
    await expect(page.getByTestId('lexicon-rule-original')).toHaveText('Rabbit');
    await page.getByTestId('lexicon-close-btn').click();
    await gotoSettingsTab(page, 'data');
    await page.getByRole('button', { name: 'View List' }).click();
    await expect(page.getByText('Middlemarch').first()).toBeVisible();

    await page.goto('/notes');
    await expect(page.getByText('a note worth keeping').first()).toBeVisible();

    // The app is usable: the restored file opens where reading stopped.
    await page.goto('/');
    await book.click();
    await waitForReaderReady(page);
    await expect.poll(() => currentCfi(page)).not.toBe(start);
  });

  test('a file that cannot be restored says why and leaves the library alone', async ({ page }) => {
    await openDataTab(page);
    const full = await exportBackup(page, 'Full ZIP Export');
    const archive = await JSZip.loadAsync(full.buffer);
    const manifest = JSON.parse((await archive.file('manifest.json')?.async('string')) ?? '') as Record<string, unknown>;
    const json = (value: unknown) => Buffer.from(JSON.stringify(value));

    const newerLibrary = new Y.Doc();
    newerLibrary.getMap('library').set('__schemaVersion', 9999);
    const newerSnapshot = Buffer.from(Y.encodeStateAsUpdate(newerLibrary)).toString('base64');

    // Book files are stored uncompressed: one flipped byte inside the EPUB
    // unpacks without complaint unless the checksums are verified.
    const damaged = Buffer.from(full.buffer);
    damaged[damaged.indexOf('.epub') + 5000] ^= 0xff;

    // Neighbouring cases expect different messages, so each wait sees its own.
    const cases: (BackupFile & { says: RegExp })[] = [
      { name: 'cut.json', buffer: json(manifest).subarray(0, 400), says: /damaged or incomplete/ },
      { name: 'package.json', buffer: json({ name: 'something-else' }), says: /not a Versicle backup/ },
      { name: 'future.json', buffer: json({ ...manifest, version: 4 }), says: /newer version of Versicle \(backup format 4\)/ },
      {
        name: 'future-library.json',
        buffer: json({ ...manifest, yjsSnapshot: newerSnapshot }),
        says: /newer version of Versicle \(library format 9999\)/,
      },
      { name: 'text.zip', buffer: Buffer.from('this is not an archive'), says: /damaged or incomplete/ },
      { name: 'notes.txt', buffer: Buffer.from('hello'), says: /Unsupported file format/ },
      { name: 'damaged.zip', buffer: damaged, says: /damaged or incomplete/ },
    ];
    for (const { says, ...file } of cases) {
      await test.step(file.name, async () => {
        await chooseBackup(page, file);
        await acceptConfirm(page);
        await expect(statusLine(page, says)).toContainText('Restore failed');
        await expect(page.getByRole('button', { name: 'Restore Backup' })).toBeEnabled();
      });
    }
    await captureScreenshot(page, 'backup_restore_rejected');

    // Nothing was replaced: the same book is there after a reload, and its file still opens.
    await closeSettings(page);
    await page.reload();
    await expect(cards(page)).toHaveCount(1);
    await cards(page).first().click();
    await waitForReaderReady(page);
  });

  test('cancel changes nothing; the same file can be picked again and then replaces the library', async ({ page }) => {
    await openDataTab(page);
    const backup = await exportBackup(page, 'Quick JSON Export');
    expect(backup.name).toMatch(/^versicle_backup_light_\d{4}-\d{2}-\d{2}\.json\.gz$/);
    await expect(statusLine(page, 'Metadata export complete.')).toBeVisible();
    await closeSettings(page);

    await page.getByTestId('hidden-file-input').setInputFiles(SECOND_BOOK);
    await expect(cards(page)).toHaveCount(2, { timeout: 30000 });
    await waitForPersistedWrites(page);

    await openDataTab(page);
    await chooseBackup(page, backup);
    await page.getByTestId('confirm-dialog-cancel').click();
    await expect(page.getByTestId('confirm-dialog')).toBeHidden();
    await expect(statusLine(page, /Restore/)).toHaveCount(0);
    await expect(cards(page)).toHaveCount(2);

    await chooseBackup(page, backup);
    await acceptConfirm(page);
    await expect(cards(page)).toHaveCount(1, { timeout: 30000 });

    // The replaced library stays reachable from Recovery.
    await gotoSettingsTab(page, 'recovery');
    await expect(page.getByText('pre-restore').first()).toBeVisible();
    await closeSettings(page);

    // A light backup carries no files; the one already here is kept.
    await cards(page).first().click();
    await waitForReaderReady(page);
  });

  test('a full backup is made once per double-click and restores without one of its book files', async ({ page }) => {
    await openDataTab(page);
    let downloads = 0;
    page.on('download', () => downloads++);
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Full ZIP Export' }).dblclick();
    const download = await downloading;
    await expect(statusLine(page, 'Full backup complete.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Full ZIP Export' })).toBeEnabled();
    expect(downloads).toBe(1);

    const archive = await JSZip.loadAsync(fs.readFileSync(await download.path()));
    const [bookFile] = Object.keys(archive.files).filter((name) => name.endsWith('.epub'));
    archive.remove(bookFile);
    const buffer = await archive.generateAsync({ type: 'nodebuffer' });

    await clearAllData(page);
    await openDataTab(page);
    await chooseBackup(page, { name: 'BACKUP.ZIP', buffer }); // upper case, as some file managers save it
    await acceptConfirm(page);
    await expect(cards(page)).toHaveCount(1, { timeout: 30000 });
    await closeSettings(page);

    // The book is listed and offers to have its file added back.
    const card = cards(page).first();
    await expect(card.getByTestId('book-title')).toContainText("Alice's Adventures in Wonderland");
    await card.hover();
    await card.getByTestId('book-context-menu-trigger').click();
    await expect(page.getByTestId('menu-restore')).toBeVisible();
    await expect(page.getByTestId('menu-offload')).toHaveCount(0);
  });

  test('a restore that runs out of space puts the previous library back and says so', async ({ page }) => {
    await openDataTab(page);
    const backup = await exportBackup(page, 'Full ZIP Export');
    await closeSettings(page);
    await page.getByTestId('hidden-file-input').setInputFiles(SECOND_BOOK);
    await expect(cards(page)).toHaveCount(2, { timeout: 30000 });
    await waitForPersistedWrites(page);

    // Fails only the book files, which are written after the library was replaced.
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
        if (this.name === 'static_resources') throw new DOMException('Out of space.', 'QuotaExceededError');
        return key === undefined ? put.call(this, value) : put.call(this, value, key);
      };
    });
    await openDataTab(page);
    await chooseBackup(page, backup);
    await acceptConfirm(page);

    // The rollback reloads the page; the explanation has to survive that.
    await expect(page.getByTestId('toast').filter({ hasText: 'Your previous library was put back.' })).toBeVisible({
      timeout: 30000,
    });
    await expect(cards(page)).toHaveCount(2);
    await captureScreenshot(page, 'backup_restore_rolled_back');
  });

  test('Clear All Data also removes a saved speech API key', async ({ page }) => {
    const secret = 'sk-e2e-must-not-survive';
    await openSettings(page);
    await gotoSettingsTab(page, 'tts');
    await page.getByTestId('tts-provider-select').click();
    await page.getByRole('option', { name: /OpenAI/ }).click();
    const key = page.locator('#tts-openai-key');
    await key.fill(secret);
    await key.blur();
    await expect.poll(() => localStorageHolds(page, secret)).toBe(true);

    await gotoSettingsTab(page, 'data');
    await clearAllData(page);

    expect(await localStorageHolds(page, secret)).toBe(false);
    await openSettings(page);
    await gotoSettingsTab(page, 'tts');
    await expect(page.locator('#tts-openai-key')).toHaveCount(0);
  });
});
