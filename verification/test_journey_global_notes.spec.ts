import type { Page } from '@playwright/test';
import * as fs from 'fs';
import JSZip from 'jszip';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  waitForReaderReady,
  waitForPersistedWrites,
  currentSectionHref,
  acceptConfirm,
  captureScreenshot,
} from './utils';

/**
 * Journeys through the Notes view (/notes), which gathers the highlights and
 * notes of every book: finding a passage and going back to it, editing the
 * note, exporting, and what happens to the notes of a deleted book.
 *
 * Except for the first journey, which highlights in the reader, the notes are
 * seeded through the real annotation store (exposed by src/main.tsx).
 */

const ALICE = "Alice's Adventures in Wonderland";

interface Note {
  bookId: string;
  text: string;
  cfiRange: string;
  type: 'highlight' | 'note' | 'audio-bookmark';
  color: string;
  note?: string;
  created: number;
}

interface NotesWindow {
  useAnnotationStore: {
    getState(): { annotations: Record<string, Note & { id: string }>; add(note: Note): string };
  };
  /** What the page last put on the clipboard (see stubClipboard). */
  copiedText?: string;
}

const T0 = Date.UTC(2026, 0, 15, 12);

const highlight = (bookId: string, text: string, more: Partial<Note> = {}): Note => ({
  bookId,
  text,
  cfiRange: 'epubcfi(/6/4!/4/2,/1:0,/1:20)',
  type: more.note ? 'note' : 'highlight',
  color: 'yellow',
  created: T0,
  ...more,
});

/** Adds the notes and returns their ids, in order. */
const seedNotes = (page: Page, notes: Note[]): Promise<string[]> =>
  page.evaluate((list) => {
    const { useAnnotationStore } = window as unknown as NotesWindow;
    return list.map((note) => useAnnotationStore.getState().add(note));
  }, notes);

const storedNotes = (page: Page): Promise<(Note & { id: string })[]> =>
  page.evaluate(() =>
    Object.values((window as unknown as NotesWindow).useAnnotationStore.getState().annotations),
  );

/**
 * A two-chapter book whose markup is hard-wrapped and indented, as most
 * published EPUBs are: a highlight's text is the raw source, wraps included.
 */
async function buildEpub(title: string): Promise<string> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${title}</dc:title>
    <dc:creator>Fixture</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="pub-id">urn:uuid:${title.toLowerCase().replace(/\s+/g, '-')}</dc:identifier>
  </metadata>
  <manifest>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>
    <item id="toc" href="toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>`,
  );
  zip.file(
    'OEBPS/toc.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Contents</title></head>
  <body><nav epub:type="toc" id="toc"><ol>
    <li><a href="c1.xhtml">Chapter 1</a></li><li><a href="c2.xhtml">Chapter 2</a></li>
  </ol></nav></body>
</html>`,
  );
  const chapter = (n: number, body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Chapter ${n}</title></head>
  <body><h1>Chapter ${n}</h1>
${body}
  </body>
</html>`;
  const filler = (from: string) =>
    Array.from({ length: 6 }, (_, i) => `    <p>${from}, and paragraph ${i + 1} of it says so at some length.</p>`).join('\n');
  zip.file('OEBPS/c1.xhtml', chapter(1, filler('The opening chapter is only here to be left behind')));
  zip.file(
    'OEBPS/c2.xhtml',
    chapter(
      2,
      `    <p id="passage">She didn\u2019t mind that the caf\u00e9 was
        closed; the r\u00e9sum\u00e9 could wait.</p>
${filler('The second chapter goes on')}`,
    ),
  );
  return zip.generateAsync({ type: 'base64' });
}

/** Drops the book on the library and returns its id once the card shows. */
async function importBook(page: Page, title: string): Promise<string> {
  await page.evaluate(
    ({ base64, filename }) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([bytes], filename, { type: 'application/epub+zip' }));
      document
        .querySelector('[data-testid="library-view"]')!
        .dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true }));
    },
    { base64: await buildEpub(title), filename: `${title}.epub` },
  );
  return bookIdOf(page, title);
}

async function bookIdOf(page: Page, title: string): Promise<string> {
  const card = page.locator("[data-testid^='book-card-']", { hasText: title }).first();
  await expect(card).toBeVisible({ timeout: 30000 });
  return (await card.getAttribute('data-testid'))!.replace('book-card-', '');
}

