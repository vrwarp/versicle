/**
 * `EpubJsEngine` unit suite — the C7 port over a duck-typed book/rendition
 * pair.
 *
 * The engine is the reader's only epub.js adapter, and almost every method is
 * a guard around an upstream call that is typed more optimistically than it
 * behaves (`location` before the first display, `spine` deleted at destroy,
 * `navigation` undefined until it loads, `getContents()` returning an array
 * where the types say one). Those guards are the behavior worth pinning, so
 * the fakes here deliberately reproduce the awkward runtime shapes rather
 * than the declared ones.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Book, Contents, Rendition } from 'epubjs';
import JSZip from 'jszip';
import type { ReaderEngineEvent } from './ReaderEngine';
import type { NavigationItem } from '~types/book';
import { generateEpubCfi } from '@kernel/cfi';
import { EpubJsEngine, createEpubJsBook , destroyEpubJsBook } from './EpubJsEngine';

const ePubFactory = vi.fn(() => ({ mocked: true }));
/** epub.js's own Contents, as far as the paging axis goes: it reads <html> only. */
const FakeContents = vi.hoisted(
  () =>
    class {
      document: Document;
      window: Window;
      constructor(modes: { html: string; body: string }) {
        const doc = document.implementation.createHTMLDocument('c');
        const computed = new Map<Element, { writingMode: string }>([
          [doc.documentElement, { writingMode: modes.html }],
          [doc.body, { writingMode: modes.body }],
        ]);
        this.document = doc;
        this.window = { getComputedStyle: (el: Element) => computed.get(el) } as unknown as Window;
      }
      writingMode(mode?: string): string {
        const root = this.window.getComputedStyle(this.document.documentElement);
        if (mode) root.writingMode = mode;
        return root.writingMode;
      }
    },
);
vi.mock('epubjs', () => ({
  default: Object.assign((...args: unknown[]) => ePubFactory(...(args as [])), { Contents: FakeContents }),
}));

// ── fakes ──────────────────────────────────────────────────────────────────

type Handlers = Record<string, Array<(...args: unknown[]) => void>>;

interface FakeRendition {
  handlers: Handlers;
  contentHooks: Array<(c: Contents) => void>;
  offCalls: string[];
  fire(event: string, ...args: unknown[]): void;
  [key: string]: unknown;
}

const makeRendition = (over: Record<string, unknown> = {}): FakeRendition => {
  const handlers: Handlers = {};
  const contentHooks: Array<(c: Contents) => void> = [];
  const offCalls: string[] = [];
  const r: FakeRendition = {
    handlers,
    contentHooks,
    offCalls,
    annotations: { add: vi.fn(), remove: vi.fn() },
    views: () => [],
    display: vi.fn(async () => undefined),
    next: vi.fn(async () => undefined),
    prev: vi.fn(async () => undefined),
    location: undefined,
    getRange: vi.fn(() => null),
    getContents: () => [],
    manager: { container: null, getContents: () => [] },
    hooks: {
      content: {
        register: (fn: (c: Contents) => void) => contentHooks.push(fn),
      },
    },
    on: (event: string, handler: (...a: unknown[]) => void) => {
      (handlers[event] ??= []).push(handler);
    },
    off: (event: string) => {
      offCalls.push(event);
    },
    fire: (event, ...args) => {
      for (const h of handlers[event] ?? []) h(...args);
    },
    ...over,
  };
  return r;
};

const makeBook = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  navigation: { toc: [], get: () => undefined, forEach: () => undefined },
  spine: { get: () => undefined, items: [] },
  locations: {
    length: () => 0,
    percentageFromCfi: () => 0,
    cfiFromPercentage: () => '',
  },
  load: async () => '',
  packaging: { metadata: {} },
  getRange: async () => null,
  ...over,
});

interface Built {
  engine: EpubJsEngine;
  rendition: FakeRendition;
  book: Record<string, unknown>;
  container: HTMLElement;
  events: ReaderEngineEvent[];
  resolveLocations: () => void;
}

const build = (
  opts: { book?: Record<string, unknown>; rendition?: Record<string, unknown> } = {}
): Built => {
  const rendition = makeRendition(opts.rendition);
  const book = makeBook(opts.book);
  const container = document.createElement('div');
  let resolveLocations!: () => void;
  const locationsReady = new Promise<void>((r) => {
    resolveLocations = r;
  });
  const engine = new EpubJsEngine({
    book: book as unknown as Book,
    rendition: rendition as unknown as Rendition,
    container,
    locationsReady,
  });
  const events: ReaderEngineEvent[] = [];
  engine.subscribe((e) => events.push(e));
  return { engine, rendition, book, container, events, resolveLocations };
};

const locationAt = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  start: { cfi: 'epubcfi(/6/2!/4/2/1:0)', href: 'ch1.xhtml', displayed: { page: 1, total: 10 } },
  end: { cfi: 'epubcfi(/6/2!/4/2/1:40)' },
  atStart: false,
  atEnd: false,
  ...over,
});

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  ePubFactory.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createEpubJsBook', () => {
  it('is the one runtime entry into epub.js book construction', () => {
    const data = new ArrayBuffer(8);

    const book = createEpubJsBook(data);

    expect(ePubFactory).toHaveBeenCalledWith(data);
    expect(book).toEqual({ mocked: true });
  });

  it('passes a Blob through unwidened', () => {
    const blob = new Blob(['x']);

    createEpubJsBook(blob);

    expect(ePubFactory).toHaveBeenCalledWith(blob);
  });
});

describe('EpubJsEngine — lifecycle', () => {
  it('starts ready and exposes a highlight manager', () => {
    const { engine } = build();

    expect(engine.status).toBe('ready');
    expect(engine.highlights).toBeDefined();
  });

  it('goes idle on destroy and detaches every wired rendition event', () => {
    const { engine, rendition } = build();

    engine.destroy();

    expect(engine.status).toBe('idle');
    expect(new Set(rendition.offCalls)).toEqual(
      new Set(['relocated', 'selected', 'click', 'keydown', 'resized', 'removed'])
    );
  });

  it('is idempotent — a second destroy detaches nothing further', () => {
    const { engine, rendition } = build();

    engine.destroy();
    const after = rendition.offCalls.length;
    engine.destroy();

    expect(rendition.offCalls).toHaveLength(after);
  });

  it('survives a detach that throws (rendition already torn down)', () => {
    const { engine } = build({
      rendition: {
        off: () => {
          throw new Error('already gone');
        },
      },
    });

    expect(() => engine.destroy()).not.toThrow();
    expect(engine.status).toBe('idle');
  });

  it('stops notifying subscribers after destroy', () => {
    const { engine, rendition, events } = build();

    engine.destroy();
    rendition.fire('resized');

    expect(events).toEqual([]);
  });

  it('warns instead of throwing when a rendition refuses subscription', () => {
    expect(() =>
      build({
        rendition: {
          on: () => {
            throw new Error('no events here');
          },
        },
      })
    ).not.toThrow();
  });
});

describe('EpubJsEngine — the locations facade', () => {
  it('is not ready until the registry promise settles, then announces once', async () => {
    const { engine, events, resolveLocations } = build();

    expect(engine.locations.ready).toBe(false);

    resolveLocations();
    await engine.locations.whenReady();

    expect(engine.locations.ready).toBe(true);
    expect(events).toEqual([{ type: 'locationsReady' }]);
  });

  it('stays silent when the registry lands AFTER destroy', async () => {
    const { engine, events, resolveLocations } = build();

    engine.destroy();
    resolveLocations();
    await engine.locations.whenReady();

    expect(events).toEqual([]);
    expect(engine.locations.ready).toBe(false);
  });

  it('forwards length / percentageFromCfi / cfiFromPercentage to the book', () => {
    const { engine } = build({
      book: {
        locations: {
          length: () => 120,
          percentageFromCfi: (cfi: string) => (cfi === 'here' ? 0.42 : 0),
          cfiFromPercentage: (p: number) => `cfi@${p}`,
        },
      },
    });

    expect(engine.locations.length()).toBe(120);
    expect(engine.locations.percentageFromCfi('here')).toBe(0.42);
    expect(engine.locations.cfiFromPercentage(0.5)).toBe('cfi@0.5');
  });

  it('substitutes empty answers when the registry is not generated yet', () => {
    const boom = () => {
      throw new Error('locations not generated');
    };
    const { engine } = build({
      book: {
        locations: { length: boom, percentageFromCfi: boom, cfiFromPercentage: boom },
      },
    });

    expect(engine.locations.length()).toBe(0);
    expect(engine.locations.percentageFromCfi('x')).toBe(0);
    expect(engine.locations.cfiFromPercentage(0.5)).toBe('');
  });

  it('substitutes empty answers when the registry returns nullish', () => {
    const { engine } = build({
      book: {
        locations: {
          length: () => undefined,
          percentageFromCfi: () => undefined,
          cfiFromPercentage: () => undefined,
        },
      },
    });

    expect(engine.locations.length()).toBe(0);
    expect(engine.locations.percentageFromCfi('x')).toBe(0);
    expect(engine.locations.cfiFromPercentage(0.5)).toBe('');
  });
});

