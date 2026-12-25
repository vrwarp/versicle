/**
 * Journeys of one reader with several devices: which saved place wins, when
 * the app offers another device's place, and what happens to the reader's own.
 *
 * "Another device" is played in two ways. A device that really read here
 * (`becomeAnotherDevice`) leaves its place and its name behind exactly as sync
 * would deliver them. Where only the arrangement of places matters, they are
 * written straight into the progress store (`putPlace`).
 */
import type { Locator, Page } from '@playwright/test';
import JSZip from 'jszip';
import {
  test,
  expect,
  acceptConfirm,
  captureScreenshot,
  closeSettings,
  currentSectionHref,
  gotoSettingsTab,
  navigateToChapter,
  openSettings,
  resetApp,
  waitForPersistedWrites,
  waitForReaderReady,
} from './utils';

interface Place {
  bookId: string;
  currentCfi: string;
  percentage: number;
  lastRead: number;
  completedRanges: string[];
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Twenty one-page chapters, `c1.xhtml` … `c20.xhtml`; chapter N is `toc-item-(N-1)`. */
async function diary(title: string): Promise<Buffer> {
  const zip = new JSZip();
  const ids = Array.from({ length: 20 }, (_, i) => `c${i + 1}`);
  const doc = (heading: string, body: string) =>
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${heading}</title></head><body>${body}</body></html>`;
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  zip.file(
    'content.opf',
    `<package version="3.0" unique-identifier="id" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${title}</dc:identifier><dc:title>${title}</dc:title><dc:creator>Versicle Fixtures</dc:creator><dc:language>en</dc:language></metadata>` +
      `<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${ids.map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>` +
      `<spine>${ids.map((id) => `<itemref idref="${id}"/>`).join('')}</spine></package>`,
  );
  zip.file(
    'nav.xhtml',
    doc('Contents', `<nav epub:type="toc"><ol>${ids.map((id, i) => `<li><a href="${id}.xhtml">Day ${i + 1}</a></li>`).join('')}</ol></nav>`),
  );
  ids.forEach((id, i) =>
    zip.file(`${id}.xhtml`, doc(`Day ${i + 1}`, `<h1>Day ${i + 1}</h1><p>The tide of ${title} came in and the tide went out again on day ${i + 1}.</p>`)),
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** The start of chapter `n` of a {@link diary}. */
const chapterCfi = (n: number) => `epubcfi(/6/${n * 2}!/4/2/1:0)`;

/** Add a {@link diary} to the library; returns its card. */
async function addDiary(page: Page, title: string): Promise<Locator> {
  await page.getByTestId('hidden-file-input').setInputFiles({
    name: `${title.toLowerCase()}.epub`,
    mimeType: 'application/epub+zip',
    buffer: await diary(title),
  });
  const card = page.locator("[data-testid^='book-card-']").filter({ hasText: title });
  await expect(card).toBeVisible({ timeout: 30000 });
  return card;
}

const bookIdOf = async (card: Locator) => (await card.getAttribute('data-testid'))!.replace('book-card-', '');

/** The saved places of one book, by device. */
function placesOf(page: Page, bookId: string): Promise<Record<string, Place>> {
  return page.evaluate((id) => {
    const store = window.useReadingStateStore as unknown as {
      getState(): { progress: Record<string, Record<string, Place>> };
    };
    return store.getState().progress[id] ?? {};
  }, bookId);
}

const thisDevice = (page: Page) => page.evaluate(() => localStorage.getItem('versicle-device-id')!);

/** What sync delivers when `deviceId` has read `bookId`: its place, next to everyone else's. */
async function putPlace(page: Page, bookId: string, deviceId: string, place: Pick<Place, 'currentCfi' | 'percentage' | 'lastRead'>) {
  await page.evaluate(
    ({ bookId, deviceId, place }) => {
      const store = window.useReadingStateStore as unknown as {
        getState(): { progress: Record<string, Record<string, Place>> };
        setState(state: { progress: Record<string, Record<string, Place>> }): void;
      };
      const { progress } = store.getState();
      store.setState({
        progress: {
          ...progress,
          [bookId]: { ...progress[bookId], [deviceId]: { bookId, completedRanges: [], ...place } },
        },
      });
    },
    { bookId, deviceId, place },
  );
}

/** From here on the browser is a new device: library, places and device names stay, its identity is new. */
async function becomeAnotherDevice(page: Page) {
  await waitForPersistedWrites(page);
  await page.evaluate(() => localStorage.setItem('versicle-device-id', 'device-e2e-laptop'));
  await page.reload();
  await expect(page.locator("[data-testid^='book-card-']").first()).toBeVisible({ timeout: 30000 });
}

/** Open the book, go to chapter `n` and come back to the library with that place saved. */
async function readToChapter(page: Page, card: Locator, n: number) {
  await card.click();
  // The index first: a percentage saved before it exists is settled (and re-dated) on the next open.
  await waitForReaderReady(page, { locations: true });
  await navigateToChapter(page, `toc-item-${n - 1}`);
  await expect.poll(() => currentSectionHref(page)).toBe(`c${n}.xhtml`);
  await backToLibrary(page);
}

async function backToLibrary(page: Page) {
  await waitForPersistedWrites(page);
  await page.getByTestId('reader-back-button').click();
  await expect(page.getByTestId('library-view')).toBeVisible();
}

const openBookMenu = async (page: Page, card: Locator) => {
  await card.hover();
  await card.getByTestId('book-context-menu-trigger').click();
  await page.getByRole('menuitem', { name: 'Resume from...' }).click();
};

const offer = (page: Page) => page.getByTestId('compass-pill-sync-alert');

test('a device picked in "Resume from..." opens the book at that device\'s place', async ({ page }) => {
  await resetApp(page);
  // The phone: named, and left at day 5.
  await openSettings(page);
  await gotoSettingsTab(page, 'sync');
  await page.locator('#device-name-input').fill('Pocket Phone');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await closeSettings(page);
  const card = await addDiary(page, 'Tides');
  const bookId = await bookIdOf(card);
  await readToChapter(page, card, 5);
  const phone = await thisDevice(page);

  // The laptop has read on, to day 15.
  await becomeAnotherDevice(page);
  await readToChapter(page, card, 15);
  const phonePlace = (await placesOf(page, bookId))[phone];
  expect(phonePlace.percentage).toBeLessThan((await placesOf(page, bookId))['device-e2e-laptop'].percentage);
  // The phone is behind: nothing to catch up with.
  await expect(card.getByTestId('resume-badge')).toHaveCount(0);

  await openBookMenu(page, card);
  const choice = page.getByRole('menuitem', { name: /Pocket Phone/ });
  await expect(choice).toContainText(`${Math.round(phonePlace.percentage * 100)}%`);
  await captureScreenshot(page, 'multi_device_resume_from_menu');
  await choice.click();

  await waitForReaderReady(page);
  await expect.poll(() => currentSectionHref(page)).toBe('c5.xhtml');
  // That is this device's place now, and the phone's record is as it was.
  await expect
    .poll(async () => (await placesOf(page, bookId))['device-e2e-laptop'].percentage)
    .toBeCloseTo(phonePlace.percentage, 2);
  expect((await placesOf(page, bookId))[phone]).toEqual(phonePlace);

  await waitForPersistedWrites(page);
  await page.reload();
  await waitForReaderReady(page);
  await expect.poll(() => currentSectionHref(page)).toBe('c5.xhtml');
});

test('a book first opened on a new device continues where the other one stopped, without asking', async ({ page }) => {
  await resetApp(page);
  const card = await addDiary(page, 'Tides');
  await readToChapter(page, card, 12);
  await becomeAnotherDevice(page);
  await expect(card.getByTestId('resume-badge')).toBeVisible();

  await card.click();
  await waitForReaderReady(page);
  await expect.poll(() => currentSectionHref(page)).toBe('c12.xhtml');
  // The reader is already there: an offer to jump there would lead nowhere.
  await expect(page.getByTestId('compass-pill-active')).toBeVisible();
  await expect(offer(page)).toHaveCount(0);

  // The contents list shows where the other device is, at that chapter only.
  await page.getByTestId('reader-toc-button').click();
  await expect(page.getByTestId('toc-item-11').getByTitle(/^Read by: /)).toBeVisible();
  await expect(page.getByTitle(/^Read by: /)).toHaveCount(1);
  await captureScreenshot(page, 'multi_device_toc_marker');
});

test('a device that read further is offered in every book, and dismissing it in one leaves the others alone', async ({ page }) => {
  await resetApp(page);
  const tides = await addDiary(page, 'Tides');
  const winds = await addDiary(page, 'Winds');
  await readToChapter(page, tides, 3);
  await readToChapter(page, winds, 3);
  const me = await thisDevice(page);
  const windsId = await bookIdOf(winds);
  for (const card of [tides, winds]) {
    await putPlace(page, await bookIdOf(card), 'device-phone', {
      currentCfi: chapterCfi(12),
      percentage: 0.55,
      lastRead: Date.now(),
    });
  }
  await expect(tides.getByRole('button', { name: /^Continue from .* at 55%$/ })).toBeVisible();

  // Stay here: the offer goes, the place does not.
  await tides.click();
  await waitForReaderReady(page);
  await expect(offer(page)).toContainText('Jump to 55%');
  await captureScreenshot(page, 'multi_device_offer');
  await page.getByRole('button', { name: 'Dismiss update' }).click();
  await expect(offer(page)).toHaveCount(0);
  await expect(page.getByTestId('compass-pill-active')).toBeVisible();
  await navigateToChapter(page, 'toc-item-3');
  await expect.poll(() => currentSectionHref(page)).toBe('c4.xhtml');
  await expect(offer(page)).toHaveCount(0);
  await backToLibrary(page);

  // The other book has an offer of its own, and taking it moves this device there.
  await winds.click();
  await waitForReaderReady(page);
  await expect(offer(page)).toContainText('Jump to 55%');
  await offer(page).getByRole('button', { name: /Jump to 55%/ }).click();
  await expect.poll(() => currentSectionHref(page)).toBe('c12.xhtml');
  await expect(offer(page)).toHaveCount(0);
  await expect
    .poll(async () => (await placesOf(page, windsId))[me].percentage)
    .toBeGreaterThan(0.5);
  await backToLibrary(page);
  await expect(winds.getByTestId('resume-badge')).toHaveCount(0);
});

test('"Resume from..." lists the latest device first, says how long ago, and leaves out one with no place', async ({ page }) => {
  await resetApp(page);
  const card = await addDiary(page, 'Tides');
  const bookId = await bookIdOf(card);
  await putPlace(page, bookId, 'device-old', { currentCfi: chapterCfi(16), percentage: 0.75, lastRead: Date.now() - 3 * DAY - HOUR });
  await putPlace(page, bookId, 'device-recent', { currentCfi: chapterCfi(9), percentage: 0.4, lastRead: Date.now() - 2 * HOUR - 60_000 });
  // Opened the book and closed it before a page was shown.
  await putPlace(page, bookId, 'device-glance', { currentCfi: '', percentage: 0, lastRead: Date.now() - HOUR });
  // The card shows the place the book would open at: the latest one, not the furthest.
  await expect(card.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
  await expect(card.getByTestId('resume-badge')).toHaveText('40%');

  await openBookMenu(page, card);
  const entries = page.getByRole('menuitem', { name: /%/ });
  await expect(entries).toHaveCount(2);
  await expect(entries.nth(0)).toContainText(/40% • 2\s?h.*ago/);
  await expect(entries.nth(1)).toContainText(/75% • 3\s?d.*ago/);

  // The older one is a real choice too.
  await entries.nth(1).click();
  await waitForReaderReady(page);
  await expect.poll(() => currentSectionHref(page)).toBe('c16.xhtml');
});

test('"No, start from beginning" is remembered, and "Yes" goes to the reading-list place', async ({ page }) => {
  await resetApp(page);
  // A reading list from elsewhere: both books read to 50%.
  await openSettings(page);
  await gotoSettingsTab(page, 'data');
  await page.getByTestId('reading-list-csv-input').setInputFiles({
    name: 'reading-list.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Title,Author,ISBN,My Rating,Exclusive Shelf,Date Read,Filename,Percentage\n' +
        'Tides,Versicle Fixtures,,,currently-reading,,tides.epub,0.5\n' +
        'Winds,Versicle Fixtures,,,currently-reading,,winds.epub,0.5\n',
    ),
  });
  await expect(page.getByText('Import Complete', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Return to Library' }).click();
  const tides = await addDiary(page, 'Tides');
  const winds = await addDiary(page, 'Winds');
  const question = page.getByRole('dialog', { name: 'Resume from Reading List?' });

  await tides.click();
  await expect(question).toContainText('(50%)');
  await captureScreenshot(page, 'multi_device_reading_list_question');
  await question.getByRole('button', { name: 'No, start from beginning' }).click();
  await expect(question).toHaveCount(0);
  await expect.poll(() => currentSectionHref(page)).toBe('c1.xhtml');
  await backToLibrary(page);
  await tides.click();
  await waitForReaderReady(page);
  // Answered once: the contents are reachable, not covered by the same question.
  await page.getByTestId('reader-toc-button').click();
  await expect(page.getByTestId('toc-item-0')).toBeVisible();
  await expect(question).toHaveCount(0);
  await page.getByTestId('toc-item-1').click();
  await expect.poll(() => currentSectionHref(page)).toBe('c2.xhtml');
  await backToLibrary(page);

  await winds.click();
  await question.getByRole('button', { name: 'Yes, jump to location' }).click();
  await expect(question).toHaveCount(0, { timeout: 30000 });
  await expect.poll(() => currentSectionHref(page)).toMatch(/^c(10|11)\.xhtml$/);
  await waitForPersistedWrites(page);
  const landed = await currentSectionHref(page);
  await page.reload();
  await waitForReaderReady(page);
  await expect.poll(() => currentSectionHref(page)).toBe(landed);
  await expect(question).toHaveCount(0);
});

test('Repair uploads what the cloud copy lost, then finds nothing more to do', async ({ page }) => {
  await page.addInitScript({ content: 'window.__VERSICLE_MOCK_FIRESTORE__ = true; window.__VERSICLE_FIRESTORE_DEBOUNCE_MS__ = 20;' });
  await resetApp(page);
  await openSettings(page);
  await gotoSettingsTab(page, 'sync');
  await expect(page.getByText('✓ Connected')).toBeVisible({ timeout: 15000 });

  /** Whether the cloud copy of the library holds `text`. */
  const cloudHolds = (text: string) =>
    page.evaluate((needle) => {
      const all = JSON.parse(localStorage.getItem('versicle_mock_firestore_snapshot') ?? '{}') as Record<string, { snapshotBase64?: string }>;
      return Object.entries(all).some(([path, doc]) => path.includes('/versicle/ws_') && atob(doc.snapshotBase64 ?? '').includes(needle));
    }, text);
  const rename = async (name: string) => {
    await page.locator('#device-name-input').fill(name);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => cloudHolds(name), { timeout: 15000 }).toBe(true);
  };

  await rename('Kitchen Tablet');
  const older = await page.evaluate(() => localStorage.getItem('versicle_mock_firestore_snapshot')!);
  await rename('Bedside Tablet');
  // The cloud loses the second edit; this device still has it.
  await page.evaluate((copy) => localStorage.setItem('versicle_mock_firestore_snapshot', copy), older);
  expect(await cloudHolds('Bedside Tablet')).toBe(false);

  await gotoSettingsTab(page, 'diagnostics');
  const repair = page.getByTestId('sync-diagnostics-repair');
  const result = page.getByTestId('sync-diagnostics-repair-result');
  await repair.click();
  await acceptConfirm(page);
  await expect(result).toHaveText(/^Uploaded .+ the cloud was missing\./, { timeout: 30000 });
  await expect.poll(() => cloudHolds('Bedside Tablet')).toBe(true);
  await captureScreenshot(page, 'multi_device_repair_uploaded');

  await repair.click();
  await acceptConfirm(page);
  await expect(result).toHaveText('Nothing to repair: the cloud already has everything on this device.', { timeout: 30000 });
  await expect(repair).toBeEnabled();
});
