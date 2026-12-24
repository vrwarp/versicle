import JSZip from 'jszip';
import type { Page } from '@playwright/test';
import { test, expect } from './utils';
import * as utils from './utils';

/**
 * A one-chapter book whose prose cites scripture the way theology does —
 * nine citations across eight books of the Bible, well over what the
 * detector (src/lib/tts/scriptureDetector.ts) needs to switch the Bible
 * lexicon on by itself. Built in memory: no fixture file to keep in sync.
 */
async function buildScriptureCitingEpub(): Promise<Buffer> {
  const xhtml = (title: string, body: string) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>${title}</title></head>
<body>
${body}
</body>
</html>`;

  const chapter = xhtml('Adoption', `<h1>Adoption</h1>
<p>The doctrine of adoption gathers up much of what Paul says about salvation. Those who are led by the Spirit are children of God (Rom. 8:14), and because we are children God has sent the Spirit of his Son into our hearts (Gal. 4:6).</p>
<p>John makes the same point from another angle: to all who received him he gave the right to become children of God (John 1:12; cf. 1 John 3:1). None of this is earned. It rests on the grace described in Eph. 1:5 and on the promise first made to Abraham in Genesis 12:3, which Peter applies to the church in Acts 3:25.</p>
<p>The practical consequence is confidence in prayer (Heb. 4:16) and a settled hope that does not disappoint (Rom. 5:5).</p>`);

  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package version="3.0" unique-identifier="bookid" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Children of God</dc:title>
    <dc:creator>Versicle Fixtures</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="bookid">urn:uuid:versicle-fixture-children-of-god</dc:identifier>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

  const nav = xhtml('Contents', `  <nav epub:type="toc" id="toc">
    <h1>Contents</h1>
    <ol>
      <li><a href="ch1.xhtml">Adoption</a></li>
    </ol>
  </nav>`);

  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`);
  zip.file('OEBPS/content.opf', opf);
  zip.file('OEBPS/nav.xhtml', nav);
  zip.file('OEBPS/ch1.xhtml', chapter);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** Reader → Audio Deck → Settings → Manage Pronunciation Rules → "This Book". */
async function openBookLexiconScope(page: Page) {
  await utils.openAudioSettings(page);
  await page.getByText('Manage Pronunciation Rules').click();
  await expect(page.getByRole('heading', { name: 'Pronunciation Lexicon' })).toBeVisible();
  await page.getByRole('tab', { name: 'This Book' }).click();
}

/** Run the lexicon test box over `input` with all of the book's rules. */
async function processWithAllRules(page: Page, input: string) {
  await page.getByTestId('lexicon-test-input').fill(input);
  await page.getByTestId('lexicon-test-all-btn').click();
}

