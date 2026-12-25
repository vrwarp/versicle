/**
 * How far into the book a page is, before the location registry can say.
 *
 * epub.js answers that question only once it has gone through every section
 * of the book. Until then it answers 0 for every page, which takes seconds
 * for a long book on a phone, and a reader who leaves sooner was recorded at
 * 0% wherever they had got to. The length of each section is known since the
 * book was imported, so the answer can be worked out closely without waiting.
 */

/** Registry granularity: a section fills one location per this many characters, and at least one. */
export const CHARS_PER_LOCATION = 1000;

/**
 * As far as an estimate goes. Past 98% the reading list marks a book as read
 * and dates it, which only the registry may cause: an estimate can be a few
 * pages ahead of it.
 */
const MAX_ESTIMATE = 0.98;

/** Text length of each section, by spine href, in characters of which CHARS_PER_LOCATION fill a location. */
export type SectionLengths = ReadonlyMap<string, number>;

interface EstimatedPosition {
  /** Index in `sections` of the section on screen. */
  sectionIndex: number;
  /** The page on screen (from 1) and how many the section has. */
  displayed?: { page: number; total: number };
}

/**
 * The position as a fraction of the book, in the registry's own measure:
 * locations before the page, over all locations. Sections outside the main
 * flow count for nothing, as in the registry. A book whose section lengths are
 * not known is taken to have sections of equal length.
 */
export function estimatePercentage(
  sections: readonly { href?: string; linear?: boolean }[],
  lengths: SectionLengths,
  { sectionIndex, displayed }: EstimatedPosition,
): number {
  const size = (section: { href?: string; linear?: boolean }): number => {
    if (section.linear === false) return 0;
    if (lengths.size === 0) return 1;
    const chars = lengths.get(section.href ?? '') ?? 0;
    return chars > 0 ? Math.max(1, chars / CHARS_PER_LOCATION) : 0;
  };

  let before = 0;
  let total = 0;
  let current = 0;
  sections.forEach((section, index) => {
    const own = size(section);
    if (index < sectionIndex) before += own;
    if (index === sectionIndex) current = own;
    total += own;
  });
  if (total === 0) return 0;

  const pages = displayed?.total ?? 0;
  const pagesBefore = Math.min(Math.max((displayed?.page ?? 1) - 1, 0), pages);
  const withinSection = pages > 0 ? pagesBefore / pages : 0;
  return Math.min((before + current * withinSection) / total, MAX_ESTIMATE);
}
