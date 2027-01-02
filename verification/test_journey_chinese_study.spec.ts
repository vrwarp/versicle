/**
 * Chinese study journeys: the vocab card (select text -> graduation cap)
 * against the pinyin overlay on the page.
 *
 * The book is built here so its text can hold what the shared fixtures do not:
 * characters whose reading depends on the sentence (还 hái/huán, 行 xíng/háng,
 * 都 dōu/dū) and a rare one no engine can read (𠮷, outside the BMP).
 *
 * The dictionary is answered by a handful of real CC-CEDICT rows, in the form
 * the compiled artifact stores them, so no journey waits for the 15 MB import.
 * verify_dictionary_import.spec.ts covers the artifact itself.
 */
import JSZip from 'jszip';
import type { Locator, Page } from '@playwright/test';
import {
  test,
  expect,
  captureScreenshot,
  resetApp,
  waitForPersistedWrites,
  waitForReaderReady,
  noWorkerPastRoutes,
} from './utils';

test.use({ serviceWorkers: noWorkerPastRoutes });

const TITLE = 'Chinese Study Book';
const SENTENCE = '他还在步行去银行，书都好。';
/** The page's annotations in reading order; 𠮷 has no reading, so it has none. */
const PAGE_READINGS = [
  ...['dì', 'yī', 'zhāng'],
  ...['tā', 'hái', 'zài', 'bù', 'xíng', 'qù', 'yín', 'háng', 'shū', 'dōu', 'hǎo'],
  ...['yě', 'jiā', 'de', 'zhōng', 'wén'],
];

const DICTIONARY: Record<string, [string, string]> = {
  还: ['Huan2 / hai2 / huan2', 'surname Huan | still; yet; even more | to pay back; to return'],
  行: ['hang2 / heng2 / xing2', '(bound form) row; line | to walk; to go; to travel'],
  银: ['yin2', 'silver; silver-colored; (bound form) relating to money'],
  銀: ['yin2', 'silver; silver-colored; (bound form) relating to money'],
  银行: ['yin2 hang2', 'bank; CL:家[jia1],個|个[ge4]'],
  銀行: ['yin2 hang2', 'bank; CL:家[jia1],個|个[ge4]'],
  步行: ['bu4 xing2', 'to go on foot; to walk'],
  书: ['Shu1 / shu1', 'abbr. for 書經|书经[Shu1 jing1] | book; letter; document'],
};

async function serveDictionary(page: Page) {
  await page.context().route('**/dict/cedict.json*', (route) => route.fulfill({ json: DICTIONARY }));
}

async function buildBook(): Promise<string> {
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
    <dc:title>${TITLE}</dc:title>
    <dc:language>zh-CN</dc:language>
    <dc:identifier id="pub-id">urn:uuid:chinese-study-book</dc:identifier>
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
  <body><nav epub:type="toc" id="toc"><ol><li><a href="c1.xhtml">第一章</a></li></ol></nav></body>
</html>`,
  );
  zip.file(
    'OEBPS/c1.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>第一章</title></head>
  <body><h1>第一章</h1><p>${SENTENCE}</p><p>\u{20BB7}野家的中文。</p></body>
</html>`,
  );
  return zip.generateAsync({ type: 'base64' });
}

async function openStudyBook(page: Page) {
  await resetApp(page);
  await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([bytes], 'chinese-study.epub', { type: 'application/epub+zip' }));
    document
      .querySelector('[data-testid="library-view"]')!
      .dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true }));
  }, await buildBook());
  const card = page.locator("[data-testid^='book-card-']", { hasText: TITLE }).first();
  await expect(card).toBeVisible({ timeout: 15000 });
  await card.click();
  await expect(page.getByTestId('reader-view')).toBeVisible();
  await waitForReaderReady(page);
}

/** Open the visual settings, do something in them, and close them again. */
async function inVisualSettings(page: Page, act: () => Promise<void>) {
  await page.getByTestId('reader-visual-settings-button').click();
  await expect(page.getByTestId('book-language-select')).toBeVisible();
  await act();
  await page.getByTestId('visual-settings-close-button').click();
  await expect(page.getByTestId('book-language-select')).toHaveCount(0);
}

