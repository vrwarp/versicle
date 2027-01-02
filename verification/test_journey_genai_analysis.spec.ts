/**
 * Generative AI settings and the content-analysis panel, end to end.
 *
 * The Gemini endpoint is answered at the network layer (`page.route`), so the
 * real client, the consent gate, the quota governor and the log all run.
 */
import type { Page, Route } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  openSettings,
  gotoSettingsTab,
  closeSettings,
  acceptConfirm,
  navigateToChapter,
  waitForReaderReady,
  waitForPersistedWrites,
  currentSectionHref,
  captureScreenshot,
  noWorkerPastRoutes,
} from './utils';

test.use({ serviceWorkers: noWorkerPastRoutes });

const API_KEY = 'AIzaSy-e2e-secret-key-0123456789';
interface GeminiBody {
  contents: { parts: { text: string }[] }[];
}

/** Titles for every section a Smart-TOC request asks about, as Gemini would answer. */
function answerWithTitles(route: Route) {
  const body = route.request().postDataJSON() as GeminiBody;
  const prompt = body.contents[0].parts[0].text;
  const at = prompt.indexOf('Sections:\n');
  // Content-type detection posts to the same address: refused, so it cannot
  // replace the findings a test seeds.
  if (at < 0) {
    return route.fulfill({ status: 429, json: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded.' } } });
  }
  const sections = JSON.parse(prompt.slice(at + 'Sections:\n'.length)) as { id: string }[];
  const titles = sections.map(({ id }, i) => ({ id, title: `AI title ${i + 1}` }));
  return route.fulfill({
    json: {
      candidates: [{ content: { parts: [{ text: JSON.stringify(titles) }] } }],
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 334, totalTokenCount: 1234 },
    },
  });
}

/**
 * Answer the Gemini API: title requests go to `onGenerate`, and embedding (the
 * reader embeds the open book on its own) is refused with a spent daily quota,
 * which makes the app stop asking after the first request. Returns every request.
 */
async function mockGemini(page: Page, onGenerate: (route: Route) => Promise<void> = answerWithTitles) {
  const sent = { embed: 0, generate: 0, urls: [] as string[], keys: new Set<string | undefined>() };
  await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
    const request = route.request();
    sent.urls.push(request.url());
    sent.keys.add(request.headers()['x-goog-api-key']);
    if (request.url().endsWith(':generateContent')) {
      sent.generate++;
      return onGenerate(route);
    }
    sent.embed++;
    return route.fulfill({
      status: 429,
      json: {
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          message: 'Quota exceeded.',
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
              violations: [{ quotaId: 'EmbedContentRequestsPerDayPerProjectPerModel-FreeTier' }],
            },
          ],
        },
      },
    });
  });
  return sent;
}

async function openGenAISettings(page: Page) {
  await openSettings(page);
  await gotoSettingsTab(page, 'genai');
}

async function enableAI(page: Page, apiKey: string) {
  await page.getByRole('switch', { name: 'Enable AI Features' }).click();
  await page.getByLabel('Gemini API Key').fill(apiKey);
}

async function openBook(page: Page) {
  await page.locator('[data-testid^="book-card-"]').first().click();
  await waitForReaderReady(page);
}

/** Open the contents panel on generated titles; returns the Enhance button. */
async function openGeneratedTitles(page: Page) {
  await page.getByTestId('reader-toc-button').click();
  const enhance = page.getByRole('button', { name: 'Enhance Titles with AI' });
  // The choice is remembered per book, so it may already be on.
  await expect(async () => {
    if (!(await enhance.isVisible())) await page.getByRole('switch', { name: 'Generated Titles' }).click();
    await expect(enhance).toBeVisible({ timeout: 1000 });
  }).toPass();
  return enhance;
}

