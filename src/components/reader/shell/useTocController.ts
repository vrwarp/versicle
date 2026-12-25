/**
 * useTocController — the synthetic-TOC state machine + Smart TOC wiring:
 * the user-toggle guard against the Yjs observer reset race,
 * metadata-driven initialization, active-item resolution, the
 * section-title sync effect, and the GenAI enhancement hook.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NavigationItem, BookMetadata } from '~types/book';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useBookStore } from '@store/useBookStore';
import { persistStoredToc, useSmartTOC } from '@hooks/useSmartTOC';
import { findTocItem } from '@lib/reader/titleResolver';
import { enclosingTocItem } from '@lib/tts/sectionTitle';
import { tocEquals } from '@lib/epub/structure/tocResolver';
import { createLogger } from '@lib/logger';

const logger = createLogger('useTocController');

/**
 * perf: the shared empty synthetic TOC. A fresh `[]` per metadata identity
 * change made `setSyntheticToc` commit a new state value on every page turn
 * (bookMetadata's identity moves on every progress write), re-rendering
 * ReaderSidebars and re-running two findTocItem walks for every book that has
 * no synthetic TOC. With one shared reference React bails out instead.
 */
const NO_SYNTHETIC_TOC: NavigationItem[] = [];

/** The files a TOC points into, one per entry. */
const listedFiles = (toc: NavigationItem[]): string[] =>
  toc.flatMap((item) => [item.href?.split('#')[0] ?? '', ...listedFiles(item.subitems ?? [])]);

/** The entry of the chapter that `sectionId`, a file without an entry, continues. Playback titles the file the same way. */
function continuedTocItem(toc: NavigationItem[], engine: ReaderEngine, sectionId: string): NavigationItem | null {
  const places = [sectionId, ...listedFiles(toc)].flatMap((id) => {
    const section = engine.resolveSection(id);
    return section ? [{ id, index: section.index }] : [];
  });
  return enclosingTocItem(toc, places, sectionId);
}

export interface TocController {
  toc: NavigationItem[];
  syntheticToc: NavigationItem[];
  useSyntheticToc: boolean;
  onUseSyntheticTocChange: (value: boolean) => void;
  activeTocId: string | null;
  isEnhancing: boolean;
  tocProgress: { current: number; total: number } | null;
  enhanceTOC: () => void;
}

