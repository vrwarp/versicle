/**
 * ReadingSessionRecorder — the owning suite.
 *
 * The first describe pins the write behavior (write shapes, guards,
 * panic-save semantics — characterization tier). The serialization describe
 * pins the per-book FIFO: a delayed snap for relocation N can never commit
 * after N+1 (which would leave `currentCfi` pointing backwards).
 *
 * BOTH run against BOTH branches of `commit()` (see {@link MODES}): the
 * coalescing window the app actually ships, and the `commitWindowMs: 0`
 * write-through branch. Running only against zero — a branch nothing in
 * production selects — would leave every one of these assertions validating
 * code the app never executes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateCfiRange } from '@kernel/cfi';
import type { EngineLocation } from '@domains/reader/engine/ReaderEngine';
import {
  ReadingSessionRecorder,
  setActiveReadingSessionRecorder,
  flushActiveReadingSession,
  type ReadingSessionRecorderDeps,
  type SessionResolver,
} from './ReadingSessionRecorder';

const loc = (n: number): EngineLocation => ({
  startCfi: `epubcfi(/6/4!/4/${n * 2}/1:0)`,
  endCfi: `epubcfi(/6/4!/4/${n * 2}/1:9)`,
  sectionHref: 'ch1.xhtml',
  percentage: n / 10,
  atStart: false,
  atEnd: false,
});

const range = (n: number) => generateCfiRange(loc(n).startCfi, loc(n).endCfi);

/**
 * The recorder's PRODUCTION coalescing window, mirrored here because the
 * module keeps it private. `the production default window is 5s` below fails
 * if the two ever disagree.
 */
const COMMIT_WINDOW_MS = 5_000;

/**
 * The two branches of {@link ReadingSessionRecorder.commit}. Only the first
 * ships: nothing in the app passes `commitWindowMs`, so zero is a test-only
 * path that writes through per commit, never opens a window (the no-op CFI
 * guard then falls back to the store) and never reaches the window flush's
 * try/catch. Every describe below runs against both.
 */
interface Mode {
  label: string;
  deps: Partial<ReadingSessionRecorderDeps>;
  /** Does this branch merge a window of commits into ONE store write? */
  merges: boolean;
}

const MODES: Mode[] = [
  { label: 'coalesced (the production default window)', deps: {}, merges: true },
  { label: 'write-through (commitWindowMs: 0)', deps: { commitWindowMs: 0 }, merges: false },
];

/** Resolver whose getRange resolves null → snapping returns the raw CFI. */
const nullResolver: SessionResolver = {
  getRange: async () => null,
  getLanguage: () => 'en',
};

function createRecorder(deps: Partial<ReadingSessionRecorderDeps> = {}) {
  const store = {
    getCurrentCfi: vi.fn<() => string | undefined>(() => undefined),
    updateReadingSession: vi.fn(),
    addCompletedRange: vi.fn(),
  };
  const onHistoryRecorded = vi.fn();
  let nowValue = 100_000;
  const now = vi.fn(() => nowValue);
  const advance = (ms: number) => {
    nowValue += ms;
  };
  const context = { title: 'Chapter One' as string | null, viewMode: 'paginated' as 'paginated' | 'scrolled' };
  const recorder = new ReadingSessionRecorder({
    bookId: 'book-1',
    getResolver: () => nullResolver,
    store,
    getContext: () => context,
    onHistoryRecorded,
    now,
    ...deps,
  });
  return { recorder, store, onHistoryRecorded, advance, context, now: () => nowValue };
}

type Store = ReturnType<typeof createRecorder>['store'];

/** Every range committed to the store, flattened in commit order. */
const committedRanges = (store: Store): string[] =>
  store.updateReadingSession.mock.calls.flatMap((c) =>
    (c[3] as { range: string }[]).map((u) => u.range),
  );

/** The `currentCfi` of each store write, in order. */
const committedPositions = (store: Store): string[] =>
  store.updateReadingSession.mock.calls.map((c) => c[1] as string);