async function openNotes(page: Page) {
  await page.getByLabel('Select view context').click();
  await page.getByRole('option', { name: 'Notes' }).click();
  await expect(page.getByTestId('global-notes-view')).toBeVisible();
}

/** A reload straight into the Notes view: only what was persisted survives. */
async function reloadNotes(page: Page) {
  await waitForPersistedWrites(page);
  await page.goto('/notes');
  await expect(page.getByTestId('global-notes-view')).toBeVisible({ timeout: 30000 });
}

const cards = (page: Page) => page.locator("[data-testid^='annotation-card-']");
const card = (page: Page, id: string) => page.getByTestId(`annotation-card-${id}`);
const block = (page: Page, title: string) => page.getByTestId('book-notes-block').filter({ hasText: title });
const search = (page: Page) => page.getByTestId('notes-search-input');

test('a passage highlighted in the reader is found from Notes and opened again', async ({ page }) => {
  await resetApp(page);
  const bookId = await importBook(page, 'Wrapped Lines');

  // Highlight the passage in chapter 2, line wrap and all.
  await page.getByTestId(`book-card-${bookId}`).click();
  await waitForReaderReady(page);
  await page.evaluate(() => window.__versicleTest?.reader.display('c2.xhtml'));
  await expect.poll(() => currentSectionHref(page)).toContain('c2.xhtml');
  const passage = page.locator('[data-testid="reader-iframe-container"] iframe').contentFrame().locator('#passage');
  await expect(passage).toBeVisible();
  await passage.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(
      new MouseEvent('mouseup', { view: window, bubbles: true, cancelable: true, clientX: 100, clientY: 100 }),
    );
  });
  await page.getByTestId('popover-color-green').click();
  await expect.poll(async () => (await storedNotes(page)).length).toBe(1);

  await reloadNotes(page);
  await expect(block(page, 'Wrapped Lines')).toBeVisible();

  // Typed the way people type: straight quote, no accents, no line break, any case.
  for (const query of ["she didn't mind", 'CAFE was closed', '  resume could ']) {
    await search(page).fill('no such passage');
    await expect(page.getByText('No results found')).toBeVisible();
    await search(page).fill(query);
    await expect(cards(page), `searching for "${query}"`).toHaveCount(1);
    await expect(page.getByTestId('global-notes-view').getByRole('status')).toHaveText('1 annotation found in 1 book');
  }

  // The card opens the book at the passage, not at its beginning.
  await cards(page).first().click();
  await expect(page).toHaveURL(new RegExp(`/read/${bookId}`));
  await waitForReaderReady(page);
  await expect.poll(() => currentSectionHref(page)).toContain('c2.xhtml');

  // The browser's Back returns to the notes.
  await page.goBack();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(cards(page)).toHaveCount(1);
});

test('editing a note from its card keeps line breaks and never drops the draft', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  const bookId = await bookIdOf(page, ALICE);
  // The reader's note editor is a textarea, so notes do have several lines.
  const [id] = await seedNotes(page, [highlight(bookId, 'Down the rabbit hole', { note: 'First line\nSecond line' })]);
  await openNotes(page);

  const noteCard = card(page, id);
  const editor = noteCard.getByRole('textbox', { name: 'Edit note' });
  const savedNote = async () => (await storedNotes(page))[0].note;

  await noteCard.getByRole('button', { name: 'Edit Note' }).click();
  await expect(editor).toHaveValue('First line\nSecond line');
  await editor.press('End');
  await editor.pressSequentially(', extended');
  await editor.press('Shift+Enter');
  await editor.pressSequentially('Third line');
  await editor.press('Enter');
  await expect(editor).toHaveCount(0);
  await expect.poll(savedNote).toBe('First line\nSecond line, extended\nThird line');
  // Shown on three lines, not run together.
  await expect
    .poll(() => noteCard.getByText('First line').evaluate((el) => (el as HTMLElement).innerText.split('\n').length))
    .toBe(3);
  await captureScreenshot(page, 'global_notes_multiline');

  // A click that misses the editor by a few pixels must not cost the reader
  // what they typed, and the pencil can't start the edit over.
  await noteCard.getByRole('button', { name: 'Edit Note' }).click();
  await editor.fill('Half-written thought');
  await noteCard.click({ position: { x: 4, y: 4 } });
  await expect(noteCard.getByRole('button', { name: 'Edit Note' })).toBeDisabled();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(editor).toHaveValue('Half-written thought');
  await editor.press('Escape');
  await expect(editor).toHaveCount(0);
  expect(await savedNote()).toBe('First line\nSecond line, extended\nThird line');

  // Blank text is no note: the note goes, the highlight stays.
  await noteCard.getByRole('button', { name: 'Edit Note' }).click();
  await editor.fill('   ');
  await noteCard.getByRole('button', { name: 'Save' }).click();
  await expect.poll(savedNote).toBe('');
  await expect(noteCard).toContainText('Down the rabbit hole');

  // Deleting asks first, and both outcomes survive a reload.
  await noteCard.getByRole('button', { name: 'Delete Annotation' }).click();
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Cancel' }).click();
  await reloadNotes(page);
  await expect(noteCard).toBeVisible();
  await noteCard.getByRole('button', { name: 'Delete Annotation' }).click();
  await acceptConfirm(page);
  await expect(noteCard).toHaveCount(0);
  await reloadNotes(page);
  await expect(page.getByText('No annotations yet')).toBeVisible();
});

