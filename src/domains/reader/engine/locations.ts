/**
 * locations — the CFI↔percentage registry cache used by useEpubReader's
 * load pipeline.
 *
 * Load-or-generate semantics: a saved registry (IDB, per book) loads
 * synchronously; otherwise epub.js generates one in the background
 * (1000-char granularity, finer for Chinese) and persists it. The generate promise re-checks
 * `isCurrent()` after each await so nothing is written after destroy, and
 * failures log loudly instead of vanishing into an unhandled rejection.
 *
 * Generation takes seconds for a long book, and epub.js cannot place any
 * position before it is over. The section lengths stored at import are handed
 * over first, so that percentages can be estimated until then.
 */
import type { Book } from 'epubjs';
import { bookContent } from '@data/repos/bookContent';
import { normalizeLanguageCode } from '@lib/language-utils';
import { createLogger } from '@lib/logger';
import { measureSince } from '@lib/perf';
import { CHARS_PER_LOCATION, type SectionLengths } from './progressEstimate';

const logger = createLogger('reader-locations');

/**
 * A Chinese character takes up the room and the reading time of several
 * letters. At 1000 of them to a location, a phone shows the same percentage
 * for three or four pages, and a short chapter is a single step.
 */
const CHINESE_CHARS_PER_LOCATION = 400;

const charsPerLocation = (book: Book): number =>
  normalizeLanguageCode(book.packaging?.metadata?.language) === 'zh' ? CHINESE_CHARS_PER_LOCATION : CHARS_PER_LOCATION;

export interface InitLocationsDeps {
  book: Book;
  bookId: string;
  /** False once the load was cancelled or a newer book replaced this one. */
  isCurrent: () => boolean;
  /** Fires before generation starts, with what the percentage can be estimated from. */
  onGenerating: (lengths: SectionLengths) => void;
  /** Fires when the registry is usable (loaded or generated+saved). */
  onReady: () => void;
}

/** Empty for a book without stored lengths: the estimate then does without. */
async function loadSectionLengths(bookId: string): Promise<SectionLengths> {
  try {
    const structure = await bookContent.getBookStructure(bookId);
    return new Map(structure?.spineItems.map((item) => [item.id, item.characterCount]));
  } catch (e) {
    logger.warn('Could not read the section lengths; progress is estimated without them', e);
    return new Map();
  }
}

/**
 * Initializes the location registry for a freshly-rendered book. Resolves
 * once the *decision* is made (saved registry loaded, or background
 * generation kicked off) — generation itself never blocks first paint.
 */
export async function initializeLocations(deps: InitLocationsDeps): Promise<void> {
  const { book, bookId, isCurrent, onGenerating, onReady } = deps;

  // Read together: page turns are not reported until this resolves, so a
  // second wait would lose more of them.
  const [savedLocations, sectionLengths] = await Promise.all([
    bookContent.getLocations(bookId),
    loadSectionLengths(bookId),
  ]);
  if (!isCurrent()) return;

  if (savedLocations) {
    const loadStart = performance.now();
    book.locations.load(savedLocations.locations);
    measureSince('reader:locations-load', loadStart);
    onReady();
    return;
  }

  // The estimate counts in locations of CHARS_PER_LOCATION: lengths are
  // handed over in that measure, so that it agrees with the registry.
  const chars = charsPerLocation(book);
  const scale = CHARS_PER_LOCATION / chars;
  onGenerating(scale === 1 ? sectionLengths : new Map([...sectionLengths].map(([href, length]) => [href, length * scale])));

  // Generate in background: guard every step on the live book (no write
  // after destroy) and catch loudly (no unhandled rejection).
  //
  // epub.js sleeps `pause` ms (default 100) between sections during
  // generation — on a long book that alone is many seconds of sleep before
  // percentage/scrubber features work (and before the registry is persisted
  // for future opens). The per-section work still runs one macrotask at a
  // time, so a small pause keeps the main thread responsive while finishing
  // an order of magnitude sooner. `pause` is an undeclared internal.
  (book.locations as unknown as { pause: number }).pause = 10;
  const generateStart = performance.now();
  book.locations.generate(chars).then(async () => {
    measureSince('reader:locations-generate', generateStart);
    if (!isCurrent()) return; // cancelled/destroyed
    // Ready FIRST: the registry is usable from memory the moment it is
    // generated. Persisting it is only a head start for the next open — when
    // that write failed (storage full) the reader never learned percentages
    // were available, and the book sat at 0% however far it was read.
    onReady();
    try {
      await bookContent.saveLocations(bookId, book.locations.save());
    } catch (e) {
      logger.warn('Could not save the location registry; it will be regenerated next time', e);
    }
  }).catch((e) => {
    logger.warn('Location generation failed', e);
  });
}
