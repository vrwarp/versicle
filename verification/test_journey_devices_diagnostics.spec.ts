/**
 * Journey: Settings -> Devices and Settings -> Diagnostics.
 *
 * A second device is made the real way: the install id in localStorage is
 * swapped and the app reloaded, so boot registers a new row next to the old one.
 */
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import type { Download, Page } from '@playwright/test';
import {
    test,
    expect,
    resetApp,
    openSettings,
    gotoSettingsTab,
    waitForPersistedWrites,
    acceptConfirm,
    captureScreenshot,
} from './utils';

async function openTab(page: Page, id: 'devices' | 'diagnostics' | 'genai') {
    await openSettings(page);
    await gotoSettingsTab(page, id);
}

/** A fresh app load at the library (a plain reload would deep-link back into Settings). */
async function reload(page: Page) {
    await waitForPersistedWrites(page);
    await page.goto('/');
    await expect(page.getByTestId('header-settings-button')).toBeVisible();
}

/** Reload as a different install: the previous one stays in the device list. */
async function becomeNewDevice(page: Page) {
    await waitForPersistedWrites(page);
    await page.evaluate(() => localStorage.setItem('versicle-device-id', 'device-e2esecond'));
    await reload(page);
}

async function renameTo(page: Page, name: string) {
    await page.getByRole('button', { name: 'Rename device' }).first().click();
    await page.getByRole('textbox', { name: 'Device name' }).fill(name);
    await page.getByRole('textbox', { name: 'Device name' }).press('Enter');
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 4, name });

async function downloadText(download: Download): Promise<string> {
    const bytes = await readFile(await download.path());
    return download.suggestedFilename().endsWith('.gz')
        ? gunzipSync(bytes).toString('utf8')
        : bytes.toString('utf8');
}

test.describe('Devices panel', () => {
    test('rename persists, rejects blank names, and drops cancelled drafts', async ({ page }) => {
        await resetApp(page);
        await openTab(page, 'devices');

        await renameTo(page, '  Kitchen tablet  ');
        await expect(heading(page, 'Kitchen tablet')).toBeVisible();

        // A blank name is not saved: the field stays open until it is cancelled.
        await renameTo(page, '   ');
        await expect(page.getByRole('button', { name: 'Save name' })).toBeDisabled();
        await page.getByRole('button', { name: 'Cancel editing' }).click();
        await expect(heading(page, 'Kitchen tablet')).toBeVisible();

        // A discarded draft must not come back.
        await page.getByRole('button', { name: 'Rename device' }).click();
        const input = page.getByRole('textbox', { name: 'Device name' });
        await input.fill('discarded draft');
        await page.getByRole('button', { name: 'Cancel editing' }).click();
        await page.getByRole('button', { name: 'Rename device' }).click();
        await expect(input).toHaveValue('Kitchen tablet');
        // Escape cancels the rename, not the whole Settings dialog.
        await input.fill('another draft');
        await input.press('Escape');
        await expect(input).toBeHidden();
        await expect(heading(page, 'Kitchen tablet')).toBeVisible();

        await reload(page);
        await openTab(page, 'devices');
        await expect(heading(page, 'Kitchen tablet')).toBeVisible();
        await captureScreenshot(page, 'devices_diagnostics_renamed');
    });

    test('another device can be removed (with confirmation); this one cannot', async ({ page }) => {
        await resetApp(page);
        await openTab(page, 'devices');
        await renameTo(page, 'Old laptop');
        await expect(heading(page, 'Old laptop')).toBeVisible();
        await becomeNewDevice(page);
        await openTab(page, 'devices');

        // Current device is listed first and is the only one without "Remove".
        const names = page.getByRole('heading', { level: 4 }).filter({ has: page.getByRole('button', { name: 'Rename device' }) });
        await expect(names).toHaveCount(2);
        await expect(names.first()).toContainText('This Device');
        await expect(names.nth(1)).toHaveText('Old laptop');
        const remove = page.getByRole('button', { name: 'Remove device' });
        await expect(remove).toHaveCount(1);

        await remove.click();
        await page.getByTestId('confirm-dialog').getByRole('button', { name: /cancel/i }).click();
        await expect(heading(page, 'Old laptop')).toBeVisible();

        await remove.click();
        await acceptConfirm(page);
        await expect(heading(page, 'Old laptop')).toBeHidden();

        await reload(page);
        await openTab(page, 'devices');
        await expect(page.getByRole('button', { name: 'Rename device' })).toHaveCount(1);
        await expect(heading(page, 'Old laptop')).toBeHidden();
    });
});

test.describe('Diagnostics panel', () => {
    test('capture, order, export, delete and clear flight recordings without leaking the API key', async ({ page }) => {
        const secret = 'AIzaE2E-secret-do-not-export-12345';
        await resetApp(page);
        await openTab(page, 'genai');
        await page.locator('#genai-toggle').click();
        await page.locator('#genai-api-key').fill(secret);
        await expect(page.locator('#genai-api-key')).toHaveValue(secret);
        await gotoSettingsTab(page, 'diagnostics');

        await expect(page.getByText('No recordings found')).toBeVisible();
        const capture = page.getByRole('button', { name: 'Capture Snapshot' });
        const exportButtons = page.getByRole('button', { name: 'Share or Export JSON' });
        const eventCounts = page.getByText(/^\d+ events? \(/);
        await capture.click();
        await expect(exportButtons).toHaveCount(1);
        await capture.click();
        await expect(exportButtons).toHaveCount(2);

        // Newest first: each capture records itself, so the later one holds more events.
        const [newest, oldest] = (await eventCounts.allTextContents()).map((t) => Number.parseInt(t, 10));
        expect(newest).toBeGreaterThan(oldest);
        await captureScreenshot(page, 'devices_diagnostics_snapshots');

        const flightDownload = page.waitForEvent('download');
        await exportButtons.first().click();
        const flight = await downloadText(await flightDownload);
        const events: unknown = JSON.parse(flight);
        expect(Array.isArray(events) && events.length).toBe(newest);
        expect(flight).not.toContain(secret);

        const syncDownload = page.waitForEvent('download');
        await page.getByTestId('sync-diagnostics-export').click();
        const report = await syncDownload;
        expect(report.suggestedFilename()).toMatch(/\.json(\.gz)?$/);
        const reportText = await downloadText(report);
        expect(() => JSON.parse(reportText)).not.toThrow();
        expect(reportText).not.toContain(secret);
        await expect(page.getByRole('status').filter({ hasText: 'Exported ' })).toBeVisible();

        await page.getByRole('button', { name: 'Delete Snapshot' }).first().click();
        await acceptConfirm(page);
        await expect(exportButtons).toHaveCount(1);
        await expect(eventCounts).toHaveText(new RegExp(`^${oldest} events? `));

        await page.getByRole('button', { name: 'Clear All' }).click();
        await page.getByTestId('confirm-dialog').getByRole('button', { name: /cancel/i }).click();
        await expect(exportButtons).toHaveCount(1);
        await page.getByRole('button', { name: 'Clear All' }).click();
        await acceptConfirm(page);
        await expect(page.getByText('No recordings found')).toBeVisible();

        await reload(page);
        await openTab(page, 'diagnostics');
        await expect(page.getByText('No recordings found')).toBeVisible();
    });
});
