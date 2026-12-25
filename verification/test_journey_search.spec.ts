import { test, expect } from "./utils";
import { resetApp, ensureLibraryWithBook, captureScreenshot, navigateToChapter } from "./utils";

test("search journey", async ({ page }) => {
  console.log("Starting Search Journey...");
  // Set viewport to ensure desktop layout for position check
  await page.setViewportSize({ width: 1280, height: 800 });

  await resetApp(page);
  await ensureLibraryWithBook(page);

  // Open Book
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();

  // --- Part 1: Verify Position ---
  console.log("Verifying Search Button Position...");
  const searchBtn = page.getByTestId("reader-search-button");
  await expect(searchBtn).toBeVisible({ timeout: 5000 });

  const annotationsBtn = page.getByTestId("reader-annotations-button");
  await expect(annotationsBtn).toBeVisible({ timeout: 5000 });

  const searchBox = await searchBtn.boundingBox();
  const annotationsBox = await annotationsBtn.boundingBox();
  const title = page.locator("header h1");

  if ((await title.count()) > 0 && (await title.isVisible())) {
    const titleBox = await title.boundingBox();
    expect(searchBox!.x).toBeLessThan(titleBox!.x);
    expect(annotationsBox).not.toBeNull();
  } else {
    console.log("Title not found, skipping relative title position check.");
  }

  // --- Part 2: Search Functionality ---
  console.log("Navigating to Chapter 5...");
  await navigateToChapter(page);

  // Open Search
  console.log("Opening Search...");
  await searchBtn.click();
  const searchInput = page.getByTestId("search-input");
  await expect(searchInput).toBeVisible();

  // Retry search until results land (indexing might take time)
  const results = page.getByTestId("reader-search-sidebar").locator("button[data-testid^='search-result-']");
  await expect(async () => {
    await searchInput.fill("Alice");
    await searchInput.press("Enter");
    await expect(results).not.toHaveCount(0, { timeout: 2000 });
  }).toPass({ timeout: 30000 });

  await captureScreenshot(page, "search_results");

  // Check text content of result
  const firstResult = page.getByTestId("search-result-0");
  const text = await firstResult.textContent();
  console.log(`First result: ${text}`);
  expect(text).toMatch(/Alice|Wonderland/i);

  // Click result to navigate
  await firstResult.scrollIntoViewIfNeeded();
  await firstResult.dispatchEvent("click");

  // Close search (using Back Button which transforms to Close) once the
  // navigation has landed on the match (it flashes a search highlight).
  await page
    .waitForFunction(() => (window.__versicleTest?.reader?.highlightCount("search") ?? 0) > 0, null, { timeout: 5000 })
    .catch(() => {});
  // On a phone the panel closes itself so that it does not cover the match;
  // there the same button would leave the book.
  const sidebar = page.getByTestId("reader-search-sidebar");
  if ((page.viewportSize()?.width ?? 0) >= 768) {
    await page.getByTestId("reader-back-button").dispatchEvent("click");
  }
  await expect(sidebar).toBeHidden();
  await expect(page).toHaveURL(/\/read\//);

  await captureScreenshot(page, "search_after_nav");

  console.log("Search Journey Passed!");
});
