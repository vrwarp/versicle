/**
 * Re-ingest wave pins: the stamp-based detection matrix, the NFKD restamp
 * fast path, idle resumability via stamps, the old-row-retention failure
 * path (the alignment self-check), and the no-binary skip.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  runReingestWave,
  rowsAreNfkdInvariant,
  derivedContentSane,
  type ReingestWaveDeps,
} from './reingest';
import { TTS_EXTRACTION_VERSION } from '@lib/ingestion/sentence-extraction';
import type { CacheTtsPreparationRow } from '@data/rows/cache';
import type { ChapterMapping } from './import/extract';

const row = (
  bookId: string,
  texts: string[],
  extractionVersion?: number,
): CacheTtsPreparationRow => ({
  id: `${bookId}-ch1`,
  bookId,
  sectionId: 'ch1.xhtml',
  sentences: texts.map((text, i) => ({ text, cfi: `epubcfi(/6/2!/4/${i})` })),
  extractionVersion,
});

const mapping = (sentenceCount: number): ChapterMapping => ({
  syntheticToc: [],
  sections: [],
  ttsContentBatches:
    sentenceCount === 0
      ? []
      : [row('x', Array.from({ length: sentenceCount }, (_, i) => `s${i}`), 3)],
  tableBatches: [],
  searchSections: [],
  totalChars: sentenceCount * 10,
  chapterTitles: new Map(),
});

function makeDeps(overrides: Partial<ReingestWaveDeps> = {}): ReingestWaveDeps & {
  restamp: ReturnType<typeof vi.fn>;
  reingest: ReturnType<typeof vi.fn>;
} {
  return {
    listVersions: vi.fn(async () => new Map<string, number>()),
    listRows: vi.fn(async () => []),
    restamp: vi.fn(async () => undefined),
    hasLocalBinary: vi.fn(async () => true),
    reingest: vi.fn(async () => undefined),
    yieldToHost: () => Promise.resolve(),
    ...overrides,
  } as ReingestWaveDeps & { restamp: ReturnType<typeof vi.fn>; reingest: ReturnType<typeof vi.fn> };
}

describe('rowsAreNfkdInvariant', () => {
  it('accepts pure-ASCII and pre-composed-free text', () => {
    expect(rowsAreNfkdInvariant([row('b', ['plain ascii.', 'more text']) ])).toBe(true);
  });

  it('rejects text containing decomposable characters (é, ﬁ)', () => {
    expect(rowsAreNfkdInvariant([row('b', ['café society'])])).toBe(false);
    expect(rowsAreNfkdInvariant([row('b', ['the ﬁrst'])])).toBe(false);
  });
});

describe('derivedContentSane (the R4 self-check)', () => {
  const oldRows = [row('b', ['a', 'b', 'c', 'd'], 1)];

  it('accepts comparable extraction sizes', () => {
    expect(derivedContentSane(oldRows, mapping(4))).toBe(true);
    expect(derivedContentSane(oldRows, mapping(2))).toBe(true); // ≥50% floor
  });

  it('rejects collapsed extractions (old rows retained)', () => {
    expect(derivedContentSane(oldRows, mapping(0))).toBe(false);
    expect(derivedContentSane(oldRows, mapping(1))).toBe(false);
  });

  it('accepts anything when there was nothing to lose', () => {
    expect(derivedContentSane([], mapping(0))).toBe(true);
  });
});

describe('runReingestWave', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('detection matrix: restamps invariant v1, reingests drifted v1 + v2, skips v3', async () => {
    const deps = makeDeps({
      listVersions: vi.fn(
        async () =>
          new Map([
            ['v1-ascii', 1], // implicit v1, NFKD-invariant → restamp fast path
            ['v1-drifted', 1], // v1 with decomposable chars → reingest
            ['v2-book', 2], // raw-at-rest convergence → reingest
            ['v3-book', TTS_EXTRACTION_VERSION], // current → untouched
          ]),
      ),
      listRows: vi.fn(async (bookId: string) =>
        bookId === 'v1-ascii' ? [row(bookId, ['plain ascii'])] : [row(bookId, ['café'])],
      ),
    });

    const report = await runReingestWave(deps);

    expect(report.restamped).toEqual(['v1-ascii']);
    expect(deps.restamp).toHaveBeenCalledWith('v1-ascii', 2);
    // Drifted v1 first (the user-visible fix), then v2 convergence.
    expect(report.reingested).toEqual(['v1-drifted', 'v2-book']);
    expect(deps.reingest).not.toHaveBeenCalledWith('v3-book');
    expect(deps.reingest).not.toHaveBeenCalledWith('v1-ascii');
  });

  it('skips offloaded/ghost books (no binary — they heal on restore/import)', async () => {
    const deps = makeDeps({
      listVersions: vi.fn(async () => new Map([['offloaded', 2]])),
      hasLocalBinary: vi.fn(async () => false),
    });

    const report = await runReingestWave(deps);
    expect(report.skipped).toEqual(['offloaded']);
    expect(deps.reingest).not.toHaveBeenCalled();
  });

  it('a failed re-extract is reported and never blocks the rest of the wave (R4)', async () => {
    const deps = makeDeps({
      listVersions: vi.fn(async () => new Map([['bad', 2], ['good', 2]])),
      reingest: vi.fn(async (bookId: string) => {
        if (bookId === 'bad') throw new Error('verification failed');
      }),
    });

    const report = await runReingestWave(deps);
    expect(report.failed).toEqual(['bad']);
    expect(report.reingested).toEqual(['good']);
  });

  it('is resumable: the stamp is the durable marker, so a second wave has nothing to do', async () => {
    // Simulate a persistent stamp table mutated by restamp/reingest.
    const versions = new Map([
      ['a', 1],
      ['b', 2],
    ]);
    const deps = makeDeps({
      listVersions: vi.fn(async () => new Map(versions)),
      listRows: vi.fn(async () => [row('a', ['ascii only'])]),
      restamp: vi.fn(async (bookId: string, version: number) => {
        versions.set(bookId, version);
      }),
      reingest: vi.fn(async (bookId: string) => {
        versions.set(bookId, TTS_EXTRACTION_VERSION);
      }),
    });

    const first = await runReingestWave(deps);
    expect(first.restamped).toEqual(['a']);
    expect(first.reingested).toEqual(['b']);

    // Second wave: 'b' is stamped v3 (done); 'a' is v2 → only convergence work remains.
    const second = await runReingestWave(deps);
    expect(second.restamped).toEqual([]);
    expect(second.reingested).toEqual(['a']);

    const third = await runReingestWave(deps);
    expect(third.restamped).toEqual([]);
    expect(third.reingested).toEqual([]);
  });

  it('the defer/shutdown check stops between books without losing completed work', async () => {
    let processed = 0;
    const deps = makeDeps({
      listVersions: vi.fn(async () => new Map([['a', 2], ['b', 2], ['c', 2]])),
      reingest: vi.fn(async () => {
        processed += 1;
      }),
      shouldContinue: () => processed < 1,
    });

    const report = await runReingestWave(deps);
    expect(report.reingested).toEqual(['a']);
    expect(deps.reingest).toHaveBeenCalledTimes(1);
  });

  it('yields to the host between books, and defaults to a real macrotask yield', async () => {
    const yields: number[] = [];
    const deps = makeDeps({
      listVersions: vi.fn(async () => new Map([['a', 2], ['b', 2]])),
      yieldToHost: async () => {
        yields.push(yields.length);
      },
    });

    await runReingestWave(deps);

    // One per detection-loop book plus one per processed book.
    expect(yields.length).toBe(4);
  });

  it('the DEFAULT yield actually yields (no injected scheduler)', async () => {
    const deps = makeDeps({ listVersions: vi.fn(async () => new Map([['a', 2]])) });
    delete (deps as Partial<ReingestWaveDeps>).yieldToHost;
    let macrotaskRan = false;
    setTimeout(() => {
      macrotaskRan = true;
    }, 0);

    await runReingestWave(deps);

    // The wave awaited at least one real macrotask, so the timer above fired.
    expect(macrotaskRan).toBe(true);
    expect(deps.reingest).toHaveBeenCalledWith('a');
  });

  it('stops during DETECTION, before any book is touched', async () => {
    const deps = makeDeps({
      listVersions: vi.fn(async () => new Map([['a', 2], ['b', 2]])),
      shouldContinue: () => false,
    });

    const report = await runReingestWave(deps);

    expect(report).toEqual({ restamped: [], reingested: [], failed: [], skipped: [] });
    expect(deps.reingest).not.toHaveBeenCalled();
    expect(deps.listRows).not.toHaveBeenCalled();
  });

  it('a wave that did nothing at all logs nothing', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    info.mockClear();
    const deps = makeDeps({ listVersions: vi.fn(async () => new Map([['v3', TTS_EXTRACTION_VERSION]])) });

    const report = await runReingestWave(deps);

    expect(report.restamped).toEqual([]);
    expect(info.mock.calls.some((c) => c.map(String).join(' ').includes('Re-ingest wave'))).toBe(
      false
    );
  });

  it('a wave that ONLY skipped logs nothing either — nothing changed', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    info.mockClear();
    const deps = makeDeps({
      listVersions: vi.fn(async () => new Map([['ghost', 2]])),
      hasLocalBinary: vi.fn(async () => false),
    });

    const report = await runReingestWave(deps);

    expect(report.skipped).toEqual(['ghost']);
    expect(info.mock.calls.some((c) => c.map(String).join(' ').includes('Re-ingest wave'))).toBe(
      false
    );
  });

  it.each([
    ['restamped', new Map([['a', 1]]), true],
    ['reingested', new Map([['a', 2]]), false],
  ])('a wave that %s summarizes its counts', async (_label, versions, invariant) => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    info.mockClear();
    const deps = makeDeps({
      listVersions: vi.fn(async () => versions as Map<string, number>),
      listRows: vi.fn(async (bookId: string) => [row(bookId, [invariant ? 'ascii' : 'caf\u00e9'])]),
    });

    await runReingestWave(deps);

    const line = info.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
    expect(line).toContain('Re-ingest wave');
    expect(line).toContain('restamped');
    expect(line).toContain('skipped (no binary)');
  });

  it('a wave whose only outcome is a FAILURE still summarizes, and names the book', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    info.mockClear();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    warn.mockClear();
    const deps = makeDeps({
      listVersions: vi.fn(async () => new Map([['broken', 2]])),
      reingest: vi.fn(async () => {
        throw new Error('extraction collapsed');
      }),
    });

    const report = await runReingestWave(deps);

    expect(report.failed).toEqual(['broken']);
    expect(info.mock.calls.map((c) => c.map(String).join(' ')).join('\n')).toContain(
      '1 failed (old rows retained)'
    );
    expect(warn.mock.calls.map((c) => c.map(String).join(' ')).join('\n')).toContain(
      'Re-ingest failed for broken; old rows retained'
    );
  });
});

/**
 * The wave's candidacy scan (`listVersions`) is a cursor over EVERY
 * `cache_tts_preparation` row of every book — all of a book's sentences
 * deserialized to read one integer — so a library with nothing left to
 * converge must not pay for it on every boot. A marker written when a wave
 * ends with zero candidates short-circuits the scan until the extraction
 * constant moves.
 */
