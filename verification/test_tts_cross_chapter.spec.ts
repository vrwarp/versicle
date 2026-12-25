import { test, expect } from "./utils";
import {
  captureScreenshot,
  resetApp,
  ensureLibraryWithBook,
  currentSectionHref,
  waitForSectionChange,
  waitForTtsQueueOnCurrentSection,
  waitForTtsState,
  ttsState,
} from "./utils";

test("tts cross chapter transition", async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);

  // Open Book
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();

  // Navigate to a short chapter (Chapter II)
  const hrefBeforeCh2 = await currentSectionHref(page);
  await page.getByTestId("reader-toc-button").click();
  await expect(page.getByTestId("reader-toc-sidebar")).toBeVisible();
  await page.getByRole("button", { name: "Chapter II." }).first().click();
  await waitForSectionChange(page, hrefBeforeCh2);
  await waitForTtsQueueOnCurrentSection(page);

  // Open TTS Panel
  await page.getByTestId("reader-audio-button").click();
  await expect(page.getByTestId("tts-panel")).toBeVisible();

  // Wait for queue
  const queueItems = page.locator("[data-testid^='tts-queue-item-']");
  await expect(queueItems.first()).toBeVisible({ timeout: 10000 });

  const initialQueueCount = await queueItems.count();

  // Get the text of the first queue item
  const firstItemText = await page.getByTestId("tts-queue-item-0").innerText();

  // Jump to the last item in the queue (simulating near-end of chapter)
  const lastIndex = initialQueueCount - 1;
  await page.getByTestId(`tts-queue-item-${lastIndex}`).click();
  await expect(page.getByTestId(`tts-queue-item-${lastIndex}`)).toHaveAttribute("data-current", "true");

  // The jump starts playback; when the last sentence ends, the next chapter's
  // queue loads and playback carries on into it
  await expect(page.getByTestId("tts-queue-item-0")).not.toHaveText(firstItemText, { timeout: 20000 });
  await waitForTtsState(page, (s) => s.status === "playing");
  await captureScreenshot(page, "cross_chapter_final");
});

test("tts chapter navigation during playback", async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);

  // Open Book
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();

  // Navigate to Chapter III
  const hrefBeforeCh3 = await currentSectionHref(page);
  await page.getByTestId("reader-toc-button").click();
  await expect(page.getByTestId("reader-toc-sidebar")).toBeVisible();
  await page.getByRole("button", { name: "Chapter III." }).first().click();
  await waitForSectionChange(page, hrefBeforeCh3);
  await waitForTtsQueueOnCurrentSection(page);

  // Open TTS Panel and start playback
  await page.getByTestId("reader-audio-button").click();
  await expect(page.getByTestId("tts-panel")).toBeVisible();

  await expect(page.getByTestId("tts-queue-item-0")).toBeVisible({ timeout: 10000 });

  // Skip forward a few times, each once the previous command has landed
  await page.getByTestId("tts-play-pause-button").click();
  await waitForTtsState(page, (s) => s.status === "playing");
  for (let skip = 0; skip < 2; skip++) {
    const before = (await ttsState(page))?.currentIndex ?? 0;
    await page.getByTestId("tts-forward-button").click();
    await waitForTtsState(page, (s, idx) => s.currentIndex > idx, before);
  }

  // Pause playback before navigating
  await page.getByTestId("tts-play-pause-button").click();
  await waitForTtsState(page, (s) => !s.isPlaying);

  // Close TTS panel
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("tts-panel")).toBeHidden();

  // Navigate to Chapter V via TOC
  const hrefBeforeCh5 = await currentSectionHref(page);
  await page.getByTestId("reader-toc-button").click({ noWaitAfter: true });
  await expect(page.getByTestId("reader-toc-sidebar")).toBeVisible();
  await page.getByRole("button", { name: "Chapter V." }).first().click();
  await waitForSectionChange(page, hrefBeforeCh5);
  await waitForTtsQueueOnCurrentSection(page);

  // Open TTS Panel again
  await page.getByTestId("reader-audio-button").click();
  await expect(page.getByTestId("tts-panel")).toBeVisible();

  // The Chapter III queue rolls over to Chapter V's
  await expect(page.getByTestId("tts-queue-item-0")).toContainText(/chapter v\b/i);

  // Verify current index reset to 0 after the chapter change. Assert via the TTS store
  // (source of truth) with a generous timeout — on WebKit under full-suite load the queue
  // re-sync after navigation can lag, and the DOM data-current attribute follows the store.
  await page.waitForFunction(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => (window as any).useTTSPlaybackStore?.getState?.().currentIndex === 0,
    undefined,
    { timeout: 35000 }
  );
  await expect(page.getByTestId("tts-queue-item-0")).toHaveAttribute("data-current", "true", { timeout: 10000 });

  await captureScreenshot(page, "chapter_navigation_playback");
});

test("tts settles on the chapter picked last when two picks overlap", async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);

  // Open the book: the reader starts on the cover
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();
  const readerSection = () => page.evaluate(() => window.useReaderUIStore?.getState().currentSectionId ?? null);
  await expect.poll(readerSection, { timeout: 10000 }).toBeTruthy();
  const cover = await readerSection();

  // Pick Chapter II
  const hrefBeforeCh2 = await currentSectionHref(page);
  await page.getByTestId("reader-toc-button").click();
  await expect(page.getByTestId("reader-toc-sidebar")).toBeVisible();
  await page.getByRole("button", { name: "Chapter II." }).first().click();
  await waitForSectionChange(page, hrefBeforeCh2);
  await waitForTtsQueueOnCurrentSection(page);
  const chapter = await readerSection();
  expect(chapter).not.toBe(cover);

  // Back to the cover and on to Chapter II before the cover has loaded. Only
  // a busy machine loads a section slowly enough for a click to do this, so
  // the two moves are made here, one task apart: the app has asked for the
  // cover by then, and its queue cannot be ready.
  const moves = await page.evaluate(async ([from, to]) => {
    const seen: (string | null)[] = [];
    const store = window.useReaderUIStore!;
    const stop = store.subscribe((state, previous) => {
      if (state.currentSectionId !== previous.currentSectionId) seen.push(state.currentSectionId);
    });
    store.getState().setCurrentSection("Cover", from);
    await new Promise((resolve) => setTimeout(resolve, 0));
    store.getState().setCurrentSection("Chapter II.", to);
    // Elapsed time is the scenario: nothing may move the reader from here on.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    stop();
    return seen;
  }, [cover, chapter]);
  expect(moves).toEqual([cover, chapter]);

  // Play starts Chapter II, not the cover, which has nothing to read
  await page.getByTestId("reader-audio-button").click();
  await expect(page.getByTestId("tts-panel")).toBeVisible();
  await expect(page.getByTestId("tts-queue-item-0")).toContainText(/chapter ii\b/i);
  await page.getByTestId("tts-play-pause-button").click();
  await expect(page.getByTestId("tts-play-pause-button")).toHaveAttribute("aria-label", "Pause");
  expect(await readerSection()).toBe(chapter);
  await captureScreenshot(page, "tts_overlapping_chapter_picks");
});
