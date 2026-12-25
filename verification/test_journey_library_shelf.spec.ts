/**
 * Library shelf journeys: sorting, searching, the On Device filter, paging and
 * keyboard access, over small generated EPUBs so that every title and author
 * is chosen to exercise one rule (case, accents, numbers, missing author...).
 */
import type { Locator, Page } from '@playwright/test';
import JSZip from 'jszip';
import {
  test,
  expect,
  resetApp,
  waitForPersistedWrites,
  waitForReaderReady,
  captureScreenshot,
  closeSettings,
} from './utils';

interface ShelfBook {
  title: string;
  /** Omitted: the package declares no creator at all. */
  author?: string;
}

async function buildEpub(book: ShelfBook, index: number): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${book.title}</dc:title>
    ${book.author ? `<dc:creator>${book.author}</dc:creator>` : ''}
    <dc:language>en</dc:language>
    <dc:identifier id="pub-id">urn:versicle:shelf:${index}</dc:identifier>
  </metadata>
  <manifest>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="toc" href="toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`,
  );
  zip.file(
    'OEBPS/toc.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Contents</title></head>
  <body><nav epub:type="toc" id="toc"><ol><li><a href="c1.xhtml">The Only Chapter</a></li></ol></nav></body>
</html>`,
  );
  zip.file(
    'OEBPS/c1.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>The Only Chapter</title></head>
  <body>
    <h1>The Only Chapter</h1>
    ${Array.from({ length: 12 }, (_, p) => `<p>Paragraph ${p + 1} of shelf book number ${index}, long enough to fill a line or two of the page.</p>`).join('\n    ')}
  </body>
</html>`,
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** Import every book in one batch from the empty shelf, in the order given. */
async function seedShelf(page: Page, books: ShelfBook[]) {
  await resetApp(page);
  const files = await Promise.all(
    books.map(async (book, i) => ({
      name: `shelf-${String(i).padStart(2, '0')}.epub`,
      mimeType: 'application/epub+zip',
      buffer: await buildEpub(book, i),
    })),
  );
  await page.getByTestId('file-upload-input').setInputFiles(files);
  const summary = page.getByTestId('batch-import-summary');
  await expect(summary).toContainText(`Import complete: ${books.length} imported`, { timeout: 60000 });
  await summary.getByRole('button', { name: 'Dismiss import summary' }).click();
  await expect(summary).toHaveCount(0);
}

/** The book titles on the shelf, top to bottom, whichever layout is showing. */
const shelfTitles = (page: Page): Locator =>
  page.locator('[data-testid^="book-card-"] h3, [data-testid^="book-list-item-"] h3');

const bookCard = (page: Page, title: string): Locator =>
  page.locator('[data-testid^="book-card-"]').filter({ has: page.getByTitle(title, { exact: true }) });

const searchInput = (page: Page): Locator => page.getByTestId('library-search-input');
/** The screen-reader result count next to the search field. */
const resultCount = (page: Page, text: string): Locator =>
  page.getByTestId('library-view').getByRole('status').filter({ hasText: text });

async function sortBy(page: Page, label: 'Recently Added' | 'Last Read' | 'Author' | 'Title') {
  await page.getByTestId('sort-select').click();
  await page.getByRole('option', { name: label, exact: true }).click();
  await expect(page.getByTestId('sort-select')).toHaveText(label);
}

async function switchContext(page: Page, label: 'My Library' | 'Notes') {
  await page.getByRole('combobox', { name: 'Select view context' }).click();
  await page.getByRole('option', { name: label, exact: true }).click();
}

async function removeDownload(page: Page, title: string) {
  const card = bookCard(page, title);
  await card.hover();
  await card.getByTestId('book-context-menu-trigger').click();
  await page.getByTestId('menu-offload').click();
  await page.getByTestId('confirm-offload').click();
  await expect(card.getByTestId('offloaded-overlay')).toBeVisible();
}

async function backToLibrary(page: Page) {
  await page.getByTestId('reader-back-button').click();
  await expect(page.getByTestId('library-view')).toBeVisible();
}

test('shelf sorting: every order is right, survives a reload and holds in the list layout', async ({ page }) => {
  await seedShelf(page, [
    { title: 'Zebra Crossing', author: 'Émile Zola' },
    { title: 'Book 2', author: 'Adam Able' },
    { title: 'apple harvest', author: 'Zadie Smith' },
    { title: 'Éclair Recipes', author: 'Charlotte Brontë' },
    { title: 'Book 10', author: 'Adam Able' },
    { title: 'Nameless Tale' },
  ]);
  await expect(shelfTitles(page)).toHaveCount(6);

  await sortBy(page, 'Recently Added');
  await expect(shelfTitles(page)).toHaveText([
    'Nameless Tale',
    'Book 10',
    'Éclair Recipes',
    'apple harvest',
    'Book 2',
    'Zebra Crossing',
  ]);

  // Case and accents do not matter, and 2 comes before 10.
  await sortBy(page, 'Title');
  await expect(shelfTitles(page)).toHaveText([
    'apple harvest',
    'Book 2',
    'Book 10',
    'Éclair Recipes',
    'Nameless Tale',
    'Zebra Crossing',
  ]);

  // One author's books go by title; a book without one files under "Unknown Author".
  const byAuthor = ['Book 2', 'Book 10', 'Éclair Recipes', 'Zebra Crossing', 'Nameless Tale', 'apple harvest'];
  await sortBy(page, 'Author');
  await expect(bookCard(page, 'Nameless Tale')).toContainText('Unknown Author');
  await expect(shelfTitles(page)).toHaveText(byAuthor);
  await captureScreenshot(page, 'library_shelf_1_by_author');

  await waitForPersistedWrites(page);
  await page.reload();
  await expect(page.getByTestId('sort-select')).toHaveText('Author');
  await expect(shelfTitles(page)).toHaveText(byAuthor);

  await page.getByTestId('view-toggle-button').click();
  await expect(page.locator('[data-testid^="book-list-item-"]')).toHaveCount(6);
  await expect(shelfTitles(page)).toHaveText(byAuthor);
  await page.getByTestId('view-toggle-button').click();

  // Reading a book moves it to the front of Last Read, and nowhere else.
  await bookCard(page, 'Éclair Recipes').click();
  await waitForReaderReady(page);
  await backToLibrary(page);
  await expect(shelfTitles(page)).toHaveText(byAuthor);
  await sortBy(page, 'Last Read');
  await expect(shelfTitles(page).first()).toHaveText('Éclair Recipes');
});

test('shelf search: matches titles and authors as people type them, and clears cleanly', async ({ page }) => {
  await seedShelf(page, [
    // A typographic apostrophe, as nearly every published title has.
    { title: 'Ender\u2019s Shadow', author: 'Orson Scott Card' },
    { title: 'Jane Eyre', author: 'Charlotte Brontë' },
    { title: 'Caf\u00e9 Stories', author: 'Anna Lee' },
    { title: 'Emma', author: 'Jane Austen' },
  ]);
  await sortBy(page, 'Title');
  const everyTitle = ['Caf\u00e9 Stories', 'Emma', 'Ender\u2019s Shadow', 'Jane Eyre'];
  await expect(shelfTitles(page)).toHaveText(everyTitle);

  // One query, matched against titles and authors alike.
  await searchInput(page).fill('jane');
  await expect(shelfTitles(page)).toHaveText(['Emma', 'Jane Eyre']);
  await expect(resultCount(page, '2 books found')).toHaveCount(1);

  await searchInput(page).fill('BRONTE');
  await expect(shelfTitles(page)).toHaveText(['Jane Eyre']);
  await expect(resultCount(page, '1 book found')).toHaveCount(1);

  await searchInput(page).fill("ender's");
  await expect(shelfTitles(page)).toHaveText(['Ender\u2019s Shadow']);

  // Trailing space included: mobile autocomplete adds one.
  await searchInput(page).fill('cafe ');
  await expect(shelfTitles(page)).toHaveText(['Caf\u00e9 Stories']);

  // Settings opens over the shelf: the search is still there afterwards.
  await page.getByTestId('header-settings-button').click();
  await expect(page).toHaveURL(/\/settings/);
  await closeSettings(page);
  await expect(searchInput(page)).toHaveValue('cafe ');
  await expect(shelfTitles(page)).toHaveText(['Caf\u00e9 Stories']);

  // The clear button empties the field, restores the shelf and keeps focus.
  const clearButton = page.getByTestId('library-view').getByRole('button', { name: 'Clear search' });
  await clearButton.click();
  await expect(searchInput(page)).toHaveValue('');
  await expect(searchInput(page)).toBeFocused();
  await expect(clearButton).toHaveCount(0);
  await expect(shelfTitles(page)).toHaveText(everyTitle);

  // Nothing matches: say so, and offer the way back.
  await searchInput(page).fill('zzz');
  const noMatches = page.getByTestId('library-no-matches');
  await expect(noMatches).toContainText('No books found matching "zzz"');
  await expect(noMatches.getByRole('button')).toHaveText(['Clear search']);
  await noMatches.getByRole('button', { name: 'Clear search' }).press('Enter');
  await expect(shelfTitles(page)).toHaveText(everyTitle);
  await expect(searchInput(page)).toBeFocused();

  // After a trip to another view the field still says why the shelf is short.
  await searchInput(page).fill('emma');
  await expect(shelfTitles(page)).toHaveText(['Emma']);
  await switchContext(page, 'Notes');
  await expect(searchInput(page)).toHaveCount(0);
  await switchContext(page, 'My Library');
  await expect(searchInput(page)).toHaveValue('emma');
  await expect(shelfTitles(page)).toHaveText(['Emma']);
});

test('shelf filter: On Device says what it hides and always offers a way back', async ({ page }) => {
  await seedShelf(page, [
    { title: 'Harbour Lights', author: 'Nora Quill' },
    { title: 'Harbour Nights', author: 'Nora Quill' },
    { title: 'Mountain Air', author: 'Ivo Stone' },
  ]);
  await sortBy(page, 'Title');
  await removeDownload(page, 'Harbour Nights');

  const allBooks = page.getByTestId('filter-all-books');
  const onDevice = page.getByTestId('filter-downloaded-books');
  await expect(allBooks).toHaveAttribute('aria-pressed', 'true');
  await expect(onDevice).toHaveAttribute('aria-pressed', 'false');

  await onDevice.click();
  await expect(onDevice).toHaveAttribute('aria-pressed', 'true');
  await expect(allBooks).toHaveAttribute('aria-pressed', 'false');
  await expect(shelfTitles(page)).toHaveText(['Harbour Lights', 'Mountain Air']);

  // Search, filter and sort apply together.
  await searchInput(page).fill('harbour');
  await expect(shelfTitles(page)).toHaveText(['Harbour Lights']);

  // The search matches a book that only the filter hides.
  await searchInput(page).fill('nights');
  const noMatches = page.getByTestId('library-no-matches');
  await expect(noMatches).toContainText('Only books on this device were searched.');
  await noMatches.getByRole('button', { name: 'Search all books' }).click();
  await expect(shelfTitles(page)).toHaveText(['Harbour Nights']);
  await expect(searchInput(page)).toHaveValue('nights');
  await expect(allBooks).toHaveAttribute('aria-pressed', 'true');
  await expect(allBooks).toBeFocused();

  // The filter is a saved preference; the search is not.
  await onDevice.click();
  await waitForPersistedWrites(page);
  await page.reload();
  await expect(onDevice).toHaveAttribute('aria-pressed', 'true');
  await expect(searchInput(page)).toHaveValue('');
  await expect(shelfTitles(page)).toHaveText(['Harbour Lights', 'Mountain Air']);

  // Nothing left on the device, and no search to blame: the message says so,
  // and its one button works.
  await allBooks.click();
  await removeDownload(page, 'Harbour Lights');
  await removeDownload(page, 'Mountain Air');
  await onDevice.click();
  await expect(noMatches).toContainText('No books on this device');
  await expect(noMatches.getByRole('button')).toHaveText(['Show all books']);
  await captureScreenshot(page, 'library_shelf_2_nothing_on_device');
  await noMatches.getByRole('button', { name: 'Show all books' }).click();
  await expect(shelfTitles(page)).toHaveText(['Harbour Lights', 'Harbour Nights', 'Mountain Air']);
});

test('shelf paging: later pages load on scroll, and the reader returns you to where you were', async ({ page }) => {
  const volumes = Array.from({ length: 30 }, (_, i) => `Volume ${String(i + 1).padStart(2, '0')}`);
  await seedShelf(page, volumes.map((title) => ({ title, author: 'Series Editor' })));
  await sortBy(page, 'Title');

  // One page is mounted; the shelf says how much is not.
  const sentinel = page.getByTestId('library-scroll-sentinel');
  await expect(sentinel).toHaveText('Showing 24 of 30 books');
  await expect(shelfTitles(page)).toHaveText(volumes.slice(0, 24));

  // Search covers books that are not mounted yet.
  await searchInput(page).fill('volume 30');
  await expect(shelfTitles(page)).toHaveText(['Volume 30']);
  await searchInput(page).fill('');
  await expect(sentinel).toHaveText('Showing 24 of 30 books');

  await sentinel.scrollIntoViewIfNeeded();
  await expect(shelfTitles(page)).toHaveText(volumes);
  await expect(sentinel).toHaveCount(0);

  // Open a book from the bottom of the shelf and come back with the reader's
  // own back button: same depth, same place.
  const lastBook = bookCard(page, 'Volume 30');
  // Focus scrolls the card into view; a click could scroll again after the
  // offset below is read.
  await lastBook.getByRole('heading').getByRole('button').focus();
  await expect(lastBook).toBeInViewport();
  const leftAt = await page.evaluate(() => window.scrollY);
  expect(leftAt).toBeGreaterThan(600);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/read\//);
  await expect(page.getByTestId('reader-back-button')).toBeVisible();
  await backToLibrary(page);
  await expect(shelfTitles(page)).toHaveText(volumes);
  await expect(lastBook).toBeInViewport();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(leftAt, -1);
  await captureScreenshot(page, 'library_shelf_3_back_where_it_was_left');

  // A different order is a different list: it starts over at one page.
  await sortBy(page, 'Recently Added');
  await expect(shelfTitles(page).first()).toHaveText('Volume 30');
  await expect(page.locator('[data-testid^="book-card-"]').nth(23)).toContainText('Volume 07');
});

test('shelf controls: the import button is named and books open from the keyboard', async ({ page }) => {
  await seedShelf(page, [
    { title: 'First Steps', author: 'Ada Key' },
    { title: 'Second Steps', author: 'Ada Key' },
  ]);
  await sortBy(page, 'Title');

  // Below 640px the button is only an icon, so the name has to come from elsewhere.
  await page.getByRole('button', { name: 'Import Book', exact: true }).click();
  const importDialog = page.getByRole('dialog', { name: 'Import Books' });
  await expect(importDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(importDialog).toHaveCount(0);

  // The shelf follows the toolbar in the tab order: the first book's options, then the book.
  await page.getByTestId('sort-select').focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Options for First Steps' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(bookCard(page, 'First Steps').getByRole('heading').getByRole('button')).toBeFocused();
  await page.keyboard.press('Enter');
  await waitForReaderReady(page);
  await backToLibrary(page);

  // Same in the list layout, with Space.
  await page.getByTestId('view-toggle-button').click();
  const secondRow = page
    .locator('[data-testid^="book-list-item-"]')
    .filter({ hasText: 'Second Steps' })
    .getByRole('button')
    .first();
  await secondRow.focus();
  await page.keyboard.press('Space');
  await expect(page).toHaveURL(/\/read\//);
});
