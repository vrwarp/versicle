import type { Locator, Page } from '@playwright/test';
import JSZip from 'jszip';
import {
  test,
  expect,
  captureScreenshot,
  currentCfi,
  currentSectionHref,
  gotoSettingsTab,
  navigateToChapter,
  openSettings,
  resetApp,
  waitForCfiChange,
  waitForPersistedWrites,
  waitForReaderReady,
} from './utils';

/**
 * Where a reader is in a book, and what the app remembers of it: the place
 * after a reload or a new layout, the reading history, and finishing.
 *
 * The books are built here so that every paragraph has an id and the page
 * breaks are predictable; the place is judged by the paragraphs on screen.
 */

interface Chapter {
  title: string;
  body: string;
}

const xhtml = (title: string, body: string) =>
  `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title></head><body>${body}</body></html>`;

async function epub(title: string, chapters: Chapter[]): Promise<Buffer> {
  const zip = new JSZip();
  const ids = chapters.map((_, i) => `c${i + 1}`);
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  );
  zip.file(
    'content.opf',
    `<package version="3.0" unique-identifier="id" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${title}</dc:identifier><dc:title>${title}</dc:title><dc:creator>Versicle Fixtures</dc:creator><dc:language>en</dc:language></metadata>` +
      `<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${ids.map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>` +
      `<spine>${ids.map((id) => `<itemref idref="${id}"/>`).join('')}</spine></package>`,
  );
  zip.file(
    'nav.xhtml',
    xhtml('Contents', `<nav epub:type="toc"><ol>${chapters.map((c, i) => `<li><a href="${ids[i]}.xhtml">${c.title}</a></li>`).join('')}</ol></nav>`),
  );
  chapters.forEach((c, i) => zip.file(`${ids[i]}.xhtml`, xhtml(c.title, c.body)));
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** One-line paragraphs `<id>-1` … `<id>-<count>`: a page always ends between two of them. */
const lines = (id: string, count: number) =>
  Array.from({ length: count }, (_, i) => `<p id="${id}-${i + 1}">Line ${i + 1} of ${id}.</p>`).join('');

const cardOf = (page: Page, title: string): Locator =>
  page.locator('[data-testid^="book-card-"]').filter({ hasText: title });

async function importBook(page: Page, title: string, chapters: Chapter[]) {
  await page.getByTestId('hidden-file-input').setInputFiles({
    name: `${title.toLowerCase().replace(/\W+/g, '-')}.epub`,
    mimeType: 'application/epub+zip',
    buffer: await epub(title, chapters),
  });
  await expect(cardOf(page, title)).toBeVisible({ timeout: 60000 });
}

async function openBook(page: Page, title: string) {
  await cardOf(page, title).click();
  await waitForReaderReady(page, { locations: true });
}

async function backToLibrary(page: Page) {
  await page.getByTestId('reader-back-button').click();
  await expect(page.getByTestId('library-view')).toBeVisible();
}

/** Ids of the paragraphs on screen in the reader, in reading order. */
function onScreen(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const view = document.querySelector('[data-testid="reader-iframe-container"]')?.firstElementChild;
    const frame = view?.querySelector('iframe');
    const doc = frame?.contentDocument;
    if (!view || !frame || !doc) return [];
    const box = view.getBoundingClientRect();
    const at = frame.getBoundingClientRect();
    return Array.from(doc.querySelectorAll('p[id]'))
      .filter((p) =>
        Array.from(p.getClientRects()).some(
          (r) =>
            at.left + r.right > box.left + 1 &&
            at.left + r.left < box.right - 1 &&
            at.top + r.bottom > box.top + 1 &&
            at.top + r.top < box.bottom - 1,
        ),
      )
      .map((p) => p.id);
  });
}

async function turnPage(page: Page, key: 'ArrowRight' | 'ArrowLeft' = 'ArrowRight') {
  const before = await currentCfi(page);
  await page.keyboard.press(key);
  expect(await waitForCfiChange(page, before)).toBe(true);
}

