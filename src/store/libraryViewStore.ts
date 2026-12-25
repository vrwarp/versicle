/**
 * libraryViewStore — the derived library projection AND its consumer hooks.
 *
 * The store recomputes OFF-RENDER on subscription deltas from its input
 * stores — strictly less work than a render-time recompute — and keeps a
 * WeakMap per-book memoization (reference stability for unchanged books is
 * pinned by libraryViewStore.test.ts).
 *
 * Reading-list join order: the `bookId` FK written at registration time (and
 * backfilled by the v8 one-time linker) wins; exact `sourceFilename` next;
 * the fuzzy title+author keys LAST — the fallback for entries that carry no
 * FK ({@link findReadingListEntry}).
 */
import { useMemo, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { useBookStore } from './useBookStore';
import { useLibraryStore } from './useLibraryStore';
import { useReadingStateStore, isValidProgress, getMostRecentProgress } from './useReadingStateStore';
import { useReadingListStore } from './useReadingListStore';
import { useLocalHistoryStore } from './useLocalHistoryStore';
import type { BookMetadata, NavigationItem } from '~types/book';
import type { UserInventoryItem, UserProgress, ReadingListEntry } from '~types/user-data';
import { getDeviceId } from '@lib/device-id';
import { generateMatchKey, generateWorkKey } from '@lib/entity-resolution';
import { coverUrl as buildCoverUrl } from '@data/covers';

/** The typed view row of the library projection. */
export interface LibraryBook extends UserInventoryItem {
  /** Alias of bookId. */
  id: string;
  coverBlob?: Blob;
  coverUrl?: string;
  version?: number;
  fileHash?: string;
  fileSize?: number;
  totalChars?: number;
  syntheticToc?: NavigationItem[];
  isOffloaded: boolean;
  /** Resolved progress (Local Priority > Global Recent), reading-list fallback. */
  progress: number;
  currentCfi?: string;
  lastRead: number;
  /** Per-device progress map (drives the remote-resume affordances). */
  allProgress?: Record<string, UserProgress>;
  /** The joined reading-list entry, when one matched. */
  readingListEntry?: ReadingListEntry;
}

interface LibraryViewState {
  books: LibraryBook[];
}

const useLibraryViewStore = create<LibraryViewState>()(() => ({ books: [] }));

/**
 * Resolves the progress for a book using the "Local Priority > Global Recent"
 * strategy. Matches useReadingStateStore.getProgress().
 */
function resolveProgress(
  bookProgress: Record<string, UserProgress> | undefined,
  deviceId: string,
): UserProgress | null {
  if (!bookProgress) return null;
  const local = bookProgress[deviceId];
  if (local && isValidProgress(local)) return local;
  const recent = getMostRecentProgress(bookProgress);
  if (recent) return recent;
  return local || null;
}

// ── The reading-list join (shared by the projection and useBook) ──────────

/** One way a book is titled and credited. */
interface BookNames {
  title?: string;
  author?: string;
}

/**
 * perf: the fuzzy join keys of a row, held per row OBJECT. Deriving a work key
 * runs a dozen regexes and a Unicode normalization, and the join asks for the
 * keys of every unmatched book and every unlinked entry; store rows are
 * immutable, so a row's keys never go stale and leave with it.
 */
interface JoinKeys {
  match?: string;
  work?: string;
}

const joinKeyCache = new WeakMap<BookNames, JoinKeys>();

function joinKeysOf(names: BookNames): JoinKeys {
  let keys = joinKeyCache.get(names);
  if (!keys) joinKeyCache.set(names, (keys = {}));
  return keys;
}

function matchKeyOf(names: BookNames): string {
  const { title = '', author = '' } = names;
  return (joinKeysOf(names).match ??= generateMatchKey(title, author));
}

function workKeyOf(names: BookNames): string {
  const { title = '', author = '' } = names;
  return (joinKeysOf(names).work ??= generateWorkKey(title, author));
}

/**
 * perf: the reading-list join, indexed. Walking the whole entries map per
 * book and re-parsing every title/author on EVERY store notification would
 * be costly, and the reader plus the app-wide control bar hold several such
 * selectors. The maps are rebuilt only when the entries map's identity moves.
 * The first entry wins in each, so the library card and the reader resolve
 * the same one.
 */
interface ReadingListIndex {
  entries: Record<string, ReadingListEntry> | undefined;
  byBookId: Map<string, ReadingListEntry>;
  byTitleAuthor: Map<string, ReadingListEntry>;
  /** Unlinked entries only, by title and first author. */
  byWork: Map<string, ReadingListEntry>;
}

let joinIndex: ReadingListIndex = {
  entries: undefined,
  byBookId: new Map(),
  byTitleAuthor: new Map(),
  byWork: new Map(),
};

function readingListIndex(entries: Record<string, ReadingListEntry>): ReadingListIndex {
  if (joinIndex.entries === entries) return joinIndex;
  const index: ReadingListIndex = { entries, byBookId: new Map(), byTitleAuthor: new Map(), byWork: new Map() };
  const add = (map: Map<string, ReadingListEntry>, key: string | undefined, entry: ReadingListEntry) => {
    if (key && !map.has(key)) map.set(key, entry);
  };
  for (const filename in entries) {
    if (!Object.prototype.hasOwnProperty.call(entries, filename)) continue;
    const entry = entries[filename];
    add(index.byBookId, entry.bookId, entry);
    add(index.byTitleAuthor, matchKeyOf(entry), entry);
    if (!entry.bookId) add(index.byWork, workKeyOf(entry), entry);
  }
  joinIndex = index;
  return index;
}

/**
 * The reading-list entry of a book: `bookId` FK first, exact filename next,
 * then title+author — as displayed, then as in the synced snapshot, because
 * an entry written by another device or an earlier build repeats whichever
 * strings that one derived. Lists typed by hand or exported elsewhere name
 * only the first author, so title and first author are tried last.
 */
function findReadingListEntry(
  entries: Record<string, ReadingListEntry>,
  bookId: string | null,
  sourceFilename: string | undefined,
  names: readonly BookNames[],
): ReadingListEntry | undefined {
  const index = readingListIndex(entries);
  const linked = bookId ? index.byBookId.get(bookId) : undefined;
  if (linked) return linked;
  if (sourceFilename && entries[sourceFilename]) return entries[sourceFilename];
  for (const candidate of names) {
    const match = index.byTitleAuthor.get(matchKeyOf(candidate));
    if (match) return match;
  }
  if (index.byWork.size === 0) return undefined;
  for (const candidate of names) {
    const match = index.byWork.get(workKeyOf(candidate));
    if (match) return match;
  }
  return undefined;
}

// ── Memoization caches (written off-render only) ──────────────────────────

type BaseBook = Omit<LibraryBook, 'progress' | 'currentCfi' | 'lastRead' | 'allProgress' | 'readingListEntry'>;

interface ResultCacheEntry {
  result: LibraryBook;
  base: BaseBook;
  rawBookProgress: Record<string, UserProgress> | undefined;
  rawReadingListEntry: ReadingListEntry | undefined;
}

/** A base row with the two other inputs it was built from. */
interface BaseCacheEntry {
  base: BaseBook;
  meta: BookMetadata | undefined;
  isOffloaded: boolean;
}

const caches = {
  baseBookCache: new WeakMap<UserInventoryItem, BaseCacheEntry>(),
  baseBooks: [] as BaseBook[],
  lastPhase1: {
    books: undefined as Record<string, UserInventoryItem> | undefined,
    staticMetadata: undefined as Record<string, BookMetadata> | undefined,
    offloadedBookIds: undefined as ReadonlySet<string> | undefined,
  },
  resultCache: new Map<string, ResultCacheEntry>(),
  lastPhase2: {
    baseBooks: undefined as BaseBook[] | undefined,
    progress: undefined as Record<string, Record<string, UserProgress>> | undefined,
    entries: undefined as Record<string, ReadingListEntry> | undefined,
  },
};

/** Recompute the projection from the input stores' CURRENT state. Idempotent and cheap on no-ops. */
function recomputeLibraryView(): void {
  const books = useBookStore.getState().books;
  const libraryState = useLibraryStore.getState();
  const staticMetadata = libraryState.staticMetadata || {};
  const offloadedBookIds = libraryState.offloadedBookIds || new Set<string>();
  const progressMap = useReadingStateStore.getState().progress;
  const entries = useReadingListStore.getState().entries;

  // Phase 1 — base books (inventory ⋈ static metadata ⋈ offloaded). Rare changes.
  const phase1Changed =
    caches.lastPhase1.books !== books ||
    caches.lastPhase1.staticMetadata !== staticMetadata ||
    caches.lastPhase1.offloadedBookIds !== offloadedBookIds;

  if (phase1Changed) {
    const result: BaseBook[] = [];
    for (const key in books) {
      if (!Object.prototype.hasOwnProperty.call(books, key)) continue;
      const book = books[key];
      if (!book) continue;

      // perf: validated per book, not per map. An import, a hydration batch or
      // an offload replaces the whole metadata map or id set while moving one
      // book, and every other row (and the card it renders) keeps its identity.
      const meta = staticMetadata[book.bookId];
      const isOffloaded = offloadedBookIds.has(book.bookId);
      const cached = caches.baseBookCache.get(book);
      if (cached && cached.meta === meta && cached.isOffloaded === isOffloaded) {
        result.push(cached.base);
        continue;
      }

      // perf (P-mem): the SW route is driven by `hasCover`, not by holding the
      // bytes. BookRepository omits `coverBlob` whenever the page is SW
      // controlled; the `instanceof Blob` arm covers metadata that carries no
      // `hasCover` (the field is optional).
      const hasCover = meta?.hasCover ?? meta?.coverBlob instanceof Blob;

      const baseBook: BaseBook = {
        ...book,
        id: book.bookId,
        // Prioritize user overrides (Yjs) > Static Metadata > Snapshot
        title: book.customTitle || meta?.title || book.title,
        author: book.customAuthor || meta?.author || book.author,
        coverBlob: meta?.coverBlob,
        version: meta?.version || undefined,
        // SW cover route via the shared coverUrl() helper — never
        // re-inline the endpoint string.
        coverUrl: hasCover ? buildCoverUrl(book.bookId, meta?.fileHash) : undefined,
        fileHash: meta?.fileHash,
        fileSize: meta?.fileSize,
        totalChars: meta?.totalChars,
        syntheticToc: meta?.syntheticToc,
        isOffloaded,
      };

      caches.baseBookCache.set(book, { base: baseBook, meta, isOffloaded });
      result.push(baseBook);
    }

    caches.baseBooks = result.sort((a, b) => (b.lastInteraction ?? 0) - (a.lastInteraction ?? 0));
    caches.lastPhase1 = { books, staticMetadata, offloadedBookIds };
  }

  // Phase 2 — progress + reading-list merge (frequent: every page turn).
  const phase2Changed =
    caches.lastPhase2.baseBooks !== caches.baseBooks ||
    caches.lastPhase2.progress !== progressMap ||
    caches.lastPhase2.entries !== entries;

  if (!phase2Changed) return;

  const deviceId = getDeviceId();
  // A join depends on the entries map and the row's own names alone, so an
  // unmoved entries map (every progress-only write) keeps each row's entry.
  const entriesUnchanged = caches.lastPhase2.entries === entries;
  const nextCache = new Map<string, ResultCacheEntry>();

  const result = caches.baseBooks.map((base) => {
    const rawBookProgress = progressMap[base.id];
    const prev = caches.resultCache.get(base.id);
    const rawReadingListEntry =
      entriesUnchanged && prev?.base === base
        ? prev.rawReadingListEntry
        : findReadingListEntry(entries, base.id, base.sourceFilename, [base, books[base.id] ?? base]);

    if (
      prev &&
      prev.base === base &&
      prev.rawBookProgress === rawBookProgress &&
      prev.rawReadingListEntry === rawReadingListEntry
    ) {
      nextCache.set(base.id, prev);
      return prev.result;
    }

    const bookProgress = resolveProgress(rawBookProgress, deviceId);
    const book: LibraryBook = {
      ...base,
      progress: bookProgress?.percentage || rawReadingListEntry?.percentage || 0,
      currentCfi: bookProgress?.currentCfi || undefined,
      lastRead: bookProgress?.lastRead || rawReadingListEntry?.lastUpdated || 0,
      allProgress: rawBookProgress,
      readingListEntry: rawReadingListEntry,
    };

    nextCache.set(base.id, { result: book, base, rawBookProgress, rawReadingListEntry });
    return book;
  });

  caches.lastPhase2 = { baseBooks: caches.baseBooks, progress: progressMap, entries };
  caches.resultCache = nextCache;

  // Preserve the output array reference when no row and no position changed.
  const current = useLibraryViewStore.getState().books;
  if (result.length !== current.length || result.some((book, i) => book !== current[i])) {
    useLibraryViewStore.setState({ books: result });
  }
}

// ── Scheduling (perf): one rebuild per microtask, none while unmounted ────
//
// The projection listens to FOUR input stores, and a single page turn writes
// two of them (useReadingStateStore, then useReadingListStore when a displayed
// field moved), so an unbatched listener would rebuild the reading-list join
// maps and allocate a fresh N-element array TWICE per turn. Worse, the
// subscriptions start on first use and are never torn down, so that work would
// also run while the library view is unmounted (the router swaps the Outlet
// out for the reader — exactly when page turns happen).
//
// So an input notification only marks the projection dirty:
//  - with subscribers, the rebuild is deferred to a microtask (one flush per
//    task, whatever the number of notifications — and still before paint);
//  - with none, nothing is rebuilt at all. The dirty flag survives, and the
//    next subscriber flushes it before it reads (`useAllBooks` rebuilds during
//    its own render while the count is zero, and `subscribeToLibraryView`
//    flushes again after registering, so nothing that moved in between is
//    missed).

let started = false;
/** An input store moved since the last rebuild. */
let dirty = false;
/** A microtask flush is already queued. */
let scheduled = false;
/** Live projection subscribers (see subscribeToLibraryView). */
let subscribers = 0;

/** Rebuild now if anything moved. Idempotent and cheap on a clean projection. */
function flushLibraryView(): void {
  if (!dirty) return;
  dirty = false;
  recomputeLibraryView();
}

/** An input store notified: coalesce, and skip the work while unmounted. */
function scheduleLibraryView(): void {
  dirty = true;
  if (subscribers === 0 || scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    // Unmounted while the flush was queued: stay dirty, the next subscriber
    // rebuilds on demand.
    if (subscribers === 0) return;
    flushLibraryView();
  });
}

