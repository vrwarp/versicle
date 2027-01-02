import type { Page, Route } from '@playwright/test';
import JSZip from 'jszip';
import {
  test,
  expect,
  resetApp,
  waitForReaderReady,
  waitForPersistedWrites,
  openSettings,
  gotoSettingsTab,
  closeSettings,
  acceptConfirm,
  captureScreenshot,
  getReaderFrame,
  noWorkerPastRoutes,
} from './utils';

test.use({ serviceWorkers: noWorkerPastRoutes });

/**
 * Journeys: searching the whole library by meaning (`/search`).
 *
 * Opening a book embeds its text through the Gemini embedding endpoint, and a
 * query is ranked against those vectors on the device. The endpoint is faked
 * here with vectors that are a pure function of the text (its words, hashed
 * into the requested dimensions), so passages that share words with a query
 * really are the closest ones and the ranking below is the app's own.
 */

const GEMINI = 'https://generativelanguage.googleapis.com/**';

interface Reply {
  status: number;
  headers?: Record<string, string>;
  body: unknown;
}

/** The fake endpoint: what it was asked, and a hook to answer differently. */
interface FakeGemini {
  /** Every query sent for embedding, in order (the profile instruction removed). */
  queries: string[];
  /** Every book passage sent for embedding, in order. */
  passages: string[];
  /** Return a reply to use it, or nothing for the regular vector. May take its time. */
  onQuery?: (text: string) => Reply | undefined | Promise<Reply | undefined>;
  onPassage?: (text: string) => Promise<void> | void;
}

const QUERY_PREFIX = 'task: search result | query: ';
const PASSAGE_PREFIX = 'title: none | text: ';

/** A unit vector that depends on nothing but the words of `text`. */
function vectorFor(text: string, dims: number): number[] {
  const values = new Array<number>(dims).fill(0);
  for (const word of text.toLowerCase().match(/[a-z]{4,}/g) ?? []) {
    let hash = 7;
    for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 1_000_003;
    values[hash % dims] += 1;
  }
  const norm = Math.hypot(...values) || 1;
  return values.map((value) => value / norm);
}

async function fakeGemini(page: Page): Promise<FakeGemini> {
  const fake: FakeGemini = { queries: [], passages: [] };
  await page.route(GEMINI, async (route: Route) => {
    const answer = (reply: Reply) =>
      route
        .fulfill({
          status: reply.status,
          contentType: 'application/json',
          headers: {
            'access-control-allow-origin': '*',
            'access-control-expose-headers': 'Retry-After',
            ...reply.headers,
          },
          body: JSON.stringify(reply.body),
        })
        // The page may have moved on (a cancelled search) by the time a held reply is let go.
        .catch(() => {});

    const request = route.request();
    if (!request.url().includes(':embedContent')) {
      await answer({ status: 404, body: { error: { code: 404, message: 'not faked' } } });
      return;
    }
    const payload = request.postDataJSON() as {
      content: { parts: { text: string }[] };
      outputDimensionality: number;
    };
    const text = payload.content.parts[0].text;
    const vector = (content: string): Reply => ({
      status: 200,
      body: { embedding: { values: vectorFor(content, payload.outputDimensionality) } },
    });

    if (text.startsWith(QUERY_PREFIX)) {
      const query = text.slice(QUERY_PREFIX.length);
      fake.queries.push(query);
      await answer((await fake.onQuery?.(query)) ?? vector(query));
      return;
    }
    const passage = text.slice(PASSAGE_PREFIX.length);
    fake.passages.push(passage);
    await fake.onPassage?.(passage);
    await answer(vector(passage));
  });
  return fake;
}

/** Turn the AI features on with a key, as a returning user has them. */
async function configureAi(page: Page) {
  await page.addInitScript(() => {
    if (localStorage.getItem('genai-storage') !== null) return;
    localStorage.setItem(
      'genai-storage',
      JSON.stringify({ state: { isEnabled: true, apiKey: 'e2e-key' }, version: 5 }),
    );
  });
}

interface Book {
  title: string;
  chapters: { title: string; text: string }[];
}

const GARDEN: Book = {
  title: 'Garden Almanac',
  chapters: [
    {
      title: 'Roses',
      text: 'Rose petals bruise easily, so gather them early while the dew still clings. Dried petals keep their perfume through the winter.',
    },
    {
      title: 'Compost',
      text: 'Turn the compost heap every fortnight. Straw, peelings and leaves rot down into dark crumbling soil that feeds the vegetable beds.',
    },
  ],
};

