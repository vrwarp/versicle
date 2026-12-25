import type { Page } from '@playwright/test';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  navigateToChapter,
  openAudioSettings,
  switchAudioPanelView,
  waitForReaderReady,
  waitForTtsState,
  currentCfi,
  ttsState,
  captureScreenshot,
} from './utils';

/**
 * Audio deck: the queue (current item, jumping, follow-scroll) and the deck's
 * settings (speed by keyboard, voice, flow switches), all across a reload.
 */

async function openChapter(page: Page) {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await page.locator('[data-testid^="book-card-"]').first().click();
  await waitForReaderReady(page);
  await navigateToChapter(page);
}

async function openDeck(page: Page) {
  await page.getByTestId('reader-audio-button').click();
  await expect(page.getByTestId('tts-panel')).toBeVisible();
  await expect(page.getByTestId('tts-queue-item-0')).toBeVisible();
}

async function closeDeck(page: Page) {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tts-panel')).toBeHidden();
}

test('the queue marks, follows and jumps to the current sentence', async ({ page }) => {
  await openChapter(page);
  await openDeck(page);

  const list = page.getByTestId('tts-queue-list');
  const current = list.locator('[aria-current="true"]');
  await expect(page.getByTestId('tts-queue-header')).toHaveText('Queue');
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute('data-testid', 'tts-queue-item-0');

  const count = await list.getByRole('button').count();
  expect(count).toBe((await ttsState(page))?.queue.length);
  expect(count).toBeGreaterThan(10);

  // Jump far down the list: that item, and only that item, becomes current.
  const target = count - 3;
  await page.getByTestId(`tts-queue-item-${target}`).click();
  await waitForTtsState(page, (s, index) => s.currentIndex === index, target);
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute('data-testid', `tts-queue-item-${target}`);
  await captureScreenshot(page, 'tts_queue_panel_jumped');

  // Reopening the deck brings the current sentence into view.
  await closeDeck(page);
  await openDeck(page);
  await expect(current).toHaveAttribute('data-testid', `tts-queue-item-${target}`);
  await expect(current).toBeInViewport();
  await expect(page.getByTestId('tts-queue-item-0')).not.toBeInViewport();
});

test('speed, voice and flow settings apply by keyboard and survive a reload', async ({ page }) => {
  await openChapter(page);
  await openAudioSettings(page);

  const speed = page.getByRole('slider', { name: 'Speed' });
  await expect(speed).toHaveAttribute('aria-valuetext', '1x speed');
  const cfiBefore = await currentCfi(page);
  await speed.focus();
  for (let step = 0; step < 3; step++) await page.keyboard.press('ArrowRight');
  await expect(speed).toHaveAttribute('aria-valuetext', '1.3x speed');
  await page.keyboard.press('ArrowLeft');
  await expect(speed).toHaveAttribute('aria-valuenow', '1.2');
  await expect(page.getByRole('button', { name: 'Current speed: 1.2x. Click to change.' })).toHaveText('1.2x');
  // The arrows belonged to the slider, not to the page behind the deck.
  expect(await currentCfi(page)).toBe(cfiBefore);

  await page.getByRole('combobox', { name: 'Select voice' }).click();
  await page.getByRole('option', { name: 'Mock Voice 2' }).click();
  await expect(page.getByRole('button', { name: /Current voice: Mock Voice 2/ })).toBeVisible();

  const sanitize = page.getByRole('switch', { name: 'Skip URLs & Citations' });
  const announce = page.getByRole('switch', { name: 'Announce Chapter Titles' });
  await expect(sanitize).toBeChecked();
  await expect(announce).not.toBeChecked();
  await sanitize.click();
  await announce.click();

  // Closing and reopening the deck keeps the Settings view.
  await expect(page.getByTestId('tts-settings-tab-btn')).toHaveAttribute('aria-pressed', 'true');
  await closeDeck(page);
  await page.getByTestId('reader-audio-button').click();
  await expect(speed).toHaveAttribute('aria-valuenow', '1.2');
  await switchAudioPanelView(page, 'queue');
  await expect(page.getByTestId('tts-queue-tab-btn')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('tts-settings-tab-btn')).toHaveAttribute('aria-pressed', 'false');

  await page.reload();
  await waitForReaderReady(page);
  await openAudioSettings(page);
  await expect(speed).toHaveAttribute('aria-valuenow', '1.2');
  await expect(page.getByRole('combobox', { name: 'Select voice' })).toHaveText('Mock Voice 2');
  await expect(sanitize).not.toBeChecked();
  await expect(announce).toBeChecked();
  await captureScreenshot(page, 'tts_queue_panel_settings_reloaded');
});
