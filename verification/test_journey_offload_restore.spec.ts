/**
 * Offload, restore and ghost-book journeys.
 *
 * Offloading trades a book's file for space and promises that everything else
 * stays; a restore has to give the reader back exactly what was there, or say
 * clearly that it could not. The books are built here, small and with solid
 * covers, so a test can tell which file's text and cover is on screen.
 */
import {
  test,
  expect,
  resetApp,
  waitForReaderReady,
  waitForPersistedWrites,
  waitForCfiChange,
  waitForSectionChange,
  currentCfi,
  currentSectionHref,
  captureScreenshot,
} from './utils';
import type { Locator, Page } from '@playwright/test';
import JSZip from 'jszip';

/** Solid 100x150 PNGs. */
const RED_COVER =
  'iVBORw0KGgoAAAANSUhEUgAAAGQAAACWCAIAAACn2roRAAAA4klEQVR42u3QMQ0AAAgDsCmZfynIwgI3aVIFzbQcRYEsWbJkyZKlQJYsWbJkyVIgS5YsWbJkKZAlS5YsWbIUyJIlS5YsWQpkyZIlS5YsBbJkyZIlS5YCWbJkyZIlS4EsWbJkyZKlQJYsWbJkyVIgS5YsWbJkKZAlS5YsWbIUyJIlS5YsWQpkyZIlS5YsBbJkyZIlS5YCWbJkyZIlS4EsWbJkyZKlQJYsWbJkyVIgS5YsWbJkKZAlS5YsWbIUyJIlS5YsWQpkyZIlS5YsBbJkyZIlS5YCWbJkyZIlS4EsWbJk/bQZZYXWf9ebkAAAAABJRU5ErkJggg==';
const BLUE_COVER =
  'iVBORw0KGgoAAAANSUhEUgAAAGQAAACWCAIAAACn2roRAAAA4klEQVR42u3QMQ0AAAgDsCmZfynIwgI3aVIFTTscRYEsWbJkyZKlQJYsWbJkyVIgS5YsWbJkKZAlS5YsWbIUyJIlS5YsWQpkyZIlS5YsBbJkyZIlS5YCWbJkyZIlS4EsWbJkyZKlQJYsWbJkyVIgS5YsWbJkKZAlS5YsWbIUyJIlS5YsWQpkyZIlS5YsBbJkyZIlS5YCWbJkyZIlS4EsWbJkyZKlQJYsWbJkyVIgS5YsWbJkKZAlS5YsWbIUyJIlS5YsWQpkyZIlS5YsBbJkyZIlS5YCWbJkyZIlS4EsWbJk/bRC84XWVJukcAAAAABJRU5ErkJggg==';

interface EpubSpec {
  title: string;
  author: string;
  /** Opens every paragraph, so rendered text says which file it came from. */
  phrase: string;
  cover: string;
}

interface UploadFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

const HARBOUR: EpubSpec = {
  title: 'The Harbour Lamps',
  author: 'Mara Quill',
  phrase: 'Harbour lamps',
  cover: RED_COVER,
};
const ORCHARD: EpubSpec = {
  title: 'An Orchard Ledger',
  author: 'Tobias Fenn',
  phrase: 'Orchard ledger',
  cover: BLUE_COVER,
};