/**
 * epub.js fills its registry section by section but sets `total`, which every
 * answer is divided by, only after the last one. Driven over the REAL epub.js:
 * the half-built state is its own.
 */
describe('regression: a position is not 0% while the registry is being generated', () => {
  /** Section texts of very different lengths, in characters. */
  const LENGTHS = [40, 9_000, 1_500, 30_000, 400, 12_000];

  const openBook = async () => {
    const { default: epub } = await vi.importActual<{ default: (data: ArrayBuffer, options: object) => Book }>('epubjs');
    const zip = new JSZip();
    zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    const each = (render: (i: number) => string) => LENGTHS.map((_, i) => render(i)).join('');
    zip.file(
      'content.opf',
      `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata>` +
        `<manifest>${each((i) => `<item id="s${i}" href="s${i}.xhtml" media-type="application/xhtml+xml"/>`)}</manifest><spine>${each((i) => `<itemref idref="s${i}"/>`)}</spine></package>`,
    );
    LENGTHS.forEach((length, i) => {
      const paragraphs = Array.from({ length: Math.ceil(length / 200) }, () => `<p>${'word '.repeat(40)}</p>`).join('');
      zip.file(`s${i}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>s</title></head><body>${paragraphs}</body></html>`);
    });
    const book = epub(await zip.generateAsync({ type: 'arraybuffer' }), { replacements: 'none' });
    await book.ready;
    (book.locations as unknown as { pause: number }).pause = 1;
    return book;
  };

  /** The engine showing the first page of a section. */
  const engineAt = (book: Book) => {
    const rendition = makeRendition();
    const engine = new EpubJsEngine({
      book,
      rendition: rendition as unknown as Rendition,
      container: document.createElement('div'),
      locationsReady: new Promise<void>(() => {}),
    });
    const showing = (index: number) => {
      const start = { index, href: `s${index}.xhtml`, cfi: `epubcfi(/6/${2 * index + 2}!/4/2/1:0)`, displayed: { page: 1, total: 4 } };
      rendition.location = locationAt({ start });
      return engine.currentLocation()!;
    };
    return { engine, showing };
  };

  it('estimates it from the section lengths, and is close', async () => {
    const book = await openBook();
    const { engine, showing } = engineAt(book);
    engine.setSectionLengths(new Map(LENGTHS.map((length, i) => [`s${i}.xhtml`, length])));

    const generating = book.locations.generate(1000);
    await vi.waitFor(() => { expect(book.locations.length()).toBeGreaterThan(0); });
    // What epub.js itself says now, and how large the registry already looks.
    expect(book.locations.percentageFromCfi('epubcfi(/6/8!/4/2/1:0)')).toBe(0);
    expect(engine.locations.length()).toBe(0);
    const estimates = LENGTHS.map((_, i) => showing(i));

    await generating;
    const exact = LENGTHS.map((_, i) => showing(i));
    expect(engine.locations.length()).toBe(book.locations.length());

    expect(estimates[0].percentage).toBe(0);
    estimates.forEach((estimate, i) => {
      expect(estimate.percentageIsEstimate).toBe(true);
      expect(exact[i].percentageIsEstimate).toBeUndefined();
      expect(Math.abs(estimate.percentage - exact[i].percentage)).toBeLessThan(0.03);
    });
    book.destroy();
  });

  it('goes by the number of sections when their lengths are not known', async () => {
    const book = await openBook();
    const { showing } = engineAt(book);
    expect(showing(3)).toMatchObject({ percentage: 0.5, percentageIsEstimate: true });
    book.destroy();
  });

  it('believes a complete registry of a single location', async () => {
    const { engine, resolveLocations } = build({
      rendition: { location: locationAt() },
      book: { locations: { total: 0, length: () => 1, percentageFromCfi: () => 0, cfiFromPercentage: () => '' } },
    });
    expect(engine.locations.length()).toBe(0);
    resolveLocations();
    await engine.locations.whenReady();
    expect(engine.locations.length()).toBe(1);
    expect(engine.currentLocation()?.percentageIsEstimate).toBeUndefined();
  });
});

describe('EpubJsEngine — navigation', () => {
  it('delegates display/next/prev and always yields a promise', async () => {
    const { engine, rendition } = build({
      rendition: { display: vi.fn(() => undefined), next: vi.fn(() => undefined), prev: vi.fn(() => undefined) },
    });

    await expect(engine.display('ch2.xhtml')).resolves.toBeUndefined();
    await expect(engine.next()).resolves.toBeUndefined();
    await expect(engine.prev()).resolves.toBeUndefined();

    expect(rendition.display).toHaveBeenCalledWith('ch2.xhtml');
    expect(rendition.next).toHaveBeenCalled();
    expect(rendition.prev).toHaveBeenCalled();
  });
});

describe('EpubJsEngine — currentLocation', () => {
  it('is null before the first display resolves', () => {
    expect(build().engine.currentLocation()).toBeNull();
  });

  it('is null for a location with no start', () => {
    const { engine } = build({ rendition: { location: { end: { cfi: 'x' } } } });

    expect(engine.currentLocation()).toBeNull();
  });

  it('projects the epub.js location onto the port shape', () => {
    const { engine } = build({
      rendition: { location: locationAt({ atStart: true, atEnd: false }) },
      book: { locations: { percentageFromCfi: () => 0.25, length: () => 1, cfiFromPercentage: () => '' } },
    });

    expect(engine.currentLocation()).toEqual({
      startCfi: 'epubcfi(/6/2!/4/2/1:0)',
      endCfi: 'epubcfi(/6/2!/4/2/1:40)',
      sectionHref: 'ch1.xhtml',
      percentage: 0.25,
      atStart: true,
      atEnd: false,
      displayed: { page: 1, total: 10 },
    });
  });

  it('falls back to the start CFI when the location has no end', () => {
    const { engine } = build({ rendition: { location: locationAt({ end: undefined }) } });

    expect(engine.currentLocation()?.endCfi).toBe('epubcfi(/6/2!/4/2/1:0)');
  });

  it('reports 0% rather than failing when the registry is not generated', () => {
    const { engine } = build({
      rendition: { location: locationAt() },
      book: {
        locations: {
          percentageFromCfi: () => {
            throw new Error('no registry');
          },
          length: () => 0,
          cfiFromPercentage: () => '',
        },
      },
    });

    expect(engine.currentLocation()?.percentage).toBe(0);
  });

  describe('regression: the last page of a book is its end', () => {
    const locations = { percentageFromCfi: () => 0.67, length: () => 4, cfiFromPercentage: () => '' };

    it('is 100%, not the position the page starts at', () => {
      const { engine } = build({ rendition: { location: locationAt({ atEnd: true }) }, book: { locations } });

      expect(engine.currentLocation()).toMatchObject({ percentage: 1, atEnd: true });
    });

    it('is known before the registry is generated', () => {
      const { engine } = build({
        rendition: { location: locationAt({ atEnd: true }) },
        book: { locations: { ...locations, total: 0 } },
      });

      expect(engine.currentLocation()?.percentage).toBe(1);
      expect(engine.currentLocation()?.percentageIsEstimate).toBeUndefined();
    });

    it('in the scrolled layout it is reached when the text is scrolled to its end', () => {
      // epub.js already says "at the end" here: it rounds up to whole screens.
      const container = { scrollHeight: 2000, clientHeight: 600, scrollTop: 900 };
      const { engine } = build({
        rendition: {
          location: locationAt({ atEnd: true }),
          settings: { flow: 'scrolled-doc' },
          manager: { container },
        },
        book: { locations },
      });

      expect(engine.currentLocation()).toMatchObject({ percentage: 0.67, atEnd: false });
      container.scrollTop = 1250; // only the 150px spacer is left below
      expect(engine.currentLocation()).toMatchObject({ percentage: 1, atEnd: true });
    });
  });

  it('coerces the boundary flags to real booleans', () => {
    const { engine } = build({
      rendition: { location: locationAt({ atStart: undefined, atEnd: 1 }) },
    });

    expect(engine.currentLocation()).toMatchObject({ atStart: false, atEnd: true });
  });
});

