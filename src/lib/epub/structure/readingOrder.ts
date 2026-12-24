/**
 * The reading order (spine) of a package, as far as it can be trusted.
 */

/** The part of an epub.js Section, or a spine entry, this reads. */
export interface ReadingOrderEntry {
  href?: string;
  /** False for a page outside the main flow (`linear="no"`). */
  linear?: boolean;
}

/**
 * The entries to keep so that every file is read once.
 *
 * The standard forbids listing a file twice, but some books do. Everything
 * the app knows about a chapter is filed under its file name, so the second
 * entry clashes with the first; and read as written, the reader and the voice
 * go through the same chapter twice in a row.
 *
 * The first entry in the main flow is kept: a file listed first as an extra
 * and then as a chapter is a chapter. An entry whose manifest item is missing
 * names no file, so there is nothing to read; epub.js shows a blank page for
 * it, and two of them clash like a repeated file.
 */
export function oncePerFile<T extends ReadingOrderEntry>(entries: readonly T[]): T[] {
  const kept = new Map<string, T>();
  for (const entry of entries) {
    if (!entry.href) continue;
    const earlier = kept.get(entry.href);
    if (!earlier || (earlier.linear === false && entry.linear !== false)) kept.set(entry.href, entry);
  }
  return entries.filter((entry) => entry.href && kept.get(entry.href) === entry);
}
