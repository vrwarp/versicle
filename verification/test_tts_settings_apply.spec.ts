import type { Page } from '@playwright/test';
import { test, expect, captureScreenshot, resetApp, ensureLibraryWithBook, navigateToChapter, openAudioSettings, switchAudioPanelView, waitForTtsState, waitForPersistedWrites } from "./utils";

async function openBookAtChapter(page: Page) {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();
  await navigateToChapter(page);
}

/** Record the rate and voice of every utterance handed to the (mock) synthesizer. */
async function recordUtterances(page: Page) {
  await page.evaluate(() => {
    const synth = window.speechSynthesis;
    const speak = synth.speak.bind(synth);
    const spoken: { rate: number; voice: string | null }[] = [];
    Object.assign(window, { __spoken: spoken });
    synth.speak = (u: SpeechSynthesisUtterance) => {
      spoken.push({ rate: u.rate, voice: u.voice?.name ?? null });
      speak(u);
    };
  });
}

const lastUtterance = (page: Page) =>
  page.evaluate(() => (window as unknown as { __spoken: { rate: number; voice: string | null }[] }).__spoken.at(-1) ?? null);

test("tts speed setting applies", async ({ page }) => {
  await openBookAtChapter(page);
  await openAudioSettings(page);

  const speed = page.getByTestId("tts-panel").getByRole("slider", { name: "Speed" });
  await expect(speed).toHaveAttribute("aria-valuenow", "1");
  await speed.press("End");
  await expect(speed).toHaveAttribute("aria-valuenow", "3");
  await expect(page.getByRole("button", { name: "Current speed: 3x. Click to change." })).toBeVisible();

  // The new speed reaches the synthesizer, not only the label
  await switchAudioPanelView(page, "queue");
  await expect(page.getByTestId("tts-queue-item-0")).toBeVisible();
  await recordUtterances(page);
  await page.getByTestId("tts-play-pause-button").click();
  await waitForTtsState(page, (s) => s.status === "playing");
  await expect.poll(async () => (await lastUtterance(page))?.rate).toBe(3);
  await captureScreenshot(page, "speed_setting_applied");
  await page.getByTestId("tts-play-pause-button").click();

  // ...and survives a reload
  await waitForPersistedWrites(page);
  await page.reload();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();
  await openAudioSettings(page);
  await expect(speed).toHaveAttribute("aria-valuenow", "3");
});

test("tts voice selection persists", async ({ page }) => {
  await openBookAtChapter(page);
  await openAudioSettings(page);

  const trigger = page.getByTestId("tts-panel").getByRole("combobox", { name: "Select voice" });
  await trigger.click();
  const options = page.getByRole("option");
  // "Default" plus at least two device voices from the mock synthesizer
  await expect.poll(() => options.count()).toBeGreaterThan(2);
  const chosen = options.last();
  const voiceName = (await chosen.innerText()).trim();
  await chosen.click();
  await expect(trigger).toHaveText(voiceName);
  await captureScreenshot(page, "voice_selection_before_reload");

  await waitForPersistedWrites(page);
  await page.reload();
  await expect(page.getByTestId("reader-back-button")).toBeVisible();

  await openAudioSettings(page);
  await expect(trigger).toHaveText(voiceName);
  await captureScreenshot(page, "voice_selection_after_reload");

  // The restored choice is the voice that actually speaks
  await switchAudioPanelView(page, "queue");
  await expect(page.getByTestId("tts-queue-item-0")).toBeVisible();
  await recordUtterances(page);
  await page.getByTestId("tts-play-pause-button").click();
  await expect.poll(async () => (await lastUtterance(page))?.voice).toBe(voiceName);
});
