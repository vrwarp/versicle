/**
 * Typed epub.js INTERNALS for the reader engine.
 *
 * `epubjs` imports resolve to the package's shipped declarations
 * (`epubjs/types/*`, 0.3.93); there is no ambient `declare module 'epubjs'`
 * shadowing them.
 *
 * DECISION RECORD: the natural mechanism — module augmentation over
 * `epubjs/types/*` — is structurally impossible here. Upstream declares every
 * surface as an `export default class` (Rendition, Book, Section, View, …),
 * and TypeScript cannot declaration-merge new members into a DEFAULT export
 * via module augmentation (only named exports can be augmented; under
 * `skipLibCheck` the attempt even fails silently). So the genuinely untyped
 * internals are typed HERE as intersection types over the upstream
 * declarations, consumed only inside `domains/reader/engine/` (the sole
 * runtime epubjs importer, boundary rule 8). Everything else the engine uses
 * (rendition.location, flow/spread/resize, on('keydown', …),
 * hooks.content.register, book.spine.hooks.serialize, contents.cfiFromRange,
 * annotations' className/styles args) IS declared upstream — checked against
 * node_modules/epubjs/types at 0.3.93.
 *
 * Kept alongside: `src/types/epubjs-epubcfi.d.ts` (maps the worker-safe
 * `epubjs/src/epubcfi` runtime submodule).
 */
import type { Book, Contents, Rendition } from 'epubjs';
import type Section from 'epubjs/types/section';
import type View from 'epubjs/types/managers/view';
import type Queue from 'epubjs/types/utils/queue';

/**
 * epub.js `utils/queue` plus its undeclared `tick` — the scheduler every
 * queued task waits on before running (requestAnimationFrame by default).
 * The offscreen extraction pipeline re-ticks its rendition's queue onto a
 * zero-delay macrotask: nothing it renders is ever painted, so frame
 * alignment there is pure idle (~one frame-length per queue hop).
 */
type QueueInternals = Queue & {
  tick: (this: Window, callback: (time: number) => void) => unknown;
};

/**
 * The live view manager (epub.js `DefaultViewManager`) — an undeclared
 * runtime property of Rendition. The engine reaches in for the overlay
 * container (geometry portals) and the per-view Contents list.
 */
interface RenditionManager {
  container: HTMLElement;
  getContents(): Contents[];
  /** The page ↔ position mapper (epub.js `Mapping`); recreated on layout changes. */
  mapping?: object;
}

/** A rendered view with the annotations SVG pane epub.js attaches to it. */
type ViewWithPane = View & {
  pane?: { element: SVGElement };
};

/**
 * Rendition plus its untyped internals. Upstream types `getContents()` as a
 * single `Contents`, but the default manager returns an ARRAY at runtime —
 * the override below documents the real shape once instead of casting at
 * every call site.
 */
export type RenditionInternals = Omit<Rendition, 'getContents' | 'views' | 'q'> & {
  manager?: RenditionManager;
  q: QueueInternals;
  /** The display() call in progress. */
  displaying?: { reject(cause: unknown): void };
  getContents(): Contents[];
  views(): ViewWithPane[];
};

/**
 * Spine section plus the human-readable `label` epub.js copies from the
 * navigation onto spine items during unpack (present at runtime, undeclared
 * upstream).
 */
type SpineSection = Section & {
  label?: string;
};

/** Book whose spine.get() returns the label-carrying section. */
export type BookInternals = Omit<Book, 'spine' | 'container' | 'locations'> & {
  spine: Omit<Book['spine'], 'get'> & {
    get(target?: string | number): SpineSection;
    items?: SpineSection[];
    /** The sections themselves; `items` are the package entries they were made from. */
    spineItems?: SpineSection[];
  };
  /**
   * Upstream leaves out `total`: the number of the last location, and 0 until
   * generation has gone through the whole book, although `length()` grows
   * from the first section on.
   */
  locations: Book['locations'] & { total?: number };
  /** Upstream declares Container without its parsed `packagePath` (the OPF's zip path). */
  container?: { packagePath?: string };
};

/** The one sanctioned widening from the public epubjs surface. */
export function internals(rendition: Rendition): RenditionInternals {
  return rendition as unknown as RenditionInternals;
}

export function bookInternals(book: Book): BookInternals {
  return book as unknown as BookInternals;
}