/**
 * Start the input-store subscriptions (idempotent). Lazily invoked by the
 * first `useAllBooks()` render — no module-scope side effects
 * (plan/overhaul/README.md §2 rule 8).
 */
function ensureLibraryViewStarted(): void {
  if (started) return;
  started = true;
  dirty = true;
  flushLibraryView();
  useBookStore.subscribe(scheduleLibraryView);
  useLibraryStore.subscribe(scheduleLibraryView);
  useReadingStateStore.subscribe(scheduleLibraryView);
  useReadingListStore.subscribe(scheduleLibraryView);
}

/** The projection's current rows (the uSES snapshot — identity-stable). */
function getLibraryViewBooks(): LibraryBook[] {
  return useLibraryViewStore.getState().books;
}

/**
 * uSES subscribe. Counting subscribers here is what lets an idle projection
 * skip the rebuild entirely; the flush after registering means the first
 * subscriber back from an idle period reads fresh rows.
 */
function subscribeToLibraryView(listener: () => void): () => void {
  subscribers += 1;
  const unsubscribe = useLibraryViewStore.subscribe(listener);
  flushLibraryView();
  return () => {
    subscribers -= 1;
    unsubscribe();
  };
}

// ── Consumer hooks ─────────────────────────────────────────────────────────

/**
 * The CHROME projection for a book: identity, display strings and the
 * synthetic-TOC preference — no progress and no reading-list join.
 *
 * perf: ReaderControlBar is mounted app-wide (RootLayout), so wiring it to the
 * full {@link useBook} join would subscribe the pill to `state.progress[id]` — a
 * fresh object on every page turn and every TTS sentence — and re-run the
 * reading-list join twice per write, even on the library route.
 */
