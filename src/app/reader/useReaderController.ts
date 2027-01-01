/**
 * useReaderController — the app-layer reader controller (route param →
 * engine construction, via an app/ controller; see
 * prep/phase6-reader-engine.md).
 *
 * Owns everything about the OPEN reader that is not presentation:
 *  - engine construction via useEpubReader (options assembly from
 *    preferences + book metadata, initial location, event callbacks),
 *  - the ReadingSessionRecorder lifecycle,
 *  - the ReaderCommands object (the provider mounts it),
 *  - reader-wide lifecycle effects: version-check redirect, loading/error
 *    mirroring, audio + UI-store book context, popover/selection hygiene,
 *    unmount cleanup, TTS error toasts.
 *
 * The shell (src/components/reader/ReaderShell.tsx) is pure composition
 * over this controller's return surface.
 */
import { useEffect, useRef, useMemo, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';
import { useEpubReader, type EpubReaderOptions } from '@hooks/useEpubReader';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import type { HighlightLayerManager } from '@domains/reader/engine/HighlightLayerManager';
import {
  ReadingSessionRecorder,
  setActiveReadingSessionRecorder,
} from '@domains/reader/session/ReadingSessionRecorder';
import type { ReaderCommands } from '@domains/reader/ui/ReaderCommands';
import { SearchSession, createWorkerSearchEngineFactory, EmbeddingIndexer } from '@domains/search';
import { getEmbeddingClient, type EmbeddingClient } from '@domains/google';
import { retryAfterMsOf } from '~types/errors';
import { getArtifactConsult } from '@app/google/artifactConsult';
import { textWithoutRuby } from '@lib/utils';
import { registerChineseReading, getBookBaseLanguage } from '@domains/chinese';
import type { PinyinPosition, PinyinPositionsSource } from '@domains/chinese/types';
import type { BookMetadata } from '~types/book';
import type { DetailedSearchResult } from '~types/search';
import { searchTextRepo } from '@data/repos/searchText';
import { embeddingsRepo } from '@data/repos/embeddings';
import { SearchEngine } from '@lib/search-engine';
import { useGenAIStore } from '@store/useGenAIStore';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { compassOwnsSelection } from '@store/compassMachine';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useToastStore } from '@store/useToastStore';
import { useBook } from '@store/libraryViewStore';
import { useAudioCommands } from '@app/tts/useAudioCommands';
import { createSearchNavigator, type SearchNavigator } from '@app/reader/searchNavigation';
import { lastItemStartingBy } from '@app/reader/queuePosition';
import { ColdOpenResumeGuard } from '@app/reader/coldOpenResumeGuard';
import { jumpToEnd } from '@app/reader/jumpToEnd';
import { isYjsSyncSettled, flushYjsPersistence } from '@store/yjs-provider';
import { getActiveReaderEngine } from '@domains/reader/engine/activeEngineRegistry';
import { arrivedByJump, markNavigationJump } from '@domains/reader/session/navigationIntent';
import { CURRENT_BOOK_VERSION } from '@lib/constants';
import { createLogger } from '@lib/logger';

const logger = createLogger('ReaderController');

/**
 * The http(s) URL of the link a click landed on, or null. Duck-typed: the
 * target lives in the book iframe's realm, so `instanceof Element` is false.
 */
export function externalLinkHref(target: EventTarget | null): string | null {
  const element = target as { closest?: (selector: string) => Element | null } | null;
  const href = element?.closest?.('a[href]')?.getAttribute('href') ?? '';
  return /^https?:\/\//i.test(href) ? href : null;
}

/** How long "Play from here" waits for the displayed chapter's queue to load. */
const PLAY_FROM_HERE_QUEUE_WAIT_MS = 5000;

const DEFAULT_CUSTOM_THEME = { bg: '#ffffff', fg: '#000000' };

/**
 * Drop out of audio-follow mode when the user moves the page during playback:
 * a page turn (the paginated counterpart to the scrolled-mode wheel/touch
 * signal) or a jump to a place they picked (contents, bookmark, search
 * result). Still following, the next sentence would pull the page straight
 * back out of the chapter they opened. No-op when audio is idle or
 * already not following, so plain reading never churns the store. Chapter
 * skips (next/prevChapter) deliberately KEEP following — the user asked the
 * audio to move, so the page should move with it.
 */
function breakAudioFollowOnManualNav() {
  if (useTTSPlaybackStore.getState().status === 'stopped') return;
  const ui = useReaderUIStore.getState();
  if (ui.followingAudio) ui.setFollowingAudio(false);
}

/**
 * "Play from here" moves the audio to the page being looked at, so the page
 * follows it again. (Left detached, the pill kept offering to re-center on a
 * sentence already on screen, and the page stopped turning with the audio.)
 * Waits until playback is at `index`: following any sooner would first pull
 * the page back to the sentence being left.
 */
function followAudioOnceAt(index: number) {
  const unsubscribe = useTTSPlaybackStore.subscribe((state) => {
    if (state.currentIndex !== index) return;
    stopWaiting();
    useReaderUIStore.getState().setFollowingAudio(true);
  });
  const timer = setTimeout(unsubscribe, PLAY_FROM_HERE_QUEUE_WAIT_MS);
  const stopWaiting = () => {
    unsubscribe();
    clearTimeout(timer);
  };
}

// The int8 quantizer (SearchEngine.quantizeInt8PerVector) for the foreground
// embedding indexer — a pure compute helper, instantiated once and passed in as
// a port so the search domain never deep-imports the worker. The instance holds
// no per-book state for quantization.
const embeddingQuantizer = new SearchEngine();

