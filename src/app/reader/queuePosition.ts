/**
 * Locates a book position inside the read-aloud queue.
 */

/** The part of a queue item this module reads. */
interface PlacedItem {
  /** Absent on items that are spoken but not in the book (the preroll). */
  cfi?: string | null;
}

/**
 * Index of the last item that starts at or before `target`, or -1 when no item
 * resolves (the queue is another chapter's) or all of them start later.
 *
 * Bisects, because resolving one item parses its CFI and walks the rendered
 * document, and a chapter's queue holds one item per sentence. The queue is in
 * document order; items without a rendered range carry no position and are
 * stepped over.
 */
export function lastItemStartingBy(
  items: readonly PlacedItem[],
  target: Range,
  rangeOf: (cfi: string) => Range | null,
): number {
  let best = -1;
  let low = 0;
  let high = items.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    let probe = middle;
    let range: Range | null = null;
    for (; probe <= high; probe++) {
      const cfi = items[probe].cfi;
      range = cfi ? rangeOf(cfi) : null;
      if (range) break;
    }
    if (range && range.compareBoundaryPoints(Range.START_TO_START, target) <= 0) {
      best = probe;
      low = probe + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}
