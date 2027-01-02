/**
 * EpubJsEngine — the epub.js implementation of the ReaderEngine port
 * (contract C7) and the SOLE runtime importer of `epubjs` in the tree
 * (boundary rule 8, lint-enforced; the kernel's epubcfi shim and the
 * ingestion extractor `domains/library/import/extract.ts` are the only
 * carve-outs).
 *
 * Strategy: the engine wraps the LIVE book/rendition pair the React
 * lifecycle hook (useEpubReader) constructs — consumers talk to the port
 * while the load pipeline stays in the hook. Theming, the selection bridge
 * and the locations cache live in sibling engine modules (`epubTheming`,
 * `selectionBridge`, `locations`).
 *
 * `epubjs` is the verso-epub fork. Typing: imports resolve to its generated
 * declarations; where those say less than the running library, the types come
 * from `./epubjsInternals` — see its header for the decision record.
 */
import { markNavigationJump, markNavigationReading } from '../session/navigationIntent';
import ePub, { type Book, type Contents, type Rendition, type Location } from 'epubjs';
import { createLogger } from '@lib/logger';
import { CfiComparator, tryParseCfiPoint, type ParsedCfiPoint } from '@kernel/cfi';
import type { NavigationItem } from '~types/book';
import { bookInternals, internals, type BookInternals } from './epubjsInternals';
import { PackageIndex } from '@lib/epub/structure/packageIndex';
import { packageModelFromEpubJs } from '@lib/epub/structure/packageModel';
import { splitFragment } from '@lib/epub/structure/paths';
import { parseMarkup } from '@lib/epub/structure/markup';
import { parseNcxDocument } from '@lib/epub/structure/navParser';
import { chooseTocSource } from '@lib/epub/structure/tocLabels';
import { hrefsAsWritten, resolveToc, resolveTocHref } from '@lib/epub/structure/tocResolver';
import { collectTextBlocks } from '@lib/epub/structure/textBlocks';
import { chineseScriptOf, chineseStandInTitle } from '@lib/tts/chineseScript';
import { HighlightLayerManager, type AnnotatingRendition } from './HighlightLayerManager';
import { tolerateBadFiles } from './bookFiles';
import { markProgrammaticSelection } from './selectionBridge';
import { displayExact } from './displayExact';
import { BOTTOM_SPACER_PX } from './epubTheming';
import { estimatePercentage, type SectionLengths } from './progressEstimate';
import type {
  ContentView,
  EngineLocation,
  EngineLocations,
  EngineStatus,
  RangeRects,
  ReaderEngine,
  ReaderEngineEvent,
  ResolvedSection,
} from './ReaderEngine';

const logger = createLogger('EpubJsEngine');

function flattenToc(items: NavigationItem[], out: NavigationItem[] = []): NavigationItem[] {
  for (const item of items) {
    out.push(item);
    if (item.subitems) flattenToc(item.subitems, out);
  }
  return out;
}

/**
 * The BCP 47 tag for a book declared to be Chinese, or null for any other
 * language. The OPF may use the three-letter codes, an underscore, or the
 * old CHS/CHT script names, none of which a browser picks a Han font by.
 */
function chineseLanguageTag(declared: string | undefined): string | null {
  const [primary, ...subtags] = (declared ?? '').trim().split(/[-_]+/);
  if (!/^(?:zh|zho|chi|cmn)$/i.test(primary)) return null;
  const scripts: Record<string, string> = { chs: 'Hans', cht: 'Hant' };
  return ['zh', ...subtags.filter(Boolean).map((tag) => scripts[tag.toLowerCase()] ?? tag)].join('-');
}

/** The element a `#fragment` names, by id or by an old-style `<a name>`; the fragment may be percent-encoded. */
function findAnchor(doc: Document, fragment: string): Element | null {
  let decoded = fragment;
  try {
    decoded = decodeURIComponent(fragment);
  } catch {
    // Not percent-encoded: a literal "%" in the id.
  }
  return (
    doc.getElementById(fragment) ??
    doc.getElementById(decoded) ??
    Array.from(doc.getElementsByTagName('a')).find((a) => a.getAttribute('name') === decoded) ??
    null
  );
}

/**
 * epub.js looks a target's fragment up as an id verbatim, so a link to a
 * Chinese id, which hrefs write percent-encoded, has to be handed over
 * decoded. ASCII fragments pass through as written.
 */
