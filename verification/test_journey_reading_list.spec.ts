import type { Locator, Page } from '@playwright/test';
import {
  test,
  expect,
  resetApp,
  captureScreenshot,
  ensureLibraryWithBook,
  openSettings,
  gotoSettingsTab,
  closeSettings,
  waitForPersistedWrites,
} from './utils';

/**
 * Reading list management: edit, delete, sort/select and Smart Link.
 * (test_journey_reading_list.spec.ts only checks that a read book is listed.)
 */

const ALICE = "Alice's Adventures in Wonderland";

async function openReadingList(page: Page): Promise<Locator> {
  await openSettings(page);
  await gotoSettingsTab(page, 'data');
  await page.getByRole('button', { name: 'View List' }).click();
  const list = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Reading List' }) });
  await expect(list).toBeVisible();
  return list;
}

/** Adds entries for books that are not in the library, through CSV import. */
async function importEntries(page: Page, rows: Array<[title: string, author: string, filename: string]>) {
  await openSettings(page);
  await gotoSettingsTab(page, 'data');
  const csv = ['Title,Author,Filename,Percentage', ...rows.map((r) => `${r.join(',')},0`)].join('\n');
  await page.getByTestId('reading-list-csv-input').setInputFiles({
    name: 'list.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  await expect(page.getByText('Import Complete', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Return to Library' }).click();
  await expect(page.getByTestId('library-view')).toBeVisible();
  await closeSettings(page);
}

const rowFor = (list: Locator, title: string) => list.getByRole('row').filter({ hasText: title });

const editor = (page: Page) => page.getByRole('dialog', { name: 'Edit Entry' });

async function choose(page: Page, trigger: string, option: string | RegExp) {
  await editor(page).getByRole('combobox', { name: trigger }).click();
  await page.getByRole('option', { name: option, exact: typeof option === 'string' }).click();
}

