/**
 * Table-of-contents sidebar journeys on a generated book: nesting, anchors
 * inside one file, duplicate / entity-encoded / very long labels, the active
 * entry, and keyboard use (focus in, Escape, focus back, browser Back).
 */
import { test, expect } from './utils';
import * as utils from './utils';
import type { Page } from '@playwright/test';
import JSZip from 'jszip';

const TITLE = 'Contents Journey';
const LONG_LABEL = 'An exceedingly long chapter title that goes on and on well past the edge of any sidebar';
const FILLERS = 40;

const xhtml = (title: string, body: string) =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title></head><body>${body}</body></html>`;

const prose = (tag: string) =>
  Array.from({ length: 30 }, (_, i) => `<p>${tag} paragraph ${i + 1}: the quick brown fox jumps over the lazy dog and keeps on running.</p>`).join('');

async function buildBook(): Promise<Buffer> {
  const chapters: [string, string][] = [
    ['one', `<h1>One</h1>${prose('one')}<h2 id="deep">Deep Section</h2>${prose('deep')}`],
    ...Array.from({ length: FILLERS }, (_, i): [string, string] => [
      `f${i + 1}`,
      `<h1>Filler ${i + 1}</h1>${prose(`f${i + 1}`)}`,
    ]),
  ];
  const link = (href: string, label: string, children = '') => `<li><a href="${href}">${label}</a>${children}</li>`;
  const nav = [
    link('one.xhtml', 'Salt &amp; Pepper &lt;1&gt;', `<ol>${link('one.xhtml#deep', 'Deep Section')}</ol>`),
    ...Array.from({ length: FILLERS }, (_, i) =>
      link(`f${i + 1}.xhtml`, i === 0 ? LONG_LABEL : i < 3 ? 'Interlude' : `Filler ${i + 1}`),
    ),
  ].join('');

  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">toc-journey</dc:identifier><dc:title>${TITLE}</dc:title><dc:creator>E2E</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${chapters
      .map(([id]) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`)
      .join('')}</manifest><spine>${chapters.map(([id]) => `<itemref idref="${id}"/>`).join('')}</spine></package>`,
  );
  zip.file('OEBPS/nav.xhtml', xhtml('Contents', `<nav epub:type="toc"><ol>${nav}</ol></nav>`));
  for (const [id, body] of chapters) zip.file(`OEBPS/${id}.xhtml`, xhtml(id, body));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const sidebar = (page: Page) => page.getByTestId('reader-toc-sidebar');
const tocButton = (page: Page) => page.getByTestId('reader-toc-button');
const current = (page: Page) => sidebar(page).locator('[aria-current="location"]');

async function openBook(page: Page) {
  await utils.resetApp(page);
  await page.getByTestId('hidden-file-input').setInputFiles({
    name: 'toc-journey.epub',
    mimeType: 'application/epub+zip',
    buffer: await buildBook(),
  });
  const card = page.locator("[data-testid^='book-card-']").filter({ hasText: TITLE }).first();
  await card.click({ timeout: 30000 });
  await utils.waitForReaderReady(page);
  await utils.waitForReaderLocated(page);
}

async function openToc(page: Page) {
  await tocButton(page).click();
  await expect(sidebar(page)).toBeVisible();
}

test('contents: labels, anchors inside one file, and the active entry', async ({ page }) => {
  await openBook(page);
  await openToc(page);

  // Entities are decoded, nesting indents, duplicate labels stay separate.
  await expect(page.getByTestId('toc-item-0')).toHaveText('Salt & Pepper <1>');
  const indent = (id: string) => page.getByTestId(id).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  expect(await indent('toc-item-0-0')).toBeGreaterThan(await indent('toc-item-0'));
  await expect(sidebar(page).getByRole('button', { name: 'Interlude' })).toHaveCount(2);

  // A very long label is cut off inside the panel, not spilled over the page.
  const panelBox = await sidebar(page).boundingBox();
  const longBox = await page.getByTestId('toc-item-1').boundingBox();
  expect(longBox!.x + longBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width + 1);
  await expect(current(page)).toHaveText('Salt & Pepper <1>');

  // The anchor entry jumps within the same file and becomes the active one.
  const before = await utils.currentCfi(page);
  await page.getByTestId('toc-item-0-0').click();
  await expect(sidebar(page)).not.toBeVisible();
  await utils.waitForCfiChange(page, before);
  await openToc(page);
  await expect(current(page)).toHaveText('Deep Section');
  await utils.captureScreenshot(page, 'toc_panel_anchor_active');

  // Duplicate label: only the chosen one is marked.
  await page.getByTestId('toc-item-3').click();
  await expect.poll(() => utils.currentSectionHref(page)).toBe('f3.xhtml');
  await openToc(page);
  await expect(current(page)).toHaveCount(1);
  await expect(page.getByTestId('toc-item-3')).toHaveAttribute('aria-current', 'location');
});

test('contents: opening far into the book scrolls the active entry into view', async ({ page }) => {
  await openBook(page);
  await openToc(page);
  await page.getByTestId(`toc-item-${FILLERS - 5}`).click();
  await expect.poll(() => utils.currentSectionHref(page)).toBe(`f${FILLERS - 5}.xhtml`);

  await openToc(page);
  await expect(current(page)).toHaveText(`Filler ${FILLERS - 5}`);
  await expect(current(page)).toBeInViewport();
  await utils.captureScreenshot(page, 'toc_panel_scrolled_to_active');
});

test('contents by keyboard: focus moves in, Escape and Back close, focus returns', async ({ page }) => {
  await openBook(page);

  await tocButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(sidebar(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sidebar(page)).not.toBeVisible();
  await expect(tocButton(page)).toBeFocused();

  // An entry chosen with the keyboard jumps and hands focus back.
  await page.keyboard.press('Enter');
  await expect(sidebar(page)).toBeFocused();
  await page.getByTestId('toc-item-4').focus();
  await page.keyboard.press('Enter');
  await expect(sidebar(page)).not.toBeVisible();
  await expect.poll(() => utils.currentSectionHref(page)).toBe('f4.xhtml');
  await expect(tocButton(page)).toBeFocused();

  // Browser Back closes the panel and stays in the reader.
  await openToc(page);
  await page.goBack();
  await expect(sidebar(page)).not.toBeVisible();
  await expect(page.getByTestId('reader-view')).toBeVisible();

  // Only one sidebar at a time: another header button keeps its own focus.
  await openToc(page);
  await page.getByTestId('reader-annotations-button').click();
  await expect(page.getByTestId('reader-annotations-sidebar')).toBeVisible();
  await expect(sidebar(page)).not.toBeVisible();
});
