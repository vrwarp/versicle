import type { Page } from '@playwright/test';
import JSZip from 'jszip';
import { test, expect } from './utils';
import { resetApp, captureScreenshot, getReaderFrame, waitForReaderReady } from './utils';

/**
 * Journey: books that declare their text size differently read at the SAME
 * size.
 *
 * At import the app measures each book's body-text size; in the reader it
 * scales the book so that size lands on the user's setting. The books below
 * carry identical text and differ ONLY in how they say how big it is — each
 * one a shape real EPUBs ship in, and each one a way the measurement used to
 * disagree with what the reader then scaled (the rendered size at a 100%
 * setting is noted per book; all of them should have been 16px).
 */
interface BookShape {
  /** Also the book's title, so the library card can be found by it. */
  title: string;
  css: string;
  /** Markup around each paragraph's text; `id="probe"` goes on the first one's text holder. */
  open: (id: string) => string;
  close: string;
}

const plainParagraph = { open: (id: string) => `<p${id}>`, close: '</p>' };

const BOOKS: BookShape[] = [
  // The reference: nothing declared, the text inherits the default.
  { title: 'Size Inherited', css: '', ...plainParagraph },
  // Absolute units on the text itself (rendered 12px: rewritten to rem at 75%).
  { title: 'Size Points', css: 'p { font-size: 12pt; }', ...plainParagraph },
  // A relative size on <body> (rendered 19.7px: measured, then overridden).
  { title: 'Size Body Em', css: 'body { font-size: 0.8em; }', ...plainParagraph },
  // The book's own root size (rendered 18.2px: measured as shipped, but the
  // reader replaces it).
  {
    title: 'Size Root Percent',
    css: 'html { font-size: 62.5%; } body { font-size: 1.4rem; }',
    ...plainParagraph,
  },
  // The text sized in a <span> inside an unsized <p> (rendered 12px: <p> was measured).
  {
    title: 'Size Inner Span',
    css: 'span.t { font-size: 0.75em; }',
    open: (id) => `<p><span class="t"${id}>`,
    close: '</span></p>',
  },
  // No <p> at all (rendered 15px: nothing was measured, so nothing was scaled).
  {
    title: 'Size Div Blocks',
    css: 'div.para { font-size: 20px; margin: 1em 0; }',
    open: (id) => `<div class="para"${id}>`,
    close: '</div>',
  },
  // Inherited body text under an ABSOLUTE heading: the heading is 2x the text.
  { title: 'Size Fixed Heading', css: 'h1 { font-size: 32px; }', ...plainParagraph },
];

const PARAGRAPHS = [
  'It was a bright cold day in April, and the clocks were striking thirteen as the wind came in.',
  'The hallway smelt of boiled cabbage and old rag mats, and at one end a coloured poster was tacked.',
  'Outside, even through the shut window-pane, the world looked cold, and little eddies of wind whirled dust.',
  'Behind the back of the building a distant voice was still babbling away about pig-iron and the plan.',
];