/** Turn pages until `id` is on screen. */
async function readTo(page: Page, id: string) {
  for (let i = 0; i < 40 && !(await onScreen(page)).includes(id); i++) await turnPage(page);
  await expect.poll(() => onScreen(page)).toContain(id);
}

async function switchToScrolled(page: Page) {
  await page.getByTestId('reader-visual-settings-button').click();
  await page.getByRole('tab', { name: 'Scrolled' }).click();
  // The scrolled layout has re-rendered once its bottom spacer is in the page.
  await expect(
    page.getByTestId('reader-iframe-container').locator('iframe').contentFrame().locator('#reader-bottom-spacer'),
  ).toBeAttached();
  await page.getByTestId('visual-settings-close-button').click();
  await expect(page.getByTestId('visual-settings-close-button')).toBeHidden();
}

/** Scroll the book (scrolled layout) so that paragraph `id` is the first on screen. */
async function scrollToParagraph(page: Page, id: string) {
  const before = await currentCfi(page);
  // A jump displays its target twice, so a scroll made right after one can be
  // undone by the second display: scroll again until the place holds.
  await expect(async () => {
    await page.evaluate((target) => {
      const view = document.querySelector('[data-testid="reader-iframe-container"]')!.firstElementChild!;
      const frame = view.querySelector('iframe')!;
      const p = frame.contentDocument!.getElementById(target)!;
      view.scrollTop += frame.getBoundingClientRect().top + p.getBoundingClientRect().top - view.getBoundingClientRect().top;
    }, id);
    expect(await waitForCfiChange(page, before, 1000)).toBe(true);
    expect((await onScreen(page))[0]).toBe(id);
  }).toPass({ timeout: 15000 });
}

async function openHistory(page: Page) {
  // The visit just made reaches the history when its recording window closes.
  await waitForPersistedWrites(page);
  await page.getByTestId('reader-toc-button').click();
  await page.getByTestId('tab-history').click();
  await expect(page.getByTestId('history-list')).toBeVisible();
}

const historyEntry = (page: Page, label: string): Locator =>
  page.getByTestId(/^history-item-\d+$/).filter({ has: page.getByTestId('history-label').getByText(label, { exact: true }) });

/** The book's row in the reading list. Columns: select, title, author, status, progress, rating, last read, finished. */
async function readingListRow(page: Page, title: string): Promise<Locator> {
  await openSettings(page);
  await gotoSettingsTab(page, 'data');
  await page.getByRole('button', { name: 'View List' }).click();
  const list = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Reading List' }) });
  await expect(list).toBeVisible();
  return list.getByRole('row').filter({ hasText: title });
}

const sentence = 'The tide came in over the flats and went out again before the lamps were lit. ';
const TIDES = 'Tide Tables';
const SHORT_BOOK: Chapter[] = [
  { title: 'Ebb', body: `<h1>Ebb</h1><p id="c1-1">${sentence.repeat(8)}</p>` },
  { title: 'Slack', body: `<h1>Slack</h1><p id="c2-1">${sentence.repeat(8)}</p>` },
  { title: 'Flood', body: `<h1>Flood</h1><p id="c3-1">${sentence.repeat(14)}</p><p id="c3-2">The end.</p>` },
];

