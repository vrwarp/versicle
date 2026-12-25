/**
 * Malformed-EPUB journeys (plan/epub-toc-cover-hardening.md §7).
 *
 * The books under verification/fixtures/malformed/ are generated from the
 * specs in src/test/harness/epubFixtures.ts (drift-gated) and reproduce real
 * packaging defects: a nav document in a subfolder whose hrefs are relative
 * to itself, no cover markers in the OPF, links to files outside the spine,
 * bare "Chapter N" labels. Left unhandled, every TOC click in such a book
 * fails silently and the library shows the "Aa" placeholder.
 */
import { test, expect } from './utils';
import * as utils from './utils';
import type { Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import JSZip from 'jszip';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const fixture = (name: string) => path.resolve(__dirname, 'fixtures', 'malformed', `${name}.epub`);

async function importAndOpen(page: Page, name: string, title: string) {
  await utils.resetApp(page);
  await page.getByTestId('hidden-file-input').setInputFiles(fixture(name));
  const card = page.locator("[data-testid^='book-card-']").filter({ hasText: title }).first();
  await expect(card).toBeVisible({ timeout: 30000 });
  return card;
}

async function openToc(page: Page) {
  await page.getByTestId('reader-toc-button').click();
  await expect(page.getByTestId('reader-toc-sidebar')).toBeVisible();
}

/** Click a TOC entry and assert the reader lands on `expectedHref`. */
async function jumpVia(page: Page, testId: string, expectedHref: string) {
  const before = await utils.currentSectionHref(page);
  if (!(await page.getByTestId('reader-toc-sidebar').isVisible())) await openToc(page);
  await page.getByTestId(testId).click();
  await expect(page.getByTestId('reader-toc-sidebar')).not.toBeVisible();
  await utils.waitForSectionChange(page, before);
  expect(await utils.currentSectionHref(page)).toBe(expectedHref);
}

test('malformed EPUB: undeclared cover and nav-relative TOC links work', async ({ page }) => {
  const card = await importAndOpen(page, 'nav-subfolder-undeclared-cover', 'Nav In Subfolder');

  // C1: the cover lives only in Text/cover.xhtml (no OPF markers) — the card
  // shows a real, decoded image instead of the placeholder.
  const cover = card.getByRole('img', { name: 'Cover of Nav In Subfolder' });
  await expect(cover).toBeVisible({ timeout: 15000 });
  await expect
    .poll(() => cover.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { timeout: 15000 })
    .toBe(true);
  await utils.captureScreenshot(page, 'malformed_1_library_cover');

  await card.click();
  await utils.waitForReaderReady(page);

  // T1: nav hrefs are `../Text/...` relative to Text/toc.xhtml.
  await openToc(page);
  await expect(page.getByTestId('toc-item-3')).toHaveText('Chapter 1 Why I Wrote This Book');
  await utils.captureScreenshot(page, 'malformed_2_toc');

  await jumpVia(page, 'toc-item-3', 'Text/CH1.xhtml');
  // T3: the nav says CH2.xhtml, the file is Ch2.xhtml.
  await jumpVia(page, 'toc-item-4', 'Text/Ch2.xhtml');

  // The stored ("synthetic") TOC navigates too.
  await openToc(page);
  await page.locator('#synthetic-toc-mode').click();
  await expect(page.locator('#synthetic-toc-mode')).toHaveAttribute('aria-checked', 'true');
  await jumpVia(page, 'toc-item-2', 'Text/CH1_Opener.xhtml');
  await utils.captureScreenshot(page, 'malformed_3_after_synthetic_jump');
});

test('malformed EPUB: broken TOC entries are greyed out and explain themselves', async ({ page }) => {
  const card = await importAndOpen(page, 'toc-structure-edge-cases', 'Toc Edge Cases');
  await card.click();
  await utils.waitForReaderReady(page);
  await openToc(page);

  const sidebar = page.getByTestId('reader-toc-sidebar');
  // T7: bare "Chapter N" labels were replaced — from the NCX ("The
  // Beginning") or the chapter's own heading ("The Long Road").
  await expect(sidebar.getByText('The Beginning')).toBeVisible();
  await expect(sidebar.getByText('The Long Road')).toBeVisible();

  // T5: a link to a file outside the spine and one to a missing file.
  const missing = sidebar.getByRole('button', { name: 'Missing Chapter' });
  await expect(missing).toHaveAttribute('data-unresolved', 'true');
  await expect(sidebar.getByRole('button', { name: 'Appendix (not in spine)' })).toHaveAttribute(
    'data-unresolved',
    'true',
  );
  await utils.captureScreenshot(page, 'malformed_4_greyed_entries');

  // aria-disabled (screen readers announce it as unavailable) but still
  // clickable so it can explain itself; Playwright's actionability check
  // treats aria-disabled as disabled, so the click is forced.
  await missing.click({ force: true });
  await expect(page.getByText('This chapter link is broken in the book file.')).toBeVisible();
  // The sidebar stays open: nothing jumped.
  await expect(sidebar).toBeVisible();

  // A working entry still navigates (T6: fragment-only child of ch2).
  const before = await utils.currentSectionHref(page);
  await sidebar.getByRole('button', { name: 'A Subsection' }).click();
  await expect(sidebar).not.toBeVisible();
  await utils.waitForSectionChange(page, before);
  expect(await utils.currentSectionHref(page)).toBe('Text/ch2.xhtml');
});

test('malformed EPUB: a corrupt declared cover falls back to the real one, not the logo', async ({ page }) => {
  // C4 + C7 + C8: <meta name="cover"> names a file by href, and that file is
  // corrupt; the first page holds only a 400×100 publisher logo; the real
  // 300×450 cover is merely NAMED like one. Validation runs on the platform
  // decoder here (unit tests can only fake it).
  const card = await importAndOpen(page, 'cover-meta-href-corrupt', 'Meta Href Cover');
  const cover = card.getByRole('img', { name: 'Cover of Meta Href Cover' });
  await expect(cover).toBeVisible({ timeout: 15000 });
  await expect
    .poll(() => cover.evaluate((img: HTMLImageElement) => (img.complete ? [img.naturalWidth, img.naturalHeight] : null)), {
      timeout: 15000,
    })
    .toEqual([300, 450]);
  await utils.captureScreenshot(page, 'malformed_5_corrupt_cover_fallback');
});

test('malformed EPUB: a flat class-styled nav shows the NCX tree and tracks sub-sections', async ({ page }) => {
  const card = await importAndOpen(page, 'flat-nav-nested-ncx', 'Flat Nav');
  await card.click();
  await utils.waitForReaderReady(page);
  await openToc(page);
  const sidebar = page.getByTestId('reader-toc-sidebar');

  // T11: the nav is 17 flat sibling rows (hierarchy only in CSS classes);
  // the reader shows the NCX's tree instead — the same choice import made.
  await expect(page.getByTestId('toc-item-0')).toHaveText('Part 1: Belief');
  await expect(page.getByTestId('toc-item-0-0')).toHaveText('1 First Things');
  await expect(page.getByTestId('toc-item-0-0-1')).toHaveText('Faith');
  // Third level and below render (the sidebar used to stop at three).
  await expect(page.getByTestId('toc-item-0-0-1-0')).toHaveText('Evangelical Assessment');
  // No three-row part headings, no duplicated "Part 1" label.
  await expect(sidebar.getByRole('button', { name: 'Part 1: Belief', exact: true })).toHaveCount(1);
  await expect(sidebar.getByRole('button', { name: 'I', exact: true })).toHaveCount(0);
  await utils.captureScreenshot(page, 'malformed_6_flat_nav_tree');

  // A sub-section of a single-file chapter: the highlight follows it
  // instead of staying on the chapter row.
  await jumpVia(page, 'toc-item-0-0-1', 'chap01.html');
  await openToc(page);
  // `font-medium` marks the active row (every row has `hover:text-primary`).
  await expect(page.getByTestId('toc-item-0-0-1')).toHaveClass(/\bfont-medium\b/);
  await expect(page.getByTestId('toc-item-0-0')).not.toHaveClass(/\bfont-medium\b/);
  await utils.captureScreenshot(page, 'malformed_7_active_subsection');
});

/** The decoded size of a book card's cover, or null until it has one. */
function coverSize(page: Page, title: string) {
  return page
    .getByRole('img', { name: `Cover of ${title}` })
    .evaluate((img: HTMLImageElement) => (img.complete && img.naturalWidth > 0 ? [img.naturalWidth, img.naturalHeight] : null));
}

test('malformed EPUB: covers behind a thumbnail or an SVG wrapper are found, lookalikes are not', async ({ page }) => {
  await utils.resetApp(page);
  const input = page.getByTestId('hidden-file-input');
  const books = page.locator("[data-testid^='book-card-']");

  // The package declares a 100×150 thumbnail; the full picture is the CSS
  // background of the cover page.
  await input.setInputFiles(fixture('cover-thumbnail-css-page'));
  await expect(books.filter({ hasText: 'Thumbnail Cover' })).toBeVisible({ timeout: 30000 });
  await expect.poll(() => coverSize(page, 'Thumbnail Cover'), { timeout: 15000 }).toEqual([300, 450]);

  // The declared cover is an SVG file whose only content is the picture.
  await input.setInputFiles(fixture('cover-svg-wrapper'));
  await expect(books.filter({ hasText: 'Wrapped Cover' })).toBeVisible({ timeout: 30000 });
  await expect.poll(() => coverSize(page, 'Wrapped Cover'), { timeout: 15000 }).toEqual([300, 450]);

  // No cover at all, but an author photo, a back cover and other books'
  // covers: the placeholder is the right answer.
  await input.setInputFiles(fixture('no-cover-lookalikes'));
  await expect(books.filter({ hasText: 'Coverless' })).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole('img', { name: 'Cover of Coverless' })).toHaveCount(0);
  await utils.captureScreenshot(page, 'malformed_8_cover_variants');
});