// How long to wait before retrying a failed foreground embedding pass: 90 s —
// long enough for a minute-window rate limit to clear, short enough that the
// book finishes indexing during a normal reading session. A rate-limit error
// that names a LONGER wait (a spent daily budget carries the time to the next
// midnight-Pacific reset) overrides it: re-sending before then can only
// collect another 429, which is exactly what the Jul–Sep 2026 log showed
// (five identical daily-cap errors 91 s apart).
const EMBEDDING_RETRY_DELAY_MS = 90_000;

/**
 * The writable half of {@link PinyinPositionsSource}: closure-based (methods
 * are `this`-free, safe to pass unbound to useSyncExternalStore). `set`
 * no-ops on the empty→empty transition so books without pinyin never notify.
 */
function createPinyinPositionsFeed(): PinyinPositionsSource & {
  set(next: PinyinPosition[]): void;
} {
  let positions: PinyinPosition[] = [];
  const listeners = new Set<() => void>();
  return {
    subscribe: (onChange: () => void) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    getSnapshot: () => positions,
    set: (next: PinyinPosition[]) => {
      if (next === positions || (next.length === 0 && positions.length === 0)) return;
      positions = next;
      listeners.forEach((listener) => listener());
    },
  };
}

export interface ReaderController {
  engine: ReaderEngine | null;
  isReady: boolean;
  areLocationsReady: boolean;
  bookMetadata: (BookMetadata & { coverBlob?: Blob }) | null;
  highlights: HighlightLayerManager | null;
  containerNode: Element | null;
  commands: ReaderCommands;
  /**
   * Pinyin overlay geometry as a SUBSCRIBABLE source, not React state (jank
   * fix): position emissions land here and re-render only the overlay host
   * (useSyncExternalStore), never this controller's whole host tree — React
   * state here would re-render the entire shell per remeasure.
   */
  pinyinPositionsSource: PinyinPositionsSource;
  viewerRef: React.RefObject<HTMLDivElement | null>;
  scrollWrapperRef: React.RefObject<HTMLDivElement | null>;
  readerViewMode: 'paginated' | 'scrolled';
  /**
   * The reader-session search surface: one SearchSession per open reader,
   * worker-backed, fed by the persisted corpus.
   */
  searchSession: SearchSession;
  /** Land on the EXACT occurrence with a temporary highlight. */
  navigateToSearchResult: (result: DetailedSearchResult) => Promise<void>;
}

export interface ReaderControllerDeps {
  /**
   * The import-jump gate (ImportJumpPrompt): returns true when the prompt
   * took over this relocation — progress saving is skipped.
   */
  checkImportJump: (percentage: number) => boolean;
}

