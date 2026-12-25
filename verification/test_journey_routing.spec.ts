/**
 * Routing journey: deep links, dead URLs and the Back button.
 *  - an unknown path offers a way home instead of the crash screen;
 *  - a link to a book that is not in the library lands on the library, and
 *    Back leaves it instead of bouncing off the dead link again;
 *  - reader sidebars and the reader-nested settings overlay each take exactly
 *    one Back press;
 *  - settings and context routes survive a reload.
 */
import { test, expect, resetApp, ensureLibraryWithBook, waitForReaderReady, waitForPersistedWrites, captureScreenshot } from './utils';
import type { Page } from '@playwright/test';

const settingsTabs = (page: Page) => page.getByRole('tablist', { name: 'Settings sections' });

async function openDemoBook(page: Page): Promise<string> {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await page.locator('[data-testid^="book-card-"]').first().click();
  await waitForReaderReady(page);
  await expect(page).toHaveURL(/\/read\/[^/?]+$/);
  return new URL(page.url()).pathname;
}

test('an unknown address shows a not-found screen with a way home', async ({ page }) => {
  await resetApp(page);
  await page.goto('/no/such/page');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByText('A critical error occurred')).toHaveCount(0);
  await captureScreenshot(page, 'routing_not_found');

  await page.getByRole('link', { name: 'Back to Library' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('library-view')).toBeVisible();
});

test('a link to a book that is not in the library does not trap Back', async ({ page }) => {
  await resetApp(page);
  await page.goto('/notes');
  await expect(page.getByText('No annotations yet')).toBeVisible();

  await page.goto('/read/not-a-book');
  await expect(page.getByText('Book not found in library')).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('library-view')).toBeVisible();

  // The dead link was replaced, so one Back press reaches the page before it.
  await page.goBack();
  await expect(page).toHaveURL(/\/notes$/);
});

test('Back closes an open reader sidebar first, then leaves the book', async ({ page }) => {
  const bookPath = await openDemoBook(page);
  await page.getByTestId('reader-toc-button').click();
  await expect(page.getByTestId('reader-toc-sidebar')).toBeVisible();

  await page.goBack();
  await expect(page.getByTestId('reader-toc-sidebar')).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`${bookPath}$`));

  await page.goBack();
  await expect(page.getByTestId('library-view')).toBeVisible();

  await page.goForward();
  await waitForReaderReady(page);
  await expect(page).toHaveURL(new RegExp(`${bookPath}$`));
});

test('settings opened with a sidebar showing closes in one step', async ({ page }) => {
  const bookPath = await openDemoBook(page);

  for (const close of ['button', 'back'] as const) {
    await page.getByTestId('reader-toc-button').click();
    await expect(page.getByTestId('reader-toc-sidebar')).toBeVisible();
    await page.getByTestId('reader-settings-button').click();
    await expect(settingsTabs(page)).toBeVisible();

    if (close === 'button') await page.getByTestId('settings-close-button').click();
    else await page.goBack();

    await expect(settingsTabs(page)).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`${bookPath}$`));
    await expect(page.getByTestId('reader-view')).toBeVisible();
  }
});

test('tab hops in reader settings add no history, and deep links survive reload', async ({ page }) => {
  const bookPath = await openDemoBook(page);
  await page.getByTestId('reader-settings-button').click();
  for (const name of ['Dictionary', 'Diagnostics', 'General']) {
    await page.getByRole('tab', { name }).click();
    await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
  }
  await page.goBack();
  await expect(settingsTabs(page)).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`${bookPath}$`));
  await page.goBack();
  await expect(page.getByTestId('library-view')).toBeVisible();

  // Cold load of the nested route keeps the book under the overlay.
  await waitForPersistedWrites(page);
  await page.goto(`${bookPath}/settings/dictionary`);
  await expect(page.getByRole('tab', { name: 'Dictionary' })).toHaveAttribute('aria-selected', 'true');
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Dictionary' })).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('settings-close-button').click();
  await expect(page).toHaveURL(new RegExp(`${bookPath}$`));
  await waitForReaderReady(page);
});

test('a bad settings tab falls back to General, and context routes survive reload', async ({ page }) => {
  await resetApp(page);
  await page.goto('/settings/nonsense');
  await expect(page.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('settings-close-button').click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto('/notes');
  await expect(page.getByText('No annotations yet')).toBeVisible();
  await page.reload();
  await expect(page.getByText('No annotations yet')).toBeVisible();
  await expect(page).toHaveURL(/\/notes$/);
});
