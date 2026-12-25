/**
 * useEpubReader — the reader LIFECYCLE hook.
 *
 * This file owns exactly one concern: the cancellable load/teardown pipeline
 * (fetch blob → epub.js book → rendition → engine port → display → events)
 * plus the React state mirroring it. The other reader subsystems live in
 * their named modules:
 *
 *  - presentation        → @domains/reader/engine/epubTheming
 *  - selection pipeline  → @domains/reader/engine/selectionBridge
 *  - locations cache     → @domains/reader/engine/locations
 *  - Chinese content     → @domains/chinese: the dependency is INVERTED —
 *                          this hook has zero chinese imports; the app
 *                          controller registers
 *                          `registerChineseReading(engine, …)` against the
 *                          engine's contentRendered/contentDestroyed seam.
 *
 * Characterization suites (Sanitization/Security/Selection/Theming) pin
 * behavior through this surface; the pinyin suite lives with the feature in
 * src/domains/chinese/engine/.
 */
import { displayExact } from '@domains/reader/engine/displayExact';
import { markNavigationJump } from '@domains/reader/session/navigationIntent';
import { installUnspacedTextMapping } from '@domains/reader/engine/unspacedTextMapping';
import { useState, useEffect, useRef } from 'react';
import type { Book, Contents, Rendition } from 'epubjs';
import { bookContent } from '@data/repos/bookContent';
import type { BookMetadata, NavigationItem } from '~types/book';
import { EpubJsEngine, createEpubJsBook, destroyEpubJsBook } from '@domains/reader/engine/EpubJsEngine';
import type { ReaderEngine, EngineLocation } from '@domains/reader/engine/ReaderEngine';
import { setActiveReaderEngine } from '@domains/reader/engine/activeEngineRegistry';
import {
  registerSanitizeHook,
  observeAndPatchSandbox,
  type EpubJsBookLike,
} from '@domains/reader/engine/epubSecurity';
import {
  applyReaderTheme,
  injectContentExtras,
  registerBaseThemes,
  type ReaderThemeSpec,
} from '@domains/reader/engine/epubTheming';
import { attachSelectionBridge } from '@domains/reader/engine/selectionBridge';
import { initializeLocations } from '@domains/reader/engine/locations';
import { internals } from '@domains/reader/engine/epubjsInternals';
import { whenBookReady } from '@domains/library/import/epubArchive';
import { runCancellable, CancellationError } from '@lib/cancellable-task-runner';
import { createLogger } from '@lib/logger';
import { measureSince } from '@lib/perf';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { findTocItem, tocFragmentsFor } from '@lib/reader/titleResolver';
import { repairTocLabels } from '@lib/epub/structure/tocLabels';

const logger = createLogger('useEpubReader');

/**
 * Configuration options for the EpubReader hook.
 */
export interface EpubReaderOptions {
  /** 'paginated' or 'scrolled' view mode. */
  viewMode: 'paginated' | 'scrolled';
  /** Current theme identifier. */
  currentTheme: string;
  /** Custom theme colors. */
  customTheme: { bg: string; fg: string };
  /** Font family to use. */
  fontFamily: string;
  /** Font size percentage. */
  fontSize: number;
  /** Line height. */
  lineHeight: number;
  /** Whether to force font settings and override book styles. */
  shouldForceFont: boolean;
  /** Callback when location changes (ReaderEngine port location shape). */
  /** `anchor`: the TOC fragment reached inside the section (see ReaderEngine.anchorAt). */
  onLocationChange?: (
    location: EngineLocation,
    percentage: number,
    chapterTitle: string,
    sectionId: string,
    anchor: string | null,
  ) => void;
  /** Callback when TOC is loaded. */
  onTocLoaded?: (toc: NavigationItem[]) => void;
  /** Callback when text is selected. */
  onSelection?: (cfiRange: string, range: Range, contents: unknown) => void;
  /** Callback when book instance is ready. */
  onBookLoaded?: (book: Book) => void;
  /** Callback when the reader view is clicked. */
  onClick?: (event: MouseEvent) => void;
  /** Callback when an error occurs. */
  onError?: (error: string) => void;
  /** Optional: Initial CFI location to start reading at. Overrides metadata.currentCfi. */
  initialLocation?: string;
  /**
   * Optional: resolve the start location AT DISPLAY TIME. When provided it
   * wins over `initialLocation` and `metadata.currentCfi`, and is called
   * exactly once per open, immediately before the first `display()`. Those
   * two are snapshots (mount / open-start respectively) — a saved position
   * that hydrates into the store between mount and display is invisible to
   * both, which is how a cold boot could open a book at its start instead
   * of the saved position (the cold-open race).
   */
  getInitialLocation?: () => string | undefined;
  /** Optional: Book metadata. If not provided, some features like initial location inference may be limited. */
  metadata?: BookMetadata | null;
}