test("notes export and copy keep the book's words when they look like Markdown", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          (window as unknown as NotesWindow).copiedText = text;
        },
      },
    });
  });
  await resetApp(page);
  await ensureLibraryWithBook(page);
  const aliceId = await bookIdOf(page, ALICE);
  const otherId = await importBook(page, 'Second Volume');
  const [, code] = await seedNotes(page, [
    // Seeded out of order: the export follows the order the notes were made in.
    highlight(aliceId, 'Second passage.\n\n        Its next paragraph.', { created: T0 + 60_000 }),
    highlight(aliceId, 'Return a List<String> and *never* null', { note: 'My **own** emphasis', created: T0 }),
    highlight(aliceId, '1. Not a list', { created: T0 + 120_000 }),
    highlight(otherId, 'From the other book', { created: T0 + 180_000 }),
  ]);
  await openNotes(page);
  await expect(page.getByTestId('book-notes-block')).toHaveCount(2);

  const downloading = page.waitForEvent('download');
  await block(page, ALICE).getByTitle('Export as Markdown').click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('alice_s_adventures_in_wonderland_notes.md');
  // Dates are locale-formatted; the rest of the file is compared whole.
  const markdown = fs.readFileSync(await download.path(), 'utf8').replace(/^\*[^*]*\d[^*]*\*$/gm, '*date*');
  expect(markdown).toBe(
    [
      `# Notes from ${ALICE}`,
      '*date*',
      '---',
      '> Return a List\\<String> and \\*never\\* null',
      '**Note:** My **own** emphasis',
      '*date*',
      '---',
      '> Second passage.\n> \n> Its next paragraph.',
      '*date*',
      '---',
      '> 1\\. Not a list',
      '*date*',
      '---\n\n',
    ].join('\n\n'),
  );

  await card(page, code).getByRole('button', { name: 'Copy as Markdown' }).click();
  await expect(card(page, code).getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as NotesWindow).copiedText)).toBe(
    '> Return a List\\<String> and \\*never\\* null\n\n**Note:** My **own** emphasis',
  );
});