test('malformed EPUB: a book zipped with its folder, without its nav document and one chapter, still opens', async ({ page }) => {
  // The unpacked folder was zipped from outside and META-INF was lost on the
  // way. The navigation document and a chapter the package lists are not there.
  const original = await JSZip.loadAsync(fs.readFileSync(fixture('no-cover-lookalikes')));
  const repacked = new JSZip();
  for (const [name, entry] of Object.entries(original.files)) {
    if (entry.dir || name.startsWith('META-INF/') || /nav\.xhtml$|c1\.xhtml$/.test(name)) continue;
    repacked.file(`My Book/${name}`, await entry.async('nodebuffer'));
  }

  await utils.resetApp(page);
  await page.getByTestId('hidden-file-input').setInputFiles({
    name: 'my-book.epub',
    mimeType: 'application/epub+zip',
    buffer: await repacked.generateAsync({ type: 'nodebuffer' }),
  });
  const card = page.locator("[data-testid^='book-card-']").filter({ hasText: 'Coverless' }).first();
  await expect(card).toBeVisible({ timeout: 30000 });
  await card.click();
  await utils.waitForReaderReady(page);
  expect(await utils.currentSectionHref(page)).toBe('Text/c0.xhtml');

  // With no table of contents in the book, the one built from its chapters is
  // shown, and it leads past the missing chapter.
  await openToc(page);
  await page.locator('#synthetic-toc-mode').click();
  await expect(page.locator('#synthetic-toc-mode')).toHaveAttribute('aria-checked', 'true');
  const sidebar = page.getByTestId('reader-toc-sidebar');
  await expect(sidebar.getByRole('button', { name: 'Before the Storm' })).toBeVisible();
  await utils.captureScreenshot(page, 'malformed_9_repacked_book');
  const before = await utils.currentSectionHref(page);
  await sidebar.getByRole('button', { name: 'The Return' }).click();
  await utils.waitForSectionChange(page, before);
  expect(await utils.currentSectionHref(page)).toBe('Text/c2.xhtml');
});