export interface BookChrome {
  id: string;
  bookId: string;
  title: string;
  syntheticToc?: NavigationItem[];
  useSyntheticToc?: boolean;
  isOffloaded?: boolean;
  isGhost?: boolean;
  version?: number;
}

export const useBookChrome = (id: string | null): BookChrome | null => {
  const book = useBookStore(state => (id && state.books ? state.books[id] : null));
  const staticMeta = useLibraryStore(state =>
    id && state.staticMetadata ? state.staticMetadata[id] : null,
  );
  const isOffloaded = useLibraryStore(state =>
    id && state.offloadedBookIds ? state.offloadedBookIds.has(id) : false,
  );

  return useMemo(() => {
    if (!book) return null;
    return {
      id: book.bookId,
      bookId: book.bookId,
      // Same precedence as useBook: user overrides > static metadata > snapshot.
      title: book.customTitle || staticMeta?.title || book.title,
      syntheticToc: staticMeta?.syntheticToc,
      useSyntheticToc: book.useSyntheticToc,
      isOffloaded,
      isGhost: !staticMeta && !isOffloaded,
      version: staticMeta?.version,
    };
  }, [book, staticMeta, isOffloaded]);
};

/**
 * Returns all books with static metadata, progress and the reading-list
 * entry merged — a plain subscription on the derived projection.
 */
