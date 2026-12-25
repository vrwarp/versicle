import type { Page } from '@playwright/test';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  waitForReaderReady,
  waitForCfiChange,
  currentCfi,
  navigateToChapter,
  waitForTtsState,
  waitForTtsQueueOnCurrentSection,
  ttsState,
  captureScreenshot,
} from './utils';

async function openBook(page: Page) {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await page.locator('[data-testid^="book-card-"]').first().click();
  await waitForReaderReady(page);
  await navigateToChapter(page);
  await expect(page.getByTestId('compass-pill-active')).toBeVisible();
}

/** Move focus off whatever button the last click left it on. */
async function blurFocus(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

async function pressAndAwaitTurn(page: Page, key: string): Promise<string | null> {
  const before = await currentCfi(page);
  await page.keyboard.press(key);
  expect(await waitForCfiChange(page, before)).toBe(true);
  return currentCfi(page);
}

test('? opens a help sheet listing the bindings live on the current screen', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  const sheet = page.getByTestId('shortcut-help-sheet');

  await page.keyboard.press('Shift+?');
  await expect(sheet).toContainText('Show keyboard shortcuts');
  await expect(sheet).not.toContainText('Next page');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  await page.locator('[data-testid^="book-card-"]').first().click();
  await waitForReaderReady(page);
  await blurFocus(page);
  await page.keyboard.press('Shift+?');
  for (const label of ['Previous page', 'Next page', 'Play / pause audio', 'Stop audio']) {
    await expect(sheet).toContainText(label);
  }
  await captureScreenshot(page, 'keyboard_shortcuts_help');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});

test('arrows turn pages, but not as chords or behind an open dialog', async ({ page }) => {
  await openBook(page);
  await blurFocus(page);

  // One turn forward first, so ArrowLeft below stays inside the chapter.
  const start = await pressAndAwaitTurn(page, 'ArrowRight');

  // None of these may turn the page: a round trip from here lands on `start`.
  for (const chord of ['Control+ArrowRight', 'Meta+ArrowRight', 'Alt+ArrowRight', 'Shift+ArrowRight']) {
    await page.keyboard.press(chord);
  }
  await page.keyboard.press('Shift+?');
  const sheet = page.getByTestId('shortcut-help-sheet');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await blurFocus(page);

  await pressAndAwaitTurn(page, 'ArrowRight');
  expect(await pressAndAwaitTurn(page, 'ArrowLeft')).toBe(start);
});

test('keys work from inside the book text and are ignored while typing', async ({ page }) => {
  await openBook(page);

  const frame = page.frameLocator('[data-testid="reader-view"] iframe, iframe').first();
  await frame.locator('body').evaluate((body) => {
    body.tabIndex = -1;
    body.ownerDocument.defaultView?.focus();
    body.focus();
  });
  await pressAndAwaitTurn(page, 'ArrowRight');

  await page.getByTestId('reader-search-button').click();
  const input = page.getByTestId('search-input');
  await input.click();
  await page.keyboard.press('Shift+?');
  await expect(input).toHaveValue('?');
  await expect(page.getByTestId('shortcut-help-sheet')).toBeHidden();
});

test('Space, arrows and Escape drive audio, and transitions are announced', async ({ page }) => {
  await openBook(page);
  const polite = page.getByTestId('live-announcer-polite');
  await waitForTtsQueueOnCurrentSection(page);

  await page.getByTestId('compass-pill-active').getByLabel('Play').click();
  await expect(polite).toContainText('Playing');
  await blurFocus(page);

  await page.keyboard.press('Space');
  await expect(polite).toHaveText('Paused');
  expect((await ttsState(page))?.status).toBe('paused');

  const index = (await ttsState(page))?.currentIndex ?? -1;
  await page.keyboard.press('ArrowRight');
  expect(await waitForTtsState(page, (s, from) => s.currentIndex > from, index)).toBe(true);

  await waitForTtsState(page, (s) => s.status !== 'loading');
  if ((await ttsState(page))?.status === 'paused') await page.keyboard.press('Space');
  expect(await waitForTtsState(page, (s) => s.status === 'playing')).toBe(true);

  // Escape over an open overlay only closes it.
  await page.keyboard.press('Shift+?');
  const sheet = page.getByTestId('shortcut-help-sheet');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  expect((await ttsState(page))?.status).not.toBe('stopped');
  await blurFocus(page);

  await page.keyboard.press('Escape');
  expect(await waitForTtsState(page, (s) => s.status === 'stopped')).toBe(true);
  await expect(polite).toHaveText('Stopped');
});
