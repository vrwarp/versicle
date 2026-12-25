/**
 * Book actions: the per-book "options" menu on a card and on a list row, the
 * delete flow behind it, and what a book without cover or author looks like.
 */
import JSZip from 'jszip';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { Page } from '@playwright/test';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  navigateToChapter,
  waitForPersistedWrites,
  waitForReaderReady,
  waitForTtsState,
  ttsState,
  captureScreenshot,
} from './utils';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ALICE = path.resolve(__dirname, 'alice.epub');

const LONG_TITLE =
  'A Remarkably Long And Winding Title About Nothing In Particular That Cannot Possibly Fit On One Library Card';

/** A minimal EPUB with neither a cover image nor an author. */
async function coverlessEpub(title: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  );
  zip.file(
    'content.opf',
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">book-actions-coverless</dc:identifier><dc:title>${title}</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
  );
  const doc = (body: string) =>
    `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`;
  zip.file('nav.xhtml', doc('<nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav>'));
  zip.file('c1.xhtml', doc('<h1>One</h1><p>Some words to read.</p>'));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const cards = (page: Page) => page.locator('[data-testid^="book-card-"]');

async function switchToList(page: Page) {
  await page.getByRole('button', { name: 'Switch to list view' }).click();
  await expect(page.locator('[data-testid^="book-list-item-"]').first()).toBeVisible();
}

test('card menu works from the keyboard; cancel keeps the book, delete removes it for good', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  const card = cards(page).first();

  // Read a little, so the card has progress that must not outlive the book.
  await card.click();
  await waitForReaderReady(page);
  await navigateToChapter(page);
  await page.getByTestId('reader-back-button').click();
  await expect(card.getByRole('progressbar')).toBeVisible();

  const trigger = card.getByRole('button', { name: /Options for Alice|Book options/ });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('menu-delete')).toBeVisible();
  await expect(page.getByTestId('reader-back-button')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('menu-delete')).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // Cancel keeps the book.
  await trigger.click();
  await page.getByTestId('menu-delete').click();
  const dialog = page.getByRole('dialog', { name: 'Delete Book' });
  await expect(dialog).toContainText("Alice's Adventures in Wonderland");
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card).toBeVisible();

  await trigger.click();
  await page.getByTestId('menu-delete').click();
  await page.getByTestId('confirm-delete').click();
  await expect(cards(page)).toHaveCount(0);
  await expect(page.getByText('Your library is empty')).toBeVisible();

  await waitForPersistedWrites(page);
  await page.reload();
  await expect(page.getByText('Your library is empty')).toBeVisible();

  // The same file imports again and starts clean.
  await page.getByTestId('hidden-file-input').setInputFiles(ALICE);
  await expect(cards(page)).toHaveCount(1, { timeout: 30000 });
  await expect(cards(page).first().getByRole('progressbar')).toHaveCount(0);
  await cards(page).first().click();
  await waitForReaderReady(page);
});

test('a book without cover or author: fallbacks, full title on hover, named list menu', async ({ page }) => {
  await resetApp(page);
  await page.getByTestId('hidden-file-input').setInputFiles({
    name: 'coverless.epub',
    mimeType: 'application/epub+zip',
    buffer: await coverlessEpub(LONG_TITLE),
  });
  const card = cards(page).first();
  await expect(card).toBeVisible({ timeout: 30000 });
  await expect(card.getByTestId('book-title')).toHaveAttribute('title', LONG_TITLE);
  await expect(card).toContainText('Unknown Author');
  await expect(card.locator('img')).toHaveCount(0);
  await captureScreenshot(page, 'book_actions_coverless_card');

  await switchToList(page);
  const row = page.locator('[data-testid^="book-list-item-"]').first();
  await expect(row).toContainText('Unknown Author');
  await expect(row.locator('img')).toHaveCount(0);

  // The menu button says which book it acts on, and opening it (by keyboard)
  // does not open the book.
  const trigger = row.getByRole('button', { name: `Options for ${LONG_TITLE}`, exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('menu-delete')).toBeVisible();
  await expect(page.getByTestId('reader-back-button')).toHaveCount(0);
  await captureScreenshot(page, 'book_actions_list_menu');

  await page.getByTestId('menu-delete').click();
  await page.getByTestId('confirm-delete').click();
  await expect(page.getByText('Your library is empty')).toBeVisible();
});

test('deleting the book that is being read aloud stops the audio', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await cards(page).first().click();
  await waitForReaderReady(page);
  await navigateToChapter(page);
  await page.getByTestId('compass-pill-active').getByLabel('Play').click();
  await waitForTtsState(page, (s) => s.status === 'playing');
  await page.getByTestId('reader-back-button').click();
  await expect(cards(page).first()).toBeVisible();
  // Leaving the reader alone keeps the audio going.
  expect((await ttsState(page))?.isPlaying).toBe(true);

  await cards(page).first().getByTestId('book-context-menu-trigger').click();
  await page.getByTestId('menu-delete').click();
  await page.getByTestId('confirm-delete').click();
  await expect(cards(page)).toHaveCount(0);

  await expect.poll(async () => (await ttsState(page))?.status).toBe('stopped');
  await expect.poll(async () => (await ttsState(page))?.queue.length).toBe(0);
});
