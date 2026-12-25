/**
 * Highlights and notes in the reader: making, recolouring, annotating,
 * editing and deleting them, from the selection toolbar and from the
 * Annotations sidebar — and what is left of them after a chapter change, a
 * typography change and a reload.
 */
import { test, expect } from './utils';
import * as utils from './utils';
import type { Locator, Page } from '@playwright/test';

const READER_FRAME = '[data-testid="reader-iframe-container"] iframe';
const NOTE_FIELD = 'textarea[placeholder="Add a note..."]';

/** The colours the toolbar offers. */
const COLOURS = ['yellow', 'green', 'blue', 'red'] as const;

/** Open the demo book on a chapter of prose. */
async function openChapter(page: Page) {
  await utils.resetApp(page);
  await utils.ensureLibraryWithBook(page);
  await page.locator("[data-testid^='book-card-']").first().click();
  await utils.waitForReaderReady(page);
  await utils.navigateToChapter(page);
}

/**
 * Select the first `length` characters of the chapter's `index`-th paragraph
 * and fire the gesture the selection bridge listens for, then wait for the
 * toolbar. Returns the selected text.
 */
async function selectPassage(page: Page, index: number, length = 24): Promise<string> {
  const body = page.locator(READER_FRAME).contentFrame().locator('body');
  await body.evaluate(() => window.getSelection()?.removeAllRanges());
  // Elapsed time IS the scenario: until the bridge's 250ms selectionchange
  // debounce has seen the old selection gone, selecting the same words again
  // counts as the same gesture and is (rightly) not reported twice. The wait is
  // out here because the sandboxed book frame runs no timers.
  await page.waitForTimeout(350);
  const text = await body.evaluate(
    (_body, { index: skip, length: size }) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
      let found = -1;
      let node = walker.nextNode();
      while (node) {
        if ((node.textContent ?? '').trim().length > 60 && ++found === skip) break;
        node = walker.nextNode();
      }
      const selection = window.getSelection();
      if (!node || !selection) return '';
      const lead = (node.textContent ?? '').length - (node.textContent ?? '').trimStart().length;
      const range = document.createRange();
      range.setStart(node, lead);
      range.setEnd(node, lead + size);
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange', { bubbles: true }));
      document.dispatchEvent(
        new MouseEvent('mouseup', { view: window, bubbles: true, cancelable: true, clientX: 120, clientY: 120 }),
      );
      return selection.toString();
    },
    { index, length },
  );
  expect(text.trim().length).toBeGreaterThan(5);
  await expect(page.getByTestId('compass-pill-annotation')).toBeVisible();
  return text;
}

/** Highlight a passage in `colour`; resolves once the toolbar has closed. */
async function highlight(page: Page, index: number, colour: (typeof COLOURS)[number]): Promise<string> {
  const text = await selectPassage(page, index);
  await page.getByTestId(`popover-color-${colour}`).click();
  await expect(page.getByTestId('compass-pill-annotation')).not.toBeVisible();
  return text;
}

/** Attach a note to a fresh selection. */
async function addNote(page: Page, index: number, note: string): Promise<string> {
  const text = await selectPassage(page, index);
  await page.getByTestId('popover-add-note-button').click();
  await page.locator(NOTE_FIELD).fill(note);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('compass-pill-annotation-edit')).not.toBeVisible();
  return text;
}

/** How many highlights of a colour are drawn on the book. */
const drawn = (page: Page, colour: string) => page.locator(`g.highlight-${colour}`).count();

async function expectDrawn(page: Page, counts: Partial<Record<(typeof COLOURS)[number], number>>) {
  for (const colour of COLOURS) {
    await expect.poll(() => drawn(page, colour), { message: `${colour} highlights drawn` }).toBe(counts[colour] ?? 0);
  }
}

