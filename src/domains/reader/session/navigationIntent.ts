/**
 * How the reader got where it is: by READING (page turns, scrolling, audio
 * carrying the page along) or by a JUMP (table of contents, search result,
 * a link, opening the book).
 *
 * Only the first is evidence of having read up to a place — the reading
 * list's "finished" depends on it (a jump to the last page, or to an endnote
 * near it, must not finish the book). Relocation events do not say which it
 * was, so jump call sites mark the moment and the next relocation asks.
 */

/** A relocation this soon after a jump was caused by it. */
const JUMP_WINDOW_MS = 1500;

let lastJumpAt = Number.NEGATIVE_INFINITY;

/** A jump is starting (or a link in the book was just activated). */
export function markNavigationJump(now: number = Date.now()): void {
  lastJumpAt = now;
}

/** Whether a relocation at `now` follows a jump rather than reading. */
export function arrivedByJump(now: number = Date.now()): boolean {
  return now - lastJumpAt <= JUMP_WINDOW_MS;
}

/** Test seam. */
export function resetNavigationIntentForTests(): void {
  lastJumpAt = Number.NEGATIVE_INFINITY;
}
