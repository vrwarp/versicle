/**
 * Batch import journeys: several files at once, ZIP archives and folders
 * (Settings > General > Advanced Import), and what the outcome summary tells
 * the reader about files that were imported, already there, or unreadable.
 */
import { test, expect, resetApp, waitForReaderReady, waitForPersistedWrites, openSettings, gotoSettingsTab, captureScreenshot, closeSettings,
} from './utils';
import type { Locator, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import JSZip from 'jszip';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface Upload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** A small, valid EPUB with one chapter. */
async function epubBytes(title: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>' +
      '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:batch-import:${title.toLowerCase().replace(/\W+/g, '-')}</dc:identifier>
    <dc:title>${title}</dc:title><dc:creator>Batch Tester</dc:creator><dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`,
  );
  zip.file(
    'OEBPS/nav.xhtml',
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>' +
      `<body><nav epub:type="toc"><ol><li><a href="c1.xhtml">${title}, chapter one</a></li></ol></nav></body></html>`,
  );
  zip.file(
    'OEBPS/c1.xhtml',
    `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}, chapter one</h1>` +
      `<p>The opening lines of ${title}. They are short, and they end here.</p></body></html>`,
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function epub(name: string, title: string): Promise<Upload> {
  return { name, mimeType: 'application/epub+zip', buffer: await epubBytes(title) };
}

async function archive(name: string, entries: Record<string, Buffer | string>): Promise<Upload> {
  const zip = new JSZip();
  for (const [entry, content] of Object.entries(entries)) zip.file(entry, content);
  return { name, mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}

/** What Finder leaves next to a file it copied: not a book, whatever its name ends in. */
const APPLE_DOUBLE = Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00]);

const NO_BOOKS = 'No EPUB books were found there. Choose a folder or ZIP archive that contains .epub files.';

const bookCards = (page: Page): Locator => page.locator("[data-testid^='book-card-']");
const bookCard = (page: Page, title: string): Locator => bookCards(page).filter({ hasText: title });
const summaryOf = (page: Page): Locator => page.getByTestId('batch-import-summary');

async function expectSummary(page: Page, imported: number, skipped: number, failed: number): Promise<Locator> {
  const summary = summaryOf(page);
  await expect(summary.getByRole('status')).toHaveText(
    `${imported === 0 ? 'No books imported' : `Import complete: ${imported} imported`}, ${skipped} ${skipped === 1 ? 'duplicate' : 'duplicates'} skipped, ${failed} failed`,
    { timeout: 45000 },
  );
  return summary;
}

/** Every state the import's progress bars are rendered in from here on, in order. */
function recordProgressBars(page: Page) {
  return page.evaluateHandle(() => {
    const seen: { bar: string; value: number; status: string }[] = [];
    const last = new Map<string, string>();
    new MutationObserver(() => {
      for (const el of document.querySelectorAll('[role="progressbar"]')) {
        const bar = el.getAttribute('aria-label') ?? '';
        if (!/^(Import|Upload) progress$/.test(bar)) continue;
        const sample = { bar, value: Number(el.getAttribute('aria-valuenow')), status: el.previousElementSibling?.textContent ?? '' };
        const key = JSON.stringify(sample);
        if (last.get(bar) === key) continue;
        last.set(bar, key);
        seen.push(sample);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    return seen;
  });
}

/** Pick files under Settings > General > Advanced Import. */
async function pickInSettings(page: Page, input: 'zip-import-input' | 'folder-import-input', files: Upload | string) {
  await openSettings(page);
  await gotoSettingsTab(page, 'general');
  await expect(page.getByRole('heading', { name: 'Advanced Import' })).toBeVisible();
  await page.getByTestId(input).setInputFiles(files);
}

/** The same, for a pick with books in it: Settings closes, so that the shelf shows the import. */
async function importFromSettings(page: Page, input: 'zip-import-input' | 'folder-import-input', files: Upload | string) {
  await pickInSettings(page, input, files);
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('Batch import: a multi-file pick imports the good books and names each file it could not read', async ({ page }) => {
  await resetApp(page);
  const whole = await epubBytes('Half A Book');
  await page.getByTestId('file-upload-input').setInputFiles([
    await epub('alpha.epub', 'Alpha Voyage'),
    // Text saved with an .epub name, and a download that stopped half way.
    { name: 'renamed-notes.epub', mimeType: 'application/epub+zip', buffer: Buffer.from('These are only notes.') },
    { name: 'cut-off.epub', mimeType: 'application/epub+zip', buffer: whole.subarray(0, whole.length >> 1) },
    await epub('beta.epub', 'Beta Harbor'),
  ]);

  const summary = await expectSummary(page, 2, 0, 2);
  await expect(summary.getByRole('listitem').filter({ hasText: 'renamed-notes.epub' })).toBeVisible();
  const cutOff = summary.getByRole('listitem').filter({ hasText: 'cut-off.epub' });
  await expect(cutOff).toBeVisible();
  // The reason is for the reader of the summary, not for a developer.
  await expect(cutOff).not.toContainText(/jszip|https?:|central directory/i);
  await expect(bookCard(page, 'Alpha Voyage')).toHaveCount(1);
  await expect(bookCard(page, 'Beta Harbor')).toHaveCount(1);
  await expect(bookCards(page)).toHaveCount(2);
  await captureScreenshot(page, 'batch_import_1_summary_with_failures');

  // Dismissing the summary leaves no trace of the failures on the shelf.
  await summary.getByRole('button', { name: 'Dismiss import summary' }).click();
  await expect(summaryOf(page)).toHaveCount(0);
  await expect(page.getByText('Failed to import book.')).toHaveCount(0);

  // The failures did not block the queue: the next import runs.
  await page.getByTestId('hidden-file-input').setInputFiles(await epub('gamma.epub', 'Gamma Lantern'));
  await expect(bookCard(page, 'Gamma Lantern')).toHaveCount(1, { timeout: 30000 });
});

test('Batch import: the progress bar only moves forward and names the file it is on', async ({ page }) => {
  await resetApp(page);
  const batch = await recordProgressBars(page);
  await page.getByTestId('file-upload-input').setInputFiles([
    await epub('alpha.epub', 'Alpha Voyage'),
    await epub('beta.epub', 'Beta Harbor'),
    await epub('gamma.epub', 'Gamma Lantern'),
  ]);
  await expectSummary(page, 3, 0, 0);

  const seen = (await batch.jsonValue()).filter((s) => s.bar === 'Import progress' && s.status !== 'Starting import...');
  const values = seen.map((s) => s.value);
  expect(values.length).toBeGreaterThan(2);
  expect(values).toEqual([...values].sort((a, b) => a - b));
  expect(values.at(-1)).toBeGreaterThan(66);
  expect([...new Set(seen.map((s) => s.status))]).toEqual([
    'Importing 1 of 3: alpha.epub',
    'Importing 2 of 3: beta.epub',
    'Importing 3 of 3: gamma.epub',
  ]);

  // A single book has no archive to take apart: one bar, about the book.
  const single = await recordProgressBars(page);
  await page.getByTestId('hidden-file-input').setInputFiles(await epub('delta.epub', 'Delta Bridge'));
  await expect(bookCard(page, 'Delta Bridge')).toHaveCount(1, { timeout: 30000 });
  await expect(page.getByTestId('header-add-button')).toBeEnabled();
  expect([...new Set((await single.jsonValue()).map((s) => s.bar))]).toEqual(['Import progress']);
});

test('Batch import: a ZIP with nested folders imports its books and nothing else', async ({ page }) => {
  await resetApp(page);
  await importFromSettings(
    page,
    'zip-import-input',
    await archive('shelf.zip', {
      'Shelf/One/deep-one.epub': await epubBytes('Deep One'),
      'Shelf/Two/Inner/DEEP-TWO.EPUB': await epubBytes('Deep Two'),
      'Shelf/One/cover.jpg': 'not a picture',
      'Shelf/readme.txt': 'About this shelf',
      // Finder's own ZIPs keep these apart; other tools leave them next to the book.
      '__MACOSX/Shelf/One/._deep-one.epub': APPLE_DOUBLE,
      'Shelf/One/._deep-one.epub': APPLE_DOUBLE,
    }),
  );

  await expectSummary(page, 2, 0, 0);
  await expect(bookCard(page, 'Deep One')).toHaveCount(1);
  await expect(bookCard(page, 'Deep Two')).toHaveCount(1);
  await expect(bookCards(page)).toHaveCount(2);
  await captureScreenshot(page, 'batch_import_2_zip');

  // The books are stored, and can be read, after a restart.
  await waitForPersistedWrites(page);
  await page.reload();
  await expect(bookCards(page)).toHaveCount(2, { timeout: 30000 });
  await expect(summaryOf(page)).toHaveCount(0);
  await expect(page.getByTestId('ghost-book-overlay')).toHaveCount(0);
  await bookCard(page, 'Deep Two').click();
  await waitForReaderReady(page);
});

test('Batch import: a ZIP that holds no books says so', async ({ page }) => {
  await resetApp(page);
  await importFromSettings(page, 'zip-import-input', await archive('photos.zip', { 'holiday/beach.jpg': 'not a picture' }));

  const summary = await expectSummary(page, 0, 0, 1);
  await expect(summary.getByRole('listitem').filter({ hasText: 'photos.zip' })).toContainText(/no epub/i);
});

test('Batch import: a folder imports its books and does not report the other files as failures', async ({ page }, testInfo) => {
  // The layout a book manager keeps: one folder per book, with its cover and metadata.
  const folder = testInfo.outputPath('Books');
  const write = (file: string, content: Buffer | string) => {
    const target = path.join(folder, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  write('Batch Tester/Folder One/folder-one.epub', await epubBytes('Folder One'));
  write('Batch Tester/Folder One/cover.jpg', 'not a picture');
  write('Batch Tester/Folder One/metadata.opf', '<package/>');
  write('Batch Tester/Folder One/._folder-one.epub', APPLE_DOUBLE);
  write('Batch Tester/Folder Two/folder-two.epub', await epubBytes('Folder Two'));
  write('notes.txt', 'To read');

  await resetApp(page);
  await importFromSettings(page, 'folder-import-input', folder);

  await expectSummary(page, 2, 0, 0);
  await expect(bookCard(page, 'Folder One')).toHaveCount(1);
  await expect(bookCard(page, 'Folder Two')).toHaveCount(1);
  await captureScreenshot(page, 'batch_import_3_folder');

  // A folder without any book is not a silent success.
  const empty = testInfo.outputPath('Papers');
  fs.mkdirSync(empty, { recursive: true });
  fs.writeFileSync(path.join(empty, 'letter.txt'), 'Dear reader');
  await pickInSettings(page, 'folder-import-input', empty);
  await expect(page.getByTestId('toast').filter({ hasText: NO_BOOKS })).toBeVisible();
  await closeSettings(page);
  await expect(bookCards(page)).toHaveCount(2);
});

test('Batch import: a book already on the shelf is asked about alone, and skipped by name in a batch', async ({ page }) => {
  await resetApp(page);
  const input = page.getByTestId('hidden-file-input');
  const alpha = await epub('alpha.epub', 'Alpha Voyage');
  await input.setInputFiles(alpha);
  await expect(bookCard(page, 'Alpha Voyage')).toHaveCount(1, { timeout: 30000 });

  // Turned down once, the same file can be picked again right after.
  const replace = page.getByRole('dialog').filter({ hasText: 'Replace Book?' });
  await input.setInputFiles(alpha);
  await expect(replace).toContainText('alpha.epub');
  await replace.getByRole('button', { name: 'Cancel' }).click();
  await expect(replace).toHaveCount(0);
  await input.setInputFiles({ ...alpha, buffer: await epubBytes('Alpha Voyage, Revised') });
  await expect(replace).toBeVisible();
  await page.getByTestId('confirm-replace').click();
  await expect(page.getByTestId('toast').filter({ hasText: 'Replaced "Alpha Voyage, Revised"' })).toBeVisible({ timeout: 30000 });
  await expect(bookCards(page)).toHaveCount(1);
  await expect(bookCard(page, 'Alpha Voyage, Revised')).toHaveCount(1);

  await importFromSettings(
    page,
    'zip-import-input',
    await archive('more.zip', { 'alpha.epub': alpha.buffer, 'beta.epub': await epubBytes('Beta Harbor') }),
  );
  const summary = await expectSummary(page, 1, 1, 0);
  await summary.getByText('Skipped duplicates (1)').click();
  await expect(summary.getByRole('listitem')).toHaveText('alpha.epub');
  await expect(bookCards(page)).toHaveCount(2);
  // The skipped file changed nothing about the book that was there.
  await expect(bookCard(page, 'Alpha Voyage, Revised')).toHaveCount(1);

  // The outcome of the ZIP is old news once another book has been imported.
  await input.setInputFiles(await epub('gamma.epub', 'Gamma Lantern'));
  await expect(page.getByTestId('toast').filter({ hasText: 'Imported "Gamma Lantern"' })).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('header-add-button')).toBeEnabled();
  await expect(summaryOf(page)).toHaveCount(0);
});

test('Batch import: a deleted book can be imported again from the same file', async ({ page }) => {
  await resetApp(page);
  const input = page.getByTestId('hidden-file-input');
  const alpha = await epub('alpha.epub', 'Alpha Voyage');
  await input.setInputFiles(alpha);
  const card = bookCard(page, 'Alpha Voyage');
  await expect(card).toHaveCount(1, { timeout: 30000 });

  await card.getByTestId('book-context-menu-trigger').click();
  await page.getByTestId('menu-delete').click();
  // The dialog is confirmed once the menu that opened it is gone.
  await expect(page.getByTestId('menu-delete')).toHaveCount(0);
  await page.getByTestId('confirm-delete').click();
  await expect(card).toHaveCount(0);
  await expect(page.getByText('Your library is empty')).toBeVisible();

  // It is a new book again, not a duplicate of the one that is gone.
  await page.getByTestId('file-upload-input').setInputFiles(alpha);
  await expect(card).toHaveCount(1, { timeout: 30000 });
  await expect(page.getByText('Replace Book?')).toHaveCount(0);
  await waitForPersistedWrites(page);
  await page.reload();
  await expect(card).toHaveCount(1, { timeout: 30000 });
  await expect(page.getByTestId('ghost-book-overlay')).toHaveCount(0);
  await card.click();
  await waitForReaderReady(page);
});

test('Batch import: a single unreadable file is explained, and does not block the next one', async ({ page }) => {
  await resetApp(page);
  const input = page.getByTestId('file-upload-input');
  const whole = await epubBytes('Half A Book');
  const cutOff: Upload = { name: 'cut-off.epub', mimeType: 'application/epub+zip', buffer: whole.subarray(0, whole.length >> 1) };
  const failure = page.getByTestId('toast').filter({ hasText: 'Import failed' });

  await input.setInputFiles(cutOff);
  await expect(failure.first()).toBeVisible({ timeout: 30000 });
  await expect(bookCards(page)).toHaveCount(0);

  await expect(input).toBeEnabled();
  await input.setInputFiles(await epub('alpha.epub', 'Alpha Voyage'));
  await expect(bookCard(page, 'Alpha Voyage')).toHaveCount(1, { timeout: 30000 });
  await expect(page.getByText('Failed to import book.')).toHaveCount(0);
});

test('Batch import: a book can be read while a batch runs, and the outcome is announced there', async ({ page }) => {
  await resetApp(page);
  await page.getByTestId('hidden-file-input').setInputFiles(await epub('alpha.epub', 'Alpha Voyage'));
  const alpha = bookCard(page, 'Alpha Voyage');
  await expect(alpha).toHaveCount(1, { timeout: 30000 });

  // Whole novels, so that the batch is still running once the reader is open.
  const novel = fs.readFileSync(path.join(__dirname, 'alice.epub'));
  await importFromSettings(
    page,
    'zip-import-input',
    await archive('novels.zip', { 'one.epub': novel, 'two.epub': novel, 'three.epub': novel, 'broken.epub': 'not a book' }),
  );
  await alpha.click();
  await waitForReaderReady(page);

  const outcome = page.getByTestId('toast').filter({ hasText: 'Batch import complete: 3 imported, 1 failed' });
  await expect(outcome).toBeVisible({ timeout: 90000 });
  await expect(page).toHaveURL(/\/read\//);
  await expect(page.getByTestId('reader-toc-button')).toBeVisible();

  // The library has the new books, and the summary names the file that failed.
  await page.getByTestId('reader-back-button').click();
  await expect(bookCards(page)).toHaveCount(4, { timeout: 30000 });
  await expect(summaryOf(page).getByRole('listitem').filter({ hasText: 'broken.epub' })).toBeVisible();
});