/** Viewport point in the middle of the first drawn highlight of a colour. */
async function highlightPoint(page: Page, colour: string): Promise<{ x: number; y: number }> {
  const box = await page.locator(`g.highlight-${colour} rect`).first().boundingBox();
  if (!box) throw new Error(`no ${colour} highlight on screen`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Click a drawn highlight, the way a reader does (through the book's iframe). */
async function tapHighlight(page: Page, colour: string) {
  const { x, y } = await highlightPoint(page, colour);
  await page.mouse.click(x, y);
}

async function openAnnotationsSidebar(page: Page): Promise<Locator> {
  const sidebar = page.getByTestId('reader-annotations-sidebar');
  if (!(await sidebar.isVisible())) await page.getByTestId('reader-annotations-button').click();
  await expect(sidebar).toBeVisible();
  return sidebar;
}

async function closeAnnotationsSidebar(page: Page) {
  await page.getByTestId('reader-annotations-button').click();
  await expect(page.getByTestId('reader-annotations-sidebar')).not.toBeVisible();
}

const items = (sidebar: Locator) => sidebar.locator('[data-testid^="annotation-item-"]');

test('each colour draws its own highlight, and tapping one recolours it in place', async ({ page }) => {
  await openChapter(page);
  // The first passage opens the chapter, so it is on screen on a phone too.
  const passages = [
    await highlight(page, 0, 'yellow'),
    await highlight(page, 1, 'green'),
    await highlight(page, 2, 'blue'),
  ];
  await expectDrawn(page, { yellow: 1, green: 1, blue: 1 });

  // Tapping the drawn highlight reopens the toolbar, now with Delete.
  await tapHighlight(page, 'yellow');
  await expect(page.getByTestId('compass-pill-annotation')).toBeVisible();
  await expect(page.getByTestId('popover-delete-button')).toBeVisible();
  await utils.captureScreenshot(page, 'annotations_1_tapped_highlight');
  await page.getByTestId('popover-color-red').click();
  await expect(page.getByTestId('compass-pill-annotation')).not.toBeVisible();
  await expectDrawn(page, { red: 1, green: 1, blue: 1 });

  // The X closes the toolbar and changes nothing.
  await tapHighlight(page, 'red');
  await page.getByTestId('popover-close-button').click();
  await expect(page.getByTestId('compass-pill-annotation')).not.toBeVisible();
  await expectDrawn(page, { red: 1, green: 1, blue: 1 });

  // All of it is still there after a reload.
  await utils.waitForPersistedWrites(page);
  await page.reload();
  await utils.waitForReaderReady(page);
  const sidebar = await openAnnotationsSidebar(page);
  await expect(items(sidebar)).toHaveCount(3);
  await expect(sidebar.getByTestId('annotation-text')).toHaveText(passages.map((p) => p.trim()));
  // Choosing one in the sidebar goes to it, and the page draws them all again.
  await sidebar.getByTestId('annotation-text').first().click();
  await expectDrawn(page, { red: 1, green: 1, blue: 1 });
});

test('highlighting the same passage again updates the one highlight', async ({ page }) => {
  await openChapter(page);
  await highlight(page, 0, 'yellow');
  await expectDrawn(page, { yellow: 1 });

  // A second colour on the same words used to add a second entry and leave
  // the first colour on the page.
  await highlight(page, 0, 'blue');
  await expectDrawn(page, { blue: 1 });
  let sidebar = await openAnnotationsSidebar(page);
  await expect(items(sidebar)).toHaveCount(1);
  await closeAnnotationsSidebar(page);

  // A note on those words joins the highlight and keeps its colour.
  await addNote(page, 0, 'kept on the blue one');
  await expectDrawn(page, { blue: 1 });
  sidebar = await openAnnotationsSidebar(page);
  await expect(items(sidebar)).toHaveCount(1);
  await expect(sidebar.getByTestId('annotation-note-text')).toHaveText('kept on the blue one');
});

test('a note is edited from the sidebar: cancel keeps it, save keeps its line breaks', async ({ page }) => {
  await openChapter(page);
  await addNote(page, 0, 'First thought\nSecond thought');
  await expect(page.getByTestId('toast').filter({ hasText: 'Note saved' })).toBeVisible();

  const sidebar = await openAnnotationsSidebar(page);
  const noteText = sidebar.getByTestId('annotation-note-text');
  const field = sidebar.getByTestId('annotation-note-input');
  await expect(noteText).toContainText('Second thought');

  // Cancel, by button and by Escape, throws the edit away.
  await sidebar.getByTestId('annotation-edit-button').click();
  await field.fill('something else entirely');
  await sidebar.getByTestId('annotation-cancel-button').click();
  await expect(noteText).toContainText('First thought');
  await sidebar.getByTestId('annotation-edit-button').click();
  await expect(field).toHaveValue('First thought\nSecond thought');
  await field.fill('something else entirely');
  await field.press('Escape');
  await expect(sidebar).toBeVisible();
  await expect(noteText).toContainText('First thought');
  // Closing the editor hands focus back to the button that opened it.
  await expect(sidebar.getByTestId('annotation-edit-button')).toBeFocused();

  // Enter that only confirms an input-method candidate must not save.
  await sidebar.getByTestId('annotation-edit-button').click();
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
  await expect(field).toBeVisible();

  // Add to the end and save: the line break in the middle survives.
  await field.press('Control+End');
  await field.pressSequentially('!');
  await field.press('Enter');
  await expect(field).toHaveCount(0);
  await expect(noteText).toContainText('Second thought!');
  await utils.captureScreenshot(page, 'annotations_2_note_edited');

  // After a reload the sidebar leads back to the passage, and its marker
  // opens the same note.
  await utils.waitForPersistedWrites(page);
  await page.reload();
  await utils.waitForReaderReady(page);
  await openAnnotationsSidebar(page);
  await sidebar.getByTestId('annotation-text').click();
  // (On a phone choosing an annotation closes the sidebar.)
  if (await sidebar.isVisible()) await closeAnnotationsSidebar(page);
  await page.getByTestId('note-marker').click();
  await expect(page.getByTestId('compass-pill-annotation-edit').locator(NOTE_FIELD)).toHaveValue(
    'First thought\nSecond thought!',
  );
});

test('a blank note is never stored', async ({ page }) => {
  await openChapter(page);

  // Nothing but spaces on a new selection: no note, no highlight.
  await selectPassage(page, 0);
  await page.getByTestId('popover-add-note-button').click();
  await page.locator(NOTE_FIELD).fill('   ');
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('compass-pill-annotation-edit')).not.toBeVisible();
  let sidebar = await openAnnotationsSidebar(page);
  await expect(sidebar.getByText('No annotations yet')).toBeVisible();
  await expect(page.getByTestId('note-marker')).toHaveCount(0);
  await closeAnnotationsSidebar(page);

  // Blanking an existing note in the sidebar removes the note (and its marker
  // on the page) and keeps the highlight.
  await addNote(page, 0, 'short lived');
  await expect(page.getByTestId('note-marker')).toHaveCount(1);
  sidebar = await openAnnotationsSidebar(page);
  await sidebar.getByTestId('annotation-edit-button').click();
  await sidebar.getByTestId('annotation-note-input').fill('   ');
  await sidebar.getByTestId('annotation-save-button').click();
  await expect(sidebar.getByTestId('annotation-note-text')).toHaveCount(0);
  await expect(page.getByTestId('note-marker')).toHaveCount(0);
  await expect(items(sidebar)).toHaveCount(1);
  await expectDrawn(page, { yellow: 1 });
});

test('deleting: the dialog can be cancelled, the toolbar delete can be undone', async ({ page }) => {
  await openChapter(page);
  const text = await highlight(page, 0, 'green');

  const sidebar = await openAnnotationsSidebar(page);
  await sidebar.getByTestId('annotation-delete-button').click();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('confirm-dialog')).not.toBeVisible();
  await expect(items(sidebar)).toHaveCount(1);
  await expectDrawn(page, { green: 1 });
  await closeAnnotationsSidebar(page);

  // From the page: gone at once, and Undo puts the same highlight back.
  await tapHighlight(page, 'green');
  await page.getByTestId('popover-delete-button').click();
  await expect(page.getByTestId('compass-pill-annotation')).not.toBeVisible();
  await expectDrawn(page, {});
  await page.getByTestId('toast-action').filter({ hasText: 'Undo' }).click();
  await expectDrawn(page, { green: 1 });
  await openAnnotationsSidebar(page);
  await expect(sidebar.getByTestId('annotation-text')).toHaveText([text.trim()]);

  // Confirmed in the sidebar: gone for good.
  await sidebar.getByTestId('annotation-delete-button').click();
  await utils.acceptConfirm(page);
  await expect(sidebar.getByText('No annotations yet')).toBeVisible();
  await expectDrawn(page, {});
  await utils.waitForPersistedWrites(page);
  await page.reload();
  await utils.waitForReaderReady(page);
  await openAnnotationsSidebar(page);
  await expect(sidebar.getByText('No annotations yet')).toBeVisible();
});

/**
 * How far the drawn highlight and its note marker are from the words they
 * belong to, in px — and where those words are now. The words are measured in
 * the live chapter. Anything missing counts as infinitely far away.
 */
async function drift(page: Page): Promise<{ words: string; highlight: number; marker: number }> {
  return page.evaluate((frameSelector) => {
    const missing = { words: '', highlight: Infinity, marker: Infinity };
    const iframe = document.querySelector<HTMLIFrameElement>(frameSelector);
    const doc = iframe?.contentDocument;
    const drawnRects = Array.from(document.querySelectorAll('g.highlight-yellow rect')).map((r) =>
      r.getBoundingClientRect(),
    );
    const marker = document.querySelector('[data-testid="note-marker"]')?.getBoundingClientRect();
    if (!iframe || !doc || drawnRects.length === 0 || !marker) return missing;

    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, null);
    let found = -1;
    let node = walker.nextNode();
    while (node) {
      if ((node.textContent ?? '').trim().length > 60 && ++found === 2) break;
      node = walker.nextNode();
    }
    if (!node) return missing;
    const lead = (node.textContent ?? '').length - (node.textContent ?? '').trimStart().length;
    const range = doc.createRange();
    range.setStart(node, lead);
    range.setEnd(node, lead + 24);
    const words = Array.from(range.getClientRects());
    const frame = iframe.getBoundingClientRect();
    const first = words[0];
    const last = words[words.length - 1];
    return {
      words: `${Math.round(last.right)},${Math.round(last.top)}`,
      highlight: Math.max(
        Math.abs(drawnRects[0].left - (first.left + frame.left)),
        Math.abs(drawnRects[0].top - (first.top + frame.top)),
      ),
      // The marker hangs at the top right of the last line: 4px in, and
      // three quarters of its own height above the line.
      marker: Math.max(
        Math.abs(marker.left + 4 - (last.right + frame.left)),
        Math.abs(marker.top + marker.height * 0.75 - (last.top + frame.top)),
      ),
    };
  }, READER_FRAME);
}

