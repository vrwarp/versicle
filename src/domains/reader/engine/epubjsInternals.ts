/**
 * The epub.js INTERNALS the reader engine relies on, typed.
 *
 * `epubjs` is the verso-epub fork (github.com/vrwarp/verso-epub), whose
 * declarations are generated from its TypeScript sources and cover the
 * internals the engine reaches for: the view manager, its page mapping, the
 * display queue, the pane of a view. What is left here is where the types say
 * less, or promise more, than the running library.
 *
 * DECISION RECORD: these are intersection types and not a module augmentation
 * because the library declares every surface as an `export default class`
 * (Rendition, Book, …), and TypeScript cannot merge new members into a DEFAULT
 * export. They are consumed only inside `domains/reader/engine/` (the sole
 * runtime epubjs importer, boundary rule 8) and by the reader lifecycle hook.
 */
import type { Book, Rendition } from 'epubjs';
import type Section from 'epubjs/types/section';
import type { View } from 'epubjs/types/managers/types';

/** A Rendition as it really is: without a view manager until it has started. */
export type RenditionInternals = Omit<Rendition, 'manager' | 'views'> & {
  manager?: Rendition['manager'];
  /** An empty array before the start, and the manager's iterable list of views after it. */
  views(): Pick<View[], 'forEach'>;
};

/**
 * Spine section plus the human-readable `label` epub.js copies from the
 * navigation onto spine items during unpack (present at runtime, undeclared).
 */
type SpineSection = Section & {
  label?: string;
};

/** A Book as it really is: parts of it exist only once it has opened. */
export type BookInternals = Omit<Book, 'spine' | 'container'> & {
  spine: Omit<Book['spine'], 'get' | 'items' | 'spineItems'> & {
    get(target?: string | number): SpineSection | null;
    items?: SpineSection[];
    /** The sections themselves; `items` are the package entries they were made from. */
    spineItems?: SpineSection[];
  };
  container?: { packagePath?: string };
};

/** The one sanctioned widening from the public epubjs surface. */
export function internals(rendition: Rendition): RenditionInternals {
  return rendition as unknown as RenditionInternals;
}

export function bookInternals(book: Book): BookInternals {
  return book as unknown as BookInternals;
}
