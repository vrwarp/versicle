/**
 * Journey: the page follows the audio, like a maps app follows the car.
 *
 * While a book is read aloud the reader turns the page to the spoken sentence.
 * The moment the user goes somewhere else (a page turn, a wheel over the text,
 * a chapter picked in the contents) the page must stay where they put it, and
 * the pill offers "Re-center" to go back. The pill itself always describes the
 * audio: its state, its chapter and the time left in it.
 */
import type { Page } from '@playwright/test';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  waitForReaderReady,
  navigateToChapter,
  waitForTtsState,
  waitForCfiChange,
  ttsState,
  currentCfi,
  currentSectionHref,
  captureScreenshot,
} from './utils';

const pill = (page: Page) => page.getByTestId('compass-pill-active');
const toggle = (page: Page) => page.getByTestId('compass-active-toggle');
const recenter = (page: Page) => page.getByTestId('audio-recenter-button');
const prevChapter = (page: Page) => pill(page).getByRole('button', { name: 'Previous chapter' });
const nextChapter = (page: Page) => pill(page).getByRole('button', { name: 'Next chapter' });

/** Whether any part of the spoken sentence's highlight is on the visible page. */
const highlightOnScreen = (page: Page) =>
  page.evaluate(() => {
    const container = document.querySelector('.epub-container');
    const rects = Array.from(document.querySelectorAll('g.tts-highlight rect'))
      .map((rect) => rect.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    if (!container || rects.length === 0) return false;
    const view = container.getBoundingClientRect();
    return rects.some(
      (r) => r.left < view.right && r.right > view.left && r.top < view.bottom && r.bottom > view.top,
    );
  });

/** The chapter the audio is in, as the playback queue names it. */
async function spokenChapter(page: Page): Promise<string> {
  const state = await ttsState(page);
  const item = state?.queue[state.currentIndex] as { title?: string } | undefined;
  return item?.title ?? '';
}

async function openChapter(page: Page, tocItem?: string) {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  await page.locator('[data-testid^="book-card-"]').first().click();
  await waitForReaderReady(page);
  await navigateToChapter(page, tocItem);
}

async function startPlaying(page: Page) {
  await toggle(page).click();
  await expect(page.getByTestId('active-pause-icon')).toBeVisible();
  expect(await waitForTtsState(page, (s) => s.status === 'playing')).toBe(true);
  await expect.poll(() => highlightOnScreen(page)).toBe(true);
}

/** Move the audio one sentence on (the → key while it plays) and wait until that one is spoken. */
async function speakNextSentence(page: Page) {
  expect(await waitForTtsState(page, (s) => s.status === 'playing')).toBe(true);
  const before = (await ttsState(page))?.currentIndex ?? -1;
  await page.keyboard.press('ArrowRight');
  expect(
    await waitForTtsState(page, (s, index) => s.status === 'playing' && s.currentIndex > index, before),
  ).toBe(true);
}

/** Turn `pages` pages with the on-screen rail, each one landed before the next. */
async function turnPages(page: Page, pages: number) {
  for (let i = 0; i < pages; i++) {
    const before = await currentCfi(page);
    await page.getByTestId('page-turn-rail-right').click();
    expect(await waitForCfiChange(page, before)).toBe(true);
  }
}

/** The pill's "-M:SS remaining", in seconds. */
async function secondsLeft(page: Page): Promise<number> {
  const match = /-(\d+):(\d\d) remaining/.exec(await toggle(page).innerText());
  expect(match).not.toBeNull();
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
}

/**
 * Select a few words of the text on the VISIBLE page and fire the mouseup the
 * reader's selection bridge listens for. Returns the selected words.
 */
async function selectVisibleText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>('[data-testid="reader-iframe-container"] iframe');
    const container = document.querySelector('.epub-container');
    const doc = frame?.contentDocument;
    const win = frame?.contentWindow as (Window & typeof globalThis) | null | undefined;
    if (!frame || !container || !doc || !win) return '';
    const view = container.getBoundingClientRect();
    const offset = frame.getBoundingClientRect();
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      for (let start = 0; start + 24 <= text.length; start += 24) {
        const range = doc.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + 24);
        const words = range.toString().trim();
        const rect = range.getBoundingClientRect();
        const left = rect.left + offset.left;
        const top = rect.top + offset.top;
        if (words.length < 16 || rect.width === 0) continue;
        if (left < view.left || left + rect.width > view.right) continue;
        if (top < view.top + view.height / 3 || top + rect.height > view.bottom) continue;
        const selection = win.getSelection();
        if (!selection) return '';
        selection.removeAllRanges();
        selection.addRange(range);
        doc.dispatchEvent(new win.Event('selectionchange', { bubbles: true }));
        doc.dispatchEvent(
          new win.MouseEvent('mouseup', { view: win, bubbles: true, cancelable: true, clientX: 120, clientY: 120 }),
        );
        return words;
      }
    }
    return '';
  });
}