test('highlights and note markers stay on their words when the type changes and after another chapter', async ({ page }) => {
  await openChapter(page);
  await addNote(page, 2, 'glued to the words');
  await expectDrawn(page, { yellow: 1 });
  const expectOnTheWords = async (when: string) => {
    await expect.poll(async () => (await drift(page)).highlight, { message: `highlight drift ${when}` }).toBeLessThan(4);
    await expect.poll(async () => (await drift(page)).marker, { message: `marker drift ${when}` }).toBeLessThan(4);
  };
  /** Click a type control, see the words move, and the marks go with them. */
  const changeType = async (control: string) => {
    const before = (await drift(page)).words;
    await page.getByLabel(control).click();
    await expect.poll(async () => (await drift(page)).words, { message: `words move on "${control}"` }).not.toBe(before);
    await expectOnTheWords(`after "${control}"`);
  };
  await expectOnTheWords('to start with');

  await page.getByTestId('reader-visual-settings-button').click();
  await changeType('Increase line height');
  await changeType('Increase font size');
  await changeType('Increase font size');
  await page.getByTestId('visual-settings-close-button').click();
  await expect(page.getByTestId('visual-settings-close-button')).toHaveCount(0);
  await utils.captureScreenshot(page, 'annotations_3_after_type_change');

  // Away and back.
  await utils.navigateToChapter(page, 'toc-item-8');
  await expect(page.getByTestId('note-marker')).toHaveCount(0);
  await utils.navigateToChapter(page);
  await expectDrawn(page, { yellow: 1 });
  await expectOnTheWords('after another chapter');
});