function decodeFragment(target: string): string {
  const [file, fragment] = splitFragment(target);
  if (!fragment || !fragment.includes('%')) return target;
  try {
    const decoded = decodeURIComponent(fragment);
    return /[^\p{ASCII}]/u.test(decoded) ? `${file}#${decoded}` : target;
  } catch {
    return target;
  }
}

/** epub.js reports a position's LEFT edge; the line it is on reaches about this far to the right. */
const VERTICAL_LINE_PX = 32;

interface WritingModeContents {
  window: Window;
  document: Document;
}
interface WritingModePrototype {
  writingMode: ((this: WritingModeContents, mode?: string) => string) & { readsBody?: true };
}

/**
 * epub.js pages a vertical book by the writing mode of <html> alone. Many
 * Taiwanese books set it on <body>, which the browser lays out exactly the
 * same, and were paged as horizontal text: one page per chapter, with the
 * columns past it out of reach. Such a section states the mode on its root
 * as well before epub.js picks the paging axis. Patched once.
 */
function installBodyWritingMode(proto: WritingModePrototype | undefined): void {
  if (!proto || typeof proto.writingMode !== 'function' || proto.writingMode.readsBody) return;
  const original = proto.writingMode;
  const patched: WritingModePrototype['writingMode'] = function (mode) {
    const declared = original.call(this, mode);
    if (mode || declared.startsWith('vertical') || !this.document.body) return declared;
    const ofBody = this.window.getComputedStyle(this.document.body).writingMode || '';
    return ofBody.startsWith('vertical') ? original.call(this, ofBody) : declared;
  };
  patched.readsBody = true;
  proto.writingMode = patched;
}

interface ScrollManagerPrototype {
  moveTo: ((
    this: {
      isPaginated: boolean;
      settings: { axis?: string; direction?: string };
      scrollTo(x: number, y: number, silent: boolean): void;
    },
    offset: { left: number; top: number },
    width: number,
  ) => void) & { scrollsSideways?: true };
}

/**
 * A scrolled chapter in vertical-rl writing runs sideways, but epub.js moves
 * to a position by its height only and landed every jump on the chapter's
 * END. Scroll offsets there count down from 0 at the right edge. Patched once.
 */
function installSidewaysMoveTo(manager: unknown): void {
  const proto = manager ? (Object.getPrototypeOf(manager) as ScrollManagerPrototype | null) : null;
  if (!proto || typeof proto.moveTo !== 'function' || proto.moveTo.scrollsSideways) return;
  const original = proto.moveTo;
  const patched: ScrollManagerPrototype['moveTo'] = function (offset, width) {
    if (this.isPaginated || this.settings.axis !== 'horizontal' || this.settings.direction !== 'rtl') {
      return original.call(this, offset, width);
    }
    this.scrollTo(Math.min(0, offset.left + VERTICAL_LINE_PX - width), 0, true);
  };
  patched.scrollsSideways = true;
  proto.moveTo = patched;
}

/**
 * The ONE runtime entry into epub.js book construction. The reader lifecycle
 * hook calls this instead of importing `epubjs` itself.
 */
export function createEpubJsBook(data: ArrayBuffer | Blob | File): Book {
  // A static of the default export at runtime, undeclared upstream.
  installBodyWritingMode((ePub as unknown as { Contents?: { prototype: WritingModePrototype } }).Contents?.prototype);
  // Upstream types ePub() as (string | ArrayBuffer) but the runtime openEpub
  // path accepts Blob/File equally — one documented widening.
  return tolerateBadFiles(ePub(data as ArrayBuffer));
}

/**
 * Destroy a book made by {@link createEpubJsBook}, releasing the blob URLs it
 * created. Opening an archived book makes one `blob:` URL per image, font and
 * stylesheet, and epub.js's own `destroy()` only forgets the list — it never
 * revokes them — so every open of an illustrated book kept its whole asset
 * set alive until the tab closed.
 */
export function destroyEpubJsBook(book: Book): void {
  const resources = (book as unknown as { resources?: { replacementUrls?: unknown } }).resources;
  const urls = Array.isArray(resources?.replacementUrls)
    ? resources.replacementUrls.filter(
        (url): url is string => typeof url === 'string' && url.startsWith('blob:'),
      )
    : [];
  try {
    book.destroy();
  } catch (error) {
    // A reader left before its first page has a view manager epub.js cannot
    // take down yet. The caller is unmounting: throwing there loses the app.
    logger.warn('Book closed before it had finished opening', error);
  } finally {
    for (const url of urls) URL.revokeObjectURL(url);
  }
}