describe('EpubJsEngine — subscribe / emit', () => {
  it('the returned handle unsubscribes exactly that listener', () => {
    const { engine, rendition } = build();
    const a: ReaderEngineEvent[] = [];
    const b: ReaderEngineEvent[] = [];
    const offA = engine.subscribe((e) => a.push(e));
    engine.subscribe((e) => b.push(e));

    offA();
    rendition.fire('resized');

    expect(a).toEqual([]);
    expect(b).toEqual([{ type: 'resized' }]);
  });

  it('one throwing listener does not starve the others', () => {
    const { engine, rendition } = build();
    const seen: ReaderEngineEvent[] = [];
    engine.subscribe(() => {
      throw new Error('bad subscriber');
    });
    engine.subscribe((e) => seen.push(e));

    rendition.fire('resized');

    expect(seen).toEqual([{ type: 'resized' }]);
  });
});

describe('EpubJsEngine — geometry', () => {
  const makeRange = (rects: DOMRect[] = [{} as DOMRect]): Range =>
    ({ getClientRects: () => rects as unknown as DOMRectList }) as unknown as Range;

  it('getRange resolves through the book', async () => {
    const range = makeRange();
    const { engine } = build({ book: { getRange: async () => range } });

    await expect(engine.getRange('cfi')).resolves.toBe(range);
  });

  it('getRange is null after destroy — the book may already be gone', async () => {
    const { engine } = build({ book: { getRange: async () => makeRange() } });

    engine.destroy();

    await expect(engine.getRange('cfi')).resolves.toBeNull();
  });

  it('getRange is null once epub.js has deleted the spine', async () => {
    const { engine } = build({ book: { spine: undefined, getRange: async () => makeRange() } });

    await expect(engine.getRange('cfi')).resolves.toBeNull();
  });

  it('getRange swallows a rejecting lookup', async () => {
    const { engine } = build({
      book: {
        getRange: async () => {
          throw new Error('bad cfi');
        },
      },
    });

    await expect(engine.getRange('cfi')).resolves.toBeNull();
  });

  it('getRange normalizes an undefined result to null', async () => {
    const { engine } = build({ book: { getRange: async () => undefined } });

    await expect(engine.getRange('cfi')).resolves.toBeNull();
  });

  it('getRenderedRange delegates to the rendition and normalizes/absorbs failure', () => {
    const range = makeRange();
    const ok = build({ rendition: { getRange: () => range } });
    const nullish = build({ rendition: { getRange: () => undefined } });
    const throwing = build({
      rendition: {
        getRange: () => {
          throw new Error('offscreen');
        },
      },
    });

    expect(ok.engine.getRenderedRange('cfi')).toBe(range);
    expect(nullish.engine.getRenderedRange('cfi')).toBeNull();
    expect(throwing.engine.getRenderedRange('cfi')).toBeNull();
  });

  it('getRangeRects returns the rects plus the iframe offset', () => {
    const iframe = document.createElement('iframe');
    Object.defineProperty(iframe, 'offsetTop', { value: 30 });
    Object.defineProperty(iframe, 'offsetLeft', { value: 12 });
    const overlay = document.createElement('div');
    overlay.appendChild(iframe);
    const rects = [{} as DOMRect];
    const { engine } = build({
      rendition: { getRange: () => makeRange(rects), manager: { container: overlay } },
    });

    expect(engine.getRangeRects('cfi')).toEqual({
      rects,
      iframeOffset: { top: 30, left: 12 },
    });
  });

  it('getRangeRects is null when the range is not rendered', () => {
    const { engine } = build({ rendition: { getRange: () => null } });

    expect(engine.getRangeRects('cfi')).toBeNull();
  });

  it('getRangeRects is null for an EMPTY rect list', () => {
    const { engine } = build({ rendition: { getRange: () => makeRange([]) } });

    expect(engine.getRangeRects('cfi')).toBeNull();
  });

  it('getRangeRects is null when measuring throws', () => {
    const range = {
      getClientRects: () => {
        throw new Error('detached');
      },
    } as unknown as Range;
    const { engine } = build({ rendition: { getRange: () => range } });

    expect(engine.getRangeRects('cfi')).toBeNull();
  });

  it('reports a zero offset when the overlay holds no iframe', () => {
    const overlay = document.createElement('div');
    const { engine } = build({
      rendition: { getRange: () => makeRange(), manager: { container: overlay } },
    });

    expect(engine.getRangeRects('cfi')?.iframeOffset).toEqual({ top: 0, left: 0 });
  });

  it('getOverlayContainer exposes the manager container, or null', () => {
    const overlay = document.createElement('div');

    expect(build({ rendition: { manager: { container: overlay } } }).engine.getOverlayContainer()).toBe(
      overlay
    );
    expect(build({ rendition: { manager: undefined } }).engine.getOverlayContainer()).toBeNull();
    expect(build({ rendition: { manager: { container: null } } }).engine.getOverlayContainer()).toBeNull();
  });
});

describe('EpubJsEngine — content views', () => {
  const makeContents = (over: Record<string, unknown> = {}): Contents =>
    ({
      document: document.implementation.createHTMLDocument('c'),
      window: { frameElement: null },
      sectionIndex: 0,
      cfiFromRange: (r: Range) => `cfi-for-${(r as unknown as { id: string }).id}`,
      ...over,
    }) as unknown as Contents;

  it('projects each live content into the port shape', () => {
    const contents = makeContents();
    const { engine } = build({
      rendition: { getContents: () => [contents] },
      book: { spine: { get: (i: number) => ({ href: `ch${i}.xhtml` }), items: [] } },
    });

    const views = engine.getContentViews();

    expect(views).toHaveLength(1);
    expect(views[0].sectionHref).toBe('ch0.xhtml');
    expect(views[0].document).toBe(contents.document);
    expect(views[0].cfiFromRange({ id: 'r1' } as unknown as Range)).toBe('cfi-for-r1');
  });

  it('drops entries with no document (a view mid-teardown)', () => {
    const { engine } = build({
      rendition: { getContents: () => [null, { document: null }, makeContents()] },
    });

    expect(engine.getContentViews()).toHaveLength(1);
  });

  it('is an empty list when the manager is gone', () => {
    const { engine } = build({
      rendition: {
        getContents: () => {
          throw new Error('no manager');
        },
      },
    });

    expect(engine.getContentViews()).toEqual([]);
  });

  it('is an empty list when getContents returns nothing at all', () => {
    const { engine } = build({ rendition: { getContents: () => undefined } });

    expect(engine.getContentViews()).toEqual([]);
  });

  it('leaves the section href blank when the spine lookup fails', () => {
    const { engine } = build({
      rendition: { getContents: () => [makeContents()] },
      book: {
        spine: {
          get: () => {
            throw new Error('spine gone');
          },
        },
      },
    });

    expect(engine.getContentViews()[0].sectionHref).toBe('');
  });

  it('reads the iframe offset off the content window frame element', () => {
    const iframe = document.createElement('iframe');
    Object.defineProperty(iframe, 'offsetTop', { value: 7 });
    Object.defineProperty(iframe, 'offsetLeft', { value: 3 });
    const { engine } = build({
      rendition: { getContents: () => [makeContents({ window: { frameElement: iframe } })] },
    });

    expect(engine.getContentViews()[0].iframeOffset).toEqual({ top: 7, left: 3 });
  });
});

describe('EpubJsEngine — structure', () => {
  it('getToc returns the navigation toc, or an empty list before it loads', () => {
    const toc = [{ id: '1', href: 'a', label: 'A', subitems: [] }];

    expect(build({ book: { navigation: { toc } } }).engine.getToc()).toBe(toc);
    expect(build({ book: { navigation: undefined } }).engine.getToc()).toEqual([]);
    expect(build({ book: { navigation: { toc: undefined } } }).engine.getToc()).toEqual([]);
  });

  it('resolveSection reports href, index and label', () => {
    const { engine } = build({
      book: { spine: { get: () => ({ href: 'ch3.xhtml', index: 2, label: 'Three' }), items: [] } },
    });

    expect(engine.resolveSection('ch3.xhtml')).toEqual({
      href: 'ch3.xhtml',
      index: 2,
      label: 'Three',
    });
  });

  it('resolveSection falls back to the spine position when index is absent', () => {
    const item = { href: 'ch3.xhtml' };
    const { engine } = build({
      book: { spine: { get: () => item, items: [{ href: 'a' }, item] } },
    });

    expect(engine.resolveSection('ch3.xhtml')?.index).toBe(1);
  });

  it('resolveSection reports -1 when neither index nor items can place it', () => {
    const { engine } = build({
      book: { spine: { get: () => ({ href: 'ch3.xhtml' }), items: undefined } },
    });

    expect(engine.resolveSection('ch3.xhtml')?.index).toBe(-1);
  });

  it('resolveSection blanks a missing href rather than reporting undefined', () => {
    const { engine } = build({ book: { spine: { get: () => ({ index: 0 }), items: [] } } });

    expect(engine.resolveSection('x')?.href).toBe('');
  });

  it('resolveSection is null for an unknown or unresolvable target', () => {
    expect(build().engine.resolveSection('nope')).toBeNull();
    expect(
      build({
        book: {
          spine: {
            get: () => {
              throw new Error('bad cfi');
            },
          },
        },
      }).engine.resolveSection('nope')
    ).toBeNull();
  });
});