test('play from here reads from the selected paragraph', async ({ page }) => {
  await openChapter(page);
  const text = await selectPassage(page, 3);
  const firstWords = text.trim().split(/\s+/).slice(0, 2).join(' ').replace(/[^\p{L}\p{N} ]/gu, '');
  await page.getByTestId('popover-play-button').click();
  await expect(page.getByTestId('compass-pill-annotation')).not.toBeVisible();
  await expect
    .poll(async () => {
      const tts = await utils.ttsState(page);
      if (!tts?.isPlaying) return '';
      const spoken = tts.queue[tts.currentIndex] as { text?: string } | undefined;
      return (spoken?.text ?? '').replace(/[^\p{L}\p{N} ]/gu, '');
    })
    .toContain(firstWords);
});

test('fix pronunciation opens the lexicon with the selected words filled in', async ({ page }) => {
  await openChapter(page);
  const text = await selectPassage(page, 0, 12);
  await page.getByTestId('popover-fix-pronunciation-button').click();
  await expect(page.getByTestId('compass-pill-annotation')).not.toBeVisible();
  await expect(page.getByTestId('lexicon-input-original')).toHaveValue(text);
  await expect(page.getByTestId('lexicon-test-input')).toHaveValue(text);

  // Saving the rule is all it takes to have it.
  await page.getByTestId('lexicon-input-replacement').fill('say it like this');
  await page.getByTestId('lexicon-save-rule-btn').click();
  await expect(page.getByTestId('lexicon-rule-original')).toHaveText([text]);
});