test('Journey Bible Lexicon Test', async ({ page }) => {
  console.log('Starting Bible Lexicon Journey Verification...');
  await utils.resetApp(page);
  await utils.ensureLibraryWithBook(page);

  // 1. Open Global Settings from Library View
  console.log('Opening Global Settings...');
  await page.click("button[data-testid='header-settings-button']", { force: true });
  await expect(page.getByRole('dialog')).toBeVisible();

  // 2. Switch to Dictionary Tab (Radix-Tabs SettingsShell → real role="tab")
  console.log('Switching to Dictionary Tab...');
  await page.getByRole('tab', { name: 'Dictionary' }).click();

  // 3. Verify Bible Lexicon Global Toggle
  console.log('Verifying Global Toggle...');
  const bibleToggle = page.getByLabel('Enable Bible Abbreviations & Lexicon');
  await expect(bibleToggle).toBeVisible();

  // Ensure it's checked by default (based on implementation)
  await expect(bibleToggle).toBeChecked();

  await utils.captureScreenshot(page, 'bible_lexicon_global_settings');

  // Close settings
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();

  // 4. Open Book to check Per-Book Overrides
  console.log('Opening Book...');
  await page.getByText("Alice's Adventures in Wonderland").first().click();
  await expect(page).toHaveURL(/.*\/read\/.*/, { timeout: 10000 });

  // 5. Open the Lexicon Manager from the reader's Audio Deck and switch to
  // its "This Book" scope (a real role="tab" in the Lexicon Scope tablist).
  //
  // The per-book ("This Book") scope only renders while a book is the active
  // reader context (LexiconManager reads currentBookId from useReaderUIStore,
  // which the reader sets on mount and clears on unmount). The Audio Deck (a
  // Sheet inside the reader) keeps the book context alive, so it is a reliable
  // entry point for the per-book override. (The reader header's settings button
  // also preserves the book context since settings nest under
  // /read/:id/settings — see test_journey_reader_settings_lexicon.spec.ts.)
  console.log('Opening Audio Deck > Settings > Manage Pronunciation Rules > This Book...');
  await openBookLexiconScope(page);

  // 6. Verify Bible Preference Buttons (Auto / On / Off)
  console.log('Verifying Preference Buttons...');
  await expect(page.getByTestId('lexicon-pref-default')).toContainText('Auto');
  await expect(page.getByTestId('lexicon-pref-on')).toBeVisible();
  await expect(page.getByTestId('lexicon-pref-off')).toBeVisible();

  // 7. AUTO: Alice cites no scripture, so although the global switch is on
  // the Bible lexicon stays out of this book — and says why.
  console.log('Testing Bible Lexicon AUTO on a novel...');
  const status = page.getByTestId('lexicon-pref-status');
  await expect(page.getByTestId('lexicon-pref-default')).toHaveAttribute('aria-pressed', 'true');
  await expect(status).toHaveText('Auto: off — no scripture references found in this book.');
  // The Auto button itself carries what it resolves to for this book.
  await expect(page.getByTestId('lexicon-pref-default')).toHaveText('Auto · Off');
  await utils.captureScreenshot(page, 'bible_lexicon_book_auto_off');

  await processWithAllRules(page, 'Gen. 1:1');
  await expect(page.locator('text=Processed: Gen. 1:1')).toBeVisible();

  // 8. Explicit OFF
  console.log('Testing Bible Lexicon OFF replacement...');
  await page.getByTestId('lexicon-pref-off').click();
  await expect(status).toHaveText('Off for this book. Auto would be off — no scripture references found in this book.');

  // Expect NO replacement (Matt. -> Matt.) because Lexicon is OFF
  await processWithAllRules(page, 'Matt. 5:15');
  await expect(page.locator('text=Processed: Matt. 5:15')).toBeVisible();

  // 9. Explicit ON overrides the scan
  console.log('Testing Bible Lexicon ON replacement...');
  await page.getByTestId('lexicon-pref-on').click();
  await expect(status).toHaveText('On for this book. Auto would be off — no scripture references found in this book.');
  // ...and the Auto button still says what the scan decided.
  await expect(page.getByTestId('lexicon-pref-default')).toHaveText('Auto · Off');
  // Let the control's colour transitions finish, so the screenshot shows the
  // settled state rather than Off still fading from red.
  await page
    .getByRole('group', { name: 'Bible Lexicon Preference' })
    .evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  await utils.captureScreenshot(page, 'bible_lexicon_book_forced_on');

  // Expect replacement (Matt. -> Matthew) because Lexicon is ON
  await page.getByTestId('lexicon-test-all-btn').click();
  await expect(page.locator('text=Processed: Matthew 5:15')).toBeVisible();

  await utils.captureScreenshot(page, 'bible_lexicon_book_override');
  console.log('Verification Complete.');
});

test('Bible lexicon switches itself on for a book that cites scripture', async ({ page }) => {
  await utils.resetApp(page);

  // 1. Import a book whose prose cites scripture.
  console.log('Importing a scripture-citing book...');
  await page.getByTestId('hidden-file-input').setInputFiles({
    name: 'children-of-god.epub',
    mimeType: 'application/epub+zip',
    buffer: await buildScriptureCitingEpub(),
  });
  const card = page.locator("[data-testid^='book-card-']").first();
  await expect(card).toBeVisible({ timeout: 15000 });

  // 2. Open it and go to its per-book lexicon settings.
  await card.click();
  await expect(page).toHaveURL(/.*\/read\/.*/, { timeout: 10000 });
  await openBookLexiconScope(page);

  // 3. Nothing was chosen for this book, yet the lexicon is on: the scan
  // found the citations.
  console.log('Verifying the automatic state...');
  await expect(page.getByTestId('lexicon-pref-default')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('lexicon-pref-status')).toHaveText(
    'Auto: on — 9 scripture references found in this book.',
  );
  await expect(page.getByTestId('lexicon-pref-default')).toHaveText('Auto · On');
  await utils.captureScreenshot(page, 'bible_lexicon_book_auto_on');

  // 4. ...and the Bible rules really are part of this book's lexicon.
  await processWithAllRules(page, 'Matt. 5:15');
  await expect(page.locator('text=Processed: Matthew 5:15')).toBeVisible();
});