describe('regression: a converged library does not re-scan', () => {
  it('runs listVersions once across two waves, then skips it', async () => {
    let marker: number | undefined;
    const deps = makeDeps({
      // Both books are already at the current version — zero candidates.
      listVersions: vi.fn(async () => new Map([['a', TTS_EXTRACTION_VERSION], ['b', TTS_EXTRACTION_VERSION]])),
      convergedVersion: async () => marker,
      markConverged: async (version: number) => {
        marker = version;
      },
    });

    await runReingestWave(deps);
    expect(marker).toBe(TTS_EXTRACTION_VERSION);
    expect(deps.listVersions).toHaveBeenCalledTimes(1);

    // Second boot: the marker answers, the store is never touched.
    await runReingestWave(deps);
    expect(deps.listVersions).toHaveBeenCalledTimes(1);
  });

  it('does not mark convergence while a candidate remains', async () => {
    let marker: number | undefined;
    const deps = makeDeps({
      listVersions: vi.fn(async () => new Map([['old', 2]])),
      convergedVersion: async () => marker,
      markConverged: async (version: number) => {
        marker = version;
      },
    });

    await runReingestWave(deps);

    expect(marker).toBeUndefined();
    // …so the next wave scans again.
    await runReingestWave(deps);
    expect(deps.listVersions).toHaveBeenCalledTimes(2);
  });

  it('does not mark convergence for a wave the defer toggle aborted', async () => {
    let marker: number | undefined;
    const deps = makeDeps({
      listVersions: vi.fn(async () => new Map([['a', TTS_EXTRACTION_VERSION]])),
      shouldContinue: () => false,
      convergedVersion: async () => marker,
      markConverged: async (version: number) => {
        marker = version;
      },
    });

    await runReingestWave(deps);

    expect(marker).toBeUndefined();
  });

  it('keeps scanning when no marker seam is wired (pre-marker behavior)', async () => {
    const deps = makeDeps({
      listVersions: vi.fn(async () => new Map([['a', TTS_EXTRACTION_VERSION]])),
    });

    await runReingestWave(deps);
    await runReingestWave(deps);

    expect(deps.listVersions).toHaveBeenCalledTimes(2);
  });
});