/** What a finger does to the page, for Playwright's mobile WebKit, which has neither a wheel nor a swipe. */
const swipeUp = (page: Page, distance: number) =>
  page.evaluate((by) => {
    const container = document.querySelector('.epub-container')!;
    container.querySelector('iframe')!.contentDocument!.dispatchEvent(new Event('touchmove', { bubbles: true }));
    container.scrollBy(0, by);
  }, distance);

test.describe('Audio follow', () => {
  test('the pill tells the audio state apart: idle, playing, paused, stopped', async ({ page }) => {
    await openChapter(page);

    // Idle: only Play works — there is no audio to skip through.
    await expect(page.getByTestId('active-play-icon')).toBeVisible();
    await expect(toggle(page)).toHaveAttribute('aria-label', /^Play /);
    await expect(prevChapter(page)).toBeDisabled();
    await expect(nextChapter(page)).toBeDisabled();
    await expect(recenter(page)).toBeHidden();

    await startPlaying(page);
    await expect(toggle(page)).toHaveAttribute('aria-label', /^Pause /);
    await expect(prevChapter(page)).toBeEnabled();
    await expect(nextChapter(page)).toBeEnabled();

    // The time left is the audio's: it falls as the audio moves on.
    const leftAtStart = await secondsLeft(page);
    for (let i = 0; i < 4; i++) await speakNextSentence(page);
    await expect.poll(() => secondsLeft(page)).toBeLessThan(leftAtStart);

    // Pausing keeps the sentence (and the session: the arrows stay live) …
    await toggle(page).click();
    await expect(page.getByTestId('active-play-icon')).toBeVisible();
    expect(await waitForTtsState(page, (s) => s.status === 'paused')).toBe(true);
    const pausedAt = await ttsState(page);
    expect(pausedAt?.currentIndex).toBeGreaterThanOrEqual(4);
    await expect(nextChapter(page)).toBeEnabled();
    await expect(toggle(page)).toHaveAttribute('aria-label', /^Play /);
    await expect.poll(() => highlightOnScreen(page)).toBe(true);

    // … and Play picks the same sentence up again.
    await toggle(page).click();
    await expect(page.getByTestId('active-pause-icon')).toBeVisible();
    expect(await waitForTtsState(page, (s) => s.status === 'playing')).toBe(true);
    expect((await ttsState(page))?.activeCfi).toBe(pausedAt?.activeCfi);

    // Escape stops: no session left, so the arrows and the highlight go.
    await page.keyboard.press('Escape');
    expect(await waitForTtsState(page, (s) => s.status === 'stopped')).toBe(true);
    await expect(page.getByTestId('active-play-icon')).toBeVisible();
    await expect(prevChapter(page)).toBeDisabled();
    await expect(nextChapter(page)).toBeDisabled();
    await expect(page.locator('g.tts-highlight')).toHaveCount(0);
  });

  test('turning the page away detaches; Re-center goes back and follows again', async ({ page }) => {
    await openChapter(page);
    await startPlaying(page);
    await expect(recenter(page)).toBeHidden();

    await turnPages(page, 2);
    await expect(recenter(page)).toBeVisible();
    await expect.poll(() => highlightOnScreen(page)).toBe(false);
    const browsedTo = await currentCfi(page);

    // The audio reads on, and the page stays where the user put it.
    await speakNextSentence(page);
    await speakNextSentence(page);
    // A "nothing happens" window: a page pulled back would move in it.
    await page.waitForTimeout(500);
    expect(await currentCfi(page)).toBe(browsedTo);
    await captureScreenshot(page, 'tts_follow_detached');

    // Pausing does not pull the page back either.
    await toggle(page).click();
    expect(await waitForTtsState(page, (s) => s.status === 'paused')).toBe(true);
    await expect(recenter(page)).toBeVisible();
    expect(await currentCfi(page)).toBe(browsedTo);
    await toggle(page).click();
    expect(await waitForTtsState(page, (s) => s.status === 'playing')).toBe(true);

    await recenter(page).click();
    await expect(recenter(page)).toBeHidden();
    await expect.poll(() => highlightOnScreen(page)).toBe(true);

    // Following again: the page turns by itself once the audio reads past it.
    const recentered = await currentCfi(page);
    for (let i = 0; i < 40 && (await currentCfi(page)) === recentered; i++) await speakNextSentence(page);
    expect(await currentCfi(page)).not.toBe(recentered);
    await expect.poll(() => highlightOnScreen(page)).toBe(true);
    await expect(recenter(page)).toBeHidden();
  });

  test('a chapter opened from the contents while audio plays stays open', async ({ page }) => {
    await openChapter(page);
    await startPlaying(page);
    const spokenHref = await currentSectionHref(page);
    const chapter = await spokenChapter(page);
    expect(chapter).not.toBe('');

    // Look something up in another chapter. The audio keeps reading this one.
    await navigateToChapter(page, 'toc-item-3');
    const browsedHref = await currentSectionHref(page);
    expect(browsedHref).not.toBe(spokenHref);
    await expect(recenter(page)).toBeVisible();

    await speakNextSentence(page);
    await speakNextSentence(page);
    // A "nothing happens" window: a page pulled back would move in it.
    await page.waitForTimeout(500);
    expect(await currentSectionHref(page)).toBe(browsedHref);

    // The pill describes the audio, not the chapter on screen.
    expect(await spokenChapter(page)).toBe(chapter);
    await expect(toggle(page)).toHaveAttribute('aria-label', new RegExp(`^Pause ${escapeRegExp(chapter)},`));
    await captureScreenshot(page, 'tts_follow_other_chapter');

    await recenter(page).click();
    await expect.poll(() => currentSectionHref(page)).toBe(spokenHref);
    await expect.poll(() => highlightOnScreen(page)).toBe(true);
    await expect(recenter(page)).toBeHidden();
  });

  test('a search result opened while audio plays stays open', async ({ page }) => {
    await openChapter(page);
    await startPlaying(page);
    const spokenHref = await currentSectionHref(page);

    await page.getByTestId('reader-search-button').click();
    const input = page.getByTestId('search-input');
    const results = page.getByTestId('reader-search-sidebar').locator('button[data-testid^="search-result-"]');
    await expect(async () => {
      await input.fill('White Rabbit');
      await input.press('Enter');
      await expect(results).not.toHaveCount(0, { timeout: 2000 });
    }).toPass({ timeout: 30000 });
    // The first match is in the first chapter; the audio is in a later one.
    await results.first().click();
    await expect.poll(() => currentSectionHref(page)).not.toBe(spokenHref);
    const found = await currentSectionHref(page);
    // On a phone the search closes by itself when a result is picked.
    const search = page.getByTestId('reader-search-sidebar');
    if (await search.isVisible()) await page.getByTestId('reader-back-button').click();
    await expect(search).toBeHidden();

    await speakNextSentence(page);
    await speakNextSentence(page);
    // A "nothing happens" window: a page pulled back would move in it.
    await page.waitForTimeout(500);
    expect(await currentSectionHref(page)).toBe(found);
    await expect(recenter(page)).toBeVisible();
  });

  test('"Play from here" on a page the user turned to follows the audio again', async ({ page }) => {
    await openChapter(page);
    await startPlaying(page);
    await turnPages(page, 2);
    await expect(recenter(page)).toBeVisible();
    const before = (await ttsState(page))?.currentIndex ?? -1;

    expect(await selectVisibleText(page)).not.toBe('');
    await page.getByTestId('popover-play-button').click();
    expect(
      await waitForTtsState(page, (s, index) => s.status === 'playing' && s.currentIndex > index + 1, before),
    ).toBe(true);

    // The audio is now on the page being looked at: nothing to go back to.
    await expect.poll(() => highlightOnScreen(page)).toBe(true);
    await expect(recenter(page)).toBeHidden();

    const startedAt = await currentCfi(page);
    for (let i = 0; i < 40 && (await currentCfi(page)) === startedAt; i++) await speakNextSentence(page);
    expect(await currentCfi(page)).not.toBe(startedAt);
    await expect.poll(() => highlightOnScreen(page)).toBe(true);
  });

  test('scrolling the text away in scrolled mode detaches; Re-center goes back', async ({ page, browserName, isMobile }) => {
    await openChapter(page);
    await page.getByTestId('reader-visual-settings-button').click();
    await page.getByRole('tab', { name: 'Scrolled' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tab', { name: 'Scrolled' })).toBeHidden();
    await expect(page.getByTestId('page-turn-rail-right')).toBeHidden();
    await waitForReaderReady(page);
    await startPlaying(page);
    await expect(recenter(page)).toBeHidden();

    const scrollTop = () => page.evaluate(() => document.querySelector('.epub-container')?.scrollTop ?? -1);
    const box = await page.getByTestId('reader-iframe-container').boundingBox();
    expect(box).not.toBeNull();
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(async () => {
      if (browserName === 'webkit' && isMobile) await swipeUp(page, 1200);
      else await page.mouse.wheel(0, 1200);
      expect(await highlightOnScreen(page)).toBe(false);
    }).toPass({ timeout: 10000 });
    await expect(recenter(page)).toBeVisible();

    await speakNextSentence(page);
    const browsedTo = await scrollTop();
    expect(browsedTo).toBeGreaterThan(0);
    await speakNextSentence(page);
    // A "nothing happens" window: a page pulled back would move in it.
    await page.waitForTimeout(500);
    expect(await scrollTop()).toBe(browsedTo);

    await recenter(page).click();
    await expect.poll(() => highlightOnScreen(page)).toBe(true);
    await expect(recenter(page)).toBeHidden();
  });

  test('the pill skips chapters from the library while the audio plays on', async ({ page }) => {
    await openChapter(page);
    await startPlaying(page);
    const chapter = await spokenChapter(page);

    await page.getByTestId('reader-back-button').click();
    await expect(page.locator('[data-testid^="book-card-"]').first()).toBeVisible();
    await expect(toggle(page)).toHaveAttribute('aria-label', new RegExp(`^Pause ${escapeRegExp(chapter)},`));

    await nextChapter(page).click();
    await expect.poll(() => spokenChapter(page)).not.toBe(chapter);
    expect(await waitForTtsState(page, (s) => s.status === 'playing')).toBe(true);
    const next = await spokenChapter(page);
    await expect(toggle(page)).toHaveAttribute('aria-label', new RegExp(`^Pause ${escapeRegExp(next)},`));
    await captureScreenshot(page, 'tts_follow_library_pill');

    await prevChapter(page).click();
    await expect.poll(() => spokenChapter(page)).toBe(chapter);
  });

  test('the end of a chapter takes the audio, the page and the pill to the next one', async ({ page }) => {
    await openChapter(page);
    await startPlaying(page);
    const chapter = await spokenChapter(page);
    const href = await currentSectionHref(page);
    const last = ((await ttsState(page))?.queue.length ?? 0) - 1;
    expect(last).toBeGreaterThan(0);

    await page.getByTestId('reader-audio-button').click();
    await page.getByTestId(`tts-queue-item-${last}`).click();

    // The last sentence is spoken to its end (elapsed time IS the scenario).
    expect(
      await waitForTtsState(
        page,
        (s, title) =>
          s.status === 'playing' && (s.queue[s.currentIndex] as { title?: string } | undefined)?.title !== title,
        chapter,
        30000,
      ),
    ).toBe(true);
    await expect.poll(() => currentSectionHref(page)).not.toBe(href);
    const next = await spokenChapter(page);
    expect(next).not.toBe('');
    await expect(pill(page)).toContainText(next, { ignoreCase: true });
    await expect.poll(() => highlightOnScreen(page)).toBe(true);
    await expect(recenter(page)).toBeHidden();
  });

  test('a new text size while paused keeps the spoken sentence on the page', async ({ page }) => {
    await openChapter(page);
    await startPlaying(page);
    for (let i = 0; i < 8; i++) await speakNextSentence(page);
    await toggle(page).click();
    expect(await waitForTtsState(page, (s) => s.status === 'paused')).toBe(true);

    await page.getByTestId('reader-visual-settings-button').click();
    for (let i = 0; i < 5; i++) await page.getByRole('button', { name: 'Increase font size' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Increase font size' })).toBeHidden();

    await expect.poll(() => highlightOnScreen(page)).toBe(true);
    await captureScreenshot(page, 'tts_follow_new_text_size');
  });
});

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
