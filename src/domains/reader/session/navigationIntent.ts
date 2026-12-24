/**
 * How the reader got where it is: by READING (page turns, scrolling, audio
 * carrying the page along) or by a JUMP (table of contents, search result,
 * a link, opening the book).
 *
 * Only the first is evidence of having read up to a place — the reading
 * list's "finished" depends on it (a jump to the last page, or to an endnote
 * near it, must not finish the book). Relocation events do not say which it
 * was, so jump call sites mark the jump and the relocation it causes asks.
 *
 * The mark lasts until the page LANDS, not for a fixed time: a slow chapter
 * load used to outlive a 1.5 s window and the jump then counted as reading.
 */

/** A jump that has not landed after this long never will (a display() of the page already shown). */
const LANDING_WAIT_MS = 30_000;
/** One jump can relocate more than once as it settles (landing correction, theme pass). */
const SETTLE_MS = 1500;

let pendingSince: number | null = null;
let settleUntil = Number.NEGATIVE_INFINITY;

/** A jump is starting (or a link in the book was just activated). */
export function markNavigationJump(now: number = Date.now()): void {
  pendingSince = now;
}

/**
 * The move now under way is READING — a page turn, or audio carrying the
 * page along (which moves it with the same call a jump uses). Cancels a
 * pending or still-settling jump.
 */
export function markNavigationReading(): void {
  pendingSince = null;
  settleUntil = Number.NEGATIVE_INFINITY;
}

/**
 * Whether the relocation happening at `now` is a jump landing (or settling)
 * rather than reading. Call once per relocation: it consumes the mark.
 */
export function arrivedByJump(now: number = Date.now()): boolean {
  if (pendingSince !== null) {
    const landed = now - pendingSince <= LANDING_WAIT_MS;
    pendingSince = null;
    if (landed) {
      settleUntil = now + SETTLE_MS;
      return true;
    }
  }
  return now <= settleUntil;
}

/** Test seam. */
export function resetNavigationIntentForTests(): void {
  markNavigationReading();
}
