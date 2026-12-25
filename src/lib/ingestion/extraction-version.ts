/**
 * The prepared-text version, on its own.
 *
 * It lives apart from sentence-extraction.ts because the app's start-up code
 * (boot tasks, the import pipeline's bookkeeping) only needs this NUMBER,
 * while the extractor itself is large and is loaded with the reader. Imported
 * from there, the number dragged the whole extractor into the entry bundle.
 */
/**
 * Version of the sentence-extraction algorithm, stamped onto newly written
 * `cache_tts_preparation` rows (`CacheTtsPreparation.extractionVersion`).
 *
 * v3 ("raw at rest"): rows store UNREFINED sentences — no ingest-time
 * refineSegments pass bakes the import-time abbreviation/starter settings into
 * persisted rows. Playback always refines against the CURRENT settings
 * (SectionQueueBuilder), so v1/v2 rows keep working — they were simply refined
 * once more than necessary. Old rows are retained until the re-ingestion wave
 * (`src/domains/library/reingest.ts`) replaces them.
 *
 * v2: segmentation offsets are computed against the RAW text (NFKD applies only
 * to the outbound sentence text), so Range/CFI positions are correct for
 * non-ASCII books. Rows without a version (implicit v1) were segmented against
 * NFKD-normalized text and may carry drifted CFIs wherever decomposable
 * characters (é, ﬁ, …) precede a sentence start.
 */
// v4: raised/lowered numbers that are part of the text (exponents, chemical
// formulas, units) are spoken instead of being dropped as footnote markers,
// and ruby annotations (<rt>/<rp>: printed pinyin or furigana) are no longer
// read after the characters they annotate. Bumped so existing books are
// prepared again.
// v5: an exponent is spoken as a power ("10 to the 77") instead of as digits
// joined to its base ("1077"), and a raised number after a year is a note.
// v6: text a reader never sees is no longer spoken (hidden elements, TeX copies of
// equations, printed page numbers, soft hyphens and zero-width breaks), and
// titles, captions and web addresses are divided where they are divided on the page.
// v7: Chinese text keeps its fullwidth punctuation, is joined across source line
// breaks, and loses note marks such as ① and 〔1〕 and lines of marks alone.
export const TTS_EXTRACTION_VERSION = 7;