const HARBOUR: Book = {
  title: 'Harbour Stories',
  chapters: [
    {
      title: 'Market Day',
      text: 'The fish market opened before sunrise and the baskets of herring were sold by breakfast. Children chased the gulls between the stalls.',
    },
    {
      title: 'The Lighthouse',
      text: 'The lighthouse keeper climbed the stairs during the storm and trimmed the lantern. Every ship beyond the reef watched for that lantern until morning.',
    },
  ],
};

async function buildEpub(book: Book): Promise<string> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
  );
  const ids = book.chapters.map((_, i) => `c${i + 1}`);
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${book.title}</dc:title>
    <dc:creator>Fixture Author</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="pub-id">urn:uuid:${book.title.toLowerCase().replace(/\s+/g, '-')}</dc:identifier>
  </metadata>
  <manifest>
    ${ids.map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('\n    ')}
    <item id="toc" href="toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>
  </manifest>
  <spine>${ids.map((id) => `<itemref idref="${id}"/>`).join('')}</spine>
</package>`,
  );
  zip.file(
    'OEBPS/toc.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Contents</title></head>
  <body><nav epub:type="toc" id="toc"><ol>
    ${book.chapters.map((chapter, i) => `<li><a href="${ids[i]}.xhtml">${chapter.title}</a></li>`).join('')}
  </ol></nav></body>
</html>`,
  );
  book.chapters.forEach((chapter, i) => {
    zip.file(
      `OEBPS/${ids[i]}.xhtml`,
      `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>${chapter.title}</title></head>
  <body><h1>${chapter.title}</h1><p>${chapter.text}</p></body>
</html>`,
    );
  });
  return zip.generateAsync({ type: 'base64' });
}

const bookCard = (page: Page, book: Book) =>
  page.locator("[data-testid^='book-card-']", { hasText: book.title }).first();

async function importBook(page: Page, book: Book) {
  const base64Data = await buildEpub(book);
  await page.evaluate(
    ({ base64Data, filename }) => {
      const bytes = Uint8Array.from(atob(base64Data), (c) => c.charCodeAt(0));
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([bytes], filename, { type: 'application/epub+zip' }));
      document
        .querySelector('[data-testid="library-view"]')!
        .dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true }));
    },
    { base64Data, filename: `${book.title}.epub` },
  );
  await expect(bookCard(page, book)).toBeVisible({ timeout: 30000 });
}

/** How many books have every one of their chapters embedded, per the stored job rows. */
function fullyIndexedBooks(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('EpubLibraryDB');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction('cache_embed_jobs').objectStore('cache_embed_jobs').getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            const jobs = all.result as { sections: unknown[]; embeddableSections?: number }[];
            db.close();
            resolve(jobs.filter((job) => job.sections.length === job.embeddableSections).length);
          };
        };
      }),
  );
}

async function backToLibrary(page: Page) {
  await page.getByTestId('reader-back-button').click();
  await expect(page.getByTestId('library-view')).toBeVisible();
}

/** Import the books and open each once: opening a book is what embeds it. */
async function indexedLibrary(page: Page, books: Book[]) {
  await configureAi(page);
  await resetApp(page);
  for (const book of books) await importBook(page, book);
  for (const [index, book] of books.entries()) {
    await bookCard(page, book).click();
    await waitForReaderReady(page);
    await expect.poll(() => fullyIndexedBooks(page), { timeout: 20000 }).toBe(index + 1);
    await backToLibrary(page);
  }
}

/** Go to the search view the way a user does: from the library's view picker. */
async function openSearchView(page: Page) {
  await page.getByRole('combobox', { name: 'Select view context' }).click();
  await page.getByRole('option', { name: /search/i }).click();
  await expect(page.getByTestId('global-semantic-search-view')).toBeVisible();
}

const searchBox = (page: Page) => page.getByTestId('semantic-search-input');
const searchButton = (page: Page) => page.getByRole('button', { name: 'Search', exact: true });
// Exact, because a query that differs only in case must not match the heading
// of the search before it.
const resultsFor = (page: Page, query: string) =>
  page.getByRole('heading', { name: `Search results for "${query}"`, exact: true });
/** The passages found, best first. */
const passages = (page: Page) =>
  page.getByTestId('global-semantic-search-view').getByRole('button', { name: /\d+% match/ });

async function search(page: Page, query: string) {
  await searchBox(page).fill(query);
  await searchBox(page).press('Enter');
}

async function clearSearch(page: Page) {
  await page.getByRole('button', { name: 'Clear search input' }).click();
  await expect(page.getByRole('heading', { name: 'Books ready to search' })).toBeVisible();
}