function overlay(page: Page): Locator {
  return page.locator('[data-testid="reader-iframe-container"] .font-pinyin');
}

async function showPinyin(page: Page) {
  await inVisualSettings(page, () => page.getByTestId('show-pinyin-switch').click());
  await expect(overlay(page)).toHaveText(PAGE_READINGS);
}

/** Select `text` in the book and open the vocab card for it. */
async function openVocabCard(page: Page, text: string): Promise<Locator> {
  const body = page.locator('[data-testid="reader-iframe-container"] iframe').contentFrame().locator('body');
  await expect(async () => {
    await body.evaluate((el, wanted) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node.textContent ?? '').indexOf(wanted);
        if (at === -1) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + wanted.length);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new MouseEvent('mouseup', { view: window, bubbles: true, cancelable: true }));
        return;
      }
      throw new Error(`"${wanted}" is not on the page`);
    }, text);
    await expect(page.getByTestId('compass-pill-annotation')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
  await page.getByTestId('popover-vocab-button').click();
  const card = page.getByTestId('compass-pill-vocab-triage');
  await expect(card).toBeVisible();
  return card;
}

function tiles(card: Locator, char?: string): Locator {
  return card.locator('button[aria-pressed]', char ? { hasText: char } : {});
}

/** Overlay readings minus some, e.g. those of a character now marked known. */
function without(...readings: string[]): string[] {
  return PAGE_READINGS.filter((reading) => !readings.includes(reading));
}

test('The vocab card reads each character the way the page does and explains it', async ({ page }) => {
  await serveDictionary(page);
  await openStudyBook(page);
  await showPinyin(page);

  const card = await openVocabCard(page, '还在步行去银行，书都好');
  // One toggle per character: the comma in the selection is not vocabulary.
  await expect(tiles(card)).toHaveCount(10);
  // In context: 还 is not the surname Huán, and the two 行 differ.
  await expect(tiles(card).locator('.font-pinyin')).toHaveText([
    'hái', 'zài', 'bù', 'xíng', 'qù', 'yín', 'háng', 'shū', 'dōu', 'hǎo',
  ]);

  await card.getByRole('button', { name: 'Show meaning of 银' }).click();
  const details = page.getByTestId('vocab-tile-details');
  await expect(details).toContainText('[yín]');
  await expect(details).toContainText('silver');
  await expect(details).toContainText('银行 [yín háng]');
  await expect(details).toContainText('CL:家 [jiā],个 [gè]');
  await captureScreenshot(page, 'chinese_study_01_details');

  await page.keyboard.press('Escape');
  await expect(details).toHaveCount(0);
  await card.getByRole('button', { name: 'Show meaning of 还' }).click();
  await expect(details).toContainText('[hái / huán / Huán]');
});

test('A character marked known loses its pinyin until it is unmarked, across a reload', async ({ page }) => {
  await serveDictionary(page);
  await openStudyBook(page);
  await showPinyin(page);

  let card = await openVocabCard(page, '步行去银行');
  await tiles(card, '行').first().click();
  // Known is per character, not per place: both 行 are marked.
  await expect(tiles(card, '行').first()).toHaveAttribute('aria-pressed', 'true');
  await expect(tiles(card, '行').last()).toHaveAttribute('aria-pressed', 'true');
  await expect(tiles(card, '银')).toHaveAttribute('aria-pressed', 'false');
  await card.getByRole('button', { name: 'Done' }).click();
  await expect(card).toHaveCount(0);
  await expect(overlay(page)).toHaveText(without('xíng', 'háng'));

  await waitForPersistedWrites(page);
  await page.reload();
  await waitForReaderReady(page);
  await expect(overlay(page)).toHaveText(without('xíng', 'háng'));

  card = await openVocabCard(page, '步行去银行');
  await expect(tiles(card, '行').first()).toHaveAttribute('aria-pressed', 'true');
  await tiles(card, '行').last().click();
  await expect(tiles(card, '行').first()).toHaveAttribute('aria-pressed', 'false');
  await card.getByRole('button', { name: 'Done' }).click();
  await expect(overlay(page)).toHaveText(PAGE_READINGS);
});

