/**
 * Small-screen / touch journeys: what a phone user can actually reach.
 * Each test sets its own viewport so both projects exercise the same sizes.
 */
import type { Locator, Page } from '@playwright/test';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  waitForReaderReady,
  waitForCfiChange,
  currentCfi,
  captureScreenshot,
  navigateToChapter,
  gotoSettingsTab,
  openSettings,
} from './utils';

const PHONES = [
  { name: 'phone_375', width: 375, height: 667 },
  { name: 'phone_320', width: 320, height: 568 },
  { name: 'landscape_667', width: 667, height: 375 },
];

const TABS = ['general', 'tts', 'genai', 'sync', 'devices', 'dictionary', 'recovery', 'diagnostics', 'data'];

async function openBook(page: Page) {
  await page.locator('[data-testid^="book-card-"]').first().click();
  await waitForReaderReady(page);
  await expect(page.getByTestId('reader-back-button')).toBeVisible();
}

/** The element's box lies wholly inside the viewport. */
async function expectOnScreen(page: Page, locator: Locator, what: string) {
  const vp = page.viewportSize()!;
  await expect(async () => {
    const box = await locator.boundingBox();
    expect(box, `${what} has a box`).not.toBeNull();
    expect(box!.x, `${what} left edge`).toBeGreaterThanOrEqual(-0.5);
    expect(box!.y, `${what} top edge`).toBeGreaterThanOrEqual(-0.5);
    expect(box!.x + box!.width, `${what} right edge`).toBeLessThanOrEqual(vp.width + 0.5);
    expect(box!.y + box!.height, `${what} bottom edge`).toBeLessThanOrEqual(vp.height + 0.5);
  }).toPass({ timeout: 5000 });
}

async function expectNoSidewaysScroll(page: Page, what: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `${what} scrolls sideways`).toBeLessThanOrEqual(0);
}

const HEADER_BUTTONS = [
  'reader-back-button',
  'reader-toc-button',
  'reader-annotations-button',
  'reader-search-button',
  'reader-audio-button',
  'reader-immersive-enter-button',
  'reader-visual-settings-button',
  'reader-sync-status-button',
  'reader-settings-button',
];

for (const vp of PHONES) {
  test(`reader header controls are all on screen: ${vp.name}`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await resetApp(page);
    await ensureLibraryWithBook(page);
    await expectNoSidewaysScroll(page, 'library');
    await openBook(page);
    await captureScreenshot(page, `mobile_touch_header_${vp.name}`);
    for (const id of HEADER_BUTTONS) {
      await expectOnScreen(page, page.getByTestId(id), id);
      const box = (await page.getByTestId(id).boundingBox())!;
      // Nine 40px controls fit from 375px up; a 320px phone narrows them.
      expect(box.height, `${id} height`).toBeGreaterThanOrEqual(40);
      expect(box.width, `${id} width`).toBeGreaterThanOrEqual(vp.width >= 375 ? 40 : 34);
    }
    await expectNoSidewaysScroll(page, 'reader');
  });

  test(`settings: every tab and the close button are reachable: ${vp.name}`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await resetApp(page);
    await ensureLibraryWithBook(page);
    await page.getByTestId('header-settings-button').click();
    await expect(page.getByRole('tablist', { name: 'Settings sections' })).toBeVisible();
    await expectOnScreen(page, page.getByRole('dialog'), 'settings dialog');
    await expectOnScreen(page, page.getByTestId('settings-close-button'), 'settings close');
    for (const id of TABS) {
      const tab = page.getByTestId(`settings-tab-${id}`);
      // A real click: Playwright scrolls the tab strip, and fails if the tab
      // cannot be brought into the viewport.
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expectOnScreen(page, tab, `tab ${id}`);
      const panel = page.getByRole('tabpanel');
      await expect(panel.getByRole('status', { name: 'Loading settings panel' })).toHaveCount(0);
      // The panel's last control can be scrolled into view.
      const last = panel.locator('button:visible, input:visible, [role="switch"]:visible').last();
      if ((await last.count()) > 0) {
        await last.scrollIntoViewIfNeeded();
        await expectOnScreen(page, last, `${id} last control`);
      }
      const sideways = await panel.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect.soft(sideways, `${id} panel scrolls sideways`).toBeLessThanOrEqual(0);
    }
    await captureScreenshot(page, `mobile_touch_settings_${vp.name}`);
    await page.getByTestId('settings-close-button').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test(`visual settings popover fits and scrolls: ${vp.name}`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await resetApp(page);
    await ensureLibraryWithBook(page);
    await openBook(page);
    await page.getByTestId('reader-visual-settings-button').click();
    const popover = page.getByRole('dialog');
    await expect(popover).toBeVisible();
    await expectOnScreen(page, popover, 'visual settings');
    await expectOnScreen(page, page.getByTestId('visual-settings-close-button'), 'visual settings close');
    const last = popover.locator('button:visible, input:visible, [role="switch"]:visible').last();
    await last.scrollIntoViewIfNeeded();
    await expectOnScreen(page, last, 'last visual setting');
    await captureScreenshot(page, `mobile_touch_visual_${vp.name}`);
  });
}

