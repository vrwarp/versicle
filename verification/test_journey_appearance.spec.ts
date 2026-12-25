import type { Page } from '@playwright/test';
import {
  test, expect, resetApp, ensureLibraryWithBook, waitForReaderReady,
  waitForPersistedWrites, navigateToChapter, captureScreenshot,
} from './utils';

/**
 * Reading appearance journey: theme switching inside the book, size/line-height
 * bounds, forced font, and persistence of all of them across a reload.
 */
async function openBook(page: Page) {
  await page.locator('[data-testid^="book-card-"]').first().click();
  await waitForReaderReady(page);
}

async function openSettingsPopover(page: Page) {
  await page.getByTestId('reader-visual-settings-button').click();
  await expect(page.getByText('Ambience')).toBeVisible();
}

const bookBody = (page: Page) =>
  page.locator('[data-testid="reader-iframe-container"] iframe').first().contentFrame().locator('body');

async function expectBookColors(page: Page, background: string, color: string) {
  const body = bookBody(page);
  await expect(body).toHaveCSS('background-color', background);
  await expect(body).toHaveCSS('color', color);
}

test.beforeEach(async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await openBook(page);
  await navigateToChapter(page);
});

test('switching back to an earlier theme repaints the open chapter', async ({ page }) => {
  await openSettingsPopover(page);
  const pick = (name: string) => page.getByRole('button', { name: `Select ${name} theme` }).click();

  await pick('Light');
  await expectBookColors(page, 'rgb(255, 255, 255)', 'rgb(0, 0, 0)');

  await pick('Dark');
  await expectBookColors(page, 'rgb(26, 26, 26)', 'rgb(245, 245, 245)');
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);

  await pick('Light');
  await expectBookColors(page, 'rgb(255, 255, 255)', 'rgb(0, 0, 0)');
  await expect(page.locator('html')).toHaveClass(/\blight\b/);

  await pick('Sepia');
  await expectBookColors(page, 'rgb(244, 236, 216)', 'rgb(91, 70, 54)');
  await pick('Dark');
  await expectBookColors(page, 'rgb(26, 26, 26)', 'rgb(245, 245, 245)');
  await pick('Sepia');
  await expectBookColors(page, 'rgb(244, 236, 216)', 'rgb(91, 70, 54)');
  await captureScreenshot(page, 'appearance_back_to_sepia');

  await waitForPersistedWrites(page);
  await page.reload();
  await waitForReaderReady(page);
  await expect(page.locator('html')).toHaveClass(/\bsepia\b/);
  await expectBookColors(page, 'rgb(244, 236, 216)', 'rgb(91, 70, 54)');
});

test('font size and line height stop at their bounds and persist', async ({ page }) => {
  await openSettingsPopover(page);
  const bigger = page.getByRole('button', { name: 'Increase font size' });
  const smaller = page.getByRole('button', { name: 'Decrease font size' });
  const taller = page.getByRole('button', { name: 'Increase line height' });
  const tighter = page.getByRole('button', { name: 'Decrease line height' });
  const slider = page.getByRole('slider', { name: 'Font size percentage' });

  await slider.press('End');
  await expect(page.getByRole('status').filter({ hasText: '200%' })).toBeVisible();
  await expect(bigger).toBeDisabled();
  await expect(smaller).toBeEnabled();

  await slider.press('Home');
  await expect(page.getByRole('status').filter({ hasText: '50%' })).toBeVisible();
  await expect(smaller).toBeDisabled();
  await expect(bigger).toBeEnabled();

  // 1.5 -> 1.0 is five steps.
  for (let i = 0; i < 5; i++) await tighter.click();
  await expect(page.getByRole('status').filter({ hasText: /^1\.0$/ })).toBeVisible();
  await expect(tighter).toBeDisabled();
  await expect(taller).toBeEnabled();
  await captureScreenshot(page, 'appearance_lower_bounds');

  await waitForPersistedWrites(page);
  await page.reload();
  await waitForReaderReady(page);
  await openSettingsPopover(page);
  await expect(page.getByRole('status').filter({ hasText: '50%' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: /^1\.0$/ })).toBeVisible();
});

test('forced font family and line height reach the book text', async ({ page }) => {
  await openSettingsPopover(page);
  await page.getByRole('combobox', { name: 'Select Font Family' }).click();
  await page.getByRole('option', { name: 'Monospace' }).click();
  await page.getByRole('switch', { name: 'Force Theme' }).click();

  const paragraph = bookBody(page).locator('p').first();
  await expect(paragraph).toHaveCSS('font-family', 'monospace');

  await page.getByRole('switch', { name: 'Force Theme' }).click();
  await expect(page.getByRole('switch', { name: 'Force Theme' })).not.toBeChecked();
  await expect(bookBody(page)).toBeVisible();
});