async function buildEpub(spec: EpubSpec, name: string): Promise<UploadFile> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">' +
      '<rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  );
  const chapters = [1, 2, 3];
  zip.file(
    'content.opf',
    '<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">' +
      '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">' +
      `<dc:identifier id="id">urn:offload:${spec.phrase.replace(/\s/g, '-')}</dc:identifier>` +
      `<dc:title>${spec.title}</dc:title><dc:creator>${spec.author}</dc:creator><dc:language>en</dc:language>` +
      '<meta name="cover" content="cover"/></metadata><manifest>' +
      '<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>' +
      '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
      chapters.map((n) => `<item id="c${n}" href="chapter${n}.xhtml" media-type="application/xhtml+xml"/>`).join('') +
      `</manifest><spine>${chapters.map((n) => `<itemref idref="c${n}"/>`).join('')}</spine></package>`,
  );
  zip.file(
    'nav.xhtml',
    '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">' +
      '<head><title>Contents</title></head><body><nav epub:type="toc"><ol>' +
      chapters.map((n) => `<li><a href="chapter${n}.xhtml">Chapter ${n}</a></li>`).join('') +
      '</ol></nav></body></html>',
  );
  zip.file('cover.png', spec.cover, { base64: true });
  for (const n of chapters) {
    const paragraphs = Array.from(
      { length: 40 },
      (_, i) =>
        `<p>${spec.phrase}, chapter ${n}, paragraph ${i + 1}. The keeper wrote down every light he saw that ` +
        'night and the hour at which it went out, because nobody else had thought to do it.</p>',
    );
    zip.file(
      `chapter${n}.xhtml`,
      '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml">' +
        `<head><title>Chapter ${n}</title></head><body><h1>Chapter ${n}</h1>${paragraphs.join('')}</body></html>`,
    );
  }
  return { name, mimeType: 'application/epub+zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
}

interface ShelfBook {
  id: string;
  card: Locator;
}

async function importBook(page: Page, file: UploadFile, title: string): Promise<ShelfBook> {
  await page.getByTestId('hidden-file-input').setInputFiles(file);
  const card = page.locator("[data-testid^='book-card-']").filter({ hasText: title });
  await expect(card).toBeVisible({ timeout: 30000 });
  const testId = await card.getAttribute('data-testid');
  return { id: (testId ?? '').slice('book-card-'.length), card };
}

/** What this device stores for the book: its file, and the manifest describing it. */
function storedLocally(page: Page, bookId: string): Promise<{ file: boolean; manifest: boolean }> {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('EpubLibraryDB');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const has = (store: string) =>
      new Promise<boolean>((resolve, reject) => {
        const request = db.transaction(store, 'readonly').objectStore(store).count(id);
        request.onsuccess = () => resolve(request.result > 0);
        request.onerror = () => reject(request.error);
      });
    try {
      return { file: await has('static_resources'), manifest: await has('static_manifests') };
    } finally {
      db.close();
    }
  }, bookId);
}

async function openCardMenu(card: Locator) {
  await card.hover();
  await card.getByTestId('book-context-menu-trigger').click();
}

/** Open the offload dialog from the card's menu and return it. */
async function askToOffload(page: Page, card: Locator): Promise<Locator> {
  await openCardMenu(card);
  await page.getByTestId('menu-offload').click();
  const dialog = page.getByRole('dialog', { name: 'Offload Book' });
  await expect(dialog).toContainText('keep your reading progress and annotations');
  // The menu must be gone before the dialog closes, or Radix hands <body> back
  // with the menu's `pointer-events: none` (see test_journey_smart_delete).
  await expect(page.getByTestId('menu-offload')).toHaveCount(0);
  return dialog;
}

async function offload(page: Page, card: Locator, title: string) {
  const dialog = await askToOffload(page, card);
  await dialog.getByTestId('confirm-offload').click();
  await expect(dialog).toBeHidden();
  await expect(card.getByTestId('offloaded-overlay')).toBeVisible();
  await expect(page.getByTestId('toast').filter({ hasText: `Offloaded "${title}"` })).toBeVisible();
}

const contentMissing = (page: Page) => page.getByRole('dialog', { name: 'Content Missing' });
const mismatch = (page: Page) => page.getByRole('dialog', { name: "Content Doesn't Match" });

/** Whose cover the card's image shows once it has loaded. */
function coverColour(card: Locator): Promise<'red' | 'blue' | 'not loaded'> {
  return card.locator('img').first().evaluate((node) => {
    const img = node as HTMLImageElement;
    if (!img.complete || img.naturalWidth === 0) return 'not loaded';
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) return 'not loaded';
    context.drawImage(img, 0, 0, 1, 1);
    const [r, , b] = context.getImageData(0, 0, 1, 1).data;
    return r > b ? 'red' : 'blue';
  });
}

