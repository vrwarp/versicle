import JSZip from "jszip";
import { test, expect } from "./utils";
import { waitForReaderReady, currentSectionHref, resetApp, captureScreenshot, ensureLibraryWithBook, navigateToChapter, currentCfi, waitForCfiChange, waitForPersistedWrites } from "./utils";

/**
 * A book of many short chapters. The reader indexes a book one chapter at a
 * time with a pause after each, so the number of chapters sets how long that
 * takes at least, whatever the speed of the machine.
 */
async function bookOfManyChapters(chapters: number): Promise<Buffer> {
  const zip = new JSZip();
  const ids = Array.from({ length: chapters }, (_, i) => `c${i + 1}`);
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file("META-INF/container.xml", `<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  zip.file(
    "content.opf",
    `<package version="3.0" unique-identifier="id" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">many-chapters</dc:identifier><dc:title>Many Chapters</dc:title><dc:creator>Versicle Fixtures</dc:creator><dc:language>en</dc:language></metadata>` +
      `<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${ids.map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join("")}</manifest>` +
      `<spine>${ids.map((id) => `<itemref idref="${id}"/>`).join("")}</spine></package>`,
  );
  const page = (title: string, body: string) =>
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title></head><body>${body}</body></html>`;
  zip.file("nav.xhtml", page("Contents", `<nav epub:type="toc"><ol>${ids.map((id, i) => `<li><a href="${id}.xhtml">Day ${i + 1}</a></li>`).join("")}</ol></nav>`));
  ids.forEach((id, i) => zip.file(`${id}.xhtml`, page(`Day ${i + 1}`, `<h1>Day ${i + 1}</h1><p>The tide came in and the tide went out again.</p>`)));
  return zip.generateAsync({ type: "nodebuffer" });
}

test("a short visit to a new book keeps its progress and its place", async ({ page }) => {
  await resetApp(page);
  await page.getByTestId("hidden-file-input").setInputFiles({
    name: "many-chapters.epub",
    mimeType: "application/epub+zip",
    buffer: await bookOfManyChapters(200),
  });
  const card = page.locator("[data-testid^='book-card-']").first();
  await expect(card).toBeVisible({ timeout: 60000 });

  // Another device stopped at the 60th chapter, an hour ago.
  await page.evaluate(() => {
    const store = window.useReadingStateStore!;
    const bookId = document.querySelector("[data-testid^='book-card-']")!.getAttribute("data-testid")!.replace("book-card-", "");
    store.setState({
      progress: {
        [bookId]: {
          "device-other": { bookId, currentCfi: "epubcfi(/6/120!/4/2/1:0)", percentage: 0.3, lastRead: Date.now() - 3_600_000, completedRanges: [] },
        },
      },
    });
  });

  await card.click();
  await waitForReaderReady(page);
  await navigateToChapter(page, "toc-item-99");
  await expect.poll(() => currentSectionHref(page)).toBe("c100.xhtml");
  await waitForPersistedWrites(page);
  // The point of this journey: the book is not indexed yet when the reader leaves.
  expect(await page.evaluate(() => window.__versicleTest!.reader.locationsTotal())).toBe(0);
  await page.getByTestId("reader-back-button").click();
  await expect(card).toBeVisible();
  await waitForPersistedWrites(page);
  await page.reload();
  await expect(card).toBeVisible({ timeout: 25000 });

  await expect(page.getByText("50% complete").first()).toBeVisible();
  await expect(page.getByTestId("progress-bar")).toBeVisible();
  await captureScreenshot(page, "library_progress_after_short_visit");

  await card.click();
  await waitForReaderReady(page);
  await expect.poll(() => currentSectionHref(page)).toBe("c100.xhtml");
});

test("verify progress bar", async ({ page }) => {
  // 1. Reset app to ensure clean state
  await resetApp(page);
  await ensureLibraryWithBook(page);

  // 2. Open the book
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId("reader-back-button")).toBeVisible({ timeout: 10000 });

  // 3. Navigate to a mid-book chapter to generate meaningful progress
  // Chapter navigation fires the relocated event which saves progress
  await navigateToChapter(page, 'toc-item-6');

  // Wait for rendition and locations to be ready
  // Engine-port test handle: typed predicates on the reader engine.
  await page.waitForFunction("window.__versicleTest?.reader?.currentCfi()").catch(() => {});
  await page.waitForFunction(
    "(window.__versicleTest?.reader?.locationsTotal() ?? 0) > 0",
    { timeout: 30000 }
  ).catch(() => {});

  // Navigate a few more pages to ensure non-zero progress percentage
  const viewport = page.viewportSize();
  for (let i = 0; i < 3; i++) {
    const cfiBeforeTurn = await currentCfi(page);
    await page.keyboard.press("ArrowRight");
    await waitForCfiChange(page, cfiBeforeTurn);
    if (viewport) {
      // Misses the page-turn rails (the outer 40/56px strips) in every
      // project, so there is no page turn to wait for.
      await page.mouse.click(viewport.width * 0.85, viewport.height * 0.5);
    }
  }

  // Commit the progress before leaving the reader: it sits in the reading
  // session's 5s commit window, and the page.goto fallback below unloads the
  // page instead of unmounting the reader.
  await waitForPersistedWrites(page);

  // Go back to library
  let backBtn = page.locator('button[aria-label="Back to Library"]');
  if (!(await backBtn.isVisible())) {
    backBtn = page.getByTestId("reader-back-button");
  }

  if (await backBtn.isVisible()) {
    await backBtn.click();
  } else {
    // Fallback: navigate via URL
    await page.goto("/");
  }

  // 4. Check for progress bar
  await page.waitForSelector('[data-testid^="book-card-"]', { timeout: 15000 });

  // Force reload to ensure library fetches latest book data if state wasn't updated.
  // Flush first: the progress saved on close is a debounced IndexedDB write.
  await waitForPersistedWrites(page);
  await page.reload();
  // WebKit library re-hydration after reload can lag under full-suite parallel load.
  await page.waitForSelector('[data-testid^="book-card-"]', { timeout: 25000 });

  // Verify progress bar is visible
  // We expect some progress > 0
  await expect(page.getByTestId("progress-bar")).toBeVisible();

  // 5. Capture screenshot
  await captureScreenshot(page, "library_progress_bar");
});