export const useAllBooks = (): LibraryBook[] => {
  ensureLibraryViewStarted();
  // Nothing is subscribed yet (first mount, or a return from the reader): the
  // pending rebuild has to land BEFORE this render reads the snapshot. Safe as
  // a render-phase write precisely because there is no listener to notify.
  if (subscribers === 0) flushLibraryView();
  return useSyncExternalStore(subscribeToLibraryView, getLibraryViewBooks, getLibraryViewBooks);
};

/**
 * Returns a single book by ID with static metadata merged.
 *
 * Stays on fine-grained input-store selectors (not the projection array):
 * the reader subscribes here, and per-key selectors avoid re-rendering it
 * when OTHER books change — the projection's `books` array identity moves
 * on any library delta.
 */
export const useBook = (id: string | null) => {
  // OPTIMIZATION: Use fine-grained selectors to avoid re-rendering when other books change
  const book = useBookStore(state => id && state.books ? state.books[id] : null);

  const staticMeta = useLibraryStore(state => id && state.staticMetadata ? state.staticMetadata[id] : null);

  // Set.has is safe to call even if the set is empty, but we must handle null offloadedBookIds
  const isOffloaded = useLibraryStore(state => id && state.offloadedBookIds ? state.offloadedBookIds.has(id) : false);

  // Subscribe to progress changes ONLY for this specific book
  const bookProgressMap = useReadingStateStore(state => id && state.progress ? state.progress[id] : undefined);

  // The joined reading-list entry (see findReadingListEntry). One combined
  // selector so the component subscribes to the RESOLVED entry, not the
  // whole entries map.
  const names = useMemo<BookNames[]>(
    () =>
      book
        ? [{ title: book.customTitle || staticMeta?.title || book.title, author: book.customAuthor || staticMeta?.author || book.author }, book]
        : [],
    [book, staticMeta],
  );
  const readingListEntry = useReadingListStore((state) =>
    state.entries ? findReadingListEntry(state.entries, id, book?.sourceFilename, names) : undefined,
  );

  // Get resolved progress (Local > Recent) across all devices for this book
  const progress = useMemo(() => {
    if (!id) return null;
    return resolveProgress(bookProgressMap, getDeviceId());
  }, [id, bookProgressMap]);

  // OPTIMIZATION: Memoize the single book result
  return useMemo(() => {
    if (!book) return null;

    const hasCover = staticMeta?.hasCover ?? staticMeta?.coverBlob instanceof Blob;
    const progressPercentage = progress?.percentage || readingListEntry?.percentage || 0;

    return {
      ...book,
      id: book.bookId,  // Alias
      // Prioritize user overrides (Yjs) > Static Metadata > Snapshot
      title: book.customTitle || staticMeta?.title || book.title,
      author: book.customAuthor || staticMeta?.author || book.author,
      coverBlob: staticMeta?.coverBlob || null,
      // OPTIMIZATION: Use Service Worker route
      coverUrl: hasCover ? buildCoverUrl(book.bookId, staticMeta?.fileHash) : undefined,
      fileHash: staticMeta?.fileHash,
      fileSize: staticMeta?.fileSize,
      totalChars: staticMeta?.totalChars,
      version: staticMeta?.version || undefined,
      baseFontSize: staticMeta?.baseFontSize,
      baseLineHeight: staticMeta?.baseLineHeight,
      syntheticToc: staticMeta?.syntheticToc,
      useSyntheticToc: book.useSyntheticToc,

      isOffloaded,

      // Merge progress (max across all devices)
      progress: progressPercentage,
      currentCfi: progress?.currentCfi || undefined
    };
  }, [book, staticMeta, isOffloaded, progress, readingListEntry]);
};