describe('EpubJsEngine.getNavLabel — the label cascade', () => {
  const withNav = (
    section: unknown,
    nav: Record<string, unknown> | undefined,
    items: unknown[] = []
  ) =>
    build({
      book: {
        spine: { get: (t: unknown) => (typeof t === 'string' ? section : section), items },
        navigation: nav,
      },
    }).engine;

  it('prefers the navigation label for the section href', () => {
    const engine = withNav({ href: 'ch1.xhtml', index: 0 }, {
      get: (href: string) => (href === 'ch1.xhtml' ? { label: '  Down the Rabbit-Hole  ' } : undefined),
      forEach: () => undefined,
    });

    expect(engine.getNavLabel('ch1.xhtml')).toBe('Down the Rabbit-Hole');
  });

  it("rejects the generic 'Chapter' label and falls through", () => {
    const engine = withNav({ href: 'ch1.xhtml', index: 4 }, {
      get: () => ({ label: ' Chapter ' }),
      forEach: () => undefined,
    });

    expect(engine.getNavLabel('ch1.xhtml')).toBe('Chapter 5');
  });

  it('scans the nav tree by SPINE INDEX when the href lookup misses', () => {
    // The scan matches a nav item by resolving ITS href back to a spine
    // index — only the entry landing on our index supplies the label.
    const engine = build({
      book: {
        spine: {
          get: (t: string) => (t === 'ch2.xhtml' ? { href: 'ch2.xhtml', index: 1 } : { index: 9 }),
          items: [],
        },
        navigation: {
          get: () => undefined,
          forEach: (fn: (i: Record<string, unknown>) => void) => {
            fn({ href: 'other.xhtml', label: 'Other' });
            fn({ href: 'ch2.xhtml#frag', label: '  A Caucus-Race  ' });
          },
        },
      },
    }).engine;

    expect(engine.getNavLabel('ch2.xhtml')).toBe('A Caucus-Race');
  });

  it('takes the LAST nav item matching the spine index when several do', () => {
    const engine = build({
      book: {
        spine: { get: () => ({ href: 'ch2.xhtml', index: 1 }), items: [] },
        navigation: {
          get: () => undefined,
          forEach: (fn: (i: Record<string, unknown>) => void) => {
            fn({ href: 'ch2.xhtml', label: 'First Match' });
            fn({ href: 'ch2.xhtml', label: 'Last Match' });
          },
        },
      },
    }).engine;

    expect(engine.getNavLabel('ch2.xhtml')).toBe('Last Match');
  });

  it('strips the fragment before resolving a nav href back to the spine', () => {
    const seen: string[] = [];
    const engine = build({
      book: {
        spine: {
          get: (t: string) => {
            seen.push(t);
            return { href: 'ch2.xhtml', index: 1 };
          },
          items: [],
        },
        navigation: {
          get: () => undefined,
          forEach: (fn: (i: Record<string, unknown>) => void) =>
            fn({ href: 'ch2.xhtml#section-3', label: 'Named' }),
        },
      },
    }).engine;

    expect(engine.getNavLabel('ch2.xhtml')).toBe('Named');
    expect(seen).toContain('ch2.xhtml');
    expect(seen).not.toContain('ch2.xhtml#section-3');
  });

  it('skips a nav item with no href during the scan', () => {
    const engine = build({
      book: {
        spine: { get: () => ({ href: 'ch1.xhtml', index: 0 }), items: [] },
        navigation: {
          get: () => undefined,
          forEach: (fn: (i: Record<string, unknown>) => void) => fn({ label: 'Hrefless' }),
        },
      },
    }).engine;

    expect(engine.getNavLabel('ch1.xhtml')).toBe('Chapter 1');
  });

  it("falls back to a 1-based positional name, and rejects a scanned 'Chapter'", () => {
    const engine = withNav({ href: 'ch1.xhtml', index: 2 }, {
      get: () => undefined,
      forEach: (fn: (i: Record<string, unknown>) => void) => fn({ href: 'ch1.xhtml', label: 'Chapter' }),
    });

    expect(engine.getNavLabel('ch1.xhtml')).toBe('Chapter 3');
  });

  it('regression: numbers a chapter of a Chinese book in Chinese', () => {
    const engine = build({
      book: {
        spine: { get: () => ({ href: 'ch3.xhtml', index: 2 }), items: [] },
        navigation: undefined,
        packaging: { metadata: { language: 'zh-CN' } },
      },
    }).engine;

    expect(engine.getNavLabel('ch3.xhtml')).toBe('第3章');
  });

  it('uses the spine ITEMS position when the section carries no index', () => {
    const section = { href: 'ch2.xhtml' };
    const engine = build({
      book: {
        spine: { get: () => section, items: [{ href: 'ch1.xhtml' }, section] },
        navigation: undefined,
      },
    }).engine;

    expect(engine.getNavLabel('ch2.xhtml')).toBe('Chapter 2');
  });

  it('is null when the section cannot be placed at all', () => {
    const engine = build({
      book: { spine: { get: () => ({ href: 'ghost.xhtml' }), items: undefined }, navigation: undefined },
    }).engine;

    expect(engine.getNavLabel('ghost.xhtml')).toBeNull();
  });

  it('is null for an unknown target, and for a throwing spine lookup', () => {
    expect(build().engine.getNavLabel('nope')).toBeNull();
    expect(
      build({
        book: {
          spine: {
            get: () => {
              throw new Error('bad cfi');
            },
          },
        },
      }).engine.getNavLabel('nope')
    ).toBeNull();
  });

  it('works with no navigation at all', () => {
    const engine = build({
      book: { spine: { get: () => ({ href: 'ch1.xhtml', index: 0 }), items: [] }, navigation: undefined },
    }).engine;

    expect(engine.getNavLabel('ch1.xhtml')).toBe('Chapter 1');
  });
});

describe('EpubJsEngine.loadSectionText', () => {
  it('parses an HTML string payload and returns its text', async () => {
    const { engine } = build({
      book: { load: async () => '<html><body><p>Hello there</p></body></html>' },
    });

    await expect(engine.loadSectionText('ch1.xhtml')).resolves.toContain('Hello there');
  });

  it('strips the fragment before asking the book to load', async () => {
    const asked: string[] = [];
    const { engine } = build({
      book: {
        load: async (h: string) => {
          asked.push(h);
          return '<html><body>x</body></html>';
        },
      },
    });

    await engine.loadSectionText('ch1.xhtml#para-4');

    expect(asked).toEqual(['ch1.xhtml']);
  });

  it('accepts a Document payload directly', async () => {
    const doc = document.implementation.createHTMLDocument('d');
    doc.body.textContent = 'already parsed';
    const { engine } = build({ book: { load: async () => doc } });

    await expect(engine.loadSectionText('ch1.xhtml')).resolves.toBe('already parsed');
  });

  it('prefers innerText when the environment provides it', async () => {
    const doc = document.implementation.createHTMLDocument('d');
    doc.body.textContent = 'text content';
    Object.defineProperty(doc.body, 'innerText', { value: 'rendered text', configurable: true });
    const { engine } = build({ book: { load: async () => doc } });

    await expect(engine.loadSectionText('ch1.xhtml')).resolves.toBe('rendered text');
  });

  it('is empty for a payload that is neither string nor object', async () => {
    const { engine } = build({ book: { load: async () => undefined } });

    await expect(engine.loadSectionText('ch1.xhtml')).resolves.toBe('');
  });

  it('is empty for a document with no text', async () => {
    const { engine } = build({ book: { load: async () => '<html><body></body></html>' } });

    await expect(engine.loadSectionText('ch1.xhtml')).resolves.toBe('');
  });
});