test('the notes of a deleted book can be moved, all of them, to another book', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  const aliceId = await bookIdOf(page, ALICE);
  const doomedId = await importBook(page, 'Doomed Volume');
  const cfis = ['epubcfi(/6/4!/4/2,/1:0,/1:5)', 'epubcfi(/6/4!/4/4,/1:0,/1:9)', 'epubcfi(/6/4!/4/6,/1:2,/1:7)'];
  await seedNotes(page, [
    highlight(doomedId, 'Orphan alpha', { cfiRange: cfis[0] }),
    highlight(doomedId, 'Orphan beta', { cfiRange: cfis[1], created: T0 + 1000 }),
    highlight(doomedId, 'Orphan gamma', { cfiRange: cfis[2], created: T0 + 2000, note: 'Keep me' }),
  ]);

  await page.getByTestId(`book-card-${doomedId}`).getByTestId('book-context-menu-trigger').click();
  await page.getByTestId('menu-delete').click();
  await page.getByTestId('confirm-delete').click();
  await expect(page.getByTestId(`book-card-${doomedId}`)).toHaveCount(0);

  await openNotes(page);
  const orphans = block(page, 'Unknown Book');
  await expect(orphans.locator("[data-testid^='annotation-card-']")).toHaveCount(3);

  // There is no book to open: the click says so rather than doing nothing.
  await orphans.getByText('Orphan alpha').click();
  await expect(page.getByTestId('toast').filter({ hasText: 'no longer in your library' })).toBeVisible();
  await expect(page).toHaveURL(/\/notes$/);

  // Reassign from a search that shows one of the three.
  await search(page).fill('beta');
  await expect(cards(page)).toHaveCount(1);
  await orphans.getByTitle('Reassign to known book').click();
  const dialog = page.getByRole('dialog', { name: 'Reassign to Book' });
  const confirm = dialog.getByRole('button', { name: 'Reassign', exact: true });
  const pick = dialog.getByRole('button', { name: ALICE });
  await expect(confirm).toBeDisabled();
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await expect(confirm).toBeEnabled();
  // A pick that the search has hidden is not what "Reassign" should act on.
  await dialog.getByRole('searchbox', { name: 'Search books' }).fill('some other title');
  await expect(dialog.getByText('No books found matching "some other title"')).toBeVisible();
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('button', { name: 'Clear search' }).click();
  await pick.click();
  await captureScreenshot(page, 'global_notes_reassign');
  await confirm.click();
  await expect(dialog).toHaveCount(0);

  // All three moved, with their places in the text, for good.
  await reloadNotes(page);
  await expect(page.getByText('Unknown Book')).toHaveCount(0);
  await expect(block(page, ALICE).locator("[data-testid^='annotation-card-']")).toHaveCount(3);
  const moved = (await storedNotes(page)).sort((a, b) => a.created - b.created);
  expect(moved.map((note) => note.bookId)).toEqual([aliceId, aliceId, aliceId]);
  expect(moved.map((note) => note.cfiRange)).toEqual(cfis);
  expect(moved[2].note).toBe('Keep me');
  await cards(page).first().click();
  await expect(page).toHaveURL(new RegExp(`/read/${aliceId}`));
});

test('an audio bookmark is listed once until it is kept or discarded', async ({ page }) => {
  await resetApp(page);
  await ensureLibraryWithBook(page);
  const bookId = await bookIdOf(page, ALICE);
  await seedNotes(page, [
    highlight(bookId, 'Heard while walking', { type: 'audio-bookmark' }),
    highlight(bookId, 'Heard by mistake', { type: 'audio-bookmark', created: T0 + 1000 }),
  ]);
  await openNotes(page);

  const view = page.getByTestId('global-notes-view');
  await expect(view.getByText('Audio Bookmarks Inbox (2)')).toBeVisible();
  // In the inbox, and not a second time among the highlights below it.
  await expect(view.getByText('Heard while walking')).toHaveCount(1);
  await expect(page.getByTestId('book-notes-block')).toHaveCount(0);
  await expect(view.getByText('No annotations yet')).toHaveCount(0);
  await expect(view.getByText(ALICE)).toHaveCount(2);
  await captureScreenshot(page, 'global_notes_inbox');

  // The inbox makes way for a search, which still finds what is in it.
  await search(page).fill('walking');
  await expect(view.getByText('Audio Bookmarks Inbox')).toHaveCount(0);
  await expect(cards(page)).toHaveCount(1);
  await search(page).fill('');
  await expect(view.getByText('Audio Bookmarks Inbox (2)')).toBeVisible();

  const inboxItem = (text: string) => page.locator('[data-bookmark-row]', { hasText: text });
  await inboxItem('Heard by mistake').getByRole('button', { name: 'Discard' }).click();
  await expect(view.getByText('Audio Bookmarks Inbox (1)')).toBeVisible();
  await inboxItem('Heard while walking').getByRole('button', { name: 'Keep' }).click();
  await expect(view.getByText('Audio Bookmarks Inbox')).toHaveCount(0);

  await reloadNotes(page);
  await expect(cards(page)).toHaveCount(1);
  await expect(block(page, ALICE)).toContainText('Heard while walking');
  await expect(view.getByText('Heard by mistake')).toHaveCount(0);
});