test.describe('Reading list management', () => {
  test.beforeEach(async ({ page }) => {
    await resetApp(page);
    await ensureLibraryWithBook(page);
  });

  test('edits are saved and survive a reload; cancel discards them', async ({ page }) => {
    let list = await openReadingList(page);
    await expect(list.getByText('1 book in your list.')).toBeVisible();

    // Cancel throws the draft away, including for the next time the form opens.
    await rowFor(list, ALICE).getByRole('button', { name: 'Edit' }).click();
    await editor(page).getByLabel('Title').fill('Discarded title');
    await editor(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(editor(page)).toBeHidden();
    await rowFor(list, ALICE).getByRole('button', { name: 'Edit' }).click();
    await expect(editor(page).getByLabel('Title')).toHaveValue(ALICE);

    // A blank title cannot be saved.
    await editor(page).getByLabel('Title').fill('   ');
    await expect(editor(page).getByRole('button', { name: 'Save changes' })).toBeDisabled();

    await editor(page).getByLabel('Title').fill('Alice, annotated');
    await editor(page).getByLabel('Author').fill('C. L. Dodgson');
    await choose(page, 'Select reading status', 'Read');
    await choose(page, 'Select rating', /\(4 Stars\)/);
    await editor(page).getByRole('button', { name: 'Save changes' }).click();
    await expect(editor(page)).toBeHidden();

    const saved = () => rowFor(list, 'Alice, annotated');
    await expect(saved()).toContainText('C. L. Dodgson');
    await expect(saved().getByRole('cell', { name: 'Read', exact: true })).toBeVisible();
    await expect(saved()).toContainText('★★★★');
    // Columns: select, title, author, status, progress, rating, last read, finished.
    await expect(saved().getByRole('cell').nth(7)).not.toHaveText('-');
    await captureScreenshot(page, 'reading-list_edited');

    await waitForPersistedWrites(page);
    await page.goto('/');
    list = await openReadingList(page);
    await expect(saved()).toContainText('C. L. Dodgson');
    await expect(saved()).toContainText('★★★★');

    // Un-reading it removes the finish date; "No Rating" removes the stars.
    await saved().getByRole('button', { name: 'Edit' }).click();
    await choose(page, 'Select reading status', 'To Read');
    await choose(page, 'Select rating', 'No Rating');
    await editor(page).getByRole('button', { name: 'Save changes' }).click();
    await expect(saved().getByRole('cell', { name: 'To Read' })).toBeVisible();
    await expect(saved()).not.toContainText('★');
    await expect(saved().getByRole('cell').nth(7)).toHaveText('-');
  });

  test('delete one and many, with cancel, down to the empty state', async ({ page }) => {
    await importEntries(page, [
      ['banana', 'B', 'banana.epub'],
      ['Cherry', 'C', 'cherry.epub'],
    ]);
    let list = await openReadingList(page);
    const titles = () => list.locator('tbody tr td:nth-child(2)');

    await list.getByRole('button', { name: 'Sort by Title' }).click();
    await expect(titles()).toHaveText(['Cherry', 'banana', ALICE]);
    await list.getByRole('button', { name: 'Sort by Title' }).click();
    await expect(titles()).toHaveText([ALICE, 'banana', 'Cherry']);

    const confirm = (name: 'Delete Entry' | 'Delete Entries') => page.getByRole('dialog', { name });

    await rowFor(list, 'banana').getByRole('button', { name: 'Delete' }).click();
    await expect(confirm('Delete Entry')).toContainText('"banana"');
    await confirm('Delete Entry').getByRole('button', { name: 'Cancel' }).click();
    await expect(titles()).toHaveCount(3);

    // Deleting a checked row drops it from the selection count.
    await list.getByRole('checkbox', { name: 'Select banana' }).click();
    await rowFor(list, 'banana').getByRole('button', { name: 'Delete' }).click();
    await confirm('Delete Entry').getByRole('button', { name: 'Delete' }).click();
    await expect(titles()).toHaveText([ALICE, 'Cherry']);
    await expect(list.getByRole('button', { name: /^Delete \(/ })).toHaveCount(0);

    await list.getByRole('checkbox', { name: 'Select all' }).click();
    await list.getByRole('button', { name: 'Delete (2)' }).click();
    await expect(confirm('Delete Entries')).toContainText('delete 2 entries');
    await confirm('Delete Entries').getByRole('button', { name: 'Delete' }).click();
    await expect(list.getByText('Your reading list is empty')).toBeVisible();
    await expect(list.getByRole('button', { name: /^Delete \(/ })).toHaveCount(0);
    await captureScreenshot(page, 'reading-list_empty');

    await waitForPersistedWrites(page);
    await page.goto('/');
    list = await openReadingList(page);
    await expect(list.getByText('Your reading list is empty')).toBeVisible();
    // The library book itself is untouched.
    await page.goto('/');
    await expect(page.locator('[data-testid^="book-card-"]')).toHaveCount(1);
  });

  test('Smart Link never merges two entries into one book', async ({ page }) => {
    // Turn GenAI on, and free the demo book of its own reading-list entry.
    await page.evaluate(() => {
      localStorage.setItem(
        'genai-storage',
        JSON.stringify({ state: { isEnabled: true, apiKey: 'mock-key', model: 'gemini-flash-lite-latest' }, version: 0 }),
      );
    });
    await waitForPersistedWrites(page);
    await page.reload();
    await ensureLibraryWithBook(page);
    let list = await openReadingList(page);
    await rowFor(list, ALICE).getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog', { name: 'Delete Entry' }).getByRole('button', { name: 'Delete' }).click();
    await expect(list.getByText('Your reading list is empty')).toBeVisible();
    await list.getByRole('button', { name: 'Close' }).click();
    await closeSettings(page);

    await importEntries(page, [
      ['Alice first copy', 'Carroll', 'old-one.epub'],
      ['Alice second copy', 'Carroll', 'old-two.epub'],
    ]);
    const bookId = await page
      .locator('[data-testid^="book-card-"]')
      .first()
      .getAttribute('data-testid')
      .then((id) => id!.replace('book-card-', ''));

    list = await openReadingList(page);
    await page.evaluate((libraryBookId) => {
      window.__versicleTest!.genai.setMock({
        delayMs: 0,
        response: {
          mappings: [
            { readingListFilename: 'old-one.epub', libraryBookId },
            { readingListFilename: 'old-two.epub', libraryBookId },
          ],
        },
      });
    }, bookId);

    await list.getByRole('checkbox', { name: 'Select Alice first copy' }).click();
    await expect(list.getByRole('button', { name: 'Delete (1)' })).toBeVisible();

    await list.getByRole('button', { name: 'Smart Link' }).click();
    const link = page.getByRole('dialog', { name: 'Smart Link Books' });
    await link.getByRole('button', { name: 'Apply Selected (1)' }).click();
    await expect(link).toBeHidden();

    // Both entries are still there: one linked, the other left as it was.
    await expect(list.getByText('2 books in your list.')).toBeVisible();
    await expect(rowFor(list, 'Alice second copy')).toBeVisible();
    await expect(rowFor(list, 'Alice first copy')).toBeVisible();
    // The linked entry changed its key, so the old check must not linger.
    await expect(list.getByRole('button', { name: /^Delete \(/ })).toHaveCount(0);
    await captureScreenshot(page, 'reading-list_smart_link');
  });
});