describe('regression: several TOC entries into one file read the same text', () => {
  const page =
    '<html><body><h1>The Shore</h1><p>Opening words.</p>' +
    '<h2 id="s 1">Salt</h2><p>About salt.</p><h2><a name="s2"></a>Sand</h2><p>About sand.</p></body></html>';
  const read = (href: string) => build({ book: { load: async () => page } }).engine.loadSectionText(href);

  it('reads from the anchor on', async () => {
    await expect(read('ch1.xhtml#s%201')).resolves.toBe('Salt\nAbout salt.\nSand\nAbout sand.');
    await expect(read('ch1.xhtml#s2')).resolves.toBe('Sand\nAbout sand.');
  });

  it('reads the whole file, one block per line, without an anchor or with a missing one', async () => {
    const whole = 'The Shore\nOpening words.\nSalt\nAbout salt.\nSand\nAbout sand.';
    await expect(read('ch1.xhtml')).resolves.toBe(whole);
    await expect(read('ch1.xhtml#gone')).resolves.toBe(whole);
  });
});

describe('EpubJsEngine.getLanguage', () => {
  it('reports a declared language', () => {
    expect(
      build({ book: { packaging: { metadata: { language: 'fr' } } } }).engine.getLanguage()
    ).toBe('fr');
  });

  it('is undefined when unset, blank, non-string, or the book has not opened', () => {
    expect(build({ book: { packaging: { metadata: {} } } }).engine.getLanguage()).toBeUndefined();
    expect(
      build({ book: { packaging: { metadata: { language: '' } } } }).engine.getLanguage()
    ).toBeUndefined();
    expect(
      build({ book: { packaging: { metadata: { language: 42 } } } }).engine.getLanguage()
    ).toBeUndefined();
    expect(build({ book: { packaging: undefined } }).engine.getLanguage()).toBeUndefined();
  });
});

describe('EpubJsEngine — selection', () => {
  const makeSelectionWindow = () => {
    const removeAllRanges = vi.fn();
    const addRange = vi.fn();
    const win = {
      getSelection: () => ({ removeAllRanges, addRange }),
    } as unknown as Window;
    return { win, removeAllRanges, addRange };
  };

  it('selectRange marks the mutation programmatic, clears, then applies the range', () => {
    const { win, removeAllRanges, addRange } = makeSelectionWindow();
    const range = {} as Range;
    const { engine } = build({
      rendition: {
        getRange: () => range,
        manager: { container: null, getContents: () => [{ window: win }] },
      },
    });

    engine.selectRange('cfi');

    expect(
      (win as unknown as { __versicleProgrammaticSelectionAt?: number })
        .__versicleProgrammaticSelectionAt
    ).toEqual(expect.any(Number));
    expect(removeAllRanges).toHaveBeenCalled();
    expect(addRange).toHaveBeenCalledWith(range);
  });

  describe('regression: selectRange selects in the section that holds the range', () => {
    it('uses the window of the second section on screen, not the first', () => {
      const first = makeSelectionWindow();
      const second = makeSelectionWindow();
      const firstDoc = document.implementation.createHTMLDocument('first');
      const secondDoc = document.implementation.createHTMLDocument('second');
      secondDoc.body.textContent = 'text';
      const range = secondDoc.createRange();
      range.selectNodeContents(secondDoc.body);
      const { engine } = build({
        rendition: {
          getRange: () => range,
          manager: {
            container: null,
            getContents: () => [
              { window: first.win, document: firstDoc },
              { window: second.win, document: secondDoc },
            ],
          },
        },
      });

      engine.selectRange('cfi');

      expect(second.addRange).toHaveBeenCalledWith(range);
      expect(first.addRange).not.toHaveBeenCalled();
      expect(first.removeAllRanges).not.toHaveBeenCalled();
    });
  });

  it('selectRange does nothing when the range is not on screen', () => {
    const { win, addRange } = makeSelectionWindow();
    const { engine } = build({
      rendition: {
        getRange: () => null,
        manager: { container: null, getContents: () => [{ window: win }] },
      },
    });

    engine.selectRange('cfi');

    expect(addRange).not.toHaveBeenCalled();
  });

  it('selectRange does nothing when no content window is attached', () => {
    const { engine } = build({
      rendition: { getRange: () => ({}) as Range, manager: { container: null, getContents: () => [] } },
    });

    expect(() => engine.selectRange('cfi')).not.toThrow();
  });

  it('selectRange swallows a failure mid-teardown', () => {
    const { engine } = build({
      rendition: {
        getRange: () => ({}) as Range,
        manager: {
          container: null,
          getContents: () => {
            throw new Error('gone');
          },
        },
      },
    });

    expect(() => engine.selectRange('cfi')).not.toThrow();
  });

  it('clearSelection collapses the selection in the container iframe — WITHOUT arming the flag', () => {
    const removeAllRanges = vi.fn();
    const { engine, container } = build();
    const iframe = document.createElement('iframe');
    container.appendChild(iframe);
    const contentWindow = { getSelection: () => ({ removeAllRanges }) };
    Object.defineProperty(iframe, 'contentWindow', { value: contentWindow });

    engine.clearSelection();

    expect(removeAllRanges).toHaveBeenCalledTimes(1);
    expect(
      (contentWindow as { __versicleProgrammaticSelectionAt?: number })
        .__versicleProgrammaticSelectionAt
    ).toBeUndefined();
  });

  it('clearSelection is a no-op with no iframe, and swallows a teardown race', () => {
    const { engine, container } = build();

    expect(() => engine.clearSelection()).not.toThrow();

    const iframe = document.createElement('iframe');
    container.appendChild(iframe);
    Object.defineProperty(iframe, 'contentWindow', {
      get() {
        throw new Error('detached');
      },
    });
    expect(() => engine.clearSelection()).not.toThrow();
  });
});

describe('EpubJsEngine — rendition event forwarding', () => {
  it('relocated republishes the projected location', () => {
    const { rendition, events } = build();

    rendition.fire('relocated', locationAt());

    expect(events).toEqual([
      {
        type: 'relocated',
        location: expect.objectContaining({ startCfi: 'epubcfi(/6/2!/4/2/1:0)', sectionHref: 'ch1.xhtml' }),
      },
    ]);
  });

  it('selected carries the live range and the originating view', () => {
    const range = {} as Range;
    const contents = {
      document: document.implementation.createHTMLDocument('c'),
      window: { frameElement: null },
      sectionIndex: 0,
      cfiFromRange: () => 'cfi',
    };
    const { rendition, events } = build({ rendition: { getRange: () => range } });

    rendition.fire('selected', 'epubcfi(range)', contents);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'selected', cfiRange: 'epubcfi(range)', range });
    expect((events[0] as { view: unknown }).view).toMatchObject({ document: contents.document });
  });

  it('selected with no live range is DROPPED', () => {
    const { rendition, events } = build({ rendition: { getRange: () => null } });

    rendition.fire('selected', 'epubcfi(range)', {});

    expect(events).toEqual([]);
  });

  it('selected without usable contents reports a null view', () => {
    const { rendition, events } = build({ rendition: { getRange: () => ({}) as Range } });

    rendition.fire('selected', 'epubcfi(range)', undefined);

    expect((events[0] as { view: unknown }).view).toBeNull();
  });

  it('click and keydown forward the raw DOM events', () => {
    const { rendition, events } = build();
    const click = new MouseEvent('click');
    const keydown = new KeyboardEvent('keydown', { key: 'j' });

    rendition.fire('click', click);
    rendition.fire('keydown', keydown);

    expect(events).toEqual([
      { type: 'click', event: click },
      { type: 'keydown', event: keydown },
    ]);
  });

  it('resized is forwarded bare', () => {
    const { rendition, events } = build();

    rendition.fire('resized');

    expect(events).toEqual([{ type: 'resized' }]);
  });

  it('removed announces the destroyed section by href', () => {
    const { rendition, events } = build();

    rendition.fire('removed', { href: 'ch1.xhtml' });

    expect(events).toEqual([{ type: 'contentDestroyed', sectionHref: 'ch1.xhtml' }]);
  });

  it('removed is silent for a section with no usable href', () => {
    const { rendition, events } = build();

    rendition.fire('removed', undefined);
    rendition.fire('removed', {});
    rendition.fire('removed', { href: '' });
    rendition.fire('removed', { href: 7 });

    expect(events).toEqual([]);
  });
});