test('Traditional display keeps the readings, the meanings and the known characters', async ({ page }) => {
  await serveDictionary(page);
  await openStudyBook(page);
  await showPinyin(page);
  const body = page.locator('[data-testid="reader-iframe-container"] iframe').contentFrame().locator('body');

  await inVisualSettings(page, () => page.getByTestId('force-traditional-switch').click());
  await expect(body).toContainText('他還在步行去銀行，書都好。');
  await expect(overlay(page)).toHaveText(PAGE_READINGS);

  const card = await openVocabCard(page, '還在步行去銀行');
  await expect(tiles(card).locator('.font-pinyin')).toHaveText(['hái', 'zài', 'bù', 'xíng', 'qù', 'yín', 'háng']);
  await card.getByRole('button', { name: 'Show meaning of 銀' }).click();
  await expect(page.getByTestId('vocab-tile-details')).toContainText('銀行 [yín háng]');
  await page.keyboard.press('Escape');
  await tiles(card, '銀').click();
  await card.getByRole('button', { name: 'Done' }).click();
  await expect(overlay(page)).toHaveText(without('yín'));

  // 銀 and 银 are one character to a learner: it stays known in Simplified.
  await inVisualSettings(page, () => page.getByTestId('force-traditional-switch').click());
  await expect(body).toContainText(SENTENCE);
  await expect(overlay(page)).toHaveText(without('yín'));
});

test('A failed dictionary download says so, leaves the card usable and can be retried', async ({ page }) => {
  let online = false;
  await page.context().route('**/dict/cedict.json*', (route) =>
    online ? route.fulfill({ json: DICTIONARY }) : route.fulfill({ status: 503, body: 'down' }),
  );
  await openStudyBook(page);
  await showPinyin(page);

  const card = await openVocabCard(page, '步行去银行');
  const failure = card.getByText('Couldn’t load meanings');
  await expect(failure).toBeVisible();
  // The readings do not come from the dictionary, and marking still works.
  await expect(tiles(card).locator('.font-pinyin')).toHaveText(['bù', 'xíng', 'qù', 'yín', 'háng']);
  await tiles(card, '去').click();
  await expect(overlay(page)).toHaveText(without('qù'));
  // The meaning says what is wrong instead of opening empty.
  await card.getByRole('button', { name: 'Show meaning of 步' }).click();
  await expect(page.getByRole('dialog', { name: 'Meaning of 步' })).toContainText('The dictionary could not be loaded.');
  await page.keyboard.press('Escape');
  await captureScreenshot(page, 'chinese_study_02_dictionary_failed');

  online = true;
  await card.getByRole('button', { name: 'Try again' }).click();
  await expect(failure).toHaveCount(0);
  await card.getByRole('button', { name: 'Show meaning of 步' }).click();
  await expect(page.getByTestId('vocab-tile-details')).toContainText('to go on foot');
});

test('The vocab card works from the keyboard without losing the focused tile', async ({ page }) => {
  await serveDictionary(page);
  await openStudyBook(page);

  const card = await openVocabCard(page, '银行');
  const silver = tiles(card, '银');
  const meaning = card.getByRole('button', { name: 'Show meaning of 银' });
  await expect(meaning).toBeVisible();

  await silver.focus();
  await page.keyboard.press('Enter');
  await expect(silver).toHaveAttribute('aria-pressed', 'true');
  await expect(silver).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(silver).toHaveAttribute('aria-pressed', 'false');

  await page.keyboard.press('Tab');
  await expect(meaning).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('vocab-tile-details')).toContainText('silver');
  // Escape closes the meaning, not the card, and gives the focus back.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('vocab-tile-details')).toHaveCount(0);
  await expect(card).toBeVisible();
  await expect(meaning).toBeFocused();

  // Hover exists only where there is a mouse: the desktop project.
  if ((page.viewportSize()?.width ?? 0) > 500) {
    await silver.hover();
    await expect(page.getByTestId('vocab-tile-details')).toContainText('silver');
    await expect(meaning).toBeFocused();
    await page.mouse.move(2, 2);
    await expect(page.getByTestId('vocab-tile-details')).toHaveCount(0);
  }
});

