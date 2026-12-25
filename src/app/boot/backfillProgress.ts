/**
 * How far an interrupted one-time library pass got.
 *
 * The cover and metadata backfills open every EPUB on the device, which takes
 * longer than many sessions last on a phone with a large library. The passes
 * visit books in book-id order (the manifest store's key order) and note the
 * last id they finished with, so the next boot goes on from there instead of
 * opening the same first books again. Books added meanwhile come from an
 * import that already derives what the pass would, wherever their id sorts.
 *
 * Stored in localStorage beside the pass's own done flag, under the
 * `versicle` prefix the wipe clears.
 */
const keyOf = (doneFlag: string): string => `${doneFlag}.after`;

/** The last book id the interrupted pass finished with, if there is one. */
export function readBackfillProgress(doneFlag: string): string | undefined {
  try {
    return localStorage.getItem(keyOf(doneFlag)) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Record `bookId` as finished; `null` forgets the progress (the pass is done). */
export function writeBackfillProgress(doneFlag: string, bookId: string | null): void {
  try {
    if (bookId === null) localStorage.removeItem(keyOf(doneFlag));
    else localStorage.setItem(keyOf(doneFlag), bookId);
  } catch {
    // Unavailable storage: an interrupted pass starts over next boot.
  }
}