describe('EpubJsEngine — the content hook', () => {
  const contentsWithIframe = (): { contents: Contents; iframe: HTMLIFrameElement } => {
    const iframe = document.createElement('iframe');
    const contents = {
      document: document.implementation.createHTMLDocument('c'),
      window: { frameElement: iframe },
      sectionIndex: 0,
      cfiFromRange: () => 'cfi',
    } as unknown as Contents;
    return { contents, iframe };
  };

  it('names the iframe for screen readers from the book title', () => {
    const { rendition } = build({ book: { packaging: { metadata: { title: 'Alice' } } } });
    const { contents, iframe } = contentsWithIframe();

    rendition.contentHooks[0](contents);

    expect(iframe.getAttribute('title')).toBe('Alice');
  });

  it('falls back to a generic name when the book has no usable title', () => {
    const { contents, iframe } = contentsWithIframe();
    build({ book: { packaging: { metadata: { title: '' } } } }).rendition.contentHooks[0](contents);
    expect(iframe.getAttribute('title')).toBe('Book content');

    const second = contentsWithIframe();
    build({ book: { packaging: { metadata: { title: 42 } } } }).rendition.contentHooks[0](
      second.contents
    );
    expect(second.iframe.getAttribute('title')).toBe('Book content');
  });

  it('never overwrites a title that is already set', () => {
    const { contents, iframe } = contentsWithIframe();
    iframe.setAttribute('title', 'Set by someone else');

    build({ book: { packaging: { metadata: { title: 'Alice' } } } }).rendition.contentHooks[0](
      contents
    );

    expect(iframe.getAttribute('title')).toBe('Set by someone else');
  });

  it('announces the rendered view', () => {
    const { rendition, events } = build();
    const { contents } = contentsWithIframe();

    rendition.contentHooks[0](contents);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'contentRendered' });
    expect((events[0] as { view: { document: unknown } }).view.document).toBe(contents.document);
  });

  it('ignores a hook firing with no document', () => {
    const { rendition, events } = build();

    rendition.contentHooks[0](undefined as unknown as Contents);
    rendition.contentHooks[0]({ document: null } as unknown as Contents);

    expect(events).toEqual([]);
  });

  it('still announces the view when naming the iframe fails', () => {
    const { rendition, events } = build();
    const { contents, iframe } = contentsWithIframe();
    vi.spyOn(iframe, 'getAttribute').mockImplementation(() => {
      throw new Error('cross-origin');
    });

    expect(() => rendition.contentHooks[0](contents)).not.toThrow();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'contentRendered' });
  });

  it('tolerates a rendition with no content-hook surface', () => {
    expect(() => build({ rendition: { hooks: undefined } })).not.toThrow();
  });
});

describe('regression: display() with nav-relative href', () => {
  /**
   * A nav document in a subfolder (`Text/toc.xhtml`) writes its hrefs
   * relative to itself (`../Text/CH1.xhtml`); epub.js keys the spine by
   * OPF-relative hrefs and rejected every TOC click with "No Section Found".
   */
  const spineHrefs = ['Text/cover.xhtml', 'Text/CH1.xhtml', 'Text/Ch2.xhtml'];
  const makeNavBook = (over: Record<string, unknown> = {}) => {
    const sections = spineHrefs.map((href, index) => ({ href, index }));
    return {
      container: { packagePath: 'OEBPS/content.opf' },
      packaging: {
        metadata: {},
        navPath: 'Text/toc.xhtml',
        ncxPath: 'toc.ncx',
        manifest: {
          toc: { href: 'Text/toc.xhtml', type: 'application/xhtml+xml', properties: ['nav'] },
          ...Object.fromEntries(spineHrefs.map((href, i) => [`s${i}`, { href, type: 'application/xhtml+xml', properties: [] }])),
        },
      },
      spine: {
        get: (t: unknown) => (typeof t === 'string' ? sections.find((s) => s.href === t.split('#')[0]) : undefined),
        each: (fn: (s: { href: string }) => void) => sections.forEach(fn),
        items: sections,
      },
      navigation: {
        toc: [
          { id: 'c', href: '../Text/cover.xhtml', label: 'Cover' },
          { id: '1', href: '../Text/CH1.xhtml#p2', label: 'Why I Wrote This Book' },
          { id: '2', href: '../Text/CH2.xhtml', label: 'Chapter 2 What Is the Difference' },
          { id: 'x', href: '../Text/gone.xhtml', label: 'Gone' },
        ],
        get: () => undefined,
        forEach: () => undefined,
      },
      ...over,
    };
  };

  it('getToc() returns spine hrefs and flags entries that cannot display', () => {
    const toc = build({ book: makeNavBook() }).engine.getToc();
    expect(toc.map((i) => [i.href, !!i.unresolved])).toEqual([
      ['Text/cover.xhtml', false],
      ['Text/CH1.xhtml#p2', false],
      ['Text/Ch2.xhtml', false],
      ['../Text/gone.xhtml', true],
    ]);
  });

  it('display() maps a raw nav href onto the spine and leaves CFIs alone', async () => {
    const { engine, rendition } = build({ book: makeNavBook() });
    await engine.display('../Text/CH1.xhtml#p2');
    expect(rendition.display).toHaveBeenLastCalledWith('Text/CH1.xhtml#p2');
    await engine.display('Text/Ch2.xhtml');
    expect(rendition.display).toHaveBeenLastCalledWith('Text/Ch2.xhtml');
    await engine.display('epubcfi(/6/4!/4/2/1:0)');
    expect(rendition.display).toHaveBeenLastCalledWith('epubcfi(/6/4!/4/2/1:0)');
  });

  it('loadSectionText() loads the resolved spine document (Enhance TOC path)', async () => {
    const load = vi.fn(async () => '<html><body>text</body></html>');
    const { engine } = build({ book: makeNavBook({ load }) });
    await engine.loadSectionText('../Text/CH1.xhtml');
    expect(load).toHaveBeenCalledWith('Text/CH1.xhtml');
  });

  it('normalizeToc() heals a stored TOC idempotently', () => {
    const { engine } = build({ book: makeNavBook() });
    const stored = [
      { id: 'a', href: '../Text/CH1.xhtml', label: 'Raw from an old import' },
      { id: 'b', href: 'Text/Ch2.xhtml', label: 'Already healed' },
    ];
    const once = engine.normalizeToc(stored);
    expect(once.map((i) => i.href)).toEqual(['Text/CH1.xhtml', 'Text/Ch2.xhtml']);
    expect(engine.normalizeToc(once)).toEqual(once);
  });

  it('getNavLabel() finds the label through the resolved TOC', () => {
    const { engine } = build({ book: makeNavBook() });
    expect(engine.getNavLabel('Text/CH1.xhtml')).toBe('Why I Wrote This Book');
  });
});

describe('regression: reader TOC arbitrates nav vs NCX like import', () => {
  /**
   * epub.js parses only the nav document. A nav that is one flat list of
   * siblings (hierarchy only in CSS classes) next to a nested NCX showed
   * flat in the reader while import had stored the NCX tree.
   */
  const spineHrefs = ['c1.xhtml', 'c2.xhtml'];
  const flatNav = [
    { id: 'n1', href: 'c1.xhtml', label: 'One' },
    { id: 'n2', href: 'c1.xhtml#s1', label: 'One, first section' },
    { id: 'n3', href: 'c2.xhtml', label: 'Two' },
    { id: 'n4', href: 'c2.xhtml#s2', label: 'Two, only section' },
  ];
  const ncxXml = `<?xml version="1.0"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>
  <navPoint id="x1"><navLabel><text>One</text></navLabel><content src="c1.xhtml"/>
    <navPoint id="x2"><navLabel><text>One, first section</text></navLabel><content src="c1.xhtml#s1"/></navPoint>
  </navPoint>
  <navPoint id="x3"><navLabel><text>Two</text></navLabel><content src="c2.xhtml"/>
    <navPoint id="x4"><navLabel><text>Two, only section</text></navLabel><content src="c2.xhtml#s2"/></navPoint>
  </navPoint>
</navMap></ncx>`;
  const makeBook = (over: Record<string, unknown> = {}) => {
    const sections = spineHrefs.map((href, index) => ({ href, index }));
    return {
      container: { packagePath: 'content.opf' },
      packaging: {
        metadata: {},
        navPath: 'nav.xhtml',
        ncxPath: 'toc.ncx',
        manifest: {
          nav: { href: 'nav.xhtml', type: 'application/xhtml+xml', properties: ['nav'] },
          ncx: { href: 'toc.ncx', type: 'application/x-dtbncx+xml', properties: [] },
          ...Object.fromEntries(spineHrefs.map((href, i) => [`s${i}`, { href, type: 'application/xhtml+xml', properties: [] }])),
        },
      },
      spine: {
        get: (t: unknown) => (typeof t === 'string' ? sections.find((s) => s.href === t.split('#')[0]) : undefined),
        each: (fn: (s: { href: string }) => void) => sections.forEach(fn),
        items: sections,
      },
      navigation: { toc: flatNav, get: () => undefined, forEach: () => undefined },
      load: vi.fn(async () => new DOMParser().parseFromString(ncxXml, 'application/xml')),
      ...over,
    };
  };
  const depth = (items: NavigationItem[]): number => items.reduce((m, i) => Math.max(m, 1 + depth(i.subitems ?? [])), 0);

  it('loadToc() reads the NCX and prefers its tree over the flat nav', async () => {
    const book = makeBook();
    const { engine } = build({ book });
    expect(depth(engine.getToc())).toBe(1);
    const toc = await engine.loadToc();
    expect(book.load).toHaveBeenCalledWith('toc.ncx');
    expect(toc.map((i) => i.label)).toEqual(['One', 'Two']);
    expect(toc[0].subitems?.map((i) => i.href)).toEqual(['c1.xhtml#s1']);
    // getToc() (getNavLabel, title resolution) now serves the same tree.
    expect(engine.getToc()).toBe(toc);
  });

  it('keeps the nav when the NCX cannot be read', async () => {
    const { engine } = build({ book: makeBook({ load: vi.fn(async () => Promise.reject(new Error('missing'))) }) });
    expect((await engine.loadToc()).map((i) => i.label)).toEqual(flatNav.map((i) => i.label));
  });

  it('parses an NCX handed back as text (non-archived request path)', async () => {
    const { engine } = build({ book: makeBook({ load: vi.fn(async () => ncxXml) }) });
    expect((await engine.loadToc()).map((i) => i.label)).toEqual(['One', 'Two']);
  });

  it('T8: an empty nav yields to the NCX', async () => {
    const book = makeBook({ navigation: { toc: [], get: () => undefined, forEach: () => undefined } });
    const { engine } = build({ book });
    expect(engine.getToc()).toEqual([]);
    const toc = await engine.loadToc();
    expect(toc.map((i) => i.label)).toEqual(['One', 'Two']);
    expect(engine.getToc()).toBe(toc);
  });

  it('does not read anything when the package has no NCX', async () => {
    const book = makeBook();
    book.packaging.ncxPath = '';
    const { engine } = build({ book });
    expect(depth(await engine.loadToc())).toBe(1);
    expect(book.load).not.toHaveBeenCalled();
  });
});

