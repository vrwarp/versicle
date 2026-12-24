/**
 * Shape decisions for the offscreen extraction loop — what the spine holds
 * and what a chapter is called.
 *
 * Both are pure functions of a rendered document, separated from
 * `offscreen-renderer` so they can be exercised against a plain DOM: the
 * title in particular only shows up in the library UI, where a wrong answer
 * is quietly wrong rather than loud.
 */

import { findHeading, type ChapterHeading } from '@lib/epub/structure/headings';
import { oncePerFile } from '@lib/epub/structure/readingOrder';
import { collectTextBlocks, computedStyleReader } from '@lib/epub/structure/textBlocks';

/** The subset of an epub.js spine item this pipeline reads. */
export interface SpineItemLike {
  href: string;
  linear?: boolean;
}

/**
 * epub.js exposes the spine either as an `each` walker or as a plain
 * `items` array depending on version and book. Normalize to an array with
 * one entry per file: a chapter's stored rows are keyed by its file, so a
 * file listed twice, or two entries that name no file, would make the whole
 * book fail to save.
 */
export function collectSpineItems<T extends Partial<SpineItemLike> = SpineItemLike>(spine: unknown): T[] {
  const items: T[] = [];
  const candidate = spine as
    | { each?: (cb: (item: T) => void) => void; items?: T[] }
    | null
    | undefined;
  if (!candidate) return items;

  if (candidate.each) {
    candidate.each((item) => items.push(item));
  } else if (candidate.items) {
    items.push(...candidate.items);
  }
  return oncePerFile(items);
}

/**
 * Name a chapter from its rendered document.
 *
 * The heading the page shows wins — tagged or merely styled, a number and a
 * title set apart joined ("Chapter 7: The Long Road"); then the kind of page
 * it is ("Copyright", "Dedication"); then its opening words in quotation
 * marks. A page with no text at all is the cover when it opens the book, and
 * otherwise gets a positional name that does not claim to be a chapter. Which
 * of these it was is the heading's `kind`.
 *
 * `index` is 0-based; the positional name is 1-based ("Section 1").
 */
export function deriveChapterHeading(doc: ParentNode, bodyText: string, index: number, bookTitle?: string): ChapterHeading {
  const document = doc as Partial<Document>;
  const root = document.body ?? doc.querySelector('body') ?? doc.firstElementChild;
  const blocks = root
    ? collectTextBlocks(root, { styleOf: document.defaultView ? computedStyleReader(doc as Document) : undefined })
    : [];
  const heading = findHeading(blocks, { docTitle: document.title, bookTitle, index }, bodyText);
  if (heading.title) return heading;
  return index === 0 && blocks.some((block) => block.image !== null)
    ? { kind: 'matter', title: 'Cover' }
    : { kind: 'none', title: `Section ${index + 1}` };
}

/**
 * The extraction loop yields to the event loop only after it has held the
 * main thread for longer than a frame — a fixed per-chapter sleep would add
 * seconds to a large book for no benefit.
 */
export const YIELD_AFTER_MS = 16;

export function shouldYieldToMainThread(lastYieldTime: number, now: number): boolean {
  return now - lastYieldTime > YIELD_AFTER_MS;
}