export interface EpubJsEngineDeps {
  book: Book;
  rendition: Rendition;
  /** The viewer element the rendition was rendered into. */
  container: HTMLElement;
  /** Resolves when the CFI<->percentage registry is loaded or generated. */
  locationsReady: Promise<void>;
}

/** How long loadSectionText() holds its parsed file after the last call. */
const TEXT_SOURCE_IDLE_MS = 5_000;

export class EpubJsEngine implements ReaderEngine {
  readonly highlights: HighlightLayerManager;
  readonly locations: EngineLocations;

  private _status: EngineStatus = 'ready';
  private listeners = new Set<(e: ReaderEngineEvent) => void>();
  private detachFns: Array<() => void> = [];
  private locationsAreReady = false;
  private sectionLengths: SectionLengths = new Map();
  private destroyed = false;
  /** loadSectionText()'s last parsed file, let go of once the calls stop. */
  private textSource: { file: string; content: Promise<unknown>; expiry?: ReturnType<typeof setTimeout> } | undefined;
  /** Lazily-built manifest/spine index for href resolution (null: book not open). */
  private packageIndex: PackageIndex | null | undefined;
  private resolvedToc: { source: NavigationItem[]; toc: NavigationItem[] } | undefined;
  /** loadToc()'s arbitrated TOC, keyed by the navigation tree it started from. */
  private arbitratedToc: { source: NavigationItem[]; toc: NavigationItem[] } | undefined;
  /** getNavLabel()'s first TOC entry per spine file, for the TOC it was built from. */
  private navByFile: { toc: NavigationItem[]; items: Map<string, NavigationItem> } | undefined;
  /** getNavLabel()'s fallback labels by spine index, for the navigation they were read from. */
  private navByIndex: { navigation: object; labels: Map<number, string | undefined> } | undefined;
  /** Parsed positions of the TOC anchors met by anchorAt(); null for one without a usable CFI. */
  private readonly anchorPoints = new WeakMap<Element, ParsedCfiPoint | null>();

  constructor(private readonly deps: EpubJsEngineDeps) {
    this.highlights = new HighlightLayerManager(
      deps.rendition as unknown as AnnotatingRendition,
    );

    const whenReady = deps.locationsReady.then(() => {
      if (this.destroyed) return;
      this.locationsAreReady = true;
      this.emit({ type: 'locationsReady' });
    });
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const engine = this;
    this.locations = {
      get ready() {
        return engine.locationsAreReady;
      },
      whenReady: () => whenReady,
      length: () => {
        try {
          return this.registryIsPartial() ? 0 : this.deps.book.locations.length() ?? 0;
        } catch {
          return 0;
        }
      },
      percentageFromCfi: (cfi: string) => {
        try {
          return this.deps.book.locations.percentageFromCfi(cfi) ?? 0;
        } catch {
          return 0;
        }
      },
      cfiFromPercentage: (p: number) => {
        try {
          // -1 while there are no locations to choose from.
          const cfi = this.deps.book.locations.cfiFromPercentage(p);
          return typeof cfi === 'string' ? cfi : '';
        } catch {
          return '';
        }
      },
    };

    this.wireRenditionEvents();
  }

  get status(): EngineStatus {
    return this._status;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.dropTextSource();
    this.detachFns.forEach((fn) => {
      try {
        fn();
      } catch {
        /* rendition may already be torn down */
      }
    });
    this.detachFns = [];
    this.highlights.detach();
    this.listeners.clear();
    this._status = 'idle';
  }

  // --- navigation & position -------------------------------------------

  display(target: string): Promise<void> {
    // Every display() is a jump to a place (contents, search, restore, …);
    // reading moves through next()/prev() and scrolling instead.
    markNavigationJump();
    return displayExact(this.deps.rendition, decodeFragment(this.resolveTarget(target)));
  }

  next(): Promise<void> {
    markNavigationReading();
    return Promise.resolve(this.deps.rendition.next());
  }

  prev(): Promise<void> {
    markNavigationReading();
    return Promise.resolve(this.deps.rendition.prev());
  }

  currentLocation(): EngineLocation | null {
    // Upstream types `location` non-optional, but it is undefined until the
    // first display() resolves — the runtime guard stays.
    const location = this.deps.rendition.location as Location | undefined;
    if (!location || !location.start) return null;
    return this.toEngineLocation(location);
  }

  // --- events ------------------------------------------------------------