/**
 * Let the FIFO's async snap pass reach its commit, then let the coalescing
 * window's timer fire. Under `commitWindowMs: 0` the second hop does nothing
 * (there is no window); under the production window it is what issues the
 * merged write — so one settle means "one commit has reached the store" on
 * BOTH branches, and the assertions below hold on each.
 */
const settle = async () => {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(COMMIT_WINDOW_MS);
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe.each(MODES)(
  'ReadingSessionRecorder (extracted legacy write behavior) — $label',
  (mode) => {
    const makeRecorder = (overrides: Partial<ReadingSessionRecorderDeps> = {}) =>
      createRecorder({ ...mode.deps, ...overrides });

    it('first relocation writes only the current range, labeled with the event title', async () => {
      const { recorder, store, onHistoryRecorded } = makeRecorder();

      recorder.onRelocated({
        location: loc(1),
        percentage: 0.1,
        title: 'Chapter One',
        viewMode: 'paginated',
        at: 100_000,
      });
      await settle();

      expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
      const [bookId, cfi, pct, updates] = store.updateReadingSession.mock.calls[0];
      expect(bookId).toBe('book-1');
      expect(cfi).toBe(loc(1).startCfi);
      expect(pct).toBe(0.1);
      expect(updates).toEqual([
        {
          range: range(1),
          type: 'page',
          label: 'Chapter One',
        },
      ]);
      // The current range never counts as a history append (the tick fires
      // only for the previous-range entry).
      expect(onHistoryRecorded).not.toHaveBeenCalled();
    });

    it('subsequent relocation appends the previous (snapped) range and ticks history', async () => {
      const { recorder, store, onHistoryRecorded, advance } = makeRecorder();

      recorder.onRelocated({ location: loc(1), percentage: 0.1, title: 'A', viewMode: 'paginated', at: 100_000 });
      await settle();
      advance(5_000);
      recorder.onRelocated({ location: loc(2), percentage: 0.2, title: 'B', viewMode: 'paginated', at: 105_000 });
      await settle();

      expect(store.updateReadingSession).toHaveBeenCalledTimes(2);
      const updates = store.updateReadingSession.mock.calls[1][3];
      expect(updates).toEqual([
        {
          // null-range resolver → snap returns the raw CFIs
          range: range(1),
          type: 'page',
          label: 'Chapter One',
        },
        {
          range: range(2),
          type: 'page',
          label: 'B',
        },
      ]);
      expect(onHistoryRecorded).toHaveBeenCalledTimes(1);
    });

    it("filters the 'Chapter' placeholder from the previous-range label (single-sourced)", async () => {
      const { recorder, store, onHistoryRecorded, advance, context } = makeRecorder();
      context.title = 'Chapter';

      recorder.onRelocated({ location: loc(1), percentage: 0.1, title: 'Chapter', viewMode: 'paginated', at: 100_000 });
      await settle();
      advance(5_000);
      recorder.onRelocated({ location: loc(2), percentage: 0.2, title: 'Chapter', viewMode: 'paginated', at: 105_000 });
      await settle();

      const updates = store.updateReadingSession.mock.calls[1][3];
      // Previous range dropped; current range keeps its (unfiltered) label.
      expect(updates).toHaveLength(1);
      expect(updates[0].label).toBe('Chapter');
      expect(onHistoryRecorded).not.toHaveBeenCalled();
    });

    it('regression: a placeholder-labelled range is not snapped, since it is not recorded', async () => {
      const getRange = vi.fn(async () => null);
      const { recorder, context } = makeRecorder({ getResolver: () => ({ getRange, getLanguage: () => 'en' }) });
      context.title = 'Chapter';

      recorder.onRelocated({ location: loc(1), percentage: 0.1, title: 'Chapter', viewMode: 'paginated', at: 100_000 });
      recorder.onRelocated({ location: loc(2), percentage: 0.2, title: 'Chapter', viewMode: 'paginated', at: 105_000 });
      await settle();
      expect(getRange).not.toHaveBeenCalled();

      context.title = 'A';
      recorder.onRelocated({ location: loc(3), percentage: 0.3, title: 'A', viewMode: 'paginated', at: 110_000 });
      await settle();
      expect(getRange).toHaveBeenCalledTimes(2);
    });

    it('no-op guard: relocation to the saved CFI returns false and writes nothing', async () => {
      const { recorder, store } = makeRecorder();
      store.getCurrentCfi.mockReturnValue(loc(1).startCfi);

      const recorded = recorder.onRelocated({
        location: loc(1),
        percentage: 0.1,
        title: 'A',
        viewMode: 'paginated',
        at: 100_000,
      });
      await settle();

      expect(recorded).toBe(false);
      expect(store.updateReadingSession).not.toHaveBeenCalled();
    });

    it('scrolled mode: previous range saved only after >2s dwell', async () => {
      const { recorder, store, advance } = makeRecorder();

      recorder.onRelocated({ location: loc(1), percentage: 0.1, title: 'A', viewMode: 'scrolled', at: 100_000 });
      await settle();
      advance(500); // fast scroll
      recorder.onRelocated({ location: loc(2), percentage: 0.2, title: 'B', viewMode: 'scrolled', at: 100_500 });
      await settle();

      // Second write has ONLY the current range (dwell too short).
      expect(store.updateReadingSession.mock.calls[1][3]).toHaveLength(1);

      advance(3_000); // slow read
      recorder.onRelocated({ location: loc(3), percentage: 0.3, title: 'C', viewMode: 'scrolled', at: 103_500 });
      await settle();

      const updates = store.updateReadingSession.mock.calls[2][3];
      expect(updates).toHaveLength(2);
      expect(updates[0].type).toBe('scroll');
    });

    it('flushSync (panic save): raw unsnapped range via addCompletedRange after >2s', () => {
      const { recorder, store, advance } = makeRecorder();

      recorder.onRelocated({ location: loc(1), percentage: 0.1, title: 'A', viewMode: 'paginated', at: 100_000 });
      advance(5_000);
      recorder.flushSync();

      expect(store.addCompletedRange).toHaveBeenCalledWith(
        'book-1',
        range(1),
        'page',
        'Chapter One',
      );
    });

    it('flushSync skips short dwells and the Chapter placeholder', () => {
      const { recorder, store, advance, context } = makeRecorder();

      recorder.onRelocated({ location: loc(1), percentage: 0.1, title: 'A', viewMode: 'paginated', at: 100_000 });
      advance(1_000);
      recorder.flushSync();
      expect(store.addCompletedRange).not.toHaveBeenCalled();

      advance(5_000);
      context.title = 'Chapter';
      recorder.flushSync();
      expect(store.addCompletedRange).not.toHaveBeenCalled();
    });

    it('prime() initializes the tracker without recording (import-jump path)', async () => {
      const { recorder, store, advance } = makeRecorder();

      recorder.prime(loc(1), 100_000);
      await settle();
      expect(store.updateReadingSession).not.toHaveBeenCalled();

      advance(5_000);
      recorder.onRelocated({ location: loc(2), percentage: 0.2, title: 'B', viewMode: 'paginated', at: 105_000 });
      await settle();

      // The primed location became the previous range.
      const updates = store.updateReadingSession.mock.calls[0][3];
      expect(updates).toHaveLength(2);
      expect(updates[0].range).toBe(range(1));
    });

    it('dispose() stops recording', async () => {
      const { recorder, store } = makeRecorder();
      recorder.dispose();
      recorder.onRelocated({ location: loc(1), percentage: 0.1, title: 'A', viewMode: 'paginated', at: 100_000 });
      await settle();
      expect(store.updateReadingSession).not.toHaveBeenCalled();
    });
  },
);

describe.each(MODES)('regression: serialized per-book writes (D6 fix, §6) — $label', (mode) => {
  const makeRecorder = (overrides: Partial<ReadingSessionRecorderDeps> = {}) =>
    createRecorder({ ...mode.deps, ...overrides });

  /** Resolver whose getRange resolution order is test-controlled. */
  const makeDelayedResolver = () => {
    const gates = new Map<string, (range: Range | null) => void>();
    const resolver: SessionResolver = {
      getRange: (cfi: string) =>
        new Promise<Range | null>((resolve) => {
          gates.set(cfi, resolve);
        }),
      getLanguage: () => 'en',
    };
    const release = (cfi: string) => {
      gates.get(cfi)?.(null); // null → snap falls back to the raw CFI
      gates.delete(cfi);
    };
    return { resolver, release, gates };
  };

  it('a delayed snap for N never commits after N+1 (FIFO; final currentCfi is N+1)', async () => {
    const { resolver, release } = makeDelayedResolver();
    const { recorder, store, advance } = makeRecorder({ getResolver: () => resolver });

    recorder.onRelocated({ location: loc(1), percentage: 0.1, title: 'A', viewMode: 'paginated', at: 100_000 });
    await settle(); // first event: no previous range → committed without snapping
    expect(store.updateReadingSession).toHaveBeenCalledTimes(1);

    advance(5_000);
    // N: its previous-range snap will hang on the resolver gate.
    recorder.onRelocated({ location: loc(2), percentage: 0.2, title: 'B', viewMode: 'paginated', at: 105_000 });
    advance(5_000);
    // N+1 enqueued while N's snap is still pending.
    recorder.onRelocated({ location: loc(3), percentage: 0.3, title: 'C', viewMode: 'paginated', at: 110_000 });
    await settle();

    // FIFO: N+1 must NOT have committed ahead of N.
    expect(store.updateReadingSession).toHaveBeenCalledTimes(1);

    // Resolve N's snap (after N+1 was enqueued — the out-of-order
    // scenario), then N+1's.
    release(loc(1).startCfi);
    release(loc(1).endCfi);
    await settle();
    release(loc(2).startCfi);
    release(loc(2).endCfi);
    await settle();
    await settle();

    expect(store.updateReadingSession).toHaveBeenCalledTimes(3);
    // Commit order is event order…
    expect(store.updateReadingSession.mock.calls[1][1]).toBe(loc(2).startCfi);
    expect(store.updateReadingSession.mock.calls[2][1]).toBe(loc(3).startCfi);
    // …so the FINAL currentCfi is N+1's.
    const last = store.updateReadingSession.mock.calls.at(-1)!;
    expect(last[1]).toBe(loc(3).startCfi);
    expect(last[2]).toBe(0.3);
  });

  it('flushSync drains queued + in-flight recordings unsnapped; the late async completion drops', async () => {
    const { resolver, release, gates } = makeDelayedResolver();
    const { recorder, store, advance } = makeRecorder({ getResolver: () => resolver });

    recorder.onRelocated({ location: loc(1), percentage: 0.1, title: 'A', viewMode: 'paginated', at: 100_000 });
    await settle();
    store.updateReadingSession.mockClear();

    advance(5_000);
    recorder.onRelocated({ location: loc(2), percentage: 0.2, title: 'B', viewMode: 'paginated', at: 105_000 });
    advance(5_000);
    recorder.onRelocated({ location: loc(3), percentage: 0.3, title: 'C', viewMode: 'paginated', at: 110_000 });
    await settle();
    expect(store.updateReadingSession).not.toHaveBeenCalled(); // both pending on the gate

    advance(5_000);
    recorder.flushSync();

    // Both recordings committed synchronously (raw, unsnapped ranges) in
    // event order — merged into one write on the production path, one write
    // each when coalescing is off — plus the final panic segment.
    expect(store.updateReadingSession).toHaveBeenCalledTimes(mode.merges ? 1 : 2);
    expect(committedRanges(store)).toEqual([range(1), range(2), range(2), range(3)]);
    expect(committedPositions(store).at(-1)).toBe(loc(3).startCfi);
    expect(store.addCompletedRange).toHaveBeenCalledTimes(1);

    // The in-flight snap resolving late must NOT produce a duplicate write.
    const drained = committedRanges(store);
    for (const cfi of [...gates.keys()]) release(cfi);
    await settle();
    await settle();
    expect(store.updateReadingSession).toHaveBeenCalledTimes(mode.merges ? 1 : 2);
    expect(committedRanges(store)).toEqual(drained);
  });

  it('rapid flips: every write commits in event order (no interleaving)', async () => {
    const { recorder, store, advance } = makeRecorder();

    for (let n = 1; n <= 5; n++) {
      recorder.onRelocated({
        location: loc(n),
        percentage: n / 10,
        title: `T${n}`,
        viewMode: 'paginated',
        at: 100_000 + n * 3_000,
      });
      advance(3_000);
    }
    await settle();
    await settle();

    // Coalescing merges the burst into ONE write and the LAST event owns the
    // position; write-through emits one write per commit. Either way nothing
    // interleaves — the commits land strictly in event order.
    expect(committedPositions(store)).toEqual(
      mode.merges ? [loc(5).startCfi] : [1, 2, 3, 4, 5].map((n) => loc(n).startCfi),
    );
    expect(committedPositions(store).at(-1)).toBe(loc(5).startCfi);
    expect(committedRanges(store)).toEqual([
      range(1),
      ...[2, 3, 4, 5].flatMap((n) => [range(n - 1), range(n)]),
    ]);
  });
});

describe('regression: a percentage that becomes known later replaces the saved 0%', () => {
  // A long book's CFI↔percentage registry is generated in the background;
  // when it lands the reader re-reports the SAME CFI with the real value.
  it('writes the new percentage for the unchanged position', async () => {
    const { recorder, store } = createRecorder({ commitWindowMs: 0 });
    store.getCurrentCfi.mockReturnValue(loc(1).startCfi);
    const withPercentage = store as typeof store & { getCurrentPercentage: () => number };
    withPercentage.getCurrentPercentage = () => 0;

    const recorded = recorder.onRelocated({
      location: loc(1),
      percentage: 0.5,
      title: 'A',
      viewMode: 'paginated',
      at: 100_000,
    });
    await settle();

    expect(recorded).toBe(false); // still not a move: no history, no section update
    expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
    expect(store.updateReadingSession).toHaveBeenCalledWith(expect.any(String), loc(1).startCfi, 0.5, [], { byJump: true });
  });

  it('writes nothing when the percentage is unchanged or still unknown', async () => {
    const { recorder, store } = createRecorder({ commitWindowMs: 0 });
    store.getCurrentCfi.mockReturnValue(loc(1).startCfi);
    (store as typeof store & { getCurrentPercentage: () => number }).getCurrentPercentage = () => 0.5;

    recorder.onRelocated({ location: loc(1), percentage: 0.5, title: 'A', viewMode: 'paginated', at: 1 });
    recorder.onRelocated({ location: loc(1), percentage: 0, title: 'A', viewMode: 'paginated', at: 2 });
    await settle();

    expect(store.updateReadingSession).not.toHaveBeenCalled();
  });
});

describe('regression: an estimated percentage gives way to the registry, never the other way round', () => {
  const at = (n: number, percentage: number, over: { estimate?: boolean; byJump?: boolean } = {}) => ({
    location: { ...loc(n), percentage, ...(over.estimate ? { percentageIsEstimate: true } : {}) },
    percentage,
    title: 'A',
    viewMode: 'paginated' as const,
    at: 100_000,
    byJump: over.byJump,
  });
  /** A recorder over a store that remembers what was written to it. */
  const recording = (saved: { cfi?: string; percentage?: number } = {}) => {
    const built = createRecorder();
    const state = { ...saved };
    built.store.getCurrentCfi.mockImplementation(() => state.cfi);
    built.store.updateReadingSession.mockImplementation((_id: string, cfi: string, percentage: number) => {
      Object.assign(state, { cfi, percentage });
    });
    (built.store as Store & { getCurrentPercentage: () => number | undefined }).getCurrentPercentage = () => state.percentage;
    return { ...built, state };
  };

  it('keeps the estimate when the reader leaves before the registry is complete', async () => {
    const { recorder, state } = recording();
    recorder.onRelocated(at(1, 0.42, { estimate: true }));
    recorder.flushSync();
    expect(state).toEqual({ cfi: loc(1).startCfi, percentage: 0.42 });
  });

  it('replaces the estimate once the registry can say, before and after the write', async () => {
    const inWindow = recording();
    inWindow.recorder.onRelocated(at(1, 0.42, { estimate: true }));
    await vi.advanceTimersByTimeAsync(0);
    inWindow.recorder.onRelocated(at(1, 0.4));
    await settle();
    expect(inWindow.store.updateReadingSession).toHaveBeenCalledTimes(1);
    expect(inWindow.state.percentage).toBe(0.4);

    const written = recording();
    written.recorder.onRelocated(at(1, 0.42, { estimate: true }));
    await settle();
    written.recorder.onRelocated(at(1, 0.4));
    expect(written.state.percentage).toBe(0.4);
  });

  it('never replaces a figure with an estimate, but does fill in a missing one', async () => {
    const known = recording({ cfi: loc(1).startCfi, percentage: 0.4 });
    known.recorder.onRelocated(at(1, 0.42, { estimate: true }));
    await settle();
    expect(known.store.updateReadingSession).not.toHaveBeenCalled();

    const missing = recording({ cfi: loc(1).startCfi, percentage: 0 });
    missing.recorder.onRelocated(at(1, 0.42, { estimate: true }));
    await settle();
    expect(missing.state.percentage).toBe(0.42);
  });

  // The reading list gives a finish date to whoever READS past 98%. A better
  // figure for the page being shown is not reading.
  it.each([
    ['read there', { byJump: false }],
    ['jumped there', { byJump: true }],
  ])('repeats how the position was reached: %s', async (_, arrival) => {
    const { recorder, store } = recording();
    recorder.onRelocated(at(1, 0.97, { estimate: true, ...arrival }));
    await settle();
    recorder.onRelocated(at(1, 0.99, { byJump: false }));
    expect(store.updateReadingSession).toHaveBeenLastCalledWith('book-1', loc(1).startCfi, 0.99, [], arrival);
  });

  it.each([
    ['before the write', 0],
    ['after it', 10_000],
  ])('takes pages turned after a jump for part of it until the registry is complete: %s', async (_, wait) => {
    const { recorder, store } = recording();
    recorder.onRelocated(at(1, 0.975, { estimate: true, byJump: true }));
    await settle();
    recorder.onRelocated(at(2, 0.978, { estimate: true, byJump: false }));
    await vi.advanceTimersByTimeAsync(wait);
    recorder.onRelocated(at(2, 0.985, { byJump: false }));
    await settle();
    expect(store.updateReadingSession.mock.calls.at(-1)).toEqual(['book-1', loc(2).startCfi, 0.985, expect.any(Array), { byJump: true }]);

    // From a settled position on, a page turn is reading again.
    recorder.onRelocated(at(3, 0.99, { byJump: false }));
    await settle();
    expect(store.updateReadingSession.mock.calls.at(-1)?.[4]).toEqual({ byJump: false });
  });

  it('still takes them for part of the jump when the book was closed and reopened in between', async () => {
    const saved = { cfi: loc(1).startCfi, percentage: 0.965 };
    const { recorder, store } = recording(saved);
    recorder.onRelocated(at(1, 0.965, { estimate: true, byJump: true }));
    recorder.onRelocated(at(2, 0.977, { estimate: true, byJump: false }));
    await settle();
    recorder.onRelocated(at(2, 0.996, { byJump: false }));
    expect(store.updateReadingSession).toHaveBeenLastCalledWith('book-1', loc(2).startCfi, 0.996, [], { byJump: true });

    // A saved figure of the registry's own needs no settling: pages turned from there are read.
    const settled = recording({ ...saved, percentage: 0.96 });
    settled.recorder.onRelocated(at(1, 0.965, { estimate: true, byJump: true }));
    settled.recorder.onRelocated(at(2, 0.977, { estimate: true, byJump: false }));
    await settle();
    settled.recorder.onRelocated(at(2, 0.996, { byJump: false }));
    expect(settled.store.updateReadingSession).toHaveBeenLastCalledWith('book-1', loc(2).startCfi, 0.996, [], { byJump: false });
  });

  // The registry gives a title page after a cover without text 0. Kept as an
  // estimate, it would count as a place and hide the one on another device.
  it.each([
    ['before the write', 0],
    ['after it', 10_000],
  ])('lets the registry replace an estimate by 0: %s', async (_, wait) => {
    const { recorder, state } = recording();
    recorder.onRelocated(at(1, 0.006, { estimate: true }));
    await vi.advanceTimersByTimeAsync(wait);
    recorder.onRelocated(at(1, 0));
    await settle();
    expect(state).toEqual({ cfi: loc(1).startCfi, percentage: 0 });
  });

  it('counts a book opened at its saved place as a jump there', async () => {
    const { recorder, store } = recording({ cfi: loc(1).startCfi, percentage: 0.97 });
    recorder.onRelocated(at(1, 0.99));
    expect(store.updateReadingSession).toHaveBeenCalledWith('book-1', loc(1).startCfi, 0.99, [], { byJump: true });
  });
});

/**
 * perf/durability: the progress store is a CRDT, and Yjs is append-only, so
 * a per-relocation `updateReadingSession` would leave ~65 bytes of PERMANENT
 * Y.Doc growth (tombstones and delete-set ranges survive `encodeStateAsUpdate`)
 * — 22ms of cold-boot `Y.applyUpdate` at 500 turns against 283ms at 40k, and a
 * document the user carries and syncs forever. Commits are merged into a time
 * window and issued as ONE write; the durability contract is what these pin.
 *
 * These run against the module's OWN default — nothing here passes
 * `commitWindowMs`, exactly as the app does not.
 */
describe('regression: coalesced CRDT commits', () => {
  /** A recorder with the live production window. */
  const windowed = (overrides: Partial<ReadingSessionRecorderDeps> = {}) => createRecorder(overrides);

  const relocate = (
    recorder: ReadingSessionRecorder,
    n: number,
    at: number,
  ): boolean | undefined =>
    recorder.onRelocated({
      location: loc(n),
      percentage: n / 10,
      title: `T${n}`,
      viewMode: 'paginated',
      at,
    });

  it('the production default window is 5s — nothing writes until it elapses', async () => {
    const { recorder, store } = windowed();

    relocate(recorder, 1, 100_000);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(COMMIT_WINDOW_MS - 1);
    expect(store.updateReadingSession).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
  });

  it('merges a window of relocations into ONE store write, newest position last', async () => {
    const { recorder, store, advance } = windowed();

    for (let n = 1; n <= 3; n++) {
      relocate(recorder, n, 100_000 + n * 1_000);
      advance(1_000);
      await vi.advanceTimersByTimeAsync(1_000);
    }

    // Still inside the window: nothing has reached the CRDT yet.
    expect(store.updateReadingSession).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5_000);

    expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
    const [bookId, cfi, pct, updates] = store.updateReadingSession.mock.calls[0];
    expect(bookId).toBe('book-1');
    // The LAST event owns the position…
    expect(cfi).toBe(loc(3).startCfi);
    expect(pct).toBe(0.3);
    // …and no range is lost: 3 current ranges + the 2 qualifying previous ones.
    expect(updates.map((u: { range: string }) => u.range)).toEqual([
      range(1),
      range(1),
      range(2),
      range(2),
      range(3),
    ]);
  });

  it('flushSync still drains the window immediately, before the panic segment', async () => {
    const { recorder, store, advance } = windowed();

    relocate(recorder, 1, 100_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.updateReadingSession).not.toHaveBeenCalled();

    advance(5_000);
    recorder.flushSync();

    expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
    expect(store.updateReadingSession.mock.calls[0][1]).toBe(loc(1).startCfi);
    expect(store.addCompletedRange).toHaveBeenCalledTimes(1);
    // Ordering: the session write lands before the final completed range.
    expect(store.updateReadingSession.mock.invocationCallOrder[0]).toBeLessThan(
      store.addCompletedRange.mock.invocationCallOrder[0],
    );
  });

  it('flushPending drains the queue AND the window without a panic segment', async () => {
    const { recorder, store, advance } = windowed();

    relocate(recorder, 1, 100_000);
    advance(3_000);
    await vi.advanceTimersByTimeAsync(0);
    relocate(recorder, 2, 103_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.updateReadingSession).not.toHaveBeenCalled();

    // What the owner wires to visibilitychange → hidden / pagehide.
    recorder.flushPending();

    expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
    expect(store.updateReadingSession.mock.calls[0][1]).toBe(loc(2).startCfi);
    expect(store.addCompletedRange).not.toHaveBeenCalled();

    // Drained: the window timer has nothing left to write.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
  });

  it('the no-op guard reads the OPEN window, not the (still stale) store', async () => {
    const { recorder, store } = windowed();

    relocate(recorder, 1, 100_000);
    await vi.advanceTimersByTimeAsync(0);
    // The store has not been written yet, but the position is committed:
    // a repeat relocation to it must still be a no-op.
    expect(relocate(recorder, 1, 101_000)).toBe(false);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
  });

  it('the active-recorder registry drains the window (the E2E persistence flush)', async () => {
    const { recorder, store } = windowed();
    setActiveReadingSessionRecorder(recorder);
    try {
      relocate(recorder, 1, 100_000);
      await vi.advanceTimersByTimeAsync(0);
      expect(store.updateReadingSession).not.toHaveBeenCalled();

      flushActiveReadingSession();
      expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
      expect(store.updateReadingSession.mock.calls[0][1]).toBe(loc(1).startCfi);
    } finally {
      setActiveReadingSessionRecorder(null);
    }
    // Cleared: a stale registry entry must not write for a torn-down reader.
    expect(() => flushActiveReadingSession()).not.toThrow();
  });

  it('dispose issues the window and leaves no timer behind', async () => {
    const { recorder, store } = windowed();

    relocate(recorder, 1, 100_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.updateReadingSession).not.toHaveBeenCalled();

    recorder.dispose();

    expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
  });
});