/**
 * Result returned by the EpubReader hook.
 */
export interface EpubReaderResult {
  /**
   * The ReaderEngine port (contract C7) — the ONLY surface components and
   * panels consume. Non-null once the book is rendered.
   */
  engine: ReaderEngine | null;
  /** Whether the book is fully ready for interaction. */
  isReady: boolean;
  /** Whether the book's location registry (CFI <-> Percentage) is fully generated */
  areLocationsReady: boolean;
  /** Whether the book is currently loading. */
  isLoading: boolean;
  /** Metadata of the loaded book. */
  metadata: BookMetadata | null;
  /** Table of Contents. */
  toc: NavigationItem[];
  /** Error message if loading failed. */
  error: string | null;
}

/**
 * Custom hook to manage the lifecycle of an epub.js reader instance.
 * Handles loading, rendering, resizing, theming, and interaction events.
 *
 * @param bookId - The ID of the book to load.
 * @param viewerRef - Ref to the container element.
 * @param options - Configuration options.
 * @returns The reader state and instances.
 */
export function useEpubReader(
  bookId: string | undefined,
  viewerRef: React.RefObject<HTMLElement>,
  options: EpubReaderOptions
): EpubReaderResult {
  // The ReaderEngine port is the only reader surface this hook returns;
  // `bookRef` below is hook-internal lifecycle plumbing.
  const [engine, setEngine] = useState<ReaderEngine | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [areLocationsReady, setAreLocationsReady] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [metadata, setMetadata] = useState<BookMetadata | null>(null);
  const [toc, setToc] = useState<NavigationItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  /** The position this open displayed first (the saved place, or a deep link). */
  const openedAtRef = useRef<string | undefined>(undefined);
  const bookRef = useRef<Book | null>(null);
  const renditionRef = useRef<Rendition | null>(null);
  const engineRef = useRef<EpubJsEngine | null>(null);
  const prevSize = useRef({ width: 0, height: 0 });
  const resizeRaf = useRef<number | null>(null);
  const applyStylesRef = useRef<() => void>(() => { });
  // Scoped selector: a bare usePreferencesStore() call would subscribe this
  // hook's host — the whole reader tree — to EVERY preference field. Only
  // showPinyin feeds the theme spec (its 1.8 line-height floor); the Chinese
  // content pass itself is event-driven via the app controller, not this hook.
  const showPinyin = usePreferencesStore(state => state.showPinyin);
  /** Disconnects the shared sandbox-patching observer (epubSecurity). */
  const sandboxObserverRef = useRef<(() => void) | null>(null);

  // Use a ref for options to access latest values in event listeners without re-binding
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  // Sync metadata from options if it changes reactively.
  //
  // perf: `setMetadata` with a fresh object commits a second full render pass
  // of the host (the whole reader tree). The app passes a live library
  // projection whose identity moves on every progress write, so committing
  // each one would double-render every page turn. The hook consumes the
  // metadata STATE for exactly one field — the theme spec's baseFontSize
  // (everything else is read through `optionsRef` at load time) — so only a
  // change to it needs a commit.
  useEffect(() => {
    const next = options.metadata;
    if (!next) return;
    setMetadata((prev) => {
      if (prev && prev.baseFontSize === next.baseFontSize) {
        return prev;
      }
      return next;
    });
  }, [options.metadata]);


  // Load Book
  useEffect(() => {
    if (!bookId || !viewerRef.current) return;

    const loadBookGenerator = function* (currentBookId: string): Generator<unknown, void, unknown> {
      setIsLoading(true);
      setError(null);
      setIsReady(false);
      setAreLocationsReady(false);

      try {
        const openStart = performance.now();
        // Get the file blob from static resources only. Metadata comes from props (Store).
        const fileData = yield bookContent.getBookFile(currentBookId);
        measureSince('reader:load-file', openStart);

        if (!fileData) {
          throw new Error('Book file not found');
        }

        // Use metadata passed in options if available
        const meta = optionsRef.current.metadata || null;
        setMetadata(meta);

        // Cleanup previous instance
        if (bookRef.current) {
          destroyEpubJsBook(bookRef.current);
        }

        const newBook = createEpubJsBook(fileData as ArrayBuffer);

        // SECURITY: sanitize-at-serialize via the shared epubSecurity module
        // (one implementation for the live reader AND offscreen ingestion).
        // The live reader is the one path allowed to honor the E2E
        // sanitization kill-switch — and only in DEV/VITE_E2E builds.
        registerSanitizeHook(newBook as unknown as EpubJsBookLike, { allowTestBypass: true });

        bookRef.current = newBook;

        if (optionsRef.current.onBookLoaded) {
          optionsRef.current.onBookLoaded(newBook);
        }

        const newRendition = newBook.renderTo(viewerRef.current!, {
          width: '100%',
          height: '100%',
          flow: optionsRef.current.viewMode === 'scrolled' ? 'scrolled-doc' : 'paginated',
          manager: 'default',
          // Do NOT set allowScriptedContent: true here as it breaks hooks.content
          // We patch sandbox attribute manually via MutationObserver instead.
        });
        renditionRef.current = newRendition;

        // Cleanup old observer if any
        if (sandboxObserverRef.current) {
          sandboxObserverRef.current();
        }

        // Manually ensure allow-scripts is present to fix event handling in
        // strict environments (like WebKit) — shared epubSecurity observer
        // (patches existing iframes immediately and any epubjs re-creates).
        if (viewerRef.current) {
          sandboxObserverRef.current = observeAndPatchSandbox(viewerRef.current);
        }

        // The ReaderEngine port over the live book/rendition pair:
        // constructed before display so its content hook (contentRendered +
        // titled iframe) sees the first section. The deferred locationsReady
        // resolves below when the registry is loaded or generated.
        let resolveLocationsReady!: () => void;
        const locationsReadyPromise = new Promise<void>((resolve) => {
          resolveLocationsReady = resolve;
        });
        const newEngine = new EpubJsEngine({
          book: newBook,
          rendition: newRendition,
          container: viewerRef.current!,
          locationsReady: locationsReadyPromise,
        });
        engineRef.current = newEngine;
        setEngine(newEngine);
        setActiveReaderEngine(newEngine);

        // Disable spreads
        newRendition.spread('none');

        // Opened the way the import opens it, so what imports also opens here:
        // a missing navigation document leaves an empty one, and a file that
        // cannot be opened is an error rather than an endless wait. Nothing
        // may be awaited between creating the book and this.
        yield whenBookReady(newBook);
        // The engine resolves the publisher TOC's hrefs onto the spine (a nav
        // document outside the OPF folder otherwise yields dead links), and
        // junk labels (`*FIX_…`, bare "Chapter N") borrow a real one from the
        // stored TOC for the same target when it has one
        // (plan/epub-toc-cover-hardening.md §4.2).
        // loadToc() also arbitrates the nav against the NCX the way import
        // does (a flat class-styled nav loses to a nested NCX; an empty nav
        // yields to a good one).
        const storedToc = optionsRef.current.metadata?.syntheticToc;
        const tocItems = repairTocLabels(
          (yield newEngine.loadToc()) as NavigationItem[],
          storedToc?.length ? [newEngine.normalizeToc(storedToc)] : [],
        );
        setToc(tocItems);
        if (optionsRef.current.onTocLoaded) {
          optionsRef.current.onTocLoaded(tocItems);
        }

        // Register built-in themes (epubTheming module)
        registerBaseThemes(newRendition);

        // Display at saved location or start. `getInitialLocation` (when
        // provided) resolves LIVE — `initialLocation` and the `meta` capture
        // above are stale snapshots by now, and a position hydrated since
        // then must still win (the cold-open race).
        const startLocation = optionsRef.current.getInitialLocation
          ? optionsRef.current.getInitialLocation() || undefined
          : optionsRef.current.initialLocation || meta?.currentCfi || undefined;

        // Before any page position is read — so before the FIRST display,
        // whose position is the one a reopened book reports and saves: make
        // the mapper locate the first character on a page for text without
        // spaces (see the module). It exists once a view has rendered.
        newRendition.on('rendered', () => installUnspacedTextMapping(newRendition));

        const displayStart = performance.now();
        openedAtRef.current = startLocation;
        // Opening a book somewhere is not reading up to there.
        markNavigationJump();
        yield displayExact(newRendition, startLocation);
        measureSince('reader:first-display', displayStart);
        measureSince('reader:open-total', openStart);

        setIsReady(true);

        // The TOC entry and fragments of the section being read. Finding them
        // walks the whole TOC, and every page turn and followed sentence
        // reports a location, nearly always in the same section. TOC arrays
        // are replaced, never edited, so their identity is the key.
        let sectionToc: {
          source: NavigationItem[];
          href: string;
          label: string | undefined;
          fragments: string[];
        } | null = null;
        const sectionTocFor = (source: NavigationItem[], href: string) => {
          if (sectionToc?.source !== source || sectionToc.href !== href) {
            sectionToc = {
              source,
              href,
              label: findTocItem(source, href)?.label,
              fragments: tocFragmentsFor(source, href),
            };
          }
          return sectionToc;
        };

        // Location reporting through the engine port: the title resolves
        // from the spine label → 'Chapter'/'Unknown' → findTocItem
        // improvement, and the percentage comes pre-computed on the
        // EngineLocation.
        const reportLocation = (location: EngineLocation) => {
          const section = newEngine.resolveSection(location.sectionHref);
          let title = section ? (section.label || 'Chapter') : 'Unknown';
          const sectionId = section ? section.href : '';
          let anchor: string | null = null;

          // Improve title resolution
          if (section) {
            const useSynthetic = optionsRef.current.metadata?.useSyntheticToc;
            const tocSource = (useSynthetic && optionsRef.current.metadata?.syntheticToc)
              ? optionsRef.current.metadata.syntheticToc
              : tocItems;
            const { label, fragments } = sectionTocFor(tocSource, section.href);
            if (label !== undefined) title = label;
            // A long chapter is one spine file with its sub-sections as
            // TOC fragments; find the one being read for the highlight.
            // Measured at the END of the visible range: a heading on screen
            // counts as reached, so jumping to a section mid-page highlights
            // it rather than the section whose tail opens the page.
            if (fragments.length) anchor = newEngine.anchorAt(section.href, location.endCfi, fragments);
          }

          if (optionsRef.current.onLocationChange) {
            optionsRef.current.onLocationChange(location, location.percentage, title, sectionId, anchor);
          }
        };

        // Location registry (engine/locations module): load the cached
        // registry or generate in the background, then sync progress once.
        yield initializeLocations({
          book: newBook,
          bookId: currentBookId,
          isCurrent: () => bookRef.current === newBook,
          onGenerating: (lengths) => newEngine.setSectionLengths(lengths),
          onReady: () => {
            resolveLocationsReady();
            setAreLocationsReady(true);
            // Force a location check to sync progress
            const currentLocation = newEngine.currentLocation();
            if (currentLocation) {
              reportLocation(currentLocation);
            }
          },
        });

        // Event Listeners. Selection is deliberately NOT consumed from the
        // engine's 'selected' event: the selectionBridge mouseup pipeline
        // below is the SINGLE selection source (epub.js 'selected' and the
        // mouseup pipeline would both report one gesture; the
        // WebKit-reliable pipeline is the source, pinned by
        // useEpubReader_Selection.test.tsx).
        newEngine.subscribe((event) => {
          if (event.type === 'relocated') {
            reportLocation(event.location);
          } else if (event.type === 'click') {
            if (optionsRef.current.onClick) optionsRef.current.onClick(event.event);
          }
        });

        // Per-content-load pipeline (extras → selection; the Chinese pass
        // rides the ENGINE's contentRendered seam and is registered by the
        // app controller).
        const injectExtras = (contents: Contents) => {
          injectContentExtras(contents, {
            viewMode: optionsRef.current.viewMode,
            reapplyForcedStyles: () => applyStylesRef.current(),
          });
        };

        const attachListeners = (contents: Contents) => {
          attachSelectionBridge(contents, (cfi, range, c) => {
            if (optionsRef.current.onSelection) {
              optionsRef.current.onSelection(cfi, range, c);
            }
          });
        };

        newRendition.hooks.content.register(injectExtras);
        newRendition.hooks.content.register(attachListeners);

        // Manually run BOTH content hooks for already-loaded content. The
        // content.register() hooks only fire for content loaded AFTER
        // registration, so the initial section (rendered before this runs) needs
        // both run by hand. Otherwise the selection bridge would never attach
        // to the FIRST section, and text selection / the annotation popover
        // would silently do nothing until the reader turned a page (load a new
        // section); books whose content is only the first section (e.g. short
        // single-chapter books) would never get selection at all.
        // epubjs types getContents() as Contents (singular) but it returns an
        // array at runtime — asserted to the runtime shape, not `any`.
        (newRendition.getContents() as unknown as Contents[]).forEach((contents) => {
          injectExtras(contents);
          attachListeners(contents);
        });

      } catch (err) {
        if (err instanceof CancellationError) {
          return;
        }
        logger.error('Error loading book:', err);
        const errorMessage = err instanceof Error ? err.message : 'Unknown error loading book';
        setError(errorMessage);
        if (optionsRef.current.onError) optionsRef.current.onError(errorMessage);
      } finally {
        setIsLoading(false);
      }
    };

    const { cancel } = runCancellable(
      loadBookGenerator(bookId),
      () => {
        if (engineRef.current) {
          engineRef.current.destroy();
          engineRef.current = null;
          setActiveReaderEngine(null);
        }
        if (bookRef.current) {
          destroyEpubJsBook(bookRef.current);
          bookRef.current = null;
        }
        renditionRef.current = null;
        if (sandboxObserverRef.current) {
          sandboxObserverRef.current();
          sandboxObserverRef.current = null;
        }
      }
    );

    return () => {
      cancel();
      if (resizeRaf.current) {
        cancelAnimationFrame(resizeRaf.current);
      }
    };
  }, [bookId, viewerRef]);

  // Handle Resize with RequestAnimationFrame
  useEffect(() => {
    if (!viewerRef.current) return;

    const observer = new ResizeObserver((entries) => {
      if (!renditionRef.current || !entries.length) return;

      const { width, height } = entries[0].contentRect;

      // Use a > 10px threshold to prevent thrashing on mobile
      if (Math.abs(prevSize.current.width - width) > 10 || Math.abs(prevSize.current.height - height) > 10) {
        prevSize.current = { width, height };

        if (resizeRaf.current) cancelAnimationFrame(resizeRaf.current);

        resizeRaf.current = requestAnimationFrame(() => {
          const r = renditionRef.current;
          // Resize only once the view manager exists (post-start guard).
          if (r && internals(r).manager) {
            r.resize(width, height);
          }
        });
      }
    });

    observer.observe(viewerRef.current);

    return () => {
      observer.disconnect();
      if (resizeRaf.current) cancelAnimationFrame(resizeRaf.current);
    };
  }, [viewerRef]);

  // Presentation (epubTheming module): apply the whole spec on any input
  // change. flow()/display() runs only when the view mode actually changed —
  // a colors/typography tweak does not reflow (a reflow fires a spurious
  // relocation event per settings change, which feeds the session recorder).
  const prevViewModeRef = useRef<'paginated' | 'scrolled' | null>(null);
  const isInitialApplyRef = useRef(true);
  useEffect(() => {
    prevViewModeRef.current = null; // new book: rendition rendered with the current mode
    isInitialApplyRef.current = true;
  }, [bookId]);
  useEffect(() => {
    if (!renditionRef.current || !isReady) return;

    const r = renditionRef.current;
    const spec: ReaderThemeSpec = {
      viewMode: options.viewMode,
      currentTheme: options.currentTheme,
      customTheme: options.customTheme,
      fontFamily: options.fontFamily,
      fontSize: options.fontSize,
      lineHeight: options.lineHeight,
      shouldForceFont: options.shouldForceFont,
      showPinyin,
      baseFontSize: metadata?.baseFontSize,
    };

    // First run after a (re)load is never a mode change: renderTo received
    // the current mode, so a flow() call would be a same-mode no-op plus a
    // redundant display(currentLoc) round-trip.
    const flowModeChanged =
      prevViewModeRef.current !== null && prevViewModeRef.current !== options.viewMode;
    prevViewModeRef.current = options.viewMode;

    applyStylesRef.current = applyReaderTheme(r, spec, { flowModeChanged });

    if (isInitialApplyRef.current) {
      isInitialApplyRef.current = false;
      // Aim at the position the book was OPENED at, not at the start of
      // whatever page is showing: the first display is laid out before these
      // styles apply, so that page begins somewhere else (earlier) than the
      // saved position, and re-showing ITS start walked a reader who had
      // stopped mid-paragraph backwards on every open.
      const currentLoc =
        openedAtRef.current ||
        (r.location as typeof r.location | undefined)?.start?.cfi ||
        optionsRef.current.initialLocation;
      if (currentLoc) {
        const redisplayStart = performance.now();
        markNavigationJump(); // still the opening of the book
        void displayExact(r, currentLoc)
          .then(() => {
            measureSince('reader:initial-theme-redisplay', redisplayStart);
          })
          .catch((err) => {
            // A redisplay torn down by a book switch/unmount must not surface
            // as an unhandled rejection.
            logger.warn('Initial theme redisplay failed:', err);
          });
      }
    }
  }, [
    isReady,
    options.currentTheme,
    options.customTheme,
    options.fontSize,
    options.fontFamily,
    options.lineHeight,
    options.viewMode,
    options.shouldForceFont,
    // initialLocation is read through optionsRef: it feeds the first run only,
    // and following a link inside the open book changes it.
    metadata?.baseFontSize,
    // showPinyin is a ReaderThemeSpec input (line-height floor).
    // forceTraditionalChinese / pinyinSize deliberately are NOT deps: neither
    // feeds the spec, so listing them would re-apply the whole theme (iframe
    // CSS churn + reflow) for changes the content pass / overlay handle
    // themselves.
    showPinyin,
  ]);

  return { engine, isReady, areLocationsReady, isLoading, metadata, toc, error };
}