  subscribe(listener: (e: ReaderEngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // --- geometry ------------------------------------------------------------

  /** Async, book-backed resolver (kernel CfiRangeResolver — snapping). */
  async getRange(cfi: string): Promise<Range | null> {
    try {
      // Lifecycle guard: the book may be destroyed during teardown (epub.js
      // deletes `spine` at destroy, so the truthiness check is load-bearing).
      if (this.destroyed || !this.deps.book || !this.deps.book.spine) return null;
      const range = await this.deps.book.getRange(cfi);
      return range ?? null;
    } catch {
      return null;
    }
  }

  /** Sync, rendition-backed range — only resolves on-screen content. */
  getRenderedRange(cfiRange: string): Range | null {
    try {
      return this.deps.rendition.getRange(cfiRange) ?? null;
    } catch {
      return null;
    }
  }

  getRangeRects(cfi: string): RangeRects | null {
    const range = this.getRenderedRange(cfi);
    if (!range) return null;
    try {
      const rects = range.getClientRects();
      if (!rects || rects.length === 0) return null;
      return { rects, iframeOffset: this.iframeOffset() };
    } catch {
      return null;
    }
  }

  getOverlayContainer(): Element | null {
    return internals(this.deps.rendition).manager?.container || null;
  }

  getContentViews(): ContentView[] {
    try {
      const contents = internals(this.deps.rendition).getContents() || [];
      return contents
        .filter((c) => c && c.document)
        .map((c) => this.toContentView(c));
    } catch {
      return [];
    }
  }

  // --- structure ------------------------------------------------------------

  getToc(): NavigationItem[] {
    // `navigation` is undefined until book.loaded.navigation resolves —
    // upstream types it non-optional, so the runtime guard keeps the `?.`.
    const raw: NavigationItem[] = this.deps.book.navigation?.toc || [];
    if (this.arbitratedToc?.source === raw) return this.arbitratedToc.toc;
    if (this.resolvedToc?.source !== raw) {
      // epub.js resolves nav hrefs against the nav document and no further;
      // map them onto the spine once per navigation object.
      this.resolvedToc = { source: raw, toc: this.resolveEpubJsToc(raw) };
    }
    return this.resolvedToc.toc;
  }

  /**
   * epub.js only ever parses ONE TOC file — the nav document when the
   * package has one. Import arbitrates nav against NCX
   * (`chooseTocSource`), so without this the reader could show a flat nav
   * while the library stored the nested NCX — or nothing at all for an
   * empty nav next to a good NCX. When the package has both, read the NCX
   * too and run the same arbitration; any failure keeps the nav. Once
   * resolved, getToc() returns the result.
   */
  async loadToc(): Promise<NavigationItem[]> {
    const raw: NavigationItem[] = this.deps.book.navigation?.toc || [];
    const primary = this.getToc();
    if (this.arbitratedToc?.source === raw) return primary;
    const index = this.getPackageIndex();
    const packaging = bookInternals(this.deps.book).packaging;
    if (!index || !packaging?.navPath || !packaging.ncxPath) return primary;

    let ncx: NavigationItem[];
    try {
      const loaded: unknown = await this.deps.book.load(packaging.ncxPath);
      const doc = typeof loaded === 'string' ? parseMarkup(loaded) : (loaded as Document | null);
      ncx = doc && typeof doc === 'object' && 'documentElement' in doc ? parseNcxDocument(doc) : [];
    } catch (error) {
      logger.debug('NCX unavailable; keeping the nav TOC', error);
      return primary;
    }
    if (this.destroyed || ncx.length === 0) return primary;

    const choice = chooseTocSource([
      { kind: 'nav', items: primary },
      { kind: 'ncx', items: resolveToc(ncx, { index, tocPath: index.model.ncxPath, order: 'raw' }) },
    ]);
    if (choice.source === 'ncx') logger.info(`Reader TOC from the NCX (${choice.score?.total} entries)`);
    this.arbitratedToc = { source: raw, toc: choice.source ? choice.toc : primary };
    return this.arbitratedToc.toc;
  }

  normalizeToc(items: NavigationItem[]): NavigationItem[] {
    const index = this.getPackageIndex();
    if (!index || items.length === 0) return items;
    const { navPath, ncxPath } = index.model;
    return resolveToc(items, { index, tocPath: navPath ?? ncxPath, order: 'stored' });
  }

  private resolveEpubJsToc(items: NavigationItem[]): NavigationItem[] {
    const index = this.getPackageIndex();
    if (!index || items.length === 0) return items;
    // The file epub.js read: the NCX where a declared nav document is missing.
    const { path } = this.deps.book.navigation;
    const tocPath = path ?? index.model.navPath ?? index.model.ncxPath;
    return resolveToc(hrefsAsWritten(items, path), { index, tocPath, order: 'raw' });
  }

  /**
   * The manifest/spine index over epub.js's parsed packaging, built on first
   * use. `null` until the book has opened (or for a book with no packaging).
   */
  private getPackageIndex(): PackageIndex | null {
    if (this.packageIndex) return this.packageIndex;
    const book = bookInternals(this.deps.book);
    const packaging = book.packaging;
    if (!packaging?.manifest || !book.spine) return null;
    try {
      const spineHrefs: string[] = [];
      book.spine.each((section: { href?: string }) => {
        if (section.href) spineHrefs.push(section.href);
      });
      this.packageIndex = new PackageIndex(
        packageModelFromEpubJs({
          opfPath: book.container?.packagePath ?? '',
          manifest: packaging.manifest,
          spineHrefs,
          navPath: packaging.navPath || undefined,
          ncxPath: packaging.ncxPath || undefined,
        }),
      );
      return this.packageIndex;
    } catch {
      return null;
    }
  }

  /**
   * Map an href epub.js cannot find (nav-relative, differently encoded or
   * cased — see @lib/epub/structure) onto its spine href. CFIs, spine
   * indices and hrefs epub.js already resolves pass through unchanged.
   */
  private resolveTarget(target: string): string {
    if (!target || typeof target !== 'string' || target.startsWith('epubcfi(')) return target;
    const book = bookInternals(this.deps.book);
    try {
      if (!book.spine || book.spine.get(target)) return target;
    } catch {
      /* fall through to resolution */
    }
    const index = this.getPackageIndex();
    if (!index) return target;
    const { navPath, ncxPath } = index.model;
    return resolveTocHref(target, { index, tocPath: navPath ?? ncxPath, order: 'stored' }) ?? target;
  }

  anchorAt(sectionHref: string, cfi: string, fragments: readonly string[]): string | null {
    if (!cfi || fragments.length === 0) return null;
    const position = tryParseCfiPoint(cfi);
    if (!position) return null;
    const file = splitFragment(sectionHref)[0];
    let contents: Contents | undefined;
    try {
      contents = (internals(this.deps.rendition).getContents() || []).find(
        (c) => c?.document && splitFragment(this.sectionHrefOf(c))[0] === file,
      );
    } catch {
      return null;
    }
    if (!contents) return null;

    // Runs on every relocation: the position is parsed once, each anchor once per render.
    const comparator = new CfiComparator();
    let best: { fragment: string; point: ParsedCfiPoint } | null = null;
    for (const fragment of fragments) {
      const el = findAnchor(contents.document, fragment);
      if (!el) continue;
      const point = this.anchorPoint(contents, el);
      if (!point) continue;
      // An ancestor CFI sorts before its descendants, so a heading whose
      // text starts the page counts as reached.
      if (comparator.compare(point, position) > 0) continue;
      if (!best || comparator.compare(point, best.point) > 0) best = { fragment, point };
    }
    return best?.fragment ?? null;
  }

  /**
   * Where an anchor stands. Kept per element: a book in one file has hundreds
   * of anchors, and nothing the reader adds to a page moves them.
   */
  private anchorPoint(contents: Contents, el: Element): ParsedCfiPoint | null {
    let point = this.anchorPoints.get(el);
    if (point === undefined) {
      try {
        point = tryParseCfiPoint(contents.cfiFromNode(el));
      } catch {
        point = null; // an unparsable CFI cannot win
      }
      this.anchorPoints.set(el, point);
    }
    return point;
  }

  resolveSection(cfiOrHref: string): ResolvedSection | null {
    try {
      const spine = bookInternals(this.deps.book).spine;
      const item = spine.get(cfiOrHref);
      if (!item) return null;
      return {
        href: item.href ?? '',
        index: item.index ?? spine.items?.indexOf(item) ?? -1,
        label: item.label,
      };
    } catch {
      return null;
    }
  }

  /**
   * Nav-based section label for a CFI or href (ReadingHistoryPanel): the
   * resolved TOC first, then a spine-index scan of the navigation, then a
   * `Chapter N` fallback.
   */
  getNavLabel(cfiOrHref: string): string | null {
    const book = bookInternals(this.deps.book);
    let section;
    try {
      section = book.spine.get(cfiOrHref);
    } catch {
      return null;
    }
    if (!section) return null;

    if (section.href) {
      // The RESOLVED TOC: epub.js's navigation.get() is keyed by hrefs as it
      // reads them, which miss where a nav document writes them its own way.
      const sectionFile = splitFragment(section.href)[0];
      const navItem =
        this.navItemByFile().get(sectionFile) ??
        book.navigation?.get(section.href);
      if (navItem?.label && navItem.label.trim() !== 'Chapter') {
        return navItem.label.trim();
      }
    }

    const spinePos = section.index ?? book.spine.items?.indexOf(section) ?? -1;

    // Try to find nav item by checking all nav items for matching spine index
    // This handles cases where href lookup fails or is mismatched
    if (spinePos >= 0 && book.navigation) {
      const foundLabel = this.navLabelsBySpineIndex(book).get(spinePos);
      if (foundLabel && foundLabel.trim() !== 'Chapter') {
        return foundLabel.trim();
      }
    }

    if (spinePos < 0) return null;
    const label = `Chapter ${spinePos + 1}`;
    const script = chineseScriptOf(this.getLanguage(), flattenToc(this.getToc()).map((i) => i.label));
    return script ? chineseStandInTitle(label, script) : label;
  }

  /** Asked once per session of the reading history, so the TOC is walked once per TOC instead. */
  private navItemByFile(): ReadonlyMap<string, NavigationItem> {
    const toc = this.getToc();
    if (this.navByFile?.toc !== toc) {
      const items = new Map<string, NavigationItem>();
      for (const item of flattenToc(toc)) {
        if (item.unresolved || !item.href) continue;
        const file = splitFragment(item.href)[0];
        if (!items.has(file)) items.set(file, item);
      }
      this.navByFile = { toc, items };
    }
    return this.navByFile.items;
  }

  /** Labels of the raw navigation by the spine index each href resolves to; the last entry of a section wins. */
  private navLabelsBySpineIndex(book: BookInternals): ReadonlyMap<number, string | undefined> {
    const { navigation } = book;
    if (this.navByIndex?.navigation !== navigation) {
      const labels = new Map<number, string | undefined>();
      // Upstream annotates forEach's callback as `(item) => {}` (an object
      // return type), so a void callback is not assignable — one local cast.
      const forEach = navigation.forEach.bind(navigation) as unknown as (
        fn: (item: { href?: string; label?: string }) => void,
      ) => void;
      forEach((item) => {
        const itemHref = item.href ? item.href.split('#')[0] : null;
        const itemSection = itemHref ? book.spine.get(itemHref) : null;
        if (itemSection && itemSection.index !== undefined) labels.set(itemSection.index, item.label);
      });
      this.navByIndex = { navigation, labels };
    }
    return this.navByIndex.labels;
  }

  /**
   * How a section reads from its start, or from the anchor in `href`, without
   * rendering it (used by useSmartTOC): enough lines to tell what it is, not
   * necessarily its whole text.
   */
  async loadSectionText(href: string): Promise<string> {
    const [file, fragment] = splitFragment(this.resolveTarget(href));
    const contentOrDoc: unknown = await this.loadTextSource(file);
    let doc: Document | null = null;

    if (typeof contentOrDoc === 'string') {
      doc = new DOMParser().parseFromString(contentOrDoc, 'text/html');
    } else if (contentOrDoc && typeof contentOrDoc === 'object') {
      doc = contentOrDoc as Document;
    }

    const root = doc?.body ?? doc?.documentElement;
    if (!doc || !root) return '';
    const anchor = fragment ? findAnchor(doc, fragment) : null;
    // innerText keeps line breaks only for a laid-out document. A section the
    // book merely parsed runs its heading into the first paragraph, so its
    // opening blocks are read one per line instead.
    // The whole text is read only where needed: with an anchor per TOC entry,
    // one file can be asked about hundreds of times.
    if (!anchor) {
      const laidOut = root.innerText;
      if (laidOut && laidOut !== root.textContent) return laidOut;
    }
    return (
      collectTextBlocks(root, { from: anchor }).map((block) => block.text).filter(Boolean).join('\n') ||
      (root.textContent ?? '')
    );
  }

  /** One unzip and parse for the run of TOC entries that point into the same file. */
  private async loadTextSource(file: string): Promise<unknown> {
    if (this.textSource?.file !== file) {
      this.dropTextSource();
      this.textSource = { file, content: Promise.resolve(this.deps.book.load(file)) };
    }
    const source = this.textSource;
    clearTimeout(source.expiry);
    try {
      return await source.content;
    } catch (e) {
      if (this.textSource === source) this.textSource = undefined; // ask again next time
      throw e;
    } finally {
      clearTimeout(source.expiry);
      source.expiry = setTimeout(() => {
        if (this.textSource === source) this.textSource = undefined;
      }, TEXT_SOURCE_IDLE_MS);
    }
  }

  private dropTextSource(): void {
    clearTimeout(this.textSource?.expiry);
    this.textSource = undefined;
  }

  // --- metadata ------------------------------------------------------------

  getLanguage(): string | undefined {
    // `packaging` is undefined until the book opens — runtime guard stays.
    const lang = this.deps.book?.packaging?.metadata?.language;
    return lang && typeof lang === 'string' ? lang : undefined;
  }

  // --- selection ------------------------------------------------------------

  /** Programmatic block selection (the audio-bookmark triage path). */
  selectRange(cfiRange: string): void {
    try {
      const range = this.getRenderedRange(cfiRange);
      const win = internals(this.deps.rendition).manager?.getContents()?.[0]?.window;
      if (win && range) {
        // Tell the selection bridge this mutation is app-driven so it does not
        // morph the audio-triage pill into the annotation toolbar.
        markProgrammaticSelection(win);
        win.getSelection()?.removeAllRanges();
        win.getSelection()?.addRange(range);
      }
    } catch (e) {
      logger.warn('selectRange failed', e);
    }
  }

  clearSelection(): void {
    try {
      const iframe = this.deps.container.querySelector('iframe');
      if (iframe && iframe.contentWindow) {
        // NOTE: deliberately NOT marked programmatic. clearSelection only
        // collapses the selection, and the bridge already no-ops on a collapsed
        // selectionchange. Arming the flag here (on every popover dismiss) would
        // instead suppress a legitimate user re-selection landing within the
        // flag window — the "highlighting doesn't open the compass"
        // symptom. Only selectRange, which creates a real
        // selection via addRange, needs suppression.
        iframe.contentWindow.getSelection()?.removeAllRanges();
      }
    } catch {
      /* iframe may be mid-teardown */
    }
  }

  // --- internals ------------------------------------------------------------

  private emit(e: ReaderEngineEvent): void {
    this.listeners.forEach((listener) => {
      try {
        listener(e);
      } catch (err) {
        logger.warn('engine listener failed', err);
      }
    });
  }

  private iframeOffset(): { top: number; left: number } {
    const iframe = this.getOverlayContainer()?.querySelector('iframe');
    return { top: iframe?.offsetTop || 0, left: iframe?.offsetLeft || 0 };
  }

  /** Spine href of a rendered view (best effort; '' when unknown). */
  private sectionHrefOf(contents: Contents): string {
    try {
      return bookInternals(this.deps.book).spine?.get?.(contents?.sectionIndex)?.href ?? '';
    } catch {
      return '';
    }
  }

  private toContentView(contents: Contents): ContentView {
    const iframe = contents?.window?.frameElement as HTMLIFrameElement | null;
    return {
      sectionHref: this.sectionHrefOf(contents),
      document: contents.document,
      window: contents.window,
      // Measured when asked for: it forces a layout of the page, and most
      // readers of a view (every relocation and section render) do not need it.
      get iframeOffset() {
        return {
          top: iframe?.offsetTop || 0,
          left: iframe?.offsetLeft || 0,
        };
      },
      cfiFromRange: (range: Range) => contents.cfiFromRange(range),
    };
  }

  /**
   * What percentages are estimated from while the registry is generated.
   * Without it, sections are taken to be equally long.
   */
  setSectionLengths(lengths: SectionLengths): void {
    this.sectionLengths = lengths;
  }

  /**
   * Whether epub.js cannot place a position yet. It answers 0 rather than
   * nothing until it has gone through every section of the book.
   */
  private registryIsPartial(): boolean {
    return bookInternals(this.deps.book).locations.total === 0 && !this.locationsAreReady;
  }

  /**
   * Whether the end of the book is on screen. In the scrolled layout epub.js
   * counts whole screens and rounds up, which puts the end up to two screens
   * early, so there it also takes the scroll position: nothing but the blank
   * space under the text may be left below the screen.
   */
  private isAtEnd(location: Location): boolean {
    if (!location.atEnd) return false;
    const { manager, settings } = internals(this.deps.rendition);
    const container = manager?.container;
    if (!container || !String(settings?.flow ?? '').startsWith('scrolled')) return true;
    return container.scrollHeight - container.scrollTop - container.clientHeight <= BOTTOM_SPACER_PX;
  }

  private toEngineLocation(location: Location): EngineLocation {
    // A position is where its page STARTS, and the last page starts short of
    // the end — far short, in a short book. Read to its last line, one of
    // those stayed at 70 or 80% and was never marked read.
    const atEnd = this.isAtEnd(location);
    let percentage = 0;
    let isEstimate = false;
    try {
      isEstimate = !atEnd && this.registryIsPartial();
      if (atEnd) {
        percentage = 1;
      } else if (isEstimate) {
        percentage = estimatePercentage(bookInternals(this.deps.book).spine.spineItems ?? [], this.sectionLengths, {
          sectionIndex: location.start.index,
          displayed: location.start.displayed,
        });
      } else {
        percentage = this.deps.book.locations.percentageFromCfi(location.start.cfi) ?? 0;
      }
    } catch {
      // ignore — registry may not be generated yet
    }
    return {
      startCfi: location.start.cfi,
      endCfi: location.end?.cfi ?? location.start.cfi,
      sectionHref: location.start.href,
      percentage,
      ...(isEstimate ? { percentageIsEstimate: true } : {}),
      atStart: !!location.atStart,
      atEnd,
      displayed: location.start.displayed,
    };
  }

  private wireRenditionEvents(): void {
    const rendition = this.deps.rendition;

    const on = (event: string, handler: (...args: unknown[]) => void) => {
      try {
        rendition.on(event, handler);
        this.detachFns.push(() => rendition.off?.(event, handler));
      } catch (e) {
        logger.warn(`failed to wire '${event}'`, e);
      }
    };

    on('relocated', (location) => {
      this.emit({ type: 'relocated', location: this.toEngineLocation(location as Location) });
    });

    on('selected', (cfiRange, contents) => {
      const range = this.getRenderedRange(cfiRange as string);
      if (!range) return; // epub.js 'selected' with no live range is dropped
      const view = contents as Contents | undefined;
      this.emit({
        type: 'selected',
        cfiRange: cfiRange as string,
        range,
        view: view && view.document ? this.toContentView(view) : null,
      });
    });

    on('click', (event) => {
      this.emit({ type: 'click', event: event as MouseEvent });
    });

    // The forwarded iframe keydown stream (consumed by the reader keyboard shortcuts).
    on('keydown', (event) => {
      this.emit({ type: 'keydown', event: event as KeyboardEvent });
    });

    on('resized', () => {
      this.emit({ type: 'resized' });
    });

    // Section teardown (EVENTS.RENDITION.REMOVED — the default manager
    // destroys the outgoing view on display/clear). Without this the
    // content-processor seam cannot learn a section died, so its per-section
    // state (and the detached document behind it) would accumulate per chapter
    // visited — every preference refresh would then re-walk dead DOMs.
    on('removed', (section) => {
      const href = (section as { href?: string } | undefined)?.href;
      if (typeof href === 'string' && href) {
        this.emit({ type: 'contentDestroyed', sectionHref: href });
      }
    });

    // Per-section content pipeline: emit contentRendered and set the
    // accessible iframe title (the C7 SR contract: every reader iframe is
    // named for screen readers at content render).
    try {
      rendition.hooks?.content?.register?.((contents: Contents) => {
        if (!contents?.document) return;
        // Runs before epub.js moves to the position it was asked to show.
        installSidewaysMoveTo(internals(rendition).manager);
        try {
          const iframe = contents.window?.frameElement as HTMLIFrameElement | null;
          if (iframe && !iframe.getAttribute('title')) {
            const title = this.deps.book?.packaging?.metadata?.title;
            iframe.setAttribute('title', typeof title === 'string' && title ? title : 'Book content');
          }
        } catch {
          /* best effort */
        }
        // A section that does not say what language it is in is drawn with the
        // system locale's Han glyphs — Japanese or Simplified shapes in a
        // Traditional book. The package knows; an attribute moves no CFI.
        const root = contents.document.documentElement;
        if (root && !root.getAttribute('lang') && !contents.document.body?.getAttribute('lang')) {
          const lang = chineseLanguageTag(this.getLanguage());
          if (lang) root.setAttribute('lang', lang);
        }
        this.emit({ type: 'contentRendered', view: this.toContentView(contents) });
      });
    } catch (e) {
      logger.warn('failed to register content hook', e);
    }
  }
}
