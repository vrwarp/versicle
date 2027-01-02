/**
 * Journey: searching inside the open book — from the typed query to the match
 * on the page, for text the way publishers set it, and through the moments
 * that go wrong: the index still building, the search worker dying, a panel
 * closed and reopened, another book.
 */
import JSZip from 'jszip';
import type { Page } from '@playwright/test';
import {
  test,
  expect,
  resetApp,
  captureScreenshot,
  currentSectionHref,
  waitForReaderReady,
} from './utils';

/** Pages of text without any word the tests search for. */
const filler = (n: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<p>Paragraph ${i + 1}. The ferry left the quay a little after seven, while the gulls were still quarrelling over the catch, and nobody in the village could say who had planted the row of pear trees.</p>`,
  ).join('');

/** Typeset text next to what a reader would type to find it. */
const TYPESET: { typed: string; html: string; shown: string }[] = [
  { typed: "didn't", html: 'He didn’t answer.', shown: 'didn’t' },
  { typed: '"Never again,"', html: '“Never again,” she wrote.', shown: '“Never again,”' },
  { typed: 'twenty-seven', html: 'All twenty‑seven of them.', shown: 'twenty‑seven' },
  { typed: '1914-1918', html: 'The years 1914–1918.', shown: '1914–1918' },
  { typed: 'perhaps...', html: 'Tomorrow, perhaps… or not.', shown: 'perhaps…' },
  { typed: 'extraordinary', html: 'An extra&#173;ordi&#173;nary evening.', shown: 'extraordinary' },
  { typed: 'crème brûlée', html: 'The cre&#x300;me bru&#x302;le&#x301;e was cold.', shown: 'cre\u0300me bru\u0302le\u0301e' },
  { typed: 'NAÏVE', html: 'A naïve question.', shown: 'naïve' },
  { typed: 'over the harbour wall', html: 'It fell over\n      the harbour\n wall.', shown: 'over the harbour wall' },
  { typed: 'C++ (a.b*c) [x|y] $5 ^\\', html: 'See C++ (a.b*c) [x|y] $5 ^\\ here.', shown: 'C++ (a.b*c) [x|y] $5 ^\\' },
  { typed: '怡红院', html: '宝玉住在怡红院里。', shown: '怡红院' },
];

/**
 * Four chapters: the typeset samples, `lantern` far apart in two chapters
 * (three times in one, once in capitals in the other), and more barnacles than
 * one result list holds.
 */
const HARBOUR_CHAPTERS = [
  `<h1>Samples</h1>${TYPESET.map((t) => `<p>${t.html}</p>`).join('')}`,
  `<h1>The Quay</h1>${filler(20)}<p>First a lantern was lit.</p>${filler(20)}<p>Then a second lantern.</p>${filler(20)}<p>And the third lantern went out.</p>`,
  `<h1>The Mill</h1>${filler(30)}<p>MIND THE LANTERN, said the board.</p>${filler(5)}`,
  `<h1>The Hull</h1><p>${'barnacle and '.repeat(60)}rust.</p>`,
];

async function buildEpub(title: string, chapters: string[]): Promise<Buffer> {
  const zip = new JSZip();
  const doc = (body: string) =>
    `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title></head><body>${body}</body></html>`;
  const ids = chapters.map((_, i) => `c${i + 1}`);
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  );
  zip.file(
    'content.opf',
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">reader-search-${title}</dc:identifier><dc:title>${title}</dc:title><dc:creator>Fixture</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${ids
      .map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`)
      .join('')}</manifest><spine>${ids.map((id) => `<itemref idref="${id}"/>`).join('')}</spine></package>`,
  );
  zip.file(
    'nav.xhtml',
    doc(`<nav epub:type="toc"><ol>${ids.map((id) => `<li><a href="${id}.xhtml">Part ${id}</a></li>`).join('')}</ol></nav>`),
  );
  ids.forEach((id, i) => zip.file(`${id}.xhtml`, doc(chapters[i])));
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function importBook(page: Page, title: string, chapters: string[]) {
  await page.getByTestId('hidden-file-input').setInputFiles({
    name: `${title}.epub`,
    mimeType: 'application/epub+zip',
    buffer: await buildEpub(title, chapters),
  });
  await expect(card(page, title)).toBeVisible({ timeout: 30000 });
}

const card = (page: Page, title: string) =>
  page.locator('[data-testid^="book-card-"]').filter({ hasText: title });
const panel = (page: Page) => page.getByTestId('reader-search-sidebar');
const input = (page: Page) => page.getByTestId('search-input');
const results = (page: Page) => panel(page).locator('[data-testid^="search-result-"]');
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;

async function openBook(page: Page, title: string) {
  await card(page, title).click();
  await waitForReaderReady(page);
}

async function openHarbour(page: Page) {
  await resetApp(page);
  await importBook(page, 'Harbour', HARBOUR_CHAPTERS);
  await openBook(page, 'Harbour');
}

async function openPanel(page: Page) {
  await page.getByTestId('reader-search-button').click();
  await expect(panel(page)).toBeVisible();
}

/** Back with a panel open closes the panel. */
async function closePanel(page: Page) {
  await page.getByTestId('reader-back-button').click();
  await expect(panel(page)).toHaveCount(0);
}

async function search(page: Page, query: string) {
  await input(page).fill(query);
  await input(page).press('Enter');
}

/** The reader is in `section`, on the page that shows the one flashed match. */
async function expectLandedOn(page: Page, section: string) {
  await expect.poll(() => currentSectionHref(page)).toContain(section);
  await expect
    .poll(() => page.evaluate(() => window.__versicleTest?.reader.highlightCount('search') ?? 0))
    .toBe(1);
  // By its box: toBeInViewport() never sees a shape inside an SVG in WebKit.
  await expect
    .poll(async () => {
      const box = await page.locator('.search-highlight rect').first().boundingBox();
      const { width, height } = page.viewportSize()!;
      return !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
    })
    .toBe(true);
}

/**
 * Stands between the app and its search worker. `hold` parks what the app posts
 * to it, `release` delivers what was parked, `crash` is what the browser
 * reports when a worker dies (the app then terminates it).
 */
async function interceptSearchWorker(page: Page, startHeld: boolean) {
  await page.addInitScript((held) => {
    let holding = held;
    let parked: (() => void)[] = [];
    const searchWorkers: Worker[] = [];
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes('search.worker')) return;
        searchWorkers.push(this);
        this.postMessage = (message: unknown, transfer?: Transferable[] | StructuredSerializeOptions) => {
          const deliver = () => super.postMessage(message, transfer as Transferable[]);
          if (holding) parked.push(deliver);
          else deliver();
        };
      }
    };
    window.addEventListener('test:search-worker', (event) => {
      const action = (event as CustomEvent<string>).detail;
      if (action === 'hold') holding = true;
      if (action === 'crash') {
        parked = [];
        searchWorkers.at(-1)?.dispatchEvent(new ErrorEvent('error', { message: 'worker died' }));
      }
      if (action === 'release') {
        holding = false;
        parked.forEach((deliver) => deliver());
        parked = [];
      }
    });
  }, startHeld);
}

const searchWorker = (page: Page, action: 'hold' | 'release' | 'crash') =>
  page.evaluate(
    (detail) => window.dispatchEvent(new CustomEvent('test:search-worker', { detail })),
    action,
  );

test('a match opens on its own page, and reopening the panel returns to the list', async ({ page }) => {
  await openHarbour(page);
  await openPanel(page);
  await search(page, 'Lantern');

  // Three in one chapter and the capitals in the next, each on its own.
  await expect(results(page)).toHaveCount(4);
  await expect(results(page).nth(2)).toContainText('And the third lantern went out');
  await expect(results(page).nth(3)).toContainText('MIND THE LANTERN');
  await captureScreenshot(page, 'reader_search_results');

  await results(page).nth(2).click();
  await expectLandedOn(page, 'c2.xhtml');
  // On a phone the panel would cover the match, so it steps aside.
  if (isPhone(page)) await expect(panel(page)).toHaveCount(0);
  else await closePanel(page);
  await captureScreenshot(page, 'reader_search_match');

  await openPanel(page);
  await expect(input(page)).toHaveValue('Lantern');
  await expect(results(page)).toHaveCount(4);
  await results(page).nth(3).click();
  await expectLandedOn(page, 'c3.xhtml');
});

test('tapping two matches quickly lands on the second one only', async ({ page }) => {
  // The panel has to stay open between the taps, which it does beside the page
  // and not over it: a desktop-width journey in both projects.
  await page.setViewportSize({ width: 1280, height: 800 });
  await openHarbour(page);
  await openPanel(page);
  await search(page, 'lantern');
  await expect(results(page)).toHaveCount(4);

  await results(page).evaluateAll((items) => {
    (items[0] as HTMLElement).click();
    (items[3] as HTMLElement).click();
  });

  await expectLandedOn(page, 'c3.xhtml');
});

test('what a keyboard types finds what a publisher typesets', async ({ page }) => {
  await openHarbour(page);
  await openPanel(page);

  for (const { typed, shown } of TYPESET) {
    await test.step(typed, async () => {
      await search(page, typed);
      await expect(results(page)).toHaveCount(1);
      // Exactly the match is marked inside the excerpt.
      await expect(results(page).locator('strong')).toHaveText(shown);
    });
  }

  // Never a pattern: as one, this would match everything.
  await search(page, '.*');
  await expect(panel(page).getByText('No results found')).toBeVisible();

  // The typeset match is found on the page too, not only in the list.
  await search(page, 'extraordinary');
  await results(page).first().click();
  await expectLandedOn(page, 'c1.xhtml');
});

test('a long list says it is cut short, and clearing the field clears the list', async ({ page }) => {
  await openHarbour(page);
  await openPanel(page);
  const submit = panel(page).getByRole('button', { name: 'Search', exact: true });
  await expect(submit).toBeDisabled();
  await input(page).fill('   ');
  await expect(submit).toBeDisabled();

  await input(page).fill('barnacle');
  await submit.click();
  await expect(results(page)).toHaveCount(50);
  await expect(panel(page).getByText('Showing the first 50 matches')).toBeVisible();

  await panel(page).getByRole('button', { name: 'Clear search' }).click();
  await expect(results(page)).toHaveCount(0);
  await expect(input(page)).toHaveValue('');
  await expect(input(page)).toBeFocused();

  // The caret is back in the field: type the next one straight away.
  await page.keyboard.type('zeppelin');
  await page.keyboard.press('Enter');
  await expect(panel(page).getByText('No results found')).toBeVisible();
  await input(page).fill('');
  await expect(panel(page).getByText('No results found')).toHaveCount(0);

  // Cleared stays cleared.
  await closePanel(page);
  await openPanel(page);
  await expect(input(page)).toHaveValue('');
  await expect(results(page)).toHaveCount(0);
});

test('a search submitted while the book is being indexed waits for the index', async ({ page }) => {
  await interceptSearchWorker(page, true);
  await openHarbour(page);
  await openPanel(page);
  await expect(panel(page).getByText('Indexing book...')).toBeVisible();

  await search(page, 'lantern');
  await expect(panel(page).getByText('Searching...')).toBeVisible();
  await expect(panel(page).getByText('No results found')).toHaveCount(0);
  // Typing on does not change what was asked.
  await input(page).fill('lantern fish');

  await searchWorker(page, 'release');
  await expect(results(page)).toHaveCount(4);
  await expect(panel(page).getByText('Indexing book...')).toHaveCount(0);
});

test('search recovers from its worker dying, without reopening the panel', async ({ page }) => {
  await interceptSearchWorker(page, false);
  await openHarbour(page);
  await openPanel(page);
  await search(page, 'lantern');
  await expect(results(page)).toHaveCount(4);

  // The worker dies holding a search it never answered.
  await searchWorker(page, 'hold');
  await search(page, 'barnacle');
  await expect(panel(page).getByText('Searching...')).toBeVisible();
  await searchWorker(page, 'crash');
  await expect(page.getByText('Search failed').first()).toBeVisible();
  await expect(panel(page).getByText('Searching...')).toHaveCount(0);
  await expect(panel(page).getByText('No results found')).toHaveCount(0);

  await searchWorker(page, 'release');
  await search(page, 'lantern');
  await expect(results(page)).toHaveCount(4);
});

test('another book starts with an empty panel and searches its own text', async ({ page }) => {
  await resetApp(page);
  await importBook(page, 'Harbour', HARBOUR_CHAPTERS);
  await importBook(page, 'Orchard', [`<h1>Pears</h1><p>Marta kept the ledger.</p>${filler(5)}`]);

  await openBook(page, 'Harbour');
  await openPanel(page);
  await search(page, 'lantern');
  await expect(results(page)).toHaveCount(4);
  await closePanel(page);
  await page.getByTestId('reader-back-button').click();

  await openBook(page, 'Orchard');
  await openPanel(page);
  await expect(input(page)).toHaveValue('');
  await expect(results(page)).toHaveCount(0);
  await search(page, 'lantern');
  await expect(panel(page).getByText('No results found')).toBeVisible();
  await search(page, 'ledger');
  await expect(results(page)).toHaveCount(1);
});