test.describe('Finishing a book', () => {
  test('reading a short book to its last page finishes it; peeking at the end does not', async ({ page }) => {
    await resetApp(page);
    await importBook(page, TIDES, SHORT_BOOK);
    await openBook(page, TIDES);

    // A look at the last chapter from the contents, and back again.
    await navigateToChapter(page, 'toc-item-2');
    await expect.poll(() => currentSectionHref(page)).toBe('c3.xhtml');
    await navigateToChapter(page, 'toc-item-0');
    await expect.poll(() => currentSectionHref(page)).toBe('c1.xhtml');
    await waitForPersistedWrites(page);
    await backToLibrary(page);
    let row = await readingListRow(page, TIDES);
    await expect(row.getByRole('cell').nth(3)).toHaveText('Reading');
    await expect(row.getByRole('cell').nth(7)).toHaveText('-');

    // Now read it, page by page, to the last line.
    await page.goto('/');
    await openBook(page, TIDES);
    await readTo(page, 'c3-2');
    await waitForPersistedWrites(page);
    await captureScreenshot(page, 'reading-progress_last_page');
    await backToLibrary(page);
    await expect(cardOf(page, TIDES).getByTestId('progress-container')).toHaveAttribute('aria-valuenow', '100');

    row = await readingListRow(page, TIDES);
    await expect(row.getByRole('cell').nth(3)).toHaveText('Read');
    await expect(row.getByRole('cell').nth(4)).toHaveText('100%');
    await expect(row.getByRole('cell').nth(7)).not.toHaveText('-');

    // Opened again it resumes at the end; leafing back does not un-finish it.
    await waitForPersistedWrites(page);
    await page.goto('/');
    await openBook(page, TIDES);
    await expect.poll(() => onScreen(page)).toContain('c3-2');
    await navigateToChapter(page, 'toc-item-0');
    await expect.poll(() => currentSectionHref(page)).toBe('c1.xhtml');
    await waitForPersistedWrites(page);
    await backToLibrary(page);
    row = await readingListRow(page, TIDES);
    await expect(row.getByRole('cell').nth(3)).toHaveText('Read');
    await expect(row.getByRole('cell').nth(4)).not.toHaveText('100%');
    await expect(row.getByRole('cell').nth(7)).not.toHaveText('-');
  });

  test('in the scrolled layout the last chapter counts as finished only once its end is reached', async ({ page }) => {
    await resetApp(page);
    // Small print, set tight because the reader enlarges it, so that a screen
    // holds well over the 1000 characters the position is counted in, on a
    // phone and in every engine's fonts.
    const fine = Array.from({ length: 200 }, (_, i) => `<p id="c2-${i + 1}" style="font-size: 0.35em; letter-spacing: -0.25em">${sentence.repeat(4)}</p>`).join('');
    await importBook(page, TIDES, [
      { title: 'Ebb', body: `<h1>Ebb</h1>${lines('c1', 5)}` },
      { title: 'Flood', body: `<h1>Flood</h1>${fine}` },
    ]);
    await openBook(page, TIDES);
    await switchToScrolled(page);
    await navigateToChapter(page, 'toc-item-1');
    await expect.poll(() => onScreen(page)).toContain('c2-1');

    /** Scroll until `screens` screens of text are left below the one showing; 0 is all the way down. */
    const leaveBelow = async (screens: number) => {
      const before = await currentCfi(page);
      // epub.js ignores the first scroll event after a jump, so this takes two
      // steps, as a wheel or a finger would. Repeated for the same reason as in
      // scrollToParagraph.
      await expect(async () => {
        await page.evaluate(async (left) => {
          const view = document.querySelector('[data-testid="reader-iframe-container"]')!.firstElementChild!;
          const spacer = view.querySelector('iframe')!.contentDocument!.getElementById('reader-bottom-spacer')!;
          view.scrollTop -= view.clientHeight / 2;
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          view.scrollTop = left ? view.scrollHeight - spacer.clientHeight - (1 + left) * view.clientHeight : view.scrollHeight;
        }, screens);
        expect(await waitForCfiChange(page, before, 1000)).toBe(true);
      }).toPass({ timeout: 15000 });
    };
    const progress = async () => {
      await waitForPersistedWrites(page);
      return page.evaluate(() => {
        const store = window.useReadingStateStore as unknown as {
          getState(): { progress: Record<string, Record<string, { percentage: number }>> };
        };
        return Object.values(Object.values(store.getState().progress)[0])[0].percentage;
      });
    };

    await leaveBelow(0.6);
    expect(await onScreen(page)).not.toContain('c2-200');
    expect(await progress()).toBeLessThan(1);

    await leaveBelow(0);
    await expect.poll(() => onScreen(page)).toContain('c2-200');
    await expect.poll(progress).toBe(1);
  });
});

const LINES = 'Numbered Lines';
const LINED_BOOK: Chapter[] = [
  { title: 'Morning', body: `<h1>Morning</h1>${lines('c1', 90)}` },
  { title: 'Noon', body: `<h1>Noon</h1>${lines('c2', 90)}` },
  { title: 'Night', body: `<h1>Night</h1>${lines('c3', 90)}` },
];