describe('regression: anchorAt() tracks the sub-section inside one long chapter', () => {
  /**
   * A chapter is one spine file whose sections are TOC fragments
   * (`chap03.html#chp12`); the TOC highlight stayed on the chapter row for
   * the whole file. anchorAt() names the last anchor at or before the
   * reading position.
   */
  const html = `<html xmlns="http://www.w3.org/1999/xhtml"><body>
    <h1>Chapter</h1><p>intro</p>
    <h2 id="s1">First</h2><p>one</p><p>one more</p>
    <h2 id="s2">Second</h2><p>two</p>
  </body></html>`;
  const base = 'epubcfi(/6/4!)';
  // Point CFI at the start of a node's first text (kernel generator; the raw
  // epub.js CFI class is quarantined to the kernel shim).
  const pointCfi = (node: Node) => {
    const range = node.ownerDocument!.createRange();
    range.setStart(node.firstChild ?? node, 0);
    range.collapse(true);
    return generateEpubCfi(range, base);
  };
  const makeAnchorEngine = () => {
    const doc = new DOMParser().parseFromString(html, 'application/xhtml+xml');
    const contents = {
      document: doc,
      window,
      sectionIndex: 1,
      cfiFromNode: (node: Node) => pointCfi(node),
    };
    const sections = [{ href: 'c0.xhtml', index: 0 }, { href: 'chap03.html', index: 1 }];
    const { engine } = build({
      rendition: { getContents: () => [contents] },
      book: { spine: { get: (t: unknown) => (typeof t === 'number' ? sections[t] : undefined), items: sections } },
    });
    const at = (selector: string) => pointCfi(doc.querySelector(selector)!);
    return { engine, at, doc };
  };

  it('names the last anchor before the position, none before the first', () => {
    const { engine, at } = makeAnchorEngine();
    const fragments = ['s1', 's2'];
    expect(engine.anchorAt('chap03.html', at('h1'), fragments)).toBeNull();
    // Heading text that starts the page counts as reached.
    expect(engine.anchorAt('chap03.html', at('#s1'), fragments)).toBe('s1');
    expect(engine.anchorAt('chap03.html', at('p:nth-of-type(3)'), fragments)).toBe('s1');
    expect(engine.anchorAt('chap03.html', at('#s2 + p'), fragments)).toBe('s2');
    // TOC order does not matter; document order does.
    expect(engine.anchorAt('chap03.html', at('#s2 + p'), ['s2', 's1'])).toBe('s2');
  });

  it('orders element CFIs (no text offset — epub.js cfiFromNode shape) against a point CFI', () => {
    // body > h1, p, h2#s1, p, p, h2#s2, p → element steps /2 /4 /6 /8 /10 /12 /14
    const { engine } = makeAnchorEngine();
    const contents = (engine as unknown as { deps: { rendition: { getContents: () => Array<{ cfiFromNode: unknown }> } } }).deps
      .rendition.getContents()[0];
    const steps: Record<string, number> = { s1: 6, s2: 12 };
    contents.cfiFromNode = (node: Node) => `epubcfi(${base.slice('epubcfi('.length, -1)}/4/${steps[(node as Element).id]})`;
    const fragments = ['s1', 's2'];
    // Reading the first paragraph (/4/4): no heading reached yet.
    expect(engine.anchorAt('chap03.html', 'epubcfi(/6/4!/4/4/1:3)', fragments)).toBeNull();
    // The h2 element itself (an ancestor CFI sorts before its text).
    expect(engine.anchorAt('chap03.html', 'epubcfi(/6/4!/4/6/1:0)', fragments)).toBe('s1');
    expect(engine.anchorAt('chap03.html', 'epubcfi(/6/4!/4/10/1:12)', fragments)).toBe('s1');
    expect(engine.anchorAt('chap03.html', 'epubcfi(/6/4!/4/14/1:0)', fragments)).toBe('s2');
  });

  it('returns null for a section that is not rendered, unknown ids, or no fragments', () => {
    const { engine, at } = makeAnchorEngine();
    expect(engine.anchorAt('c0.xhtml', at('#s2 + p'), ['s1'])).toBeNull();
    expect(engine.anchorAt('chap03.html', at('#s2 + p'), ['nope'])).toBeNull();
    expect(engine.anchorAt('chap03.html', at('#s2 + p'), [])).toBeNull();
  });
});

describe('regression: anchorAt() located every TOC anchor of the chapter again on each page turn', () => {
  it('asks for the position of an anchor once per rendered document', () => {
    const doc = new DOMParser().parseFromString(
      '<html><body><h2 id="s1">First</h2><p>one</p><h2 id="s2">Second</h2><p>two</p></body></html>',
      'text/html',
    );
    const steps: Record<string, number> = { s1: 2, s2: 6 };
    const cfiFromNode = vi.fn((node: Element) => `epubcfi(/6/4!/4/${steps[node.id]})`);
    const contents = { document: doc, window, sectionIndex: 0, cfiFromNode };
    const { engine } = build({
      rendition: { getContents: () => [contents] },
      book: { spine: { get: () => ({ href: 'all.html', index: 0 }) } },
    });

    expect(engine.anchorAt('all.html', 'epubcfi(/6/4!/4/4/1:3)', ['s1', 's2'])).toBe('s1');
    expect(engine.anchorAt('all.html', 'epubcfi(/6/4!/4/8/1:0)', ['s1', 's2'])).toBe('s2');
    expect(cfiFromNode).toHaveBeenCalledTimes(2);

    // The section renders again: new elements are located afresh.
    contents.document = doc.cloneNode(true) as Document;
    expect(engine.anchorAt('all.html', 'epubcfi(/6/4!/4/8/1:0)', ['s1', 's2'])).toBe('s2');
    expect(cfiFromNode).toHaveBeenCalledTimes(4);
  });
});

describe('regression: listing the rendered sections forced a layout', () => {
  it('measures the iframe offset only when it is read', () => {
    let measured = 0;
    const frame = {
      get offsetTop() {
        measured += 1;
        return 40;
      },
      offsetLeft: 8,
    };
    const contents = { document, window: { frameElement: frame }, sectionIndex: 0 };
    const { engine } = build({
      rendition: { getContents: () => [contents] },
      book: { spine: { get: () => ({ href: 'c.html', index: 0 }) } },
    });

    const [view] = engine.getContentViews();
    expect(view.sectionHref).toBe('c.html');
    expect(measured).toBe(0);
    expect(view.iframeOffset).toEqual({ top: 40, left: 8 });
    expect(measured).toBe(1);
  });
});