export function useReaderController(
  bookId: string | undefined,
  deps: ReaderControllerDeps,
): ReaderController {
  const navigate = useNavigate();
  const viewerRef = useRef<HTMLDivElement>(null);
  const scrollWrapperRef = useRef<HTMLDivElement>(null);

  const {
    currentTheme,
    customTheme,
    fontFamily,
    lineHeight,
    fontSize,
    fontProfiles,
    shouldForceFont,
    readerViewMode,
    forceTraditionalChinese,
    showPinyin,
  } = usePreferencesStore(useShallow(state => ({
    currentTheme: state.currentTheme,
    customTheme: state.customTheme || DEFAULT_CUSTOM_THEME,
    fontFamily: state.fontFamily,
    lineHeight: state.lineHeight || 1.5,
    fontSize: state.fontSize,
    fontProfiles: state.fontProfiles || {},
    shouldForceFont: state.shouldForceFont,
    readerViewMode: state.readerViewMode || 'paginated',
    forceTraditionalChinese: state.forceTraditionalChinese,
    showPinyin: state.showPinyin,
  })));

  const {
    currentSectionTitle,
    setIsLoading,
    setCurrentSection,
    setCurrentBookId,
    resetUI,
    dispatchCompass,
  } = useReaderUIStore(useShallow(state => ({
    currentSectionTitle: state.currentSectionTitle,
    setIsLoading: state.setIsLoading,
    setCurrentSection: state.setCurrentSection,
    setCurrentBookId: state.setCurrentBookId,
    resetUI: state.reset,
    dispatchCompass: state.dispatchCompass,
  })));

  // Panic-save context ref (the recorder's getContext).
  const panicSaveState = useRef({ readerViewMode, currentSectionTitle });
  useEffect(() => {
    panicSaveState.current = { readerViewMode, currentSectionTitle };
  }, [readerViewMode, currentSectionTitle]);

  // Select current book metadata from stores
  const rawBookMetadata = useBook(bookId || null);
  const bookMetadata = useMemo(() => {
    if (!rawBookMetadata) return null;
    return {
      ...rawBookMetadata,
      coverBlob: rawBookMetadata.coverBlob || undefined, // Convert null to undefined for compatibility
    };
  }, [rawBookMetadata]);

  // perf: `useBook` returns a NEW object on every progress write (it subscribes
  // to `state.progress[id]`, which is a fresh object per write), so
  // `bookMetadata` changes identity on every page turn and TTS sentence. The
  // full projection still flows out of the controller — ImportJumpPrompt reads
  // `progress`/`currentCfi` off it — but the reader ENGINE consumes only the
  // fields below plus the version the redirect checks. useEpubReader reads, off
  // the metadata it is handed: the theme spec's baseFontSize,
  // the synthetic-TOC pair (useSyntheticToc/syntheticToc) at load time, and
  // `currentCfi` as its LAST-RESORT start location. Narrowing them into their
  // own memo keeps `readerOptions` and the version-check effect stable across
  // progress-only writes: every hoisted dependency is a primitive, so a
  // progress write that moves none of them does not move the memo either.
  //
  // Every field useEpubReader consumes has to be listed here — the narrowed
  // object still satisfies `BookMetadata` (every consumed field is optional),
  // so an omission is a SILENT drop, not a type error. useReaderController's
  // suite gates that against the hook's source.
  const hasBookMetadata = bookMetadata != null;
  const metaId = bookMetadata?.id;
  const metaTitle = bookMetadata?.title;
  const metaAuthor = bookMetadata?.author;
  const metaAddedAt = bookMetadata?.addedAt;
  const bookLanguage = bookMetadata?.language;
  const metaVersion = bookMetadata?.version;
  const metaBaseFontSize = bookMetadata?.baseFontSize;
  const metaUseSyntheticToc = bookMetadata?.useSyntheticToc;
  const metaSyntheticToc = bookMetadata?.syntheticToc;
  // A string, so hoisting it keeps the memo free of identity churn.
  const metaCurrentCfi = bookMetadata?.currentCfi;
  const readerMetadata = useMemo<BookMetadata | null>(
    () =>
      !hasBookMetadata
        ? null
        : {
            // Defaults only satisfy the required BookMetadata fields; the real
            // projection always carries them and the hook reads none of them.
            id: metaId ?? '',
            title: metaTitle ?? '',
            author: metaAuthor ?? '',
            addedAt: metaAddedAt ?? 0,
            language: bookLanguage,
            version: metaVersion,
            baseFontSize: metaBaseFontSize,
            useSyntheticToc: metaUseSyntheticToc,
            syntheticToc: metaSyntheticToc,
            currentCfi: metaCurrentCfi,
          },
    [
      hasBookMetadata,
      metaId,
      metaTitle,
      metaAuthor,
      metaAddedAt,
      bookLanguage,
      metaVersion,
      metaBaseFontSize,
      metaUseSyntheticToc,
      metaSyntheticToc,
      metaCurrentCfi,
    ],
  );

  const [searchParams] = useSearchParams();
  // Both already decoded by URLSearchParams. A second decode throws on a chapter
  // file name (or a CFI id assertion, `[50%]`) holding '%', and turns an escaped
  // Chinese name into one the spine lacks.
  const cfiOverride = searchParams.get('cfi');
  const locationOverride = searchParams.get('location');
  const deepOffset = searchParams.get('offset');
  const deepLength = searchParams.get('length');

  // Optimization: Read initial location once on mount/id change, avoiding subscription to progress updates
  // (Kept only as the theming re-display fallback inside useEpubReader —
  // the DISPLAY target resolves live via getInitialLocation below.)
  const initialLocation = useMemo(() => {
    if (cfiOverride) return cfiOverride;
    if (locationOverride) return locationOverride;
    return bookId ? useReadingStateStore.getState().getProgress(bookId)?.currentCfi : undefined;
  }, [bookId, cfiOverride, locationOverride]);

  // Cold-open resume guard (the wrong-resume race guard): protects the saved
  // position when the reader opens before the Yjs IDB load has delivered
  // the progress store — see ColdOpenResumeGuard. Recreated per book so
  // its latch never leaks across opens.
  const coldOpenGuard = useMemo(() => {
    return new ColdOpenResumeGuard({
      isSyncSettled: isYjsSyncSettled,
      getSavedProgress: () =>
        bookId ? useReadingStateStore.getState().getProgress(bookId) : null,
      display: (cfi) => {
        const activeEngine = getActiveReaderEngine();
        if (!activeEngine) return Promise.reject(new Error('No active reader engine'));
        return activeEngine.display(cfi);
      },
      onRestored: () =>
        useToastStore.getState().showToast('Restored your last reading position', 'info'),
    });
  }, [bookId]);

  // Display-time location resolver (useEpubReader calls it immediately
  // before the first display): the mount-time memo above cannot see a
  // position that hydrates between mount and display — this re-read can.
  // It also latches the cold-open guard with what it found.
  const getInitialLocation = useCallback(() => {
    let location: string | undefined;
    if (cfiOverride) {
      location = cfiOverride;
    } else if (locationOverride) {
      location = locationOverride;
    } else {
      location = bookId
        ? useReadingStateStore.getState().getProgress(bookId)?.currentCfi || undefined
        : undefined;
    }
    coldOpenGuard.noteResolvedInitialLocation(location);
    return location;
  }, [bookId, cfiOverride, locationOverride, coldOpenGuard]);

  // Engine commands go through the TtsController facade (stable identities).
  const audio = useAudioCommands();

  const pinyinFeedRef = useRef<ReturnType<typeof createPinyinPositionsFeed> | null>(null);
  if (!pinyinFeedRef.current) {
    pinyinFeedRef.current = createPinyinPositionsFeed();
  }
  const pinyinFeed = pinyinFeedRef.current;

  // Reading-session recording: one recorder per book.
  const recorderRef = useRef<ReadingSessionRecorder | null>(null);

  const depsRef = useRef(deps);
  useEffect(() => {
    depsRef.current = deps;
  }, [deps]);

  // Drops a consumed `?cfi=` deep link from the URL (see onLocationChange).
  const clearCfiDeepLinkRef = useRef<() => void>(() => {});
  useEffect(() => {
    clearCfiDeepLinkRef.current = () => {
      if (!searchParams.has('cfi')) return;
      const next = new URLSearchParams(searchParams);
      next.delete('cfi');
      navigate({ search: next.toString() }, { replace: true });
    };
  }, [searchParams, navigate]);

  // --- Setup useEpubReader Hook ---
  const readerOptions = useMemo<EpubReaderOptions>(() => ({
    viewMode: readerViewMode,
    currentTheme,
    customTheme,
    fontFamily,
    fontSize: (fontProfiles[getBookBaseLanguage(bookLanguage)] || {}).fontSize || fontSize,
    lineHeight: (fontProfiles[getBookBaseLanguage(bookLanguage)] || {}).lineHeight || lineHeight,
    shouldForceFont,
    initialLocation,
    getInitialLocation,
    metadata: readerMetadata,
    onLocationChange: (location, percentage, title, sectionId, anchor) => {
      // Initialize the recorder's previous-location tracker (runs even when
      // the import-jump check skips the save).
      recorderRef.current?.prime(location, Date.now());

      // Cold-open resume guard (ColdOpenResumeGuard): a mislanded open must
      // not record — and must jump back to the saved position the moment
      // the store can prove there is one.
      const verdict = coldOpenGuard.onRelocated(percentage);
      if (verdict === 'restored') return;
      if (verdict === 'blocked') {
        // Store not yet loaded: keep the cosmetic section title current;
        // recording is skipped (writes are also choked at the recorder
        // deps, which covers the unmount flushSync).
        setCurrentSection(title, sectionId, anchor);
        return;
      }

      // Import Jump Check (ImportJumpPrompt): true = prompt took over,
      // SKIP SAVING PROGRESS to avoid overwriting the imported progress.
      if (depsRef.current.checkImportJump(percentage)) {
        return;
      }

      // Reading-session recording (ReadingSessionRecorder). A false return
      // is the recorder's no-op CFI guard — the section update is skipped
      // in that case too.
      const recorded = recorderRef.current?.onRelocated({
        location,
        percentage,
        title,
        viewMode: readerViewMode,
        at: Date.now(),
        // (Audio carrying the page along cancels the mark itself — see
        // ReaderTTSController — so a contents jump made WHILE audio plays
        // is still a jump.)
        byJump: arrivedByJump(),
      });
      if (recorded === false) return;

      // The position is now recorded, so a `?cfi=` deep link (opening a
      // note from the Notes page) has done its job. Left in the URL it
      // outranks saved progress on every reload, snapping the reader back
      // to the note however far they have read since.
      clearCfiDeepLinkRef.current();

      setCurrentSection(title, sectionId, anchor);
    },
    onTocLoaded: (newToc) => useReaderUIStore.getState().setToc(newToc),
    onSelection: (cfiRange, range, _contents) => {
      try {
        // Show the compass on the SELECTION itself, not on its geometry. The
        // annotation pill is fixed-position (ReaderControlBar `bottom-8`), so
        // the x/y below are not load-bearing — we must NOT gate the popover on
        // a non-zero bounding rect. On Android a perfectly valid selection can
        // report a degenerate rect (column-break / off-screen / not-yet-laid-
        // out range), so a zero-size-rect early-return would silently drop
        // it. Gate only on there being real selected text.
        const text = range ? textWithoutRuby(range, range.toString()) : '';
        if (!cfiRange || !text.trim()) return;

        // Best-effort screen coordinates (kept for any future anchored UI).
        let x = 0;
        let y = 0;
        try {
          const rect = range?.getBoundingClientRect?.();
          const iframe = viewerRef.current?.querySelector('iframe');
          const iframeRect = iframe?.getBoundingClientRect();
          if (rect && iframeRect) {
            x = rect.left + iframeRect.left;
            y = rect.top + iframeRect.top;
          }
        } catch {
          // Coordinates are best-effort; never block the popover on them.
        }

        // One atomic transition: the machine replaces whatever interaction
        // was in flight with a fresh annotation toolbar — EXCEPT during
        // audio-bookmark triage, which owns the live selection (the user may
        // refine the programmatically-selected block before confirming; the
        // table ignores TEXT_SELECTED in that mode). Triage dispatches
        // synchronously right after selectRange, so it is already in effect
        // by the time the debounced selection emit lands here.
        dispatchCompass({ type: 'TEXT_SELECTED', selection: { cfiRange, text, x, y } });
      } catch (e) {
        logger.warn('Selection handling failed', e);
      }
    },
    onBookLoaded: (_book) => {
      // Indexing is deferred until search is opened
    },
    onClick: (e: MouseEvent) => {
      // A tap on a link in the book is a jump (to another chapter, or to an
      // endnote at the end of this one); epub.js follows it without going
      // through the engine's display().
      if ((e.target as { closest?: (s: string) => Element | null } | null)?.closest?.('a[href]')) {
        markNavigationJump();
      }
      // External links. epub.js gives them target="_blank", which the book
      // iframe's sandbox (no allow-popups, deliberately) drops — so tapping
      // an https link did nothing. Open it from the app instead, leaving the
      // sandbox as strict as it was.
      const externalHref = externalLinkHref(e.target);
      if (externalHref) {
        e.preventDefault();
        window.open(externalHref, '_blank', 'noopener,noreferrer');
        return;
      }
      const selection = e.view?.getSelection();
      if (!selection || selection.isCollapsed) {
        useReaderUIStore.getState().dispatchCompass({ type: 'OUTSIDE_TAP' });
      }
    },
    onError: (msg) => {
      logger.error('Reader Error:', msg);
    },
  }), [
    readerViewMode,
    currentTheme,
    customTheme,
    fontFamily,
    fontSize,
    lineHeight,
    fontProfiles,
    shouldForceFont,
    bookId,
    dispatchCompass,
    bookLanguage,
    readerMetadata,
    initialLocation,
    getInitialLocation,
    coldOpenGuard,
    setCurrentSection,
  ]);

  const {
    engine,
    isReady,
    areLocationsReady,
    isLoading: hookLoading,
    error: hookError,
  } = useEpubReader(bookId, viewerRef as React.RefObject<HTMLElement>, readerOptions);

  const engineRef = useRef(engine);
  useEffect(() => {
    engineRef.current = engine;
  }, [engine]);

  // Reader-session search: ONE SearchSession per open reader — worker
  // lifecycle owned here (created lazily on first index/search), corpus from
  // the searchText repo, engine crashes reset the session and surface a toast.
  //
  // fix(reader): the session is keyed by bookId. React Router reuses the
  // `/read/:id` element across a /read/A -> /read/B navigation, so this hook
  // instance (and its refs) survives the book change — an unkeyed lazy
  // `if (!ref.current)` would have handed book B book A's worker, corpus cache
  // and navigator. Retiring the previous pair here (rather than in the unmount
  // cleanup) keeps `searchSession` below pointing at the LIVE session in the
  // same render that changed the id.
  const searchSessionRef = useRef<SearchSession | null>(null);
  const searchSessionBookIdRef = useRef<string | undefined>(undefined);
  const searchNavigatorRef = useRef<SearchNavigator | null>(null);
  if (!searchSessionRef.current || searchSessionBookIdRef.current !== bookId) {
    searchNavigatorRef.current?.dispose();
    searchNavigatorRef.current = null;
    searchSessionRef.current?.dispose();
    searchSessionBookIdRef.current = bookId;

    // Foreground document-embedding indexer: ports wired from the lazy embedding
    // client facade + the searchText/embeddings repos + the int8 quantizer.
    // bookId/CFI flow as arguments through enqueueEmbedding, so the search domain
    // never reaches into a store.
    const embeddingClient: EmbeddingClient = getEmbeddingClient();
    const embeddingIndexer = new EmbeddingIndexer({
      embeddingClient,
      textSource: searchTextRepo,
      embeddingsRepo,
      quantize: (vec) => embeddingQuantizer.quantizeInt8PerVector(vec),
      getConfig: () => {
        const s = useGenAIStore.getState();
        return { model: s.embeddingModel, dims: s.embeddingDims };
      },
      // One `embedIndexRun` summary per pass that did work or stopped early,
      // into the same activity log the clients write.
      log: (entry) =>
        useGenAIStore.getState().addLog({
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          ...entry,
        }),
      // Before spending Gemini quota to embed this book on reader-open, check
      // whether another of the user's devices already uploaded its embeddings to
      // the user's own cloud, and if so download them instead. interactive: true
      // marks the reader-open as the user gesture that authorizes the cloud read.
      // When sync/Google is not composed, the probe resolves false and we fall
      // back to embedding locally, so the no-sync reader path is unchanged.
      consult: {
        probe: (bookId) =>
          getArtifactConsult()?.probeArtifact(bookId, { interactive: true }) ??
          Promise.resolve(false),
        hydrate: async (bookId) => {
          const row = await getArtifactConsult()?.hydrateFromArtifact(bookId, {
            interactive: true,
          });
          return row != null;
        },
      },
    });
    searchSessionRef.current = new SearchSession({
      engineFactory: createWorkerSearchEngineFactory(),
      textSource: searchTextRepo,
      embeddingIndexer,
      // Ports for semantic (meaning-based) search queries; plain text/regex
      // search stays the default. Reuse the SAME embedding client + repo +
      // quantizer the indexer was wired from; the semantic on/off flag and
      // {model,dims} arrive via the injected thunk reading the GenAI store
      // (mirrors the getConfig thunk above), so the search domain reaches no
      // store directly.
      embeddingClient,
      embeddingsSource: embeddingsRepo,
      quantize: (vec) => embeddingQuantizer.quantizeInt8PerVector(vec),
      getSemanticConfig: () => {
        const s = useGenAIStore.getState();
        return { enabled: s.isEnabled, model: s.embeddingModel, dims: s.embeddingDims };
      },
      onError: (error) => {
        logger.error('Search engine failed; session reset', error);
        useToastStore.getState().showToast('Search failed', 'error');
      },
    });
  }
  const searchSession = searchSessionRef.current;

  if (!searchNavigatorRef.current) {
    searchNavigatorRef.current = createSearchNavigator(() => engineRef.current);
  }

  const navigateToSearchResult = useCallback(async (result: DetailedSearchResult) => {
    breakAudioFollowOnManualNav();
    try {
      await searchNavigatorRef.current?.navigate(result);
    } catch (e) {
      logger.error('Search navigation failed', e);
    }
  }, []);

  // Once the reader is open, embed the book's text OUTWARD from the current
  // reading position so semantic search covers what the user is reading first.
  // The trigger is reader-open per bookId: the CFI is captured at RUN time, so
  // the section title is NOT a dependency — re-running on every section change
  // would only re-walk the resume-skip over already-embedded sections. The
  // indexer no-ops when the embedding client is unconfigured. bookId/CFI are
  // passed as arguments, so the trigger context stays here in app/, never in the
  // search domain. A failed pass (e.g. rate-limit backpressure mid-book) is
  // retried 90 s later while the reader stays open — the per-section
  // resume-skip makes each retry pick up where the last pass stopped.
  useEffect(() => {
    if (!isReady || !bookId) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const attempt = () => {
      // "Don't allow" on the per-book AI prompt promises that this book's text
      // stays on the device. The indexer runs as a reader gesture, which the
      // egress consent gate lets through, so the refusal is honored here.
      if (usePreferencesStore.getState().aiConsent[bookId] === false) return;
      const currentCfi = useReadingStateStore.getState().getProgress(bookId)?.currentCfi;
      void searchSession.enqueueEmbedding(bookId, currentCfi).catch((e) => {
        const delayMs = Math.max(EMBEDDING_RETRY_DELAY_MS, retryAfterMsOf(e) ?? 0);
        logger.error(`Embedding indexer failed; retrying in ${Math.round(delayMs / 1000)}s`, e);
        if (!cancelled) retryTimer = setTimeout(attempt, delayMs);
      });
    };
    attempt();
    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [isReady, bookId, searchSession]);

  // Chinese reading registration: the app layer wires the feature module to
  // the engine's content seam — and ONLY for books whose BASE language is zh
  // (getBookBaseLanguage matches the base subtag, so 'zh-CN'/'zh-TW' books
  // register too). Preference reads stay store-side here (domains-no-store):
  // injected as a thunk, read at run time. Preference CHANGES drive an
  // explicit, event-driven refresh rather than a React-deps re-run.
  const chineseReadingRef = useRef<ReturnType<typeof registerChineseReading> | null>(null);
  useEffect(() => {
    if (!engine || getBookBaseLanguage(bookLanguage) !== 'zh') {
      pinyinFeed.set([]);
      return;
    }
    const registration = registerChineseReading(engine, {
      getPrefs: () => {
        const prefs = usePreferencesStore.getState();
        return {
          forceTraditionalChinese: prefs.forceTraditionalChinese,
          showPinyin: prefs.showPinyin,
        };
      },
      onPositions: (positions) => pinyinFeed.set(positions),
    });
    chineseReadingRef.current = registration;
    // pinyinSize is deliberately NOT a refresh trigger: it only scales the
    // overlay's font (positions are size-independent), so refreshing on it
    // re-ran the full chapter pass for a pure style change.
    const unsubscribePrefs = usePreferencesStore.subscribe((state, prev) => {
      if (
        state.forceTraditionalChinese !== prev.forceTraditionalChinese ||
        state.showPinyin !== prev.showPinyin
      ) {
        registration.refresh();
      }
    });
    return () => {
      unsubscribePrefs();
      registration.dispose();
      chineseReadingRef.current = null;
      pinyinFeed.set([]);
    };
  }, [engine, bookLanguage, pinyinFeed]);

  // Text size, spacing and font move every glyph, but useEpubReader applies
  // them as a pure style change: no relocation or resize follows, so without
  // this the pinyin stayed where the characters used to be until the next page
  // turn. Declared after useEpubReader, so its effect has applied the styles.
  useEffect(() => {
    chineseReadingRef.current?.refresh();
  }, [readerOptions.fontSize, readerOptions.lineHeight, fontFamily, shouldForceFont]);

  // Check version and redirect if outdated. Keyed on the narrowed projection
  // so a progress-only write does not re-run it.
  useEffect(() => {
    if (readerMetadata) {
      const effectiveVersion = readerMetadata.version ?? 0;
      if (effectiveVersion < CURRENT_BOOK_VERSION && bookId) {
        // replace: Back must not return to a URL that only redirects again.
        navigate('/', { replace: true, state: { reprocessBookId: bookId } });
      }
    }
  }, [readerMetadata, bookId, navigate]);

  // Reading-session recorder lifecycle: one per book.
  // flushSync on teardown is the unmount panic save; the recorder's
  // coalescing window (one CRDT write per 5s instead of one per page turn) is
  // additionally drained on `visibilitychange` → hidden and on `pagehide` —
  // the only signals a mobile background kill reliably delivers — and the
  // y-idb queue is forced to disk behind it, so the drain ends on DISK and
  // not in another debounce (see flushDurably below).
  useEffect(() => {
    if (!bookId) return;
    const recorder = new ReadingSessionRecorder({
      bookId,
      getResolver: () => engineRef.current,
      store: {
        getCurrentCfi: () =>
          useReadingStateStore.getState().getProgress(bookId)?.currentCfi,
        getCurrentPercentage: () =>
          useReadingStateStore.getState().getProgress(bookId)?.percentage,
        // Both writers are choked while the cold-open guard has the store
        // quarantined: nothing may commit over a position that may still be
        // loading — including flushSync's unmount drain and final segment.
        updateReadingSession: (id, cfi, pct, updates, arrival) => {
          if (coldOpenGuard.writesBlocked) return;
          useReadingStateStore.getState().updateReadingSession(id, cfi, pct, updates, arrival);
        },
        addCompletedRange: (id, range, type, label) => {
          if (coldOpenGuard.writesBlocked) return;
          useReadingStateStore.getState().addCompletedRange(id, range, type, label);
        },
      },
      getContext: () => ({
        title: panicSaveState.current.currentSectionTitle,
        viewMode: panicSaveState.current.readerViewMode,
      }),
    });
    recorderRef.current = recorder;
    setActiveReadingSessionRecorder(recorder);

    // The durability drain, in two steps — BOTH are required.
    //
    // 1. flushPending() issues the recorder's merged commit window into the
    //    CRDT store. That only puts bytes in y-idb's in-memory queue.
    // 2. flushYjsPersistence() forces that queue to disk immediately instead
    //    of leaving it behind the 200ms write debounce. y-idb has its own
    //    unload drain, but it is registered at boot and therefore runs BEFORE
    //    this handler (listeners fire in registration order) — it snapshots a
    //    queue that does not yet contain step 1's write, and does not run
    //    again. Without step 2 a background kill within ~200ms of the signal
    //    loses the whole window, which is exactly what the un-coalesced
    //    write-through path could not lose.
    const flushDurably = () => {
      recorder.flushPending();
      void flushYjsPersistence().catch((e) =>
        logger.error('Persistence flush on backgrounding failed', e),
      );
    };
    const flushOnPageHide = () => flushDurably();
    const flushOnHidden = () => {
      if (document.visibilityState === 'hidden') flushDurably();
    };
    document.addEventListener('visibilitychange', flushOnHidden);
    window.addEventListener('pagehide', flushOnPageHide);
    // A reload or navigation: by `pagehide` the write lock is out of reach
    // (its callback never runs) and WebKit drops new transactions. y-idb
    // writes its queue on `beforeunload` without the lock, so step 1 must be
    // done by then: capture runs this ahead of y-idb's listener. Where the
    // event does not fire (iOS), the listeners above are all there is.
    window.addEventListener('beforeunload', flushOnPageHide, true);

    return () => {
      document.removeEventListener('visibilitychange', flushOnHidden);
      window.removeEventListener('pagehide', flushOnPageHide);
      window.removeEventListener('beforeunload', flushOnPageHide, true);
      recorder.flushSync();
      recorder.dispose();
      setActiveReadingSessionRecorder(null);
      recorderRef.current = null;
    };
  }, [bookId, coldOpenGuard]);

  // Sync loading state
  useEffect(() => {
    setIsLoading(hookLoading);
  }, [hookLoading, setIsLoading]);

  // Handle errors
  useEffect(() => {
    if (hookError) {
      if (hookError === 'Book file not found' && bookId) {
        // replace: Back must not return to a URL that only redirects again.
        navigate('/', { replace: true, state: { restoreBookId: bookId } });
        return;
      }
      // Any other failure is already logged, and ReaderShell shows its own
      // screen with a way to try again.
      if (hookError === 'Book file not found') {
        navigate('/');
      }
    }
  }, [hookError, bookId, navigate]);

  // Set Book ID and Audio Service context
  useEffect(() => {
    if (bookId) {
      audio.setBookId(bookId);
      setCurrentBookId(bookId);
    }
  }, [bookId, setCurrentBookId, audio]);

  // Collapse any compass interaction when Chinese reading settings change.
  // This prevents "orphaned" toolbars that point to nodes we are about to replace in DOM.
  useEffect(() => {
    dispatchCompass({ type: 'CONTEXT_INVALIDATED' });
  }, [forceTraditionalChinese, showPinyin, dispatchCompass]);

  // Handle Unmount Cleanup
  const reset = useCallback(() => {
    resetUI();
    // Do NOT reset reading state (progress), as that wipes user data!
  }, [resetUI]);
  useEffect(() => {
    return () => {
      searchNavigatorRef.current?.dispose();
      searchSessionRef.current?.dispose();
      setCurrentBookId(null);
      reset(); // Also returns the compass interaction to idle.
      pinyinFeedRef.current?.set([]);
    };
  }, [reset, setCurrentBookId]);

  // Clear the engine selection when the compass leaves a selection-owning
  // mode (annotation toolbar / vocab card). Audio-triage manages its own
  // programmatic selection and is excluded by compassOwnsSelection.
  const ownsSelection = useReaderUIStore(state => compassOwnsSelection(state.compass));
  useEffect(() => {
    if (!ownsSelection) {
      engineRef.current?.clearSelection();
    }
  }, [ownsSelection]);

  // Handle TTS Errors
  const lastError = useTTSPlaybackStore(state => state.lastError);
  const clearError = useTTSPlaybackStore(state => state.clearError);
  useEffect(() => {
    if (lastError) {
      useToastStore.getState().showToast(lastError, 'error');
      clearError(); // Clear immediately so it doesn't persist in TTS store
    }
  }, [lastError, clearError]);

  // --- ReaderCommands ---

  const handlePlayFromSelection = useCallback((cfiRange: string) => {
    // The queue is engine state replicated into the store via the engine subscription.
    const queue = useTTSPlaybackStore.getState().queue;
    const currentEngine = engineRef.current;
    if (!currentEngine) return;
    if (!queue || queue.length === 0) {
      useToastStore.getState().showToast(
        'Preparing audio for this chapter — try again in a moment.',
        'info',
      );
      return;
    }

    // Index of the queue item the selection starts in, or -1 when no item
    // of `items` resolves in the rendered section (the queue is another
    // chapter's).
    const indexForSelection = (items: typeof queue): number => {
      // Get range for selection (sync, rendered-content range — the
      // queue covers the displayed section)
      const selectionRange = currentEngine.getRenderedRange(cfiRange);
      if (!selectionRange) return -1;

      return lastItemStartingBy(items, selectionRange, (cfi) => currentEngine.getRenderedRange(cfi));
    };

    try {
      const bestIndex = indexForSelection(queue);
      if (bestIndex !== -1) {
        followAudioOnceAt(bestIndex);
        audio.jumpTo(bestIndex);
        return;
      }

      // Audio is live on ANOTHER chapter (the idle sync in useTTS only
      // follows the page while nothing is playing), so nothing matched and
      // the command used to do nothing at all. Bring the displayed chapter's
      // queue in, then jump once it has replicated into the store.
      // The section ON SCREEN, asked of the reader itself: the UI store's
      // currentSectionId is also written by the audio engine as it advances
      // on its own, so after an auto-advance it names the chapter being read
      // aloud, not the one the selection is in.
      const shown = currentEngine.currentLocation();
      const shownSection = shown ? currentEngine.resolveSection(shown.sectionHref) : null;
      const currentSectionId = shownSection?.href ?? useReaderUIStore.getState().currentSectionId;
      const currentSectionTitle = shownSection?.label;
      if (!currentSectionId) return;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const unsubscribe = useTTSPlaybackStore.subscribe((state) => {
        if (state.queue === queue || state.queue.length === 0) return;
        stopWaiting();
        try {
          const index = indexForSelection(state.queue);
          if (index !== -1) {
            followAudioOnceAt(index);
            audio.jumpTo(index);
          }
        } catch (e) {
          logger.error('Error matching CFI for playback', e);
        }
      });
      const stopWaiting = () => {
        unsubscribe();
        if (timer !== null) clearTimeout(timer);
      };
      timer = setTimeout(stopWaiting, PLAY_FROM_HERE_QUEUE_WAIT_MS);
      audio.loadSectionBySectionId(currentSectionId, false, currentSectionTitle || undefined);
    } catch (e) {
      logger.error('Error matching CFI for playback', e);
    }
  }, [audio]);

  const commands = useMemo<ReaderCommands>(() => ({
    jumpTo: (cfi) => {
      try {
        const engine = engineRef.current;
        if (!engine) return;
        breakAudioFollowOnManualNav();
        void engine.display(cfi)
          .then(() => {
            requestAnimationFrame(() => {
              void engineRef.current?.display(cfi).catch(() => {});
            });
          })
          .catch((e) => {
            logger.error('Failed to jump to location', e);
            // Surface the failure: a TOC/bookmark link the book can't resolve
            // would otherwise make the click silently do nothing.
            useToastStore.getState().showToast("Couldn't open that location in the book.", 'error');
          });
      } catch (e) {
        logger.error('Failed to jump to location', e);
      }
    },
    jumpToEnd: (cfi) => {
      if (readerViewMode !== 'scrolled') {
        commands.jumpTo(cfi);
        return;
      }
      void jumpToEnd(() => engineRef.current, cfi).catch((e) => {
        logger.error('Failed to jumpToEnd', e);
        useToastStore.getState().showToast("Couldn't open that location in the book.", 'error');
      });
    },
    nextPage: () => { breakAudioFollowOnManualNav(); engineRef.current?.next(); },
    prevPage: () => { breakAudioFollowOnManualNav(); engineRef.current?.prev(); },
    nextChapter: () => {
      // Pure audio transport: the pill arrows skip a TTS section while audio
      // is live and are inert otherwise. The pill disables them when stopped;
      // this guard also makes the command a no-op for any out-of-band caller
      // so it can never auto-start playback. Page turns do not route through
      // here — they live on the reading surface (PageTurnRails + the
      // ArrowLeft/Right shortcuts), so the arrows have ONE meaning ("skip
      // chapter") instead of flipping with TTS state.
      if (useTTSPlaybackStore.getState().status !== 'stopped') {
        audio.skipToNextSection();
      }
    },
    prevChapter: () => {
      if (useTTSPlaybackStore.getState().status !== 'stopped') {
        audio.skipToPreviousSection();
      }
    },
    playFromSelection: (cfiRange) => handlePlayFromSelection(cfiRange),
    refineSelection: () => {
      // The audio-triage selection refinement: reads the current iframe
      // selection through the engine port.
      const currentEngine = engineRef.current;
      if (!currentEngine) return null;
      try {
        const view = currentEngine.getContentViews()[0];
        const selection = view?.window.getSelection();
        if (selection && selection.rangeCount > 0 && selection.toString().trim()) {
          const range = selection.getRangeAt(0);
          const cfiRange = view.cfiFromRange(range);
          const text = textWithoutRuby(range, selection.toString());
          selection.removeAllRanges();
          if (cfiRange) return { cfiRange, text };
        }
      } catch {
        // Selection extraction failed; the caller keeps its original data
      }
      return null;
    },
  }), [audio, handlePlayFromSelection, readerViewMode]);

  // Navigate to deep-linked semantic search hit once ready
  useEffect(() => {
    if (!isReady || !locationOverride || !deepOffset || !deepLength) return;

    const result: DetailedSearchResult = {
      href: locationOverride,
      charOffset: Number(deepOffset),
      matchLength: Number(deepLength),
      occurrence: 1,
      excerpt: '',
    };

    navigateToSearchResult(result);

    // Clear search parameters from query to avoid re-triggering highlight on reload
    const newParams = new URLSearchParams(searchParams);
    newParams.delete('location');
    newParams.delete('offset');
    newParams.delete('length');
    navigate({ search: newParams.toString() }, { replace: true });
  }, [isReady, locationOverride, deepOffset, deepLength, navigateToSearchResult, searchParams, navigate]);

  return {
    engine,
    isReady,
    areLocationsReady,
    bookMetadata,
    // The ONE epub.js annotations caller: every highlight layer goes through
    // the engine's manager.
    highlights: engine?.highlights ?? null,
    containerNode: engine?.getOverlayContainer() ?? null,
    commands,
    pinyinPositionsSource: pinyinFeed,
    viewerRef,
    scrollWrapperRef,
    readerViewMode,
    searchSession,
    navigateToSearchResult,
  };
}