test('copy puts the words on the clipboard and leaves a note begun right after it alone', async ({ page }) => {
  // A recording clipboard: headless browsers differ on clipboard permission.
  await page.addInitScript(() => {
    const copied: string[] = [];
    Object.assign(window, { __copied: copied });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
  });
  const copied = () => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);
  await openChapter(page);

  const text = await selectPassage(page, 0);
  await page.getByTestId('popover-copy-button').click();
  await expect.poll(copied).toEqual([text]);
  // Copying is a finished action: the toolbar closes by itself.
  await expect(page.getByTestId('compass-pill-annotation')).not.toBeVisible();

  // Copy, then start a note on the same words. The toolbar's delayed close
  // used to take the half-written note with it.
  await selectPassage(page, 1);
  // Both clicks in one go, so that a slow machine cannot let the delay run out
  // between them.
  await page.evaluate(() => {
    for (const id of ['popover-copy-button', 'popover-add-note-button']) {
      document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.click();
    }
  });
  await page.locator(NOTE_FIELD).fill('half a thought');
  // Elapsed time IS the scenario: outlast the 1s close-after-copy delay.
  await page.waitForTimeout(1500);
  await expect(page.locator(NOTE_FIELD)).toHaveValue('half a thought');
  await page.getByRole('button', { name: 'Save' }).click();
  const sidebar = await openAnnotationsSidebar(page);
  await expect(sidebar.getByTestId('annotation-note-text')).toHaveText('half a thought');
});

test('a finger landing on a highlight to scroll does not open its note; a tap does', async ({ page }) => {
  await openChapter(page);
  await addNote(page, 0, 'do not disturb');
  const { x, y } = await highlightPoint(page, 'yellow');

  // Touch down and drag, as at the start of a scroll or a long press. No click
  // follows such a gesture.
  await page.locator(READER_FRAME).contentFrame().locator('body').evaluate((_body, point) => {
    const frame = window.frameElement?.getBoundingClientRect();
    const at = (dy: number) => ({ clientX: point.x - (frame?.left ?? 0), clientY: point.y - (frame?.top ?? 0) + dy });
    const target = document.elementFromPoint(at(0).clientX, at(0).clientY) ?? document.body;
    const fire = (type: string, touches: unknown[]) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', { value: touches });
      Object.defineProperty(event, 'changedTouches', { value: [at(0)] });
      target.dispatchEvent(event);
    };
    fire('touchstart', [at(0)]);
    fire('touchmove', [at(-8)]);
    fire('touchmove', [at(-60)]);
    fire('touchend', []);
  }, { x, y });
  // Elapsed time IS the scenario: give a wrong opening the time to happen.
  await page.waitForTimeout(500);
  await expect(page.getByTestId('compass-pill-annotation-edit')).not.toBeVisible();
  await expect(page.getByTestId('compass-pill-active')).toBeVisible();

  await tapHighlight(page, 'yellow');
  await expect(page.getByTestId('compass-pill-annotation-edit').locator(NOTE_FIELD)).toHaveValue('do not disturb');
});
