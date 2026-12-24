/**
 * Show a saved position on the page that actually CONTAINS it.
 *
 * epub.js places a position by measuring the text at it. A page that begins
 * mid-paragraph begins at the collapsed whitespace between two lines, which
 * measures as the END of the previous line — on the previous page. So
 * displaying the position the reader itself reported landed one page early,
 * and since a book re-displays its saved position on every open (twice: the
 * open and the theme pass), reopening walked the reader backwards.
 *
 * After displaying, if the target lies beyond the end of the page shown, turn
 * forward once.
 */
import type { Rendition } from 'epubjs';
import { CfiComparator, tryParseCfiPoint } from '@kernel/cfi';

type ShownLocation = { end?: { cfi?: string } } | null | undefined;

export async function displayExact(rendition: Rendition, target?: string): Promise<void> {
  await rendition.display(target);
  if (!target || !target.startsWith('epubcfi(')) return;
  // Scrolled layouts have no page to be "one early" on.
  if (String((rendition as { settings?: { flow?: string } }).settings?.flow ?? '').startsWith('scrolled')) return;

  const wanted = tryParseCfiPoint(target);
  if (!wanted) return;
  let shownEnd: string | undefined;
  try {
    // currentLocation() measures now; `rendition.location` is only refreshed
    // on the next relocation event.
    const shown = (await Promise.resolve(rendition.currentLocation())) as ShownLocation;
    shownEnd = shown?.end?.cfi;
  } catch {
    return;
  }
  const end = shownEnd ? tryParseCfiPoint(shownEnd) : null;
  if (!end) return;
  if (new CfiComparator().compare(wanted, end) > 0) await rendition.next();
}
