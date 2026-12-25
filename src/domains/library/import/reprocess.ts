/**
 * Reprocess a book's DERIVED content from its stored binary, expressed over
 * the shared preamble + `mapChapters`.
 *
 * Pure of stores: returns the palette delta for the caller to apply to the
 * synced inventory (the ImportOrchestrator routes `reprocess` jobs here under
 * the book's mutex and writes the delta to the inventory).
 *
 * The WebKit-safe write discipline (Blob → ArrayBuffer conversion before the
 * transaction; reads hoisted out; one synchronous gated transaction) lives
 * in `bookContent.replaceDerivedContent`.
 */
import { bookContent } from '@data/repos/bookContent';
import type { CacheTtsPreparationRow } from '@data/rows/cache';
import { CURRENT_BOOK_VERSION } from '@lib/constants';
import type { ExtractionOptions } from '@lib/ingestion/sentence-extraction';
import type { PerceptualPalette } from '~types/book';
import { AppError } from '~types/errors';
import { TTS_EXTRACTION_VERSION } from '@lib/ingestion/extraction-version';
import { extractPreamble, mapChapters, type BookSearchText, type ChapterMapping } from './extract';

export interface ReprocessResult {
  /** Set when the cover palette was re-extracted — apply to the synced inventory. */
  coverPalette?: number[];
  perceptualPalette?: PerceptualPalette;
  /** Fresh search corpus for the searchText repo (persisted by `LibraryPersistence.reprocess`). */
  searchText: BookSearchText;
}

export interface ReprocessOptions {
  extraction?: ExtractionOptions;
  signal?: AbortSignal;
  /**
   * The re-ingest self-check: inspects the OLD rows vs the fresh mapping
   * BEFORE anything is persisted. Returning false aborts with
   * INGEST_VERIFICATION_FAILED and the old rows are RETAINED — a failed
   * re-extract degrades to current behavior, never worse.
   */
  verifyDerived?: (oldRows: CacheTtsPreparationRow[], next: ChapterMapping) => boolean;
}

export async function reprocessBookContent(
  bookId: string,
  opts: ReprocessOptions = {},
): Promise<ReprocessResult> {
  const file = await bookContent.getBookFile(bookId);

  if (!file) {
    throw new Error(`Book source file not found for ID: ${bookId}`);
  }

  const fileBlob = file instanceof Blob ? file : new Blob([file]);

  // The palette is extracted from the RAW cover (no thumbnail compression).
  const preamble = await extractPreamble(fileBlob, { cover: 'raw', signal: opts.signal });

  // Lazy: the offscreen renderer (→ epubjs) loads at first
  // reprocess, keeping it out of the eager LibraryView/orchestrator graph.
  const { extractContentOffscreen } = await import(
    '@domains/reader/engine/offscreen/offscreen-renderer'
  );
  const { chapters, baseFontSize, baseLineHeight } = await extractContentOffscreen(
    fileBlob,
    { ...opts.extraction, locale: preamble.language },
    undefined,
    opts.signal,
  );

  const mapping = mapChapters(bookId, chapters, preamble.language);

  if (opts.verifyDerived) {
    const oldRows = await bookContent.listTtsPrepForBook(bookId);
    if (!opts.verifyDerived(oldRows, mapping)) {
      throw new AppError('Re-ingested content failed the alignment self-check; old rows retained.', {
        code: 'INGEST_VERIFICATION_FAILED',
        context: { bookId },
      });
    }
  }

  const manifest = await bookContent.getManifest(bookId);
  if (manifest) {
    manifest.totalChars = mapping.totalChars;
    manifest.schemaVersion = CURRENT_BOOK_VERSION;
    manifest.baseFontSize = baseFontSize;
    manifest.baseLineHeight = baseLineHeight;
    // Counted from the text that is being replaced; the next listener recounts it.
    delete manifest.scriptureProfile;
    if (preamble.coverPalette) manifest.coverPalette = preamble.coverPalette;
    if (preamble.perceptualPalette) manifest.perceptualPalette = preamble.perceptualPalette;
  }

  // Lazy: the TOC resolver stays off the eager import graph.
  const { buildStoredToc } = await import('@lib/epub/structure/storedToc');
  await bookContent.replaceDerivedContent(bookId, {
    manifest,
    structure: {
      bookId,
      toc: buildStoredToc(preamble.toc, mapping, preamble.title),
      spineItems: mapping.sections.map((s) => ({
        id: s.sectionId,
        characterCount: s.characterCount,
        index: s.playOrder,
      })),
    },
    ttsPrep: mapping.ttsContentBatches,
    tableImages: mapping.tableBatches,
  });

  return {
    coverPalette: preamble.coverPalette,
    perceptualPalette: preamble.perceptualPalette,
    searchText: {
      extractionVersion: TTS_EXTRACTION_VERSION,
      sections: mapping.searchSections,
    },
  };
}
