import type { Page } from '@playwright/test';
import {
  test, expect, resetApp, openSettings, gotoSettingsTab, closeSettings, acceptConfirm,
  captureScreenshot,
} from './utils';

const chip = (page: Page, item: string) => page.getByRole('button', { name: `Remove ${item}`, exact: true });

function uploadList(page: Page, slug: string, name: string, content: string) {
  return page.getByTestId(`csv-upload-${slug}`).setInputFiles({
    name, mimeType: 'text/csv', buffer: Buffer.from(content, 'utf-8'),
  });
}

async function openTab(page: Page, id: 'tts' | 'dictionary') {
  await openSettings(page);
  await gotoSettingsTab(page, id);
}

test('CSV import replaces the list, survives reload, exports it and resets', async ({ page }) => {
  await resetApp(page);
  await openTab(page, 'dictionary');

  // BOM, CRLF, header, blank lines and a duplicate.
  await uploadList(page, 'abbreviations', 'a.csv', '\uFEFFAbbreviation\r\nZzz.\r\n\r\nQqq.\r\nZzz.\r\n');
  await acceptConfirm(page);
  await expect(chip(page, 'Zzz.')).toHaveCount(1);
  await expect(chip(page, 'Qqq.')).toHaveCount(1);
  await expect(chip(page, 'Prof.')).toHaveCount(1); // still in Always Merge only
  await captureScreenshot(page, 'tts_text_settings_imported');

  await page.reload();
  await openTab(page, 'dictionary');
  await expect(chip(page, 'Qqq.')).toBeVisible();

  const downloadPromise = page.waitForEvent('download');
  await page.locator("button[title='Download CSV']").first().click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('abbreviations.csv');
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).toString('utf-8')).toBe('Abbreviation\nZzz.\nQqq.');

  await page.getByRole('button', { name: /^Reset / }).first().click();
  await acceptConfirm(page);
  await expect(chip(page, 'Qqq.')).toHaveCount(0);
  await expect(chip(page, 'e.g.')).toBeVisible();
});

test('a rejected import keeps the list and the same file can be picked again', async ({ page }) => {
  await resetApp(page);
  await openTab(page, 'dictionary');

  // Every row is too long to be an abbreviation: nothing to offer.
  await uploadList(page, 'abbreviations', 'bad.csv', 'Abbreviation\nthis is not one\nnor is this one\n');
  await expect(page.getByText(/^No usable entries found in the file\. The Abbreviations list/)).toBeVisible();
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
  await expect(chip(page, 'e.g.')).toBeVisible();

  // Header-only file, then the same file name again with content.
  const input = page.getByTestId('csv-upload-sentence-starters');
  await uploadList(page, 'sentence-starters', 's.csv', 'SentenceStarter\n');
  await expect(page.getByText(/^No usable entries found in the file\. The Sentence Starters list/)).toBeVisible();
  await expect(input).toHaveValue('');
});

test('a typed API key is kept when settings close with Escape', async ({ page }) => {
  await resetApp(page);
  await openTab(page, 'tts');
  await page.getByTestId('tts-provider-select').click();
  await page.getByRole('option', { name: 'LemonFox.ai' }).click();

  const field = page.getByLabel('LemonFox API Key', { exact: true });
  await expect(field).toHaveAttribute('type', 'password');
  await field.fill('lf-secret-123');
  await field.press('Escape');
  await expect(page.getByRole('tablist', { name: 'Settings sections' })).toHaveCount(0);

  await page.reload();
  await openTab(page, 'tts');
  await expect(field).toHaveValue('lf-secret-123');
  await expect(field).toHaveAttribute('type', 'password');
  await closeSettings(page);
});