function chapter(n: number, shape: BookShape): string {
  const paragraphs = Array.from({ length: 12 }, (_, i) => {
    const id = i === 0 ? ' id="probe"' : '';
    return `${shape.open(id)}${PARAGRAPHS[(i + n) % PARAGRAPHS.length]}${shape.close}`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Chapter ${n}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
  <body>
    <h1 id="heading">Chapter ${n}</h1>
    ${paragraphs.join('\n    ')}
  </body>
</html>`;
}

async function buildEpub(shape: BookShape): Promise<string> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
  );
  const slug = shape.title.toLowerCase().replace(/\s+/g, '-');
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${shape.title}</dc:title>
    <dc:creator>Fixture</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="pub-id">urn:uuid:${slug}</dc:identifier>
  </metadata>
  <manifest>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="toc" href="toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>`,
  );
  zip.file(
    'OEBPS/toc.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Contents</title></head>
  <body><nav epub:type="toc" id="toc"><ol>
    <li><a href="c1.xhtml">Chapter 1</a></li><li><a href="c2.xhtml">Chapter 2</a></li>
  </ol></nav></body>
</html>`,
  );
  zip.file('OEBPS/style.css', shape.css);
  zip.file('OEBPS/c1.xhtml', chapter(1, shape));
  zip.file('OEBPS/c2.xhtml', chapter(2, shape));
  return zip.generateAsync({ type: 'base64' });
}

async function importBook(page: Page, shape: BookShape) {
  const base64Data = await buildEpub(shape);
  await page.evaluate(
    ({ base64Data, filename }) => {
      const bytes = Uint8Array.from(atob(base64Data), (c) => c.charCodeAt(0));
      const file = new File([bytes], filename, { type: 'application/epub+zip' });
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      document
        .querySelector('[data-testid="library-view"]')!
        .dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true }));
    },
    { base64Data, filename: `${shape.title}.epub` },
  );
  // Imports queue in order; each is awaited by its card.
  await expect(bookCard(page, shape)).toBeVisible({ timeout: 30000 });
}

const bookCard = (page: Page, shape: BookShape) =>
  page.locator("[data-testid^='book-card-']", { hasText: shape.title }).first();

/** What the reader is actually showing, in CSS px (1dp), or null while it re-renders. */
async function renderedSizes(page: Page): Promise<{ text: number; heading: number } | null> {
  const frame = getReaderFrame(page);
  if (!frame) return null;
  return frame
    .evaluate(() => {
      const probe = document.getElementById('probe');
      const heading = document.getElementById('heading');
      if (!probe || !heading) return null;
      const px = (el: Element) => Math.round(parseFloat(getComputedStyle(el).fontSize) * 10) / 10;
      return { text: px(probe), heading: px(heading) };
    })
    .catch(() => null); // The frame was swapped mid-read (the initial theme redisplay).
}

async function openBook(page: Page, shape: BookShape) {
  await bookCard(page, shape).click();
  await expect(page).toHaveURL(/\/read\//);
  await waitForReaderReady(page);
}

async function backToLibrary(page: Page) {
  await page.getByTestId('reader-back-button').click();
  await page.waitForSelector("[data-testid='library-view']");
}

/** Opens every book in turn and reads the size its body text renders at. */
async function sizesAcrossLibrary(page: Page, expectedText: number): Promise<Record<string, number>> {
  const sizes: Record<string, number> = {};
  for (const shape of BOOKS) {
    await openBook(page, shape);
    // The theme lands after the first paint; poll rather than read once. A
    // book that settles on the wrong size fails the table below, with every
    // book's number in the diff, rather than timing out here.
    await expect
      .poll(async () => (await renderedSizes(page))?.text ?? null, { timeout: 10000 })
      .not.toBeNull();
    await expect
      .poll(async () => (await renderedSizes(page))?.text, { timeout: 5000 })
      .toBe(expectedText)
      .catch(() => {});
    sizes[shape.title] = (await renderedSizes(page))?.text ?? NaN;
    await backToLibrary(page);
  }
  return sizes;
}

const everyBookAt = (px: number) => Object.fromEntries(BOOKS.map((shape) => [shape.title, px]));

test('font size normalization journey', async ({ page }) => {
  // Seven imports and two passes over the library.
  test.setTimeout(180000);
  await resetApp(page);

  for (const shape of BOOKS) {
    await importBook(page, shape);
  }
  await captureScreenshot(page, 'font_normalization_01_library');

  // 1. At the default setting, every book's body text is the same size —
  //    the reference book's, which declares nothing and so shows the default.
  await openBook(page, BOOKS[0]);
  await expect.poll(async () => (await renderedSizes(page))?.text ?? null).not.toBeNull();
  const reference = (await renderedSizes(page))!.text;
  await captureScreenshot(page, 'font_normalization_02_reference_100');
  await backToLibrary(page);

  expect(await sizesAcrossLibrary(page, reference)).toEqual(everyBookAt(reference));

  // 2. The book's own proportions survive: an absolute heading over
  //    inherited text is still twice the text.
  const fixedHeading = BOOKS.find((shape) => shape.title === 'Size Fixed Heading')!;
  await openBook(page, fixedHeading);
  await expect
    .poll(async () => {
      const sizes = await renderedSizes(page);
      return sizes ? sizes.heading / sizes.text : null;
    })
    .toBe(2);

  // 3. Raise the size preference. It applies ONCE: every book grows by
  //    exactly the factor on the dial, whatever units it was written in.
  await page.getByTestId('reader-visual-settings-button').click();
  const readout = page.locator("[role='status']:has-text('%')");
  await expect(readout).toContainText('100%');
  for (const step of ['110%', '120%', '130%']) {
    await page.click("button[aria-label='Increase font size']");
    await expect(readout).toContainText(step);
  }
  await captureScreenshot(page, 'font_normalization_03_setting_130');
  await page.getByTestId('visual-settings-close-button').click();

  const enlarged = Math.round(reference * 1.3 * 10) / 10;
  await expect.poll(async () => (await renderedSizes(page))?.text).toBe(enlarged);
  await captureScreenshot(page, 'font_normalization_04_fixed_heading_130');
  await backToLibrary(page);

  expect(await sizesAcrossLibrary(page, enlarged)).toEqual(everyBookAt(enlarged));
});