/** A promise with its resolver, to hold a reply until the journey lets it go. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

test.describe('semantic search journey', () => {
  test('a query ranks passages across books and opens the best one in place', async ({ page }) => {
    const gemini = await fakeGemini(page);
    await indexedLibrary(page, [GARDEN, HARBOUR]);
    await openSearchView(page);

    // Both books are fully indexed: no badge, no progress.
    await expect(page.getByText('Not ready')).toHaveCount(0);
    await expect(page.getByTestId('indexing-progress-overlay')).toHaveCount(0);

    const query = 'lighthouse keeper lantern storm';
    await search(page, query);
    await expect(resultsFor(page, query)).toBeVisible();
    await expect(passages(page).first()).toContainText('The Lighthouse');
    await expect(passages(page).first()).toContainText('trimmed the lantern');
    // Passages that share nothing with the query are not padded into the list.
    await expect(page.getByText(/^Found \d+ match(es)? in /)).toHaveText('Found 1 match in 1 book');
    await captureScreenshot(page, 'semantic_search_01_results');

    // The best passage opens its own book, on its own chapter, highlighted.
    await passages(page).first().click();
    await waitForReaderReady(page);
    await expect
      .poll(() => page.evaluate(() => window.__versicleTest?.reader.currentHref() ?? ''))
      .toContain('c2.xhtml');
    await expect
      .poll(() => page.evaluate(() => window.__versicleTest?.reader.highlightCount('search') ?? 0))
      .toBe(1);
    await expect
      .poll(async () => (await getReaderFrame(page)?.locator('body').textContent()) ?? '')
      .toContain('The lighthouse keeper climbed the stairs');
    // The deep link is consumed, so a reload does not jump back here.
    await expect(page).not.toHaveURL(/offset=/);

    // Back is the same results page, served from the stored query vector.
    await page.goBack();
    await expect(resultsFor(page, query)).toBeVisible();
    await expect(passages(page).first()).toContainText('The Lighthouse');
    expect(gemini.queries).toEqual([query]);

    // A result is a keyboard control too; this query belongs to the other book.
    await search(page, 'dried rose petals perfume');
    await expect(resultsFor(page, 'dried rose petals perfume')).toBeVisible();
    await expect(passages(page).first()).toContainText('Rose petals bruise easily');
    await passages(page).first().press('Enter');
    await waitForReaderReady(page);
    await expect
      .poll(async () => (await getReaderFrame(page)?.locator('body').textContent()) ?? '')
      .toContain('Rose petals bruise easily');
  });

  test('history keeps one entry per search, stars them, and survives a reload', async ({ page }) => {
    await fakeGemini(page);
    await indexedLibrary(page, [GARDEN]);
    await openSearchView(page);

    const recent = (query: string) => page.getByRole('button', { name: query, exact: true });

    // The same search in another case is the same search: one entry, not two.
    await search(page, 'Rose petals');
    await expect(resultsFor(page, 'Rose petals')).toBeVisible();
    await search(page, 'rose petals');
    await expect(resultsFor(page, 'rose petals')).toBeVisible();
    await clearSearch(page);
    await expect(page.getByRole('button', { name: /^rose petals$/i })).toHaveCount(1);

    // Star it from its own results.
    await recent('rose petals').click();
    await expect(resultsFor(page, 'rose petals')).toBeVisible();
    await expect(searchBox(page)).toHaveValue('rose petals');
    await page.getByRole('button', { name: 'Save search' }).click();
    await search(page, 'compost heap');
    await expect(resultsFor(page, 'compost heap')).toBeVisible();
    await clearSearch(page);
    await expect(page.getByRole('button', { name: 'Remove rose petals from saved searches' })).toHaveCount(1);
    await expect(recent('compost heap')).toHaveCount(1);
    await captureScreenshot(page, 'semantic_search_02_history');

    // It all survives a reload.
    await waitForPersistedWrites(page);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Remove rose petals from saved searches' })).toHaveCount(1);
    await expect(recent('compost heap')).toHaveCount(1);

    // The star reads "saved" for the search however it is typed, so taking it
    // off must take it off — not save a second spelling.
    await search(page, 'ROSE petals');
    await expect(resultsFor(page, 'ROSE petals')).toBeVisible();
    await page.getByRole('button', { name: 'Remove from saved searches' }).click();
    await expect(page.getByRole('button', { name: 'Save search', exact: true })).toBeVisible();
    await clearSearch(page);
    await expect(page.getByRole('button', { name: /from saved searches$/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^rose petals$/i })).toHaveCount(1);

    // Delete one entry, then clear the rest; neither comes back.
    await page.getByRole('button', { name: 'Delete compost heap from history' }).click();
    await expect(recent('compost heap')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^rose petals$/i })).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear recent' }).click();
    await acceptConfirm(page);
    await expect(page.getByText('Search history')).toHaveCount(0);
    await waitForPersistedWrites(page);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Books ready to search' })).toBeVisible();
    await expect(page.getByText('Search history')).toHaveCount(0);
  });

  test('a failed search says why and Search tries the same query again', async ({ page }) => {
    const gemini = await fakeGemini(page);
    await indexedLibrary(page, [GARDEN]);
    await openSearchView(page);
    const problem = (name: string) => page.getByTestId('global-semantic-search-view').getByRole('heading', { name });

    // Refused for quota. The server words it its own way.
    gemini.onQuery = () => ({
      status: 429,
      headers: { 'Retry-After': '0' },
      body: { error: { code: 429, message: 'Too many requests, slow down.', status: 'UNAVAILABLE' } },
    });
    await search(page, 'compost heap');
    await expect(problem('Too many requests')).toBeVisible();

    // The query is unchanged; pressing Search must still search.
    gemini.onQuery = () => ({ status: 400, body: { error: { code: 400, message: 'API key not valid.' } } });
    await searchButton(page).click();
    await expect(problem('Your API key was not accepted')).toBeVisible();
    expect(gemini.queries).toHaveLength(2);
    await captureScreenshot(page, 'semantic_search_03_error');

    // A reply without a vector is a failure, not "no matches" — and it is not
    // remembered as the answer to this query.
    gemini.onQuery = () => ({ status: 200, body: {} });
    await searchButton(page).click();
    await expect.poll(() => gemini.queries.length).toBe(3);
    await expect(problem('Search failed')).toBeVisible();

    gemini.onQuery = undefined;
    await searchButton(page).click();
    await expect(resultsFor(page, 'compost heap')).toBeVisible();
    await expect(passages(page).first()).toContainText('Turn the compost heap');
    expect(gemini.queries).toHaveLength(4);
  });

  test('offline, a past search still answers and a new one waits for the network', async ({ page, context }) => {
    const gemini = await fakeGemini(page);
    await indexedLibrary(page, [GARDEN]);
    await openSearchView(page);
    await search(page, 'rose petals');
    await expect(resultsFor(page, 'rose petals')).toBeVisible();

    await context.setOffline(true);
    await search(page, 'compost heap');
    await expect(page.getByRole('heading', { name: 'You are offline' })).toBeVisible();
    await search(page, 'rose petals');
    await expect(passages(page).first()).toContainText('Rose petals bruise easily');
    await search(page, 'compost heap');
    await expect(page.getByRole('heading', { name: 'You are offline' })).toBeVisible();
    expect(gemini.queries).toEqual(['rose petals']);

    await context.setOffline(false);
    await searchButton(page).click();
    await expect(passages(page).first()).toContainText('Turn the compost heap');
    expect(gemini.queries).toEqual(['rose petals', 'compost heap']);
  });

  test('only the latest search shows, and a cancelled one stays cancelled', async ({ page }) => {
    const gemini = await fakeGemini(page);
    await indexedLibrary(page, [GARDEN, HARBOUR]);
    await openSearchView(page);
    const searching = page.getByRole('status').filter({ hasText: 'Searching your library' });

    // The first search is still waiting on its vector when the second is made.
    const slow = gate();
    gemini.onQuery = async (text) => {
      if (text === 'rose petals') await slow.opened;
      return undefined;
    };
    await search(page, 'rose petals');
    await expect(searching).toBeVisible();
    await search(page, 'lighthouse lantern');
    await expect(resultsFor(page, 'lighthouse lantern')).toBeVisible();

    // Its answer arrives last, and must not replace what the reader asked for.
    const lateAnswer = page.waitForResponse(
      (response) => response.url().includes(':embedContent') && (response.request().postData() ?? '').includes('rose petals'),
    );
    slow.open();
    await (await lateAnswer).finished();
    await waitForPersistedWrites(page);
    await expect(resultsFor(page, 'lighthouse lantern')).toBeVisible();
    await expect(passages(page).first()).toContainText('The Lighthouse');

    // Clearing the box while a search runs cancels it: no results, no history.
    const cancelled = gate();
    gemini.onQuery = async () => {
      await cancelled.opened;
      return undefined;
    };
    await search(page, 'compost heap');
    await expect(searching).toBeVisible();
    await clearSearch(page);
    const cancelledAnswer = page.waitForResponse(
      (response) => response.url().includes(':embedContent') && (response.request().postData() ?? '').includes('compost heap'),
    );
    cancelled.open();
    await (await cancelledAnswer).finished();
    await waitForPersistedWrites(page);
    await expect(page.getByRole('heading', { name: 'Books ready to search' })).toBeVisible();
    await expect(searchBox(page)).toHaveValue('');
    await expect(page.getByRole('button', { name: 'lighthouse lantern', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'compost heap', exact: true })).toHaveCount(0);
  });

  test('without a key it asks for one, and the same search works once it is there', async ({ page }) => {
    const gemini = await fakeGemini(page);
    await resetApp(page);
    await openSearchView(page);
    await expect(page.getByText(/^Your library is empty\./)).toBeVisible();

    await page.getByRole('combobox', { name: 'Select view context' }).click();
    await page.getByRole('option', { name: /library/i }).click();
    await importBook(page, GARDEN);
    await openSearchView(page);
    await expect(page.getByText('Not ready')).toBeVisible();
    await search(page, 'rose petals');
    await expect(page.getByRole('heading', { name: 'API key required' })).toBeVisible();

    await openSettings(page);
    await gotoSettingsTab(page, 'genai');
    await page.locator('#genai-toggle').click();
    await page.locator('#genai-api-key').fill('e2e-key');
    await closeSettings(page);

    // Nothing is embedded yet, so no wording of the query could match: say
    // that, and do not spend a request on it.
    await searchButton(page).click();
    await expect(page.getByText(/None of your books are ready to search yet\./)).toBeVisible();
    await expect(page.getByText('No matching passages found')).toHaveCount(0);
    expect(gemini.queries).toEqual([]);

    // Open the book as the message says, and the same search finds it.
    await page.getByRole('combobox', { name: 'Select view context' }).click();
    await page.getByRole('option', { name: /library/i }).click();
    await bookCard(page, GARDEN).click();
    await waitForReaderReady(page);
    await expect.poll(() => fullyIndexedBooks(page), { timeout: 20000 }).toBe(1);
    await backToLibrary(page);
    await openSearchView(page);
    await expect(page.getByText('Not ready')).toHaveCount(0);
    await search(page, 'rose petals');
    await expect(passages(page).first()).toContainText('Rose petals bruise easily');
  });

  test('the indexing badge follows the book while it is being embedded', async ({ page }) => {
    const gemini = await fakeGemini(page);
    await configureAi(page);
    await resetApp(page);
    // Progress is saved every five chapters, so the seventh leaves it part-way.
    const long: Book = {
      title: 'Seven Chapters',
      chapters: Array.from({ length: 7 }, (_, i) => ({
        title: `Part ${i + 1}`,
        text: `This is the opening paragraph of part number ${i + 1}, long enough to be worth embedding.`,
      })),
    };
    await importBook(page, long);

    const sixth = gate();
    gemini.onPassage = async () => {
      if (gemini.passages.length > 5) await sixth.opened;
    };
    await bookCard(page, long).click();
    await waitForReaderReady(page);
    await expect.poll(() => gemini.passages.length, { timeout: 20000 }).toBe(6);
    await backToLibrary(page);
    await openSearchView(page);

    const progress = page.getByRole('progressbar', { name: `Getting ${long.title} ready to search` });
    await expect(progress).toBeVisible();
    await expect(progress).toHaveAttribute('aria-valuenow', '71');
    await captureScreenshot(page, 'semantic_search_04_indexing');

    // The rest is embedded while this view is open; the badge must say so.
    sixth.open();
    await expect(page.getByTestId('indexing-progress-overlay')).toHaveCount(0);
    await expect(page.getByText('Not ready')).toHaveCount(0);
    expect(gemini.passages).toHaveLength(7);
  });

  test('unreadable index data does not make the library look empty', async ({ page }) => {
    // Every read of the indexing progress fails, as it does on a damaged store.
    await page.addInitScript(() => {
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
        if (this.name === 'cache_embed_jobs') throw new DOMException('damaged', 'UnknownError');
        return get.call(this, key);
      };
    });
    await fakeGemini(page);
    await resetApp(page);
    await importBook(page, GARDEN);
    await openSearchView(page);
    await expect(page.getByText('Not ready')).toBeVisible();
    await expect(page.getByText('Your library is empty')).toHaveCount(0);
  });
});
