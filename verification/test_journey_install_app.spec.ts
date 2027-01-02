/**
 * Installing the web app from Settings. Automated browsers never offer a real
 * install, so each journey supplies the browser side: Chromium's install
 * prompt, or an iPhone, where installing means following steps.
 */
import { test, expect, resetApp, openSettings, captureScreenshot } from './utils';

test('install from Settings with the browser prompt', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium has an install prompt');
  await page.addInitScript(() => {
    // Newer Chromium can install without the event; this journey is the event.
    Object.defineProperty(Navigator.prototype, 'install', { value: undefined, configurable: true });
    window.addEventListener('DOMContentLoaded', () => {
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        platforms: ['web'],
        userChoice: Promise.resolve({ outcome: 'accepted', platform: 'web' }),
        prompt: async () => {
          document.documentElement.dataset.installPrompted = 'true';
          window.dispatchEvent(new Event('appinstalled'));
        },
      });
      // After the app's own (deferred) entry script, as the browser does.
      window.addEventListener('load', () => window.dispatchEvent(event));
    });
  });
  await resetApp(page);

  await openSettings(page);
  const install = page.getByRole('button', { name: 'Install', exact: true });
  await expect(install).toBeVisible();
  await captureScreenshot(page, 'install_app_1_offer');

  await install.click();
  await expect(page.locator('html')).toHaveAttribute('data-install-prompted', 'true');
  // Installed: nothing left to offer.
  await expect(install).toBeHidden();
});

test('install steps on an iPhone', async ({ browser, contextOptions }) => {
  const context = await browser.newContext({
    ...contextOptions,
    viewport: { width: 390, height: 844 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5 });
    });
    await resetApp(page);

    await openSettings(page);
    await expect(page.getByText(/keeps a separate library/)).toBeVisible();
    await page.getByRole('button', { name: 'Install', exact: true }).click();

    // Settings is modal, so it makes way for the steps.
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeHidden();
    const steps = page.getByRole('region', { name: 'Install Versicle' });
    await expect(steps.getByText(/Add to Home Screen/).first()).toBeVisible();
    // The sheet slides up from below the screen: wait for it to stop.
    const sheet = steps.getByRole('article');
    await expect(sheet).toBeInViewport({ ratio: 1 });
    await captureScreenshot(page, 'install_app_2_iphone_steps');

    await steps.getByTitle('close').click();
    await expect(page.getByRole('region', { name: 'Install Versicle' })).toBeHidden();
  } finally {
    await context.close();
  }
});