describe.each(MODES)(
  'regression: a flip back to the saved position while the flip away is still snapping — $label',
  (mode) => {
    it('records the return instead of dropping it as unchanged', async () => {
      // Every snap hangs until the test releases it.
      const waiting: ((range: Range | null) => void)[] = [];
      const resolver: SessionResolver = {
        getRange: () => new Promise<Range | null>((resolve) => waiting.push(resolve)),
        getLanguage: () => 'en',
      };
      const releaseAll = () => waiting.splice(0).forEach((resolve) => resolve(null));
      const { recorder, store, advance } = createRecorder({ ...mode.deps, getResolver: () => resolver });
      const relocate = (n: number, at: number) =>
        recorder.onRelocated({ location: loc(n), percentage: n / 10, title: 'A', viewMode: 'paginated', at });

      relocate(1, 100_000);
      await settle();
      // The store now holds page 1.
      store.getCurrentCfi.mockReturnValue(loc(1).startCfi);

      advance(5_000);
      expect(relocate(2, 105_000)).toBe(true); // its snap hangs: still in the FIFO
      advance(1_000);
      // Back to page 1 before page 2 committed. The store still says page 1,
      // but the reader has been to page 2 since: this is a move.
      expect(relocate(1, 106_000)).toBe(true);

      releaseAll();
      await settle();
      releaseAll();
      await settle();
      await settle();

      // The reader is on page 1, so that is the final saved position.
      expect(committedPositions(store).at(-1)).toBe(loc(1).startCfi);
    });

    it('still treats a repeat of the position being snapped as unchanged', async () => {
      const { recorder, store } = createRecorder(mode.deps);
      const relocate = (n: number, at: number) =>
        recorder.onRelocated({ location: loc(n), percentage: n / 10, title: 'A', viewMode: 'paginated', at });

      expect(relocate(2, 100_000)).toBe(true);
      expect(relocate(2, 100_500)).toBe(false);
      await settle();

      expect(store.updateReadingSession).toHaveBeenCalledTimes(1);
      expect(committedPositions(store)).toEqual([loc(2).startCfi]);
    });
  },
);