const readerText = (page: Page) =>
  page.locator('[data-testid="reader-iframe-container"] iframe').first().contentFrame().locator('body');

test('offloading frees the file, keeps the place and the notes, and a restore resumes there', async ({ page }) => {
  await resetApp(page);
  const file = await buildEpub(HARBOUR, 'harbour-lamps.epub');
  const { id, card } = await importBook(page, file, HARBOUR.title);

  // Leave a note at the top of chapter 2, then read on.
  await card.click();
  await waitForReaderReady(page);
  const openingSection = await currentSectionHref(page);
  await page.evaluate(() => window.__versicleTest?.reader.display('chapter2.xhtml'));
  await waitForSectionChange(page, openingSection);
  expect(await currentSectionHref(page)).toBe('chapter2.xhtml');
  const selected = await readerText(page).evaluate((body) => {
    const paragraph = body.querySelector('p')?.firstChild;
    const selection = window.getSelection();
    if (!paragraph || !selection) return false;
    const range = document.createRange();
    range.setStart(paragraph, 0);
    range.setEnd(paragraph, 13);
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new MouseEvent('mouseup', { view: window, bubbles: true, clientX: 100, clientY: 100 }));
    return true;
  });
  expect(selected).toBe(true);
  await page.getByTestId('popover-add-note-button').click();
  await page.locator('textarea[placeholder="Add a note..."]').fill('Ask Mara which lamp went out first.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('compass-pill-annotation-edit')).toBeHidden();
  await expect(page.getByTestId('compass-pill-annotation')).toBeHidden();

  const chapterStart = await currentCfi(page);
  await page.evaluate(() => window.__versicleTest?.reader.next());
  await waitForCfiChange(page, chapterStart);
  const placeLeft = await currentCfi(page);
  expect(placeLeft).not.toBe(chapterStart);
  await waitForPersistedWrites(page);
  await page.getByTestId('reader-back-button').click();
  await expect(card).toBeVisible();

  // Declining the dialog changes nothing.
  const dialog = await askToOffload(page, card);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(card.getByTestId('offloaded-overlay')).toHaveCount(0);
  expect(await storedLocally(page, id)).toEqual({ file: true, manifest: true });

  await offload(page, card, HARBOUR.title);
  expect(await storedLocally(page, id)).toEqual({ file: false, manifest: true });
  await captureScreenshot(page, 'offload_restore_1_offloaded');

  // "On Device" leaves it out, "All Books" brings it back.
  await page.getByTestId('filter-downloaded-books').click();
  await expect(card).toHaveCount(0);
  await page.getByTestId('filter-all-books').click();
  await expect(card).toBeVisible();

  // The state is this device's, not this page's.
  await waitForPersistedWrites(page);
  await page.reload();
  await expect(card.getByTestId('offloaded-overlay')).toBeVisible({ timeout: 20000 });

  // Its note is still listed, and opening the note asks for the file.
  await page.getByRole('combobox', { name: 'Select view context' }).click();
  await page.getByRole('option', { name: 'Notes' }).click();
  await page.locator("[data-testid^='annotation-card-']").filter({ hasText: 'Ask Mara which lamp' }).click();
  await expect(contentMissing(page)).toContainText('You offloaded this book file to save space');
  await contentMissing(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(contentMissing(page)).toBeHidden();
  await page.getByRole('combobox', { name: 'Select view context' }).click();
  await page.getByRole('option', { name: 'My Library' }).click();

  // Restore from the menu, with the same bytes under another name.
  await openCardMenu(card);
  await page.getByTestId('menu-restore').click();
  await expect(contentMissing(page)).toContainText('Offloaded Book');
  await page.getByTestId('restore-file-input').setInputFiles({ ...file, name: 'harbour-lamps (1).epub' });
  await expect(contentMissing(page)).toBeHidden();
  await expect(card.getByTestId('offloaded-overlay')).toHaveCount(0);
  expect(await storedLocally(page, id)).toEqual({ file: true, manifest: true });

  // The toast's action opens the book where it was left, note included.
  const restored = page.getByTestId('toast').filter({ hasText: `Restored "${HARBOUR.title}"` });
  await restored.getByTestId('toast-action').click();
  await waitForReaderReady(page);
  await expect.poll(() => currentCfi(page), { timeout: 15000 }).toBe(placeLeft);
  await expect
    .poll(() => page.evaluate(() => window.__versicleTest?.reader.highlightCount('annotation')))
    .toBe(1);
  await captureScreenshot(page, 'offload_restore_2_resumed');
});

test('a different EPUB is questioned first: cancel keeps the book offloaded, proceeding loads the new file', async ({ page }) => {
  await resetApp(page);
  const { id } = await importBook(page, await buildEpub(HARBOUR, 'harbour-lamps.epub'), HARBOUR.title);
  // By id: the other file brings its own title along.
  const card = page.getByTestId(`book-card-${id}`);
  await expect.poll(() => coverColour(card)).toBe('red');
  await offload(page, card, HARBOUR.title);

  const other = await buildEpub(ORCHARD, 'orchard-ledger.epub');
  await card.click();
  await page.getByTestId('restore-file-input').setInputFiles(other);
  await expect(mismatch(page)).toContainText(`doesn't match the original content of "${HARBOUR.title}"`);
  await captureScreenshot(page, 'offload_restore_3_mismatch');

  // Cancel goes back to the first question with nothing changed.
  await page.getByTestId('restore-mismatch-cancel').click();
  await expect(mismatch(page)).toBeHidden();
  await expect(contentMissing(page)).toBeVisible();
  await expect(card.getByTestId('offloaded-overlay')).toHaveCount(1);
  expect(await storedLocally(page, id)).toEqual({ file: false, manifest: true });

  // The very same file can be picked again, and this time accepted.
  await page.getByTestId('restore-file-input').setInputFiles(other);
  await page.getByTestId('restore-mismatch-proceed').click();
  await expect(mismatch(page)).toBeHidden();
  await expect(contentMissing(page)).toBeHidden();
  await expect(card.getByTestId('offloaded-overlay')).toHaveCount(0);
  expect(await storedLocally(page, id)).toEqual({ file: true, manifest: true });

  // Still the same one book, now with the new cover...
  await expect(page.locator("[data-testid^='book-card-']")).toHaveCount(1);
  await expect.poll(() => coverColour(card)).toBe('blue');
  // ...and the new text.
  await card.click();
  await waitForReaderReady(page);
  await expect(readerText(page)).toContainText('Orchard ledger, chapter 1');
});

test('a damaged file fails out loud, leaves the book offloaded, and the right file still works', async ({ page }) => {
  await resetApp(page);
  const file = await buildEpub(HARBOUR, 'harbour-lamps.epub');
  const { id, card } = await importBook(page, file, HARBOUR.title);
  await offload(page, card, HARBOUR.title);

  // A bookmarked reader link to an offloaded book asks for the file too.
  await waitForPersistedWrites(page);
  await page.goto(`/read/${id}`);
  await expect(contentMissing(page)).toBeVisible({ timeout: 20000 });
  await expect(page).not.toHaveURL(/\/read\//);

  const damaged = { ...file, buffer: file.buffer.subarray(0, 900) };
  await page.getByTestId('restore-file-input').setInputFiles(damaged);
  await page.getByTestId('restore-mismatch-proceed').click();
  await expect(page.getByTestId('toast').filter({ hasText: 'Failed to restore book' })).toBeVisible();

  // Nothing is stuck: the dialog can be left, and the shelf is unchanged.
  await expect(page.getByTestId('restore-mismatch-proceed')).toBeEnabled();
  await page.getByTestId('restore-mismatch-cancel').click();
  await expect(contentMissing(page).getByRole('button', { name: 'Select File' })).toBeEnabled();
  await expect(card.getByTestId('offloaded-overlay')).toHaveCount(1);
  expect(await storedLocally(page, id)).toEqual({ file: false, manifest: true });

  await page.getByTestId('restore-file-input').setInputFiles(file);
  await expect(contentMissing(page)).toBeHidden();
  await expect(card.getByTestId('offloaded-overlay')).toHaveCount(0);
  await card.click();
  await waitForReaderReady(page);
  await expect(readerText(page)).toContainText('Harbour lamps, chapter 1');
});

test('an offload that fails says so and keeps the book readable', async ({ page }) => {
  await resetApp(page);
  const { id, card } = await importBook(page, await buildEpub(HARBOUR, 'harbour-lamps.epub'), HARBOUR.title);

  // The browser refuses to delete the file.
  await page.evaluate(() => {
    const real = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (key) {
      if (this.name === 'static_resources') {
        IDBObjectStore.prototype.delete = real;
        throw new DOMException('The disk is not answering.', 'UnknownError');
      }
      return real.call(this, key);
    };
  });

  const dialog = await askToOffload(page, card);
  await dialog.getByTestId('confirm-offload').click();
  await expect(page.getByTestId('toast').filter({ hasText: 'Failed to offload book' })).toBeVisible();
  await expect(page.getByTestId('toast').filter({ hasText: 'Offloaded "' })).toHaveCount(0);
  await expect(card.getByTestId('offloaded-overlay')).toHaveCount(0);
  expect(await storedLocally(page, id)).toEqual({ file: true, manifest: true });

  // The dialog is still there to try again, and now it works.
  await dialog.getByTestId('confirm-offload').click();
  await expect(dialog).toBeHidden();
  await expect(card.getByTestId('offloaded-overlay')).toBeVisible();
  expect(await storedLocally(page, id)).toEqual({ file: false, manifest: true });
});

test('a book that only synced here is a ghost, not something this device offloaded', async ({ page }) => {
  await resetApp(page);
  const file = await buildEpub(HARBOUR, 'harbour-lamps.epub');
  const { id, card } = await importBook(page, file, HARBOUR.title);
  await waitForPersistedWrites(page);

  // A second device receives the library entry by sync and none of the local
  // rows. Dropping those rows here leaves exactly that.
  await page.evaluate(async (bookId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('EpubLibraryDB');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const stores = ['static_resources', 'static_manifests', 'static_structure', 'cache_book_index'];
    const tx = db.transaction(stores, 'readwrite');
    for (const store of stores) tx.objectStore(store).delete(bookId);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, id);
  await page.reload();

  await expect(card.getByTestId('ghost-book-overlay')).toBeVisible({ timeout: 20000 });
  await expect(card.getByTestId('offloaded-overlay')).toHaveCount(0);

  // There is no download to remove; the menu offers to get one.
  await openCardMenu(card);
  await expect(page.getByTestId('menu-restore')).toBeVisible();
  await expect(page.getByTestId('menu-offload')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('menu-restore')).toHaveCount(0);

  await page.getByTestId('view-toggle-button').click();
  const row = page.getByTestId(`book-list-item-${id}`);
  await expect(row).toContainText('(Cloud)');
  await expect(row).not.toContainText('(Offloaded)');
  await page.getByTestId(`book-actions-${id}`).click();
  await expect(page.getByTestId('menu-offload')).toHaveCount(0);
  await page.getByTestId('menu-restore').click();

  await expect(contentMissing(page)).toContainText('Ghost Book');
  await expect(contentMissing(page)).not.toContainText('You offloaded this book');
  await captureScreenshot(page, 'offload_restore_4_ghost');

  await page.getByTestId('restore-file-input').setInputFiles(file);
  await expect(contentMissing(page)).toBeHidden({ timeout: 20000 });
  await expect(row).not.toContainText('(Cloud)');
  expect(await storedLocally(page, id)).toEqual({ file: true, manifest: true });

  // From here on it is an ordinary local book, so it can be offloaded.
  await page.getByTestId(`book-actions-${id}`).click();
  await expect(page.getByTestId('menu-offload')).toBeVisible();
});