/**
 * Returns the ID of the most recently read book.
 *
 * OPTIMIZATION: Efficiently scans the progress map to find the book with the latest timestamp.
 * This avoids iterating over the entire book library or creating large intermediate arrays.
 *
 * BOLT OPTIMIZATION: Uses `useLocalHistoryStore` (persisted local state) to avoid
 * iterating the `progressMap` on every page turn. Also uses conditional subscription
 * to avoid re-rendering when `progressMap` updates if a local ID is already found.
 */
export const useLastReadBookId = () => {
  const localId = useLocalHistoryStore(state => state.lastReadBookId);

  // Only subscribe to progressMap if localId is missing (first run or reset)
  // If localId is present, we return null for progressMap to avoid re-rendering when progress changes.
  // This is critical for performance during reading, as progressMap updates on every page turn.
  const progressMap = useReadingStateStore(state => !localId ? state.progress : null);

  return useMemo(() => {
    if (localId) return localId;
    if (!progressMap) return null;

    const deviceId = getDeviceId();
    let maxLastRead = 0;
    let lastReadBookId: string | null = null;

    for (const bookId in progressMap) {
      const deviceMap = progressMap[bookId];
      const deviceProgress = deviceMap[deviceId];
      if (deviceProgress && deviceProgress.lastRead > maxLastRead) {
        maxLastRead = deviceProgress.lastRead;
        lastReadBookId = bookId;
      }
    }
    return lastReadBookId;
  }, [localId, progressMap]);
};

/**
 * Returns the most recently read book's CHROME projection (identity + display
 * strings). Uses useLastReadBookId to avoid full library iteration.
 *
 * perf: this feeds the app-wide ReaderControlBar summary pill, which renders
 * the title only — the progress-joined {@link useBook} re-rendered the whole
 * pill on every progress write (including background-TTS ticks on the library
 * route). Progress comes from the percentage selectors instead.
 */
export const useLastReadBook = (): BookChrome | null => {
  const id = useLastReadBookId();
  return useBookChrome(id);
};