/** Where the annotated characters are, and how far the worst annotation is from its own. */
async function measureAlignment(page: Page): Promise<{ glyphs: number[]; worst: number }> {
  return page.evaluate(() => {
    const container = document.querySelector('[data-testid="reader-iframe-container"]')!;
    const iframe = container.querySelector('iframe');
    const doc = iframe?.contentDocument;
    // The page is taken down and rendered again when the window changes size.
    if (!iframe || !doc?.body) return { glyphs: [], worst: Number.MAX_SAFE_INTEGER };
    const frameBox = iframe.getBoundingClientRect();
    const glyphs: { x: number; top: number }[] = [];
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      for (let i = 0; i < text.length; i++) {
        if (!/[一-鿿]/.test(text[i])) continue;
        const range = doc.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const box = range.getBoundingClientRect();
        glyphs.push({ x: frameBox.left + box.left + box.width / 2, top: frameBox.top + box.top });
      }
    }
    const spans = Array.from(container.querySelectorAll('.font-pinyin'), (el) => el.getBoundingClientRect());
    const worst =
      spans.length !== glyphs.length
        ? Number.MAX_SAFE_INTEGER
        : Math.max(
            ...spans.map((box, i) =>
              Math.max(Math.abs((box.left + box.right) / 2 - glyphs[i].x), Math.abs(box.bottom + 2 - glyphs[i].top)),
            ),
          );
    return { glyphs: glyphs.flatMap((g) => [Math.round(g.x), Math.round(g.top)]), worst };
  });
}

test('Pinyin stays above its characters when the text is resized or the window is', async ({ page }) => {
  await openStudyBook(page);
  await showPinyin(page);
  await expect.poll(async () => (await measureAlignment(page)).worst).toBeLessThanOrEqual(2);

  const changes: Record<string, () => Promise<void>> = {
    'line height': () =>
      inVisualSettings(page, async () => {
        // Past the 1.8 the pinyin display already enforces.
        const increase = page.getByRole('button', { name: 'Increase line height' });
        for (let i = 0; i < 6; i++) await increase.click();
      }),
    'font size': () =>
      inVisualSettings(page, async () => {
        const increase = page.getByRole('button', { name: 'Increase font size' });
        for (let i = 0; i < 4; i++) await increase.click();
      }),
    window: async () => {
      const { width, height } = page.viewportSize()!;
      await page.setViewportSize({ width: Math.round(width * 0.8), height });
    },
  };
  for (const [what, change] of Object.entries(changes)) {
    const before = (await measureAlignment(page)).glyphs;
    await change();
    await expect.poll(async () => (await measureAlignment(page)).glyphs, `${what} moves the text`).not.toEqual(before);
    await expect
      .poll(async () => (await measureAlignment(page)).worst, `pinyin follows the text: ${what}`)
      .toBeLessThanOrEqual(2);
  }
  await captureScreenshot(page, 'chinese_study_03_resized');
});

test('Chinese reading settings follow the book language', async ({ page }) => {
  await openStudyBook(page);
  await showPinyin(page);

  const language = page.getByRole('combobox', { name: 'Book Language' });
  const setLanguage = async (name: string) => {
    await language.click();
    await page.getByRole('option', { name }).click();
    await expect(language).toContainText(name);
  };
  await inVisualSettings(page, async () => {
    await expect(page.getByRole('slider', { name: 'Pinyin size percentage' })).toBeVisible();
    await setLanguage('English (en)');
    await expect(page.getByText('Chinese Reading')).toHaveCount(0);
  });
  // Not a Chinese book: nothing is annotated, although pinyin is still on.
  await expect(overlay(page)).toHaveCount(0);

  await inVisualSettings(page, async () => {
    await setLanguage('Chinese (zh)');
    await expect(page.getByTestId('show-pinyin-switch')).toBeChecked();
  });
  await expect(overlay(page)).toHaveText(PAGE_READINGS);
});