test('AI settings survive a reload and the key stays masked', async ({ page }) => {
  await resetApp(page);
  await openGenAISettings(page);

  // Everything below the master switch is hidden until AI is on.
  await expect(page.getByLabel('Gemini API Key')).toHaveCount(0);
  await enableAI(page, API_KEY);

  const model = page.getByRole('combobox', { name: 'Select generative AI model' });
  await expect(model).toBeDisabled(); // rotation picks the model
  await page.getByRole('switch', { name: 'Free Tier Rotation' }).click();
  await model.click();
  await page.getByRole('option', { name: 'Gemini 2.5 Flash-Lite' }).click();

  await page.getByRole('switch', { name: 'Content Type Detection & Filtering' }).click();
  await page.getByRole('checkbox', { name: 'reference' }).click();
  await page.getByRole('switch', { name: 'Table Teleprompter' }).click();
  await page.getByLabel('Background Indexing Speed (%)').fill('75');
  await page.getByLabel('Daily Requests Kept for Search').fill('20');

  await waitForPersistedWrites(page);
  await page.reload();

  // The settings route reopens on the same tab.
  const key = page.getByLabel('Gemini API Key');
  await expect(key).toHaveValue(API_KEY);
  await expect(key).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(key).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(key).toHaveAttribute('type', 'password');

  await expect(page.getByRole('switch', { name: 'Free Tier Rotation' })).not.toBeChecked();
  await expect(model).toBeEnabled();
  await expect(model).toHaveText('Gemini 2.5 Flash-Lite');
  await expect(page.getByRole('switch', { name: 'Content Type Detection & Filtering' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'reference' })).not.toBeChecked();
  await expect(page.getByRole('switch', { name: 'Table Teleprompter' })).toBeChecked();
  await expect(page.getByLabel('Background Indexing Speed (%)')).toHaveValue('75');
  await expect(page.getByLabel('Daily Requests Kept for Search')).toHaveValue('20');
});

test('quota fields save whole numbers only, never a blank or a negative', async ({ page }) => {
  await resetApp(page);
  await openGenAISettings(page);
  await enableAI(page, API_KEY);

  const row = page.getByRole('row', { name: 'Edit limits for Default / General' });
  await row.getByText('Default / General').click();
  const dialog = page.getByRole('dialog', { name: 'Edit Limits: Default / General' });
  const rpm = dialog.getByLabel('Requests / min');
  const save = dialog.getByRole('button', { name: 'Save Changes' });
  await expect(rpm).toHaveValue('100');

  // A blank limit used to be saved as 0, which blocks every request.
  for (const unusable of ['', '-5', '2.5']) {
    await rpm.fill(unusable);
    await expect(rpm).toHaveAttribute('aria-invalid', 'true');
    await expect(rpm).toHaveAccessibleDescription(/Enter a whole number/);
    await expect(save).toBeDisabled();
  }
  await captureScreenshot(page, 'genai_analysis_invalid_limit');

  await rpm.fill('7');
  await expect(rpm).toHaveAttribute('aria-invalid', 'false');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(row.getByRole('cell').nth(1)).toHaveText('0/7');

  // Clearing the field and typing a number gives that number, not "100250".
  const maxLogs = page.getByLabel('Max GenAI debug logs');
  await maxLogs.fill('');
  await maxLogs.pressSequentially('250');
  await expect(maxLogs).toHaveValue('250');
  await maxLogs.fill('-5');
  await maxLogs.blur();
  await expect(maxLogs).toHaveValue('1');

  // A negative reserve would let embedding run past the daily limit.
  const headroom = page.getByLabel('Daily Requests Kept for Search');
  await headroom.fill('-5');
  await headroom.blur();
  await expect(headroom).toHaveValue('0');

  await waitForPersistedWrites(page);
  await page.reload();
  await expect(row.getByRole('cell').nth(1)).toHaveText('0/7');
  await expect(maxLogs).toHaveValue('1');
  await expect(headroom).toHaveValue('0');

  // Reset puts the pool back without touching the other settings.
  await row.getByText('Default / General').click();
  await dialog.getByRole('button', { name: 'Reset to Default' }).click();
  await expect(row.getByRole('cell').nth(1)).toHaveText('0/100');
  await expect(maxLogs).toHaveValue('1');
});

