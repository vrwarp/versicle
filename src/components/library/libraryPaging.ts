/**
 * Paging state for the library shelf (LibraryView), kept OUTSIDE the
 * component so it survives an unmount.
 *
 * The shelf mounts {@link LIBRARY_PAGE_SIZE} books at a time and pages the
 * rest in as its sentinel scrolls into range. Opening a book unmounts the
 * shelf; coming back must find it as deep as it was left, and at the same
 * scroll offset — which needs the rows to exist to land on. The browser only
 * restores the offset for a history step back; the reader's own back button
 * pushes `/`, so the shelf keeps the offset itself.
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

let lastScroll: { key: string; top: number } | null = null;

/** The scroll offset the shelf was left at, or 0 when `key` names another list. */
export function recallLibraryScroll(key: string): number {
  return lastScroll?.key === key ? lastScroll.top : 0;
}

export function rememberLibraryScroll(key: string, top: number): void {
  lastScroll = { key, top };
}

let lastQuery = '';

/** The search the shelf was left with, so a return from the reader keeps it. */
export function recallLibraryQuery(): string {
  return lastQuery;
}

export function rememberLibraryQuery(query: string): void {
  lastQuery = query;
}

/** Test seam: forget the remembered depth, offset and search between cases. */
export function resetLibraryPagingForTests(): void {
  lastPager = null;
  lastScroll = null;
  lastQuery = '';
}