describe('regression: getNavLabel() walked the whole TOC for every session of the reading history', () => {
  it('walks the navigation once, and again only for another navigation', () => {
    const toc = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, href: `c${i}.html`, label: `Part ${i}` }));
    const forEach = vi.fn((fn: (i: { href: string; label: string }) => void) => {
      toc.forEach(fn);
      fn({ href: 'alias.html', label: 'Preface' });
    });
    const navigation = { toc, get: () => undefined, forEach };
    const sections: Record<string, { href: string; index: number }> = {
      'preface.html': { href: 'preface.html', index: 90 },
      'alias.html': { href: 'preface.html', index: 90 },
    };
    toc.forEach(({ href }, index) => {
      sections[href] = { href, index };
    });
    const { engine, book } = build({
      book: { spine: { get: (t: string) => sections[t], items: [] }, navigation },
    });

    expect(engine.getNavLabel('c3.html')).toBe('Part 3');
    expect(engine.getNavLabel('c19.html')).toBe('Part 19');
    for (let i = 0; i < 10; i++) expect(engine.getNavLabel('preface.html')).toBe('Preface');
    expect(forEach).toHaveBeenCalledTimes(1);

    (book as unknown as { navigation: unknown }).navigation = {
      toc: [{ id: 'x', href: 'c3.html', label: 'Renamed' }],
      get: () => undefined,
      forEach: () => undefined,
    };
    expect(engine.getNavLabel('c3.html')).toBe('Renamed');
    expect(engine.getNavLabel('preface.html')).toBe('Chapter 91');
  });
});

describe('regression: closing a book releases the blob URLs epub.js made for it', () => {
  it('revokes every blob: replacement URL after destroying the book, and only those', () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const destroy = vi.fn();
    const book = {
      destroy,
      resources: { replacementUrls: ['blob:http://x/1', 'data:image/png;base64,AAAA', undefined, 'blob:http://x/2'] },
    };

    destroyEpubJsBook(book as never);

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(revoke.mock.calls.map((c) => c[0])).toEqual(['blob:http://x/1', 'blob:http://x/2']);
    revoke.mockRestore();
  });

  it('still destroys a book that never loaded its resources', () => {
    const destroy = vi.fn();
    expect(() => destroyEpubJsBook({ destroy } as never)).not.toThrow();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('survives epub.js failing to take down a book left while it was opening', () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const destroy = vi.fn(() => {
      throw new TypeError("Cannot read properties of undefined (reading 'removeEventListener')");
    });
    expect(() =>
      destroyEpubJsBook({ destroy, resources: { replacementUrls: ['blob:http://x/1'] } } as never),
    ).not.toThrow();
    expect(revoke).toHaveBeenCalledWith('blob:http://x/1');
    revoke.mockRestore();
  });
});

describe('regression: percent-encoded Chinese anchors', () => {
  const encoded = encodeURIComponent('第一節');

  it('displays the decoded id, which is what epub.js looks up', async () => {
    const { engine, rendition } = build({
      book: { spine: { get: (t: string) => (t.startsWith('ch1.xhtml') ? { href: 'ch1.xhtml', index: 0 } : undefined) } },
    });
    await engine.display(`ch1.xhtml#${encoded}`);
    expect(rendition.display).toHaveBeenLastCalledWith('ch1.xhtml#第一節');
    await engine.display('ch1.xhtml#a%20b');
    expect(rendition.display).toHaveBeenLastCalledWith('ch1.xhtml#a%20b');
  });

  it('anchorAt() finds the heading a percent-encoded TOC fragment names', () => {
    const doc = new DOMParser().parseFromString('<h2 id="第一節">第一節</h2><p>正文</p>', 'text/html');
    const { engine } = build({
      rendition: {
        getContents: () => [{ document: doc, window, sectionIndex: 0, cfiFromNode: () => 'epubcfi(/6/2!/4/2)' }],
      },
      book: { spine: { get: () => ({ href: 'ch1.xhtml', index: 0 }) } },
    });
    expect(engine.anchorAt('ch1.xhtml', 'epubcfi(/6/2!/4/4/1:0)', [encoded])).toBe(encoded);
  });
});

describe('regression: a Chinese section with no language takes the one of its book', () => {
  const langAfterRender = (language: string, html = '<html><body><p>直角</p></body></html>') => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const { rendition } = build({ book: { packaging: { metadata: { language } } } });
    rendition.contentHooks[0]({ document: doc, window: {}, sectionIndex: 0 } as unknown as Contents);
    return doc.documentElement.getAttribute('lang');
  };

  it.each([
    ['zh-TW', 'zh-TW'],
    ['zh_HK', 'zh-HK'],
    ['zh-CHT', 'zh-Hant'],
    ['zho', 'zh'],
    ['chi', 'zh'],
    ['cmn-Hans-CN', 'zh-Hans-CN'],
  ])('%s → lang="%s"', (declared, expected) => {
    expect(langAfterRender(declared)).toBe(expected);
  });

  it('leaves a declared section, and a book in another language, alone', () => {
    expect(langAfterRender('zh-TW', '<html lang="zh-Hans"><body></body></html>')).toBe('zh-Hans');
    expect(langAfterRender('zh-TW', '<html><body lang="ja"></body></html>')).toBeNull();
    expect(langAfterRender('en')).toBeNull();
  });
});

describe('regression: a vertical book that sets its writing mode on <body>', () => {
  const pagedAs = (modes: { html: string; body: string }) => {
    createEpubJsBook(new ArrayBuffer(8));
    const contents = new FakeContents(modes);
    const mode = contents.writingMode();
    return { mode, root: contents.window.getComputedStyle(contents.document.documentElement).writingMode };
  };

  it('is paged as vertical text, like one that sets it on <html>', () => {
    const vertical = { mode: 'vertical-rl', root: 'vertical-rl' };
    expect(pagedAs({ html: 'horizontal-tb', body: 'vertical-rl' })).toEqual(vertical);
    expect(pagedAs({ html: 'vertical-rl', body: 'vertical-rl' })).toEqual(vertical);
  });

  it('leaves horizontal text, and horizontal text inside a vertical root, alone', () => {
    expect(pagedAs({ html: 'horizontal-tb', body: 'horizontal-tb' }).mode).toBe('horizontal-tb');
    expect(pagedAs({ html: 'vertical-rl', body: 'horizontal-tb' }).mode).toBe('vertical-rl');
  });
});

describe('regression: a jump inside a scrolled chapter in vertical writing', () => {
  class FakeManager {
    isPaginated = false;
    settings: { axis: string; direction: string };
    container = null;
    scrolledTo: number[] = [];
    constructor(axis: string, direction: string) {
      this.settings = { axis, direction };
    }
    getContents() {
      return [];
    }
    scrollTo(x: number, y: number) {
      this.scrolledTo = [x, y];
    }
    // epub.js 0.3: only the height is looked at when not paginated.
    moveTo(offset: { left: number; top: number }, width: number) {
      this.scrollTo(this.settings.direction === 'rtl' ? 600 - width : 0, offset.top);
    }
  }
  const scrolledTo = (axis: string, direction: string) => {
    const manager = new FakeManager(axis, direction);
    const { rendition } = build({ rendition: { manager } });
    rendition.contentHooks[0]({ document: document.implementation.createHTMLDocument('c') } as unknown as Contents);
    manager.moveTo({ left: 1000, top: 40 }, 1800);
    return manager.scrolledTo;
  };

  it('scrolls sideways to the position, not to the end of the chapter', () => {
    expect(scrolledTo('horizontal', 'rtl')).toEqual([-768, 0]);
  });

  it('leaves chapters that scroll down to epub.js', () => {
    expect(scrolledTo('vertical', 'ltr')).toEqual([0, 40]);
  });
});

describe('regression: a file was unzipped and parsed once per TOC entry pointing into it', () => {
  it('loads a file once for consecutive anchors, and again for another file', async () => {
    const asked: string[] = [];
    const { engine } = build({
      book: {
        load: async (h: string) => {
          asked.push(h);
          return '<html><body><p id="a">One</p><p id="b">Two</p></body></html>';
        },
      },
    });

    await expect(engine.loadSectionText('ch1.xhtml#a')).resolves.toContain('One');
    await expect(engine.loadSectionText('ch1.xhtml#b')).resolves.toBe('Two');
    await engine.loadSectionText('ch2.xhtml');

    expect(asked).toEqual(['ch1.xhtml', 'ch2.xhtml']);
  });

  it('asks again after a failed load', async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('bad zip'))
      .mockResolvedValue('<html><body>x</body></html>');
    const { engine } = build({ book: { load } });

    await expect(engine.loadSectionText('ch1.xhtml')).rejects.toThrow('bad zip');
    await expect(engine.loadSectionText('ch1.xhtml')).resolves.toContain('x');
  });
});
