import { test, expect } from './utils';
import * as utils from './utils';

test('Journey Preroll Test', async ({ page }) => {
  await utils.resetApp(page);
  await utils.ensureLibraryWithBook(page);

  // Open Book
  await page.locator("[data-testid^='book-card-']").first().click();
  await expect(page.getByTestId('reader-audio-button')).toBeVisible({ timeout: 5000 });

  // Navigate to Chapter 5
  await utils.navigateToChapter(page);

  // Open TTS Panel
  await page.getByTestId('reader-audio-button').click();
  await expect(page.getByTestId('tts-panel')).toBeVisible();

  // Open Settings
  await utils.switchAudioPanelView(page, 'settings');

  // Enable Preroll
  const prerollSwitch = page.getByLabel('Announce Chapter Titles');

  // Check current state (aria-checked)
  if ((await prerollSwitch.getAttribute('aria-checked')) === 'false') {
    await prerollSwitch.click();
  }

  await expect(prerollSwitch).toHaveAttribute('aria-checked', 'true');

  await utils.captureScreenshot(page, 'preroll_01_enabled');

  // Reload page to verify persistence
  await page.reload();

  // Navigate back to settings
  await page.getByTestId('reader-audio-button').click();
  await expect(page.getByTestId('tts-panel')).toBeVisible();

  // No fixed wait for the sheet animation: switchAudioPanelView's
  // scrollIntoViewIfNeeded waits for the footer tab to be stable (slide-in
  // finished) before its force-click.
  await utils.switchAudioPanelView(page, 'settings');

  const prerollSwitchPersisted = page.getByLabel('Announce Chapter Titles');

  // Wait for switch to be visible before checking attribute
  await expect(prerollSwitchPersisted).toBeAttached({ timeout: 15000 });
  await expect(prerollSwitchPersisted).toHaveAttribute('aria-checked', 'true');

  await utils.captureScreenshot(page, 'preroll_02_persisted');

  // Go back to queue
  await utils.switchAudioPanelView(page, 'queue');

  // Close Audio Deck
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();

  // The next chapter's queue opens with the announcement
  await utils.navigateToChapter(page, 'toc-item-4');
  await utils.waitForTtsQueueOnCurrentSection(page);
  await page.getByTestId('reader-audio-button').click();
  await expect(page.getByTestId('tts-queue-item-0')).toContainText(/Estimated reading time: \d+ minutes?\./);
  await utils.captureScreenshot(page, 'preroll_03_queue_item');
});