export function useTocController(opts: {
  bookId: string | undefined;
  engine: ReaderEngine | null;
  bookMetadata: BookMetadata | null;
  /** Whether the TOC panel is on screen; `activeTocId` is null while it is not. */
  isTocOpen: boolean;
}): TocController {
  const { bookId, engine, bookMetadata, isTocOpen } = opts;

  const toc = useReaderUIStore(state => state.toc);
  const currentSectionId = useReaderUIStore(state => state.currentSectionId);
  const currentSectionAnchor = useReaderUIStore(state => state.currentSectionAnchor);
  const currentSectionTitle = useReaderUIStore(state => state.currentSectionTitle);
  const setCurrentSection = useReaderUIStore(state => state.setCurrentSection);

  const [useSyntheticToc, setUseSyntheticToc] = useState(false);
  const [storedToc, setSyntheticToc] = useState<NavigationItem[]>(NO_SYNTHETIC_TOC);
  // Tracks whether the user has explicitly toggled the switch in this session.
  // Prevents the bookMetadata effect from overriding their choice when Yjs
  // fires an observer after updateBook (which would cause a reset race).
  const userHasExplicitlySetSyntheticToc = useRef(false);

  // The STORED TOC (the "synthetic" toggle's source) resolved against the
  // live spine: books imported before the malformed-EPUB hardening stored
  // nav-relative hrefs that never displayed. Waits for the publisher `toc`
  // (the engine's packaging is parsed by then). Resolution is idempotent, so
  // a healthy TOC comes back equal and keeps its identity.
  const syntheticToc = useMemo(() => {
    if (!engine || toc.length === 0 || storedToc.length === 0) return storedToc;
    const healed = engine.normalizeToc(storedToc);
    return tocEquals(healed, storedToc) ? storedToc : healed;
  }, [engine, toc, storedToc]);

  const currentToc = useSyntheticToc ? syntheticToc : toc;

  // The entry of the file being read. Shared by the highlight and the title
  // sync below, so a section change walks the TOC for it once.
  const sectionItem = useMemo(() => findTocItem(currentToc, currentSectionId), [currentToc, currentSectionId]);

  // Determine active TOC item based on currentSectionId (href), refined to
  // the sub-section entry (`file#anchor`) the reader has reached. A file
  // without an entry goes on with the chapter before it. Only an open TOC
  // panel shows the highlight, and both refinements walk the whole TOC (the
  // last one also resolves every listed file against the spine).
  const fileItem = useMemo(() => {
    if (!isTocOpen || !currentSectionId) return null;
    return sectionItem ?? (engine ? continuedTocItem(currentToc, engine, currentSectionId) : null);
  }, [isTocOpen, engine, currentToc, currentSectionId, sectionItem]);
  const activeTocId = useMemo(() => {
    if (!isTocOpen || !currentSectionId) return null;
    const anchored = currentSectionAnchor ? findTocItem(currentToc, `${currentSectionId}#${currentSectionAnchor}`) : null;
    return (anchored ?? fileItem)?.id ?? null;
  }, [isTocOpen, currentToc, currentSectionId, currentSectionAnchor, fileItem]);

  // Keep currentSectionTitle in sync with the active TOC item when preference changes
  useEffect(() => {
    if (!currentSectionId) return;
    if (sectionItem && sectionItem.label !== currentSectionTitle) {
      setCurrentSection(sectionItem.label, currentSectionId);
    }
  }, [sectionItem, currentSectionId, currentSectionTitle, setCurrentSection]);

  // Smart TOC Hook
  const { enhanceTOC, isEnhancing, progress: tocProgress } = useSmartTOC(
    engine,
    bookId,
    toc,
    setSyntheticToc
  );

  // Write a healed stored TOC back so every other reader of it (title
  // resolution, the control bar) sees spine hrefs too — once per change, and
  // never while Enhance TOC is about to write its own result.
  useEffect(() => {
    if (!bookId || isEnhancing || syntheticToc === storedToc) return;
    persistStoredToc(bookId, syntheticToc).catch((error) => logger.warn('Failed to persist healed TOC:', error));
  }, [bookId, isEnhancing, syntheticToc, storedToc]);

  // Reset the explicit-set guard whenever the user navigates to a different book
  useEffect(() => {
    userHasExplicitlySetSyntheticToc.current = false;
  }, [bookId]);

  // Load synthetic TOC from metadata (deferred a microtask so the sync
  // never runs synchronously inside the effect).
  //
  // perf: keyed on the two fields this effect reads (plus whether there IS
  // metadata) rather than the whole `bookMetadata` object — its identity moves
  // on every progress write, which re-scheduled this microtask on every page
  // turn for no state change at all.
  const hasBookMetadata = bookMetadata != null;
  const metadataSyntheticToc = bookMetadata?.syntheticToc;
  const metadataUseSyntheticToc = bookMetadata?.useSyntheticToc;
  useEffect(() => {
    if (!hasBookMetadata) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setSyntheticToc(metadataSyntheticToc ?? NO_SYNTHETIC_TOC);

      // Only initialize useSyntheticToc from metadata if the user hasn't
      // explicitly toggled it. When updateBook is called, the Yjs-backed store
      // fires an observer which re-triggers this effect — without this guard,
      // that causes a reset race that clears the toggle.
      if (!userHasExplicitlySetSyntheticToc.current) {
        // bookMetadata.syntheticToc is always set from static_structure.toc (the original
        // epub TOC), so we can't use its presence to infer whether AI titles exist.
        // Only trust the explicit useSyntheticToc flag saved in the Yjs store.
        setUseSyntheticToc(metadataUseSyntheticToc === true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [hasBookMetadata, metadataSyntheticToc, metadataUseSyntheticToc]);

  const onUseSyntheticTocChange = useCallback((val: boolean) => {
    userHasExplicitlySetSyntheticToc.current = true;
    setUseSyntheticToc(val);
    if (bookId) {
      useBookStore.getState().updateBook(bookId, { useSyntheticToc: val });
    }
  }, [bookId]);

  return {
    toc,
    syntheticToc,
    useSyntheticToc,
    onUseSyntheticTocChange,
    activeTocId,
    isEnhancing,
    tocProgress,
    enhanceTOC,
  };
}