test("a real request fills the meters and the log, and today's spend survives a restart", async ({ page }) => {
  const sent = await mockGemini(page);

  await resetApp(page);
  await ensureLibraryWithBook(page);
  await openGenAISettings(page);
  await enableAI(page, API_KEY);
  const spend = page.getByTestId('genai-project-rpd');
  await expect(spend).toHaveText('0 requests (all devices, all pools)');
  await closeSettings(page);

  await openBook(page);
  await expect.poll(() => sent.embed).toBe(1);
  const enhance = await openGeneratedTitles(page);
  await enhance.click();
  await expect(page.getByText('Table of Contents enhanced')).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('reader-toc-sidebar').getByText('AI title 1', { exact: true })).toBeVisible();

  // The key travels in its header, never in the URL.
  expect(sent.generate).toBeGreaterThan(0);
  expect([...sent.keys]).toEqual([API_KEY]);
  expect(sent.urls.join('\n')).not.toContain(API_KEY);

  // A full page load is the restart: only what was persisted is left.
  await waitForPersistedWrites(page);
  await page.goto('/settings/genai');
  const total = sent.generate + sent.embed;
  await expect(spend).toHaveText(`${total} requests (all devices, all pools)`);
  const model = page.getByRole('row').filter({ hasText: /gemini-3\.8-flash(?!-)/ });
  await expect(model.getByRole('cell').nth(3)).toHaveText(`${sent.generate}/20`);

  // The log came back too: exported in full, without the key.
  await expect(page.getByText('REQUEST - generateTOCForBatch').first()).toBeVisible();
  // An export the browser refuses says so; the next one goes through.
  await page.evaluate(() => {
    const createObjectURL = URL.createObjectURL;
    URL.createObjectURL = () => {
      URL.createObjectURL = createObjectURL;
      throw new Error('refused');
    };
  });
  await page.getByRole('button', { name: 'Download GenAI debug logs' }).click();
  await expect(page.getByText('The AI debug logs were not exported. Try again.')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download GenAI debug logs' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^genai_logs_.*\.txt\.gz$/);
  const log = gunzipSync(await readFile(await file.path())).toString('utf8');
  expect(log).toContain('REQUEST (generateTOCForBatch)');
  expect(log).toContain('RESPONSE (generateTOCForBatch)');
  expect(log).toContain('AI title 1');
  expect(log).not.toContain(API_KEY);

  await page.getByRole('button', { name: 'Clear GenAI debug logs' }).click();
  await acceptConfirm(page);
  await expect(page.getByText('No logs available.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download GenAI debug logs' })).toBeDisabled();
  await waitForPersistedWrites(page);
  await page.reload();
  await expect(spend).toHaveText(`${total} requests (all devices, all pools)`);
  await expect(page.getByText('No logs available.')).toBeVisible();
});

test('nothing is sent without a key or while paused, and a failed request can be retried', async ({ page }) => {
  let reject = true;
  const sent = await mockGemini(page, async (route) => {
    if (!reject) return answerWithTitles(route);
    return route.fulfill({
      status: 400,
      json: { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid.' } },
    });
  });

  await resetApp(page);
  await ensureLibraryWithBook(page);

  // AI on, no key: refused in the app.
  await openGenAISettings(page);
  await enableAI(page, '');
  await closeSettings(page);
  await openBook(page);
  let enhance = await openGeneratedTitles(page);
  await enhance.click();
  await expect(page.getByText('AI features are disabled or not configured. Please check Settings.')).toBeVisible();
  expect(sent.urls).toEqual([]);

  // A key, but everything paused: refused before the network.
  const bookUrl = page.url();
  await waitForPersistedWrites(page);
  await page.goto('/settings/genai');
  await page.getByLabel('Gemini API Key').fill(API_KEY);
  const pause = page.getByRole('switch', { name: 'Pause All AI Requests' });
  await pause.click();
  await expect(pause).toBeChecked();
  await page.goto(bookUrl);
  await waitForReaderReady(page);
  enhance = await openGeneratedTitles(page);
  await enhance.click();
  await expect(page.getByText('Failed to enhance TOC.')).toBeVisible({ timeout: 30000 });
  expect(sent.urls).toEqual([]);

  // Unpaused, but Google refuses the key: a message, and the button is usable again.
  await page.goto('/settings/genai');
  await pause.click();
  await expect(pause).not.toBeChecked();
  await page.goto(bookUrl);
  await waitForReaderReady(page);
  enhance = await openGeneratedTitles(page);
  await enhance.click();
  await expect(page.getByText('Failed to enhance TOC.')).toBeVisible({ timeout: 30000 });
  expect(sent.generate).toBe(1);
  await expect(enhance).toBeEnabled();

  reject = false;
  await enhance.click();
  await expect(page.getByText('Table of Contents enhanced')).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('reader-toc-sidebar').getByText('AI title 1', { exact: true })).toBeVisible();
});

