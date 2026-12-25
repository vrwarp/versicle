import { test, expect } from "./utils";
import { captureScreenshot, resetApp, ensureLibraryWithBook, navigateToChapter, waitForTtsState, ttsState } from "./utils";

test("tts rapid play pause", async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);

  // Open Book
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();

  // Navigate to chapter
  await navigateToChapter(page);

  // Open TTS Panel
  await page.getByTestId("reader-audio-button").click();
  await expect(page.getByTestId("tts-panel")).toBeVisible();

  await expect(page.getByTestId("tts-queue-item-0")).toBeVisible({ timeout: 10000 });

  const playPauseBtn = page.getByTestId("tts-play-pause-button");

  // Rapidly toggle 10 times with minimal delay
  for (let i = 0; i < 10; i++) {
    await playPauseBtn.click();
    // Elapsed time is the scenario: a user hammering the button every 150ms
    await page.waitForTimeout(150);
  }

  // An even number of toggles ends paused, and the next press still plays
  await expect(playPauseBtn).toHaveAttribute("aria-label", "Play");
  await playPauseBtn.click();
  await waitForTtsState(page, (s) => s.status === "playing");
  await expect(playPauseBtn).toHaveAttribute("aria-label", "Pause");

  // Verify queue is still intact
  const queueItems = page.locator("[data-testid^='tts-queue-item-']");
  const count = await queueItems.count();
  expect(count).toBeGreaterThan(0);

  await captureScreenshot(page, "rapid_play_pause_success");
});

test("tts mid sentence cancel", async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);

  // Open Book
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();

  // Navigate to chapter
  await navigateToChapter(page);

  // Open TTS Panel
  await page.getByTestId("reader-audio-button").click();
  await expect(page.getByTestId("tts-panel")).toBeVisible();

  await expect(page.getByTestId("tts-queue-item-0")).toBeVisible({ timeout: 10000 });

  // Start playback
  await page.getByTestId("tts-play-pause-button").click();

  // Immediately cancel
  // Elapsed time is the scenario: cancel while the first sentence is starting
  await page.waitForTimeout(100);
  await page.getByTestId("tts-play-pause-button").click();

  // Verify we're in paused state
  const playPauseBtn = page.getByTestId("tts-play-pause-button");
  await expect(playPauseBtn).toHaveAttribute("aria-label", "Play", { timeout: 3000 });

  // Verify we can restart cleanly
  await playPauseBtn.click();
  await expect(playPauseBtn).toHaveAttribute("aria-label", "Pause", { timeout: 3000 });

  await captureScreenshot(page, "mid_sentence_cancel_success");
});

test("tts queue race condition", async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);

  // Open Book
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();

  // Navigate to Chapter II
  await page.getByTestId("reader-toc-button").click();
  await expect(page.getByTestId("reader-toc-sidebar")).toBeVisible();
  await page.getByRole("button", { name: "Chapter II." }).first().click();

  // Don't wait - immediately navigate to Chapter III
  await page.getByTestId("reader-toc-button").click();
  await page.getByRole("button", { name: "Chapter III." }).first().click();

  // Don't wait - immediately navigate to Chapter IV
  await page.getByTestId("reader-toc-button").click();
  await page.getByRole("button", { name: "Chapter IV." }).first().click();

  // Wait for the reader and the TTS queue to settle on the last pick
  await expect
    .poll(() => page.evaluate(() => window.useReaderUIStore?.getState().currentSectionId ?? ""))
    .toBeTruthy();
  await waitForTtsState(page, (s) => /chapter iv\b/i.test((s.queue[0] as { text?: string } | undefined)?.text ?? ""));

  // Open TTS Panel
  await page.getByTestId("reader-audio-button").click();
  await expect(page.getByTestId("tts-panel")).toBeVisible();

  // Verify queue has loaded (should be Chapter IV content)
  const queueItems = page.locator("[data-testid^='tts-queue-item-']");
  await expect(queueItems.first()).toBeVisible({ timeout: 10000 });

  const count = await queueItems.count();
  expect(count).toBeGreaterThan(0);

  // Verify we're at index 0 (fresh start)
  await expect(page.getByTestId("tts-queue-item-0")).toHaveAttribute("data-current", "true");

  await captureScreenshot(page, "queue_race_condition_success");
});

test("tts concurrent skip operations", async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);

  // Open Book
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();

  // Navigate to chapter
  await navigateToChapter(page);

  // Open TTS Panel
  await page.getByTestId("reader-audio-button").click();
  await expect(page.getByTestId("tts-panel")).toBeVisible();

  await expect(page.getByTestId("tts-queue-item-0")).toBeVisible({ timeout: 10000 });

  const forwardBtn = page.getByTestId("tts-forward-button");
  const rewindBtn = page.getByTestId("tts-rewind-button");

  // Press faster than any sentence can finish: 5 forward, then 3 back
  for (let i = 0; i < 5; i++) {
    await forwardBtn.click();
  }
  for (let i = 0; i < 3; i++) {
    await rewindBtn.click();
  }

  // Every press counts: 5 - 3 = 2
  await waitForTtsState(page, (s) => s.currentIndex === 2);
  await expect(page.getByTestId("tts-queue-item-2")).toHaveAttribute("data-current", "true");

  await captureScreenshot(page, "concurrent_skip_success");
});

test("tts panel close during playback", async ({ page }) => {
  console.log("Starting Panel Close During Playback Test...");
  await resetApp(page);
  await ensureLibraryWithBook(page);

  // Open Book
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();

  // Navigate to chapter
  await navigateToChapter(page);

  // Open TTS Panel
  await page.getByTestId("reader-audio-button").click();
  await expect(page.getByTestId("tts-panel")).toBeVisible();

  await expect(page.getByTestId("tts-queue-item-0")).toBeVisible({ timeout: 10000 });

  // Start playback
  console.log("Starting playback...");
  await page.getByTestId("tts-play-pause-button").click();
  await waitForTtsState(page, (s) => s.status === "playing");

  // Close the panel with its Close button (Escape stops playback instead).
  await page.getByTestId("tts-panel").getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByTestId("tts-panel")).not.toBeVisible();

  // Playback carries on without the panel, and the pill says so.
  // The mock voice takes 400ms a word, so one long sentence can outlast the
  // default wait.
  const readOn = async () => {
    const currentIndex = (await ttsState(page))?.currentIndex ?? -1;
    expect(await waitForTtsState(page, (s, from) => s.status === "playing" && s.currentIndex > from, currentIndex, 30000)).toBe(true);
  };
  await readOn();
  await expect(page.getByTestId("compass-active-toggle")).toHaveAccessibleName(/^Pause/);

  // Re-opening finds it still playing.
  await page.getByTestId("reader-audio-button").click();
  await expect(page.getByTestId("tts-panel")).toBeVisible();
  await expect(page.getByTestId("tts-play-pause-button")).toHaveAccessibleName("Pause");
  await readOn();

  await captureScreenshot(page, "panel_close_playback_success");
  console.log("Panel Close During Playback Test Passed!");
});