test.describe('Reading history', () => {
  test('an entry goes back to the last page read in that chapter', async ({ page }) => {
    await resetApp(page);
    await importBook(page, LINES, LINED_BOOK);
    await openBook(page, LINES);
    await expect.poll(() => onScreen(page)).toContain('c1-1');
    for (let i = 0; i < 3; i++) await turnPage(page);
    const lastRead = await onScreen(page);
    expect(lastRead).not.toContain('c1-1');

    await navigateToChapter(page, 'toc-item-2');
    await turnPage(page);
    await openHistory(page);
    // Newest first, one entry per visit to a chapter.
    await expect(page.getByTestId('history-label')).toHaveText(['Night', 'Morning']);
    await expect(page.getByText('2 entries, newest first')).toBeVisible();
    await captureScreenshot(page, 'reading-progress_history');

    await historyEntry(page, 'Morning').click();
    await expect.poll(() => currentSectionHref(page)).toBe('c1.xhtml');
    await expect.poll(() => onScreen(page)).toEqual(lastRead);
  });

  test('in the scrolled layout an entry shows the passage that was read, not what follows it', async ({ page }) => {
    await resetApp(page);
    await importBook(page, LINES, LINED_BOOK);
    await openBook(page, LINES);
    await switchToScrolled(page);
    await scrollToParagraph(page, 'c1-30');
    const lastRead = await onScreen(page);
    expect(lastRead[0]).toBe('c1-30');

    await navigateToChapter(page, 'toc-item-2');
    await expect.poll(() => currentSectionHref(page)).toBe('c3.xhtml');
    await openHistory(page);
    await historyEntry(page, 'Morning').focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => currentSectionHref(page)).toBe('c1.xhtml');
    // The end of what was read sits at the bottom of the screen, the rest above it.
    await expect.poll(() => onScreen(page)).toContain(lastRead[Math.floor(lastRead.length / 2)]);
    expect(await onScreen(page)).toContain(lastRead[lastRead.length - 2]);
  });

  test('a single entry is counted as one, and positions appear once the book is indexed', async ({ page }) => {
    await resetApp(page);
    // The reader indexes a book one chapter at a time, pausing after each, so
    // the number of chapters sets how long positions are unknown at least.
    await importBook(
      page,
      'Almanac',
      Array.from({ length: 300 }, (_, i) => ({ title: `Day ${i + 1}`, body: `<h1>Day ${i + 1}</h1><p id="c${i + 1}-1">${sentence}</p>` })),
    );
    await cardOf(page, 'Almanac').click();
    await waitForReaderReady(page);
    await navigateToChapter(page, 'toc-item-149');
    await expect.poll(() => currentSectionHref(page)).toBe('c150.xhtml');
    await openHistory(page);

    const entry = historyEntry(page, 'Day 150');
    await expect(entry).toBeVisible();
    // Until then the panel must not claim the place is at the very start.
    const indexed = await page.evaluate(() => window.__versicleTest!.reader.locationsTotal() > 0);
    if (!indexed) await expect(entry.getByTestId('history-sublabel')).not.toContainText('0%');
    await waitForReaderReady(page, { locations: true });
    await expect(entry.getByTestId('history-sublabel')).toContainText('50%');
  });
});

