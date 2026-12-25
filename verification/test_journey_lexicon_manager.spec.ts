import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect, resetApp, waitForPersistedWrites, openSettings, gotoSettingsTab, acceptConfirm, captureScreenshot, ensureLibraryWithBook, waitForReaderReady } from './utils';

/**
 * Pronunciation Lexicon manager journeys: match types and their badges,
 * invalid patterns, edit/delete, CSV round trips and the "This Book" trace.
 */

async function openLexicon(page: Page) {
  await openSettings(page);
  await gotoSettingsTab(page, 'dictionary');
  await page.getByRole('button', { name: 'Manage Rules' }).click();
  await expect(page.getByTestId('lexicon-add-rule-btn')).toBeVisible();
}

/** Full page load from the library: a reload on /settings would reopen the shell. */
async function restart(page: Page) {
  await page.goto('/');
  await openLexicon(page);
}

async function addRule(
  page: Page,
  original: string,
  replacement: string,
  options: { matchType?: 'match_case' | 'regex' } = {},
) {
  await page.getByTestId('lexicon-add-rule-btn').click();
  await page.getByTestId('lexicon-input-original').fill(original);
  await page.getByTestId('lexicon-input-replacement').fill(replacement);
  if (options.matchType) await page.getByTestId('lexicon-match-type-select').selectOption(options.matchType);
  await page.getByTestId('lexicon-save-rule-btn').click();
  await expect(page.getByTestId('lexicon-save-rule-btn')).toBeHidden();
}

async function processed(page: Page, sentence: string, expected: string) {
  await page.getByTestId('lexicon-test-input').fill(sentence);
  await page.getByTestId('lexicon-test-all-btn').click();
  await expect(page.getByText(/^Processed:/)).toHaveText(`Processed: ${expected}`);
}

const originals = (page: Page) => page.getByTestId('lexicon-rule-original');

function importCsv(page: Page, body: string) {
  return page.getByTestId('lexicon-import-input').setInputFiles({
    name: 'rules.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(body, 'utf-8'),
  });
}

async function exportCsv(page: Page) {
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('lexicon-export').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('lexicon_global.csv');
  return readFile(await download.path(), 'utf-8');
}

test('match case and regex rules apply as badged; a broken pattern is refused', async ({ page }) => {
  await resetApp(page);
  await openLexicon(page);

  await addRule(page, 'Polish', 'Poe-lish', { matchType: 'match_case' });
  await expect(page.getByTestId('lexicon-match-case-badge')).toBeVisible();
  await processed(page, 'polish the Polish shoe', 'polish the Poe-lish shoe');

  await addRule(page, 'colou?r', 'hue', { matchType: 'regex' });
  await expect(page.getByTestId('lexicon-regex-badge')).toBeVisible();
  await processed(page, 'Color and colour', 'hue and hue');

  // An unbalanced group is reported and cannot be saved.
  await page.getByTestId('lexicon-add-rule-btn').click();
  await page.getByTestId('lexicon-input-original').fill('(broken');
  await page.getByTestId('lexicon-input-replacement').fill('fixed');
  await page.getByTestId('lexicon-match-type-select').selectOption('regex');
  await page.getByTestId('lexicon-save-rule-btn').click();
  await expect(page.getByTestId('lexicon-rule-error')).toContainText('This regular expression is not valid');
  await expect(page.getByTestId('lexicon-save-rule-btn')).toBeVisible();
  await captureScreenshot(page, 'lexicon_manager_invalid_regex');
  await page.getByTestId('lexicon-cancel-rule-btn').click();
  await expect(originals(page)).toHaveText(['Polish', 'colou?r']);

  // Editing a rule while the add form is open leaves one form, not two.
  await page.getByTestId('lexicon-add-rule-btn').click();
  await page.getByRole('button', { name: 'Edit rule' }).first().click();
  await expect(page.getByTestId('lexicon-input-original')).toHaveCount(1);
  await page.getByTestId('lexicon-input-replacement').fill('Pole-ish');
  // "Current" previews the unsaved edit.
  await page.getByTestId('lexicon-test-input').fill('Polish colour');
  await page.getByTestId('lexicon-test-current-btn').click();
  await expect(page.getByText(/^Processed:/)).toHaveText('Processed: Pole-ish colour');
  await page.getByTestId('lexicon-save-rule-btn').click();

  await page.getByRole('button', { name: 'Delete rule' }).nth(1).click();
  await acceptConfirm(page);
  await expect(originals(page)).toHaveText(['Polish']);
  await waitForPersistedWrites(page);

  await restart(page);
  await expect(originals(page)).toHaveText(['Polish']);
  await processed(page, 'Polish colour', 'Pole-ish colour');
});

test('CSV export and import round-trip; a file with no rules changes nothing', async ({ page }) => {
  await resetApp(page);
  await openLexicon(page);

  await importCsv(
    page,
    'original,replacement,isRegex,applyBeforeGlobal,language\n' +
      '"Smith, John","Johnny ""J"" Smith",ignore_case,false,\n' +
      '"two\nlines","one line",match_case,false,en\n' +
      '"gr[ae]y","silver",regex,false,\n' +
      '"(broken","never",regex,false,\n',
  );
  await expect(page.getByTestId('confirm-dialog')).toContainText('3 rules will be added from the file.');
  await acceptConfirm(page);
  await expect(originals(page)).toHaveCount(3);
  await processed(page, 'Smith, John wore gray', 'Johnny "J" Smith wore silver');

  const exported = await exportCsv(page);
  expect(exported).toContain('"Smith, John","Johnny ""J"" Smith",ignore_case,false,');
  expect(exported).toContain('"two\nlines","one line",match_case,false,en');
  expect(exported).toContain('"gr[ae]y","silver",regex,false,');

  // Unusable files report an error instead of offering to delete every rule.
  await importCsv(page, 'this is not a lexicon\n');
  await expect(page.getByText('No usable rules found in the file.')).toBeVisible();
  await expect(page.getByTestId('confirm-dialog')).toBeHidden();
  await expect(originals(page)).toHaveCount(3);

  // Delete everything, then restore from the exported file.
  for (let left = 3; left > 0; left--) {
    await page.getByRole('button', { name: 'Delete rule' }).first().click();
    await acceptConfirm(page);
    await expect(originals(page)).toHaveCount(left - 1);
  }
  await importCsv(page, exported);
  await acceptConfirm(page);
  await expect(originals(page)).toHaveCount(3);
  await waitForPersistedWrites(page);
  expect(await exportCsv(page)).toBe(exported);
});

test('a "This Book" trace step for a global rule opens that rule', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await page.locator('[data-testid^="book-card-"]').first().click();
  await waitForReaderReady(page);

  const openFromReader = async () => {
    await page.getByTestId('reader-settings-button').click();
    await gotoSettingsTab(page, 'dictionary');
    await page.getByRole('button', { name: 'Manage Rules' }).click();
    await expect(page.getByTestId('lexicon-add-rule-btn')).toBeVisible();
  };
  await openFromReader();
  await addRule(page, 'Alice', 'Alicia');

  await page.getByRole('tab', { name: 'This Book' }).click();
  await expect(originals(page)).toHaveCount(0);
  await expect(page.getByTestId('lexicon-pref-auto-state')).toHaveText(/· (On|Off)/);
  await processed(page, 'Alice', 'Alicia');

  await page.getByTitle('Click to edit rule').click();
  await expect(page.getByRole('tab', { name: 'Global' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('lexicon-input-original')).toHaveValue('Alice');
});
