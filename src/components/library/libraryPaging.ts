/**
 * Paging state for the library shelf (LibraryView), kept OUTSIDE the
 * component so it survives an unmount.
 *
 * The shelf mounts {@link LIBRARY_PAGE_SIZE} books at a time and pages the
 * rest in as its sentinel scrolls into range. Opening a book unmounts the
 * shelf; coming back must find it as deep as it was left, because the browser
 * restores the scroll position and the rows have to exist for it to land on.
 */

/**
 * Books mounted per infinite-scroll page (the Drive shelf's page size, for
 * the same reason: one page reliably overshoots a viewport in both layouts,
 * so the sentinel is pushed out of the observer's root margin).
 *
 * perf: a book card is a heavy component (cover, dropdown menu, resume
 * badge), and mounting one per book made the first library render — and so
 * the tail of every launch — scale with library size: several seconds of
 * main-thread work for a few thousand books before the first card painted.
 */
export const LIBRARY_PAGE_SIZE = 24;

export interface LibraryPager {
  /** The query/filter/sort the depth belongs to; a different list starts over. */
  key: string;
  /** Books currently mounted. */
  count: number;
}

let lastPager: LibraryPager | null = null;

/** The pager to start from for `key`: the remembered depth, else page one. */
export function recallLibraryPager(key: string): LibraryPager {
  return lastPager?.key === key ? lastPager : { key, count: LIBRARY_PAGE_SIZE };
}

export function rememberLibraryPager(pager: LibraryPager): void {
  lastPager = pager;
}

let lastQuery = '';

/** The search the shelf was left with, so a return from the reader keeps it. */
export function recallLibraryQuery(): string {
  return lastQuery;
}

export function rememberLibraryQuery(query: string): void {
  lastQuery = query;
}

/** Test seam: forget the remembered depth and search between cases. */
export function resetLibraryPagingForTests(): void {
  lastPager = null;
  lastQuery = '';
}