test('malformed EPUB: a book that lists a chapter twice and missing ones imports, and reads through once', async ({ page }) => {
  const zip = await JSZip.loadAsync(fs.readFileSync(fixture('no-cover-lookalikes')));
  const opf = await zip.file('OEBPS/content.opf')!.async('string');
  zip.file('OEBPS/content.opf', opf.replace('<itemref idref="c1"/>', '<itemref idref="gone"/><itemref idref="c1"/><itemref idref="c1"/><itemref idref="lost"/>'));

  await utils.resetApp(page);
  await page.getByTestId('hidden-file-input').setInputFiles({
    name: 'chapter-twice.epub',
    mimeType: 'application/epub+zip',
    buffer: await zip.generateAsync({ type: 'nodebuffer' }),
  });
  const card = page.locator("[data-testid^='book-card-']").filter({ hasText: 'Coverless' }).first();
  await expect(card).toBeVisible({ timeout: 30000 });
  await card.click();
  await utils.waitForReaderReady(page);

  // Turn pages from the start until the book ends, noting each chapter met.
  const read: (string | null)[] = [await utils.currentSectionHref(page)];
  while (read[read.length - 1] !== 'Text/more.xhtml' && read.length < 10) {
    const before = await utils.currentCfi(page);
    const href = read[read.length - 1];
    await page.keyboard.press('ArrowRight');
    await utils.waitForCfiChange(page, before);
    const now = await utils.currentSectionHref(page);
    // The spine position tells apart entries of one file, and ones without any.
    const spineStep = (cfi: string | null) => cfi?.match(/^epubcfi\(\/6\/(\d+)/)?.[1];
    if (now !== href || spineStep(await utils.currentCfi(page)) !== spineStep(before)) read.push(now);
  }
  expect(read).toEqual(['Text/c0.xhtml', 'Text/02-title.xhtml', 'Text/c1.xhtml', 'Text/c2.xhtml', 'Text/more.xhtml']);
  await utils.captureScreenshot(page, 'malformed_10_chapter_listed_twice');
});

test.describe('with the sanitizer on, as in production', () => {
  test.use({ sanitizationDisabled: false });

  test('malformed EPUB: scripts and event handlers never reach the page', async ({ page }) => {
    const zip = await JSZip.loadAsync(fs.readFileSync(fixture('nav-subfolder-undeclared-cover')));
    const chapter = Object.keys(zip.files).find((name) => name.endsWith('Text/CH1.xhtml'))!;
    const source = await zip.file(chapter)!.async('string');
    zip.file(
      chapter,
      source.replace(
        /<\/body>/,
        '<p id="hostile" onclick="parent.document.title=1">Hostile paragraph</p>' +
          '<img src="missing.png" onerror="parent.document.title=1" alt=""/>' +
          '<script>parent.document.title = 1</script><p>After the script</p></body>',
      ),
    );

    await utils.resetApp(page);
    await page.getByTestId('hidden-file-input').setInputFiles({
      name: 'hostile.epub',
      mimeType: 'application/epub+zip',
      buffer: await zip.generateAsync({ type: 'nodebuffer' }),
    });
    const card = page.locator("[data-testid^='book-card-']").filter({ hasText: 'Nav In Subfolder' }).first();
    await expect(card).toBeVisible({ timeout: 30000 });
    await card.click();
    await utils.waitForReaderReady(page);
    await openToc(page);
    await jumpVia(page, 'toc-item-3', 'Text/CH1.xhtml');

    const frame = page.frameLocator('[data-testid="reader-iframe-container"] iframe').first();
    await expect(frame.locator('#hostile')).toHaveText('Hostile paragraph');
    await expect(frame.getByText('After the script')).toBeAttached();
    expect(
      await frame.locator('html').evaluate((html) => ({
        scripts: html.querySelectorAll('script').length,
        handlers: html.querySelectorAll('[onclick], [onerror]').length,
      })),
    ).toEqual({ scripts: 0, handlers: 0 });
  });
});