test('nothing is sent for a book while AI is off, nor after the reader refuses it', async ({ page }) => {
  const sent = await mockGemini(page);
  // Nothing marks "no request was sent", so give the reader-open indexer (which
  // asks within a second of the reader being ready) a window to misbehave in.
  const nothingSentFor = async (action: () => Promise<unknown>) => {
    const before = sent.urls.length;
    await action();
    await waitForReaderReady(page);
    await page.waitForTimeout(4000);
    expect(sent.urls.slice(before)).toEqual([]);
  };

  // A saved key with the master switch off again.
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await openGenAISettings(page);
  await enableAI(page, API_KEY);
  await page.getByRole('switch', { name: 'Enable AI Features' }).click();
  await expect(page.getByLabel('Gemini API Key')).toHaveCount(0);
  await closeSettings(page);
  await nothingSentFor(() => page.locator('[data-testid^="book-card-"]').first().click());
  const bookUrl = page.url();

  // Switched on, the same book is embedded as it opens: the window above was real.
  await waitForPersistedWrites(page);
  await page.goto('/settings/genai');
  await page.getByRole('switch', { name: 'Enable AI Features' }).click();
  await expect(page.getByLabel('Gemini API Key')).toHaveValue(API_KEY);
  await page.goto(bookUrl);
  await waitForReaderReady(page);
  await expect.poll(() => sent.embed).toBe(1);

  // The first Play asks; the answer "keeps this book's text on your device".
  await page.evaluate(() => window.__versicleTest!.tts.play());
  const prompt = page.getByTestId('confirm-dialog');
  await expect(prompt).toContainText('Allow AI analysis for this book?');
  await expect(prompt).toContainText('Choosing “Don’t allow” keeps this book\'s text on your device');
  await prompt.getByRole('button', { name: 'Don’t allow' }).click();
  await expect(prompt).toHaveCount(0);
  await page.evaluate(() => window.__versicleTest!.tts.pause());
  await waitForPersistedWrites(page);
  await nothingSentFor(() => page.goto(bookUrl));
});

test('the analysis report lists this book only, jumps to its findings and empties with the cache', async ({ page }) => {
  await mockGemini(page);
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await openGenAISettings(page);
  await enableAI(page, API_KEY);
  await page.getByRole('switch', { name: 'Content Type Detection & Filtering' }).click();
  await closeSettings(page);
  await openBook(page);
  const cover = await currentSectionHref(page);
  await navigateToChapter(page);

  // A finding for the open chapter, and one that belongs to another book.
  const cfi = await page.evaluate(() => {
    const api = window.__versicleTest!;
    const href = api.reader.currentHref()!;
    const start = api.reader.currentCfi()!;
    const bookId = decodeURIComponent(window.location.pathname.split('/read/')[1]);
    api.seedContentAnalysis(bookId, href, { referenceStartCfi: start });
    api.seedContentAnalysis('some-other-book', 'other-chapter.xhtml', { referenceStartCfi: 'epubcfi(/6/2!/4/2)' });
    api.genai.setDebugMode(true);
    return start;
  });
  const chapter = await currentSectionHref(page);
  const bookUrl = page.url();

  // The panel's fields are named, and a copy the browser refuses says so.
  const cfiField = page.getByRole('textbox', { name: 'Current CFI' });
  const copyCfi = page.getByRole('button', { name: 'Copy CFI' });
  await expect(page.getByRole('textbox', { name: 'Selected Text' })).toBeVisible();
  await expect(copyCfi).toBeDisabled();
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await cfiField.fill(cfi);
  await copyCfi.click();
  await expect(page.getByText('Could not copy. Select the text and copy it by hand.')).toBeVisible();

  // Leave the chapter, then come back through the report.
  await page.evaluate((href) => window.__versicleTest!.reader.display(href!), cover);
  await expect.poll(() => currentSectionHref(page)).toBe(cover);
  expect(cover).not.toBe(chapter);
  await page.getByRole('button', { name: 'View Content Analysis Report' }).click();
  const report = page.getByRole('dialog', { name: 'Content Analysis Report' });
  await expect(report.getByText('Found 1 item in 1 section.')).toBeVisible();
  await expect(report).not.toContainText('other-chapter.xhtml');
  await report.getByRole('button', { name: 'reference', exact: true }).click();
  await report.getByRole('button', { name: /^Section / }).click();
  await captureScreenshot(page, 'genai_analysis_report');
  await report.getByRole('button', { name: /^Jump to reference start for / }).click();
  await expect(report).toHaveCount(0);
  await expect.poll(() => currentSectionHref(page)).toBe(chapter);

  // Clearing the cache in Settings empties the report.
  await waitForPersistedWrites(page);
  await page.goto('/settings/genai');
  await expect(page.getByRole('switch', { name: 'Enable GenAI Debug Panel' })).toBeChecked();
  await page.getByRole('button', { name: 'Clear content analysis cache' }).click();
  await acceptConfirm(page);
  await expect(page.getByText('Content Analysis cache cleared.')).toBeVisible();
  await waitForPersistedWrites(page);
  await page.goto(bookUrl);
  await waitForReaderReady(page);
  await page.getByRole('button', { name: 'View Content Analysis Report' }).click();
  await expect(report.getByText('No reference sections were detected in this book.')).toBeVisible();

  // Closing the panel turns the debug mode off for good.
  await page.keyboard.press('Escape');
  await expect(report).toHaveCount(0);
  await page.getByRole('button', { name: 'Close debug legend' }).click();
  await expect(cfiField).toHaveCount(0);
});