test('page rails turn one page each way, survive immersive mode and rotation', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await openBook(page);
  await navigateToChapter(page);

  const start = await currentCfi(page);
  await page.getByTestId('page-turn-rail-right').click();
  expect(await waitForCfiChange(page, start)).toBe(true);
  const second = await currentCfi(page);
  await page.getByTestId('page-turn-rail-right').click();
  expect(await waitForCfiChange(page, second)).toBe(true);
  const third = await currentCfi(page);
  // Left goes back exactly one page, not two and not forward.
  await page.getByTestId('page-turn-rail-left').click();
  expect(await waitForCfiChange(page, third)).toBe(true);
  await expect.poll(() => currentCfi(page)).toBe(second);

  await page.getByTestId('reader-immersive-enter-button').click();
  await expect(page.getByTestId('reader-header')).toHaveCount(0);
  await expectOnScreen(page, page.getByTestId('reader-immersive-exit-button'), 'immersive exit');
  await page.getByTestId('reader-immersive-exit-button').click();
  await expect(page.getByTestId('reader-header')).toBeVisible();

  // Rotate to landscape and back: the reader stays in the same section.
  const href = await page.evaluate(() => window.__versicleTest?.reader.currentHref() ?? null);
  await page.setViewportSize({ width: 667, height: 375 });
  await expectOnScreen(page, page.getByTestId('page-turn-rail-right'), 'right rail');
  await page.setViewportSize({ width: 375, height: 667 });
  await expect
    .poll(() => page.evaluate(() => window.__versicleTest?.reader.currentHref() ?? null))
    .toBe(href);
  await captureScreenshot(page, 'mobile_touch_after_rotate');
});

test('notes view does not scroll sideways on a 320px phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await page.getByRole('combobox', { name: 'Select view context' }).click();
  await page.getByRole('option', { name: 'Notes' }).click();
  await expect(page.getByText(/No (notes|annotations)/i).first()).toBeVisible();
  await expectNoSidewaysScroll(page, 'notes');
});

test('a tall dialog scrolls to its actions on a landscape phone', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await page.setViewportSize({ width: 667, height: 375 });
  await openSettings(page);
  await gotoSettingsTab(page, 'data');
  await page.getByRole('button', { name: 'View List' }).click();
  await page.getByRole('button', { name: 'Edit' }).first().click();
  const editor = page.getByRole('dialog', { name: 'Edit Entry' });
  await expect(editor).toBeVisible();
  await expectOnScreen(page, editor, 'edit entry dialog');
  const save = editor.getByRole('button', { name: 'Save changes' });
  await save.scrollIntoViewIfNeeded();
  await expectOnScreen(page, save, 'save button');
  await captureScreenshot(page, 'mobile_touch_edit_entry_landscape');
  await save.click();
  await expect(editor).toHaveCount(0);
});