test.describe('Keeping the place', () => {
  test('a reload, a bigger font and a new window shape all keep the passage', async ({ page }) => {
    await resetApp(page);
    await importBook(page, LINES, LINED_BOOK);
    await openBook(page, LINES);
    await navigateToChapter(page, 'toc-item-1');
    await turnPage(page);
    await turnPage(page);
    const passage = await onScreen(page);
    expect(passage).not.toContain('c2-1');

    await waitForPersistedWrites(page);
    await page.reload();
    await waitForReaderReady(page, { locations: true });
    await expect.poll(() => onScreen(page)).toEqual(passage);
    await expect(page.getByTestId('reader-header')).toContainText('Noon');

    await page.getByTestId('reader-visual-settings-button').click();
    const larger = page.getByRole('button', { name: 'Increase font size' });
    for (let i = 0; i < 4; i++) await larger.click();
    await page.getByTestId('visual-settings-close-button').click();
    await expect.poll(async () => (await onScreen(page)).length).toBeLessThan(passage.length);
    await expect.poll(() => onScreen(page)).toContain(passage[0]);

    const { width, height } = page.viewportSize()!;
    await page.setViewportSize({ width: height, height: width });
    await expect
      .poll(() => page.evaluate(() => document.querySelector('[data-testid="reader-iframe-container"]')!.clientHeight))
      .not.toBe(height);
    await expect.poll(() => onScreen(page)).toContain(passage[0]);
  });

  test('the scrolled layout keeps the passage over a reload', async ({ page }) => {
    await resetApp(page);
    await importBook(page, LINES, LINED_BOOK);
    await openBook(page, LINES);
    await turnPage(page);
    await turnPage(page);
    const passage = await onScreen(page);

    // The switch itself keeps the passage…
    await switchToScrolled(page);
    await expect.poll(async () => (await onScreen(page))[0]).toBe(passage[0]);

    // …and so does a reload after scrolling on.
    await scrollToParagraph(page, 'c1-50');
    await waitForPersistedWrites(page);
    await page.reload();
    await waitForReaderReady(page, { locations: true });
    await expect.poll(async () => (await onScreen(page))[0]).toBe('c1-50');
  });

  test('two books keep their own place, title and history', async ({ page }) => {
    const other = 'Other Lines';
    await resetApp(page);
    await importBook(page, LINES, LINED_BOOK);
    await importBook(page, other, [
      { title: 'Alpha', body: `<h1>Alpha</h1>${lines('c1', 40)}` },
      { title: 'Omega', body: `<h1>Omega</h1>${lines('c2', 40)}` },
    ]);

    await openBook(page, LINES);
    await navigateToChapter(page, 'toc-item-1');
    await turnPage(page);
    const passage = await onScreen(page);
    await expect(page.getByTestId('reader-header')).toContainText('Noon');
    await backToLibrary(page);

    await openBook(page, other);
    await expect(page.getByTestId('reader-header')).toContainText('Alpha');
    await expect.poll(() => onScreen(page)).toContain('c1-1');
    await turnPage(page);
    await openHistory(page);
    await expect(page.getByTestId('history-label')).toHaveText(['Alpha']);
    await expect(page.getByText('1 entry, newest first', { exact: true })).toBeVisible();
    await page.getByTestId('reader-back-button').click(); // closes the side bar
    await expect(page.getByTestId('reader-toc-sidebar')).toBeHidden();
    await backToLibrary(page);

    await openBook(page, LINES);
    await expect.poll(() => onScreen(page)).toEqual(passage);
    await expect(page.getByTestId('reader-header')).toContainText('Noon');
    await openHistory(page);
    await expect(page.getByTestId('history-label').getByText('Alpha')).toHaveCount(0);
  });

  test('a chapter without any text can be read through, resumed on and left again', async ({ page }) => {
    await resetApp(page);
    await importBook(page, 'Plates', [
      { title: 'Before', body: '<h1>Before</h1><p id="c1-1">One page.</p>' },
      { title: 'Blank', body: '' },
      { title: 'After', body: '<h1>After</h1><p id="c3-1">Last page.</p>' },
    ]);
    await openBook(page, 'Plates');
    await expect.poll(() => onScreen(page)).toEqual(['c1-1']);

    await turnPage(page);
    await expect.poll(() => currentSectionHref(page)).toBe('c2.xhtml');
    await waitForPersistedWrites(page);
    await page.reload();
    await waitForReaderReady(page, { locations: true });
    await expect.poll(() => currentSectionHref(page)).toBe('c2.xhtml');

    await turnPage(page);
    await expect.poll(() => onScreen(page)).toEqual(['c3-1']);
    await turnPage(page, 'ArrowLeft');
    await turnPage(page, 'ArrowLeft');
    await expect.poll(() => onScreen(page)).toEqual(['c1-1']);
  });
});
