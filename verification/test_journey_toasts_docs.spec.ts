/**
 * Journey: toasts and the confirm dialog — the two app-wide feedback surfaces
 * mounted above the router (ToastHost, ConfirmHost).
 */
import type { Page } from '@playwright/test';
import {
  test,
  expect,
  ensureLibraryWithBook,
  resetApp,
  openSettings,
  gotoSettingsTab,
  captureScreenshot,
} from './utils';

async function openRecovery(page: Page) {
  await openSettings(page);
  await gotoSettingsTab(page, 'recovery');
}

test.describe('Toasts and confirm dialog', () => {
  test.beforeEach(async ({ page }) => {
    await resetApp(page);
  });

  test('a message left across a reload is announced once and can be dismissed', async ({ page }) => {
    await page.evaluate(() =>
      sessionStorage.setItem('versicle-post-reload-notice', 'The restore was rolled back.'),
    );
    await page.reload();

    const toast = page.getByTestId('toast-host').getByRole('alert').getByTestId('toast');
    await expect(toast).toHaveText('The restore was rolled back.');
    await captureScreenshot(page, 'toasts_docs_error');

    await toast.getByRole('button', { name: 'Dismiss notification' }).click();
    await expect(page.getByTestId('toast')).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId('header-settings-button')).toBeVisible();
    await expect(page.getByTestId('toast')).toHaveCount(0);
  });

  test('pressing a toast over a dialog does not close the dialog', async ({ page }) => {
    await openRecovery(page);
    const tablist = page.getByRole('tablist', { name: 'Settings sections' });
    const create = page.getByRole('button', { name: 'Create Snapshot' });
    const toast = page.getByTestId('toast').filter({ hasText: 'Snapshot created' });

    await create.click();
    await expect(toast).toBeVisible();
    await toast.getByText('Snapshot created').click();
    await expect(tablist).toBeVisible();

    await toast.getByRole('button', { name: 'Dismiss notification' }).click();
    await expect(page.getByTestId('toast')).toHaveCount(0);
    await expect(tablist).toBeVisible();
  });

  test('a hovered toast stays, then dismisses itself once the pointer leaves', async ({ page }) => {
    await openRecovery(page);
    await page.getByRole('button', { name: 'Create Snapshot' }).click();
    const toast = page.getByTestId('toast').filter({ hasText: 'Snapshot created' });
    await toast.hover();
    // Elapsed time is the scenario: longer than the toast's 3s lifetime.
    await page.waitForTimeout(4500);
    await expect(toast).toBeVisible();

    await page.mouse.move(1, 1);
    await expect(toast).toHaveCount(0);
  });

  test('Cancel, Escape and pressing outside all decline, and focus returns', async ({ page }) => {
    await ensureLibraryWithBook(page);
    await openSettings(page);
    await gotoSettingsTab(page, 'data');
    const regenerate = page.getByRole('button', { name: /Regenerate/ });
    const dialog = page.getByTestId('confirm-dialog');

    // The dialog starts listening for outside presses a task after it appears;
    // only a script can press sooner than that.
    const pressOutside = async () => {
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
      await page.mouse.click(5, 5);
    };
    const dismissals: Array<[string, () => Promise<void>]> = [
      ['Cancel', () => page.getByTestId('confirm-dialog-cancel').click()],
      ['Escape', () => page.keyboard.press('Escape')],
      ['outside', () => pressOutside()],
    ];
    for (const [how, dismiss] of dismissals) {
      await regenerate.click();
      await expect(dialog).toBeVisible();
      await dismiss();
      await expect(dialog, how).toHaveCount(0);
      // Settings stays open, nothing ran, and the keyboard user is where they were.
      await expect(regenerate).toBeEnabled();
      await expect(regenerate, how).toBeFocused();
    }
  });
});
