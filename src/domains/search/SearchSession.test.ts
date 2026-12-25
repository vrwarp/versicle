/**
 * SearchSession lifecycle suite: real engine through the injected factory,
 * repo-backed indexing, dispose-during-index, engine-crash reset. No worker,
 * no reader imports.
 */
import { describe, it, expect, vi } from 'vitest';
import { SearchEngine } from '@lib/search-engine';
import {
  SearchSession,
  type SearchEngineHandle,
  type SearchEngineProtocol,
  type SearchTextSource,
} from './SearchSession';
import { chunkSection } from './chunker';
import { effectiveSectionHash } from './sectionHash';
import { MockEmbeddingClient } from '@domains/google';
import { NetRateLimitedError } from '~types/errors';
import type { EmbeddedRowView, EmbeddingClientPort } from './embeddingPort';
import type { CacheEmbedJobsRow } from '@data/rows/cache';

function makeFactory() {
  const created: { engine: SearchEngine; dispose: ReturnType<typeof vi.fn> }[] = [];
  let errorListener: ((error: unknown) => void) | null = null;

  const factory = (): SearchEngineHandle => {
    const engine = new SearchEngine();
    const handle = {
      engine,
      dispose: vi.fn(),
      onError(listener: (error: unknown) => void) {
        errorListener = listener;
        return () => {
          errorListener = null;
        };
      },
    };
    created.push(handle);
    return handle;
  };

  return {
    factory,
    created,
    crash(error: unknown) {
      errorListener?.(error);
    },
  };
}

const corpus = (text = 'Call me Ishmael. Some years ago.') => ({
  extractionVersion: 3,
  sections: [{ href: 'ch1.xhtml', title: 'Chapter 1', text }],
});

describe('SearchSession', () => {
  it('indexes provided sections and searches with per-occurrence results', async () => {
    const { factory } = makeFactory();
    const session = new SearchSession({ engineFactory: factory });

    const outcome = await session.index('bk-1', [
      { id: 's1', href: 'ch1.xhtml', title: 'One', text: 'apple Apple' },
    ]);
    expect(outcome).toBe('indexed');
    expect(session.isIndexed('bk-1')).toBe(true);

    const { results, truncated } = await session.search('bk-1', 'apple');
    expect(truncated).toBe(false);
    expect(results.map((r) => r.occurrence)).toEqual([1, 2]);
    expect(results[0].sectionTitle).toBe('One');
  });

  it('falls back to the persisted corpus and reports no-text when neither exists', async () => {
    const { factory } = makeFactory();
    const textSource: SearchTextSource = {
      get: vi.fn(async (bookId: string) => (bookId === 'has-text' ? corpus() : undefined)),
    };
    const session = new SearchSession({ engineFactory: factory, textSource });

    await expect(session.index('has-text')).resolves.toBe('indexed');
    expect((await session.search('has-text', 'Ishmael')).results).toHaveLength(1);

    await expect(session.index('no-text')).resolves.toBe('no-text');
    expect(session.isIndexed('no-text')).toBe(false);
  });

  it('dedupes concurrent index calls for the same book (one extraction, one task)', async () => {
    const { factory } = makeFactory();
    let resolveGet: (row: ReturnType<typeof corpus>) => void;
    const textSource: SearchTextSource = {
      get: vi.fn(
        () =>
          new Promise<ReturnType<typeof corpus>>((resolve) => {
            resolveGet = resolve;
          }),
      ),
    };
    const session = new SearchSession({ engineFactory: factory, textSource });

    const a = session.index('bk-1');
    const b = session.index('bk-1');
    resolveGet!(corpus());

    await expect(Promise.all([a, b])).resolves.toEqual(['indexed', 'indexed']);
    expect(textSource.get).toHaveBeenCalledTimes(1);
  });

  it('dispose() rejects in-flight indexing (SEARCH_SESSION_DISPOSED) and clears caches', async () => {
    const { factory, created } = makeFactory();
    let resolveGet: (row: ReturnType<typeof corpus>) => void;
    const textSource: SearchTextSource = {
      get: () =>
        new Promise((resolve) => {
          resolveGet = resolve;
        }),
    };
    const session = new SearchSession({ engineFactory: factory, textSource });

    const pending = session.index('bk-1');
    session.dispose();
    resolveGet!(corpus());

    await expect(pending).rejects.toMatchObject({ code: 'SEARCH_SESSION_DISPOSED' });
    expect(session.isIndexed('bk-1')).toBe(false);
    // dispose() before the engine was ever constructed: nothing to release.
    expect(created).toHaveLength(0);
  });

  it('dispose() releases the engine handle and is idempotent', async () => {
    const { factory, created } = makeFactory();
    const session = new SearchSession({ engineFactory: factory });
    await session.index('bk-1', [{ id: 's1', href: 'c.xhtml', text: 'hello' }]);

    session.dispose();
    session.dispose();

    expect(created).toHaveLength(1);
    expect(created[0].dispose).toHaveBeenCalledTimes(1);
    expect(session.isIndexed('bk-1')).toBe(false);
  });

  it('an engine crash resets state, notifies onError, and the next search gets a fresh engine', async () => {
    const { factory, created, crash } = makeFactory();
    const onError = vi.fn();
    const session = new SearchSession({ engineFactory: factory, onError });

    await session.index('bk-1', [{ id: 's1', href: 'c.xhtml', text: 'hello world' }]);
    expect(session.isIndexed('bk-1')).toBe(true);

    const boom = new Error('worker died');
    crash(boom);

    // The dead-worker state is gone: no stale isIndexed:true.
    expect(onError).toHaveBeenCalledWith(boom);
    expect(session.isIndexed('bk-1')).toBe(false);
    expect(created[0].dispose).toHaveBeenCalledTimes(1);

    // Re-index transparently constructs a NEW engine.
    await session.index('bk-1', [{ id: 's1', href: 'c.xhtml', text: 'hello world' }]);
    expect(created).toHaveLength(2);
    expect((await session.search('bk-1', 'world')).results).toHaveLength(1);
  });

  describe('regression: a dead engine settles the calls it never answered', () => {
    /** A worker that takes calls and never answers `method` — what a crash mid-call leaves behind. */
    const silentOn = (method: 'initIndex' | 'searchDetailed') => {
      const { factory, crash } = makeFactory();
      const silentFactory = (): SearchEngineHandle => {
        const handle = factory();
        handle.engine[method] = () => new Promise<never>(() => {});
        return handle;
      };
      return { factory: silentFactory, crash };
    };

    it('rejects a search that was waiting when the engine crashed', async () => {
      const { factory, crash } = silentOn('searchDetailed');
      const session = new SearchSession({ engineFactory: factory });
      const pending = session.search('bk-1', 'world');

      crash(new Error('worker died'));

      await expect(pending).rejects.toMatchObject({ code: 'SEARCH_SESSION_DISPOSED' });
    });

    it('rejects indexing that was waiting when the engine crashed', async () => {
      const { factory, crash } = silentOn('initIndex');
      const session = new SearchSession({ engineFactory: factory });
      const pending = session.index('bk-1', [{ id: 's1', href: 'c.xhtml', text: 'hello' }]);

      crash(new Error('worker died'));

      await expect(pending).rejects.toMatchObject({ code: 'SEARCH_SESSION_DISPOSED' });
      expect(session.isIndexed('bk-1')).toBe(false);
    });
  });
});

// ── Hybrid semantic query path ───────────────────────────────────────────────

const DIMS = 8;

/** A section whose text chunks deterministically (matches the indexer's defaults). */
const SEMANTIC_TEXT =
  'Call me Ishmael. Some years ago, never mind how long precisely, I thought I would sail about a little. ' +
  'The white whale swam beneath the moonlit waves toward the distant horizon.';
const SEMANTIC_HREF = 'ch1.xhtml';

/**
 * The int8 quantizer port (reuse the real SearchEngine helper, the same instance
 * shape the controller passes).
 */
const quantize = (vec: Float32Array) => new SearchEngine().quantizeInt8PerVector(vec);

/**
 * Seed an embedded row exactly the way the indexer does: chunk the
 * section, embed each chunk under the 'document' profile, quantize + pack. Row r
 * ↔ chunk r, so semanticRank's re-chunk alignment holds.
 */
async function seededEmbeddedRow(
  client: EmbeddingClientPort,
  extractionVersion = 3,
): Promise<EmbeddedRowView> {
  const { chunks } = chunkSection({ href: SEMANTIC_HREF, title: 'Chapter 1', text: SEMANTIC_TEXT });
  const { vectors } = await client.embed(
    chunks.map((c) => c.text),
    { profile: 'document', bookId: 'bk-1', interactive: true },
  );
  const packed = new Int8Array(vectors.length * DIMS);
  const scales = new Float32Array(vectors.length);
  vectors.forEach((vec, i) => {
    const { vectors: q, scale } = quantize(vec);
    packed.set(q, i * DIMS);
    scales[i] = scale;
  });
  return {
    bookId: 'bk-1',
    model: 'mock-embed',
    dims: DIMS,
    quant: 'int8-pervec',
    extractionVersion,
    sections: [
      {
        href: SEMANTIC_HREF,
        sectionTextHash: 'h1',
        chunks: chunks.map((c) => ({ cfiStart: '', cfiEnd: '', tokenCount: c.tokenCount })),
        vectors: packed,
        scales,
      },
    ],
  };
}

const semanticTextSource = (extractionVersion = 3): SearchTextSource => ({
  get: vi.fn(async () => ({
    extractionVersion,
    sections: [{ href: SEMANTIC_HREF, title: 'Chapter 1', text: SEMANTIC_TEXT }],
  })),
});

const semanticConfig = (enabled = true) => () => ({ enabled, model: 'mock-embed', dims: DIMS });

describe('SearchSession — hybrid semantic query path (Increment D)', () => {
  it('caches the query embedding: two identical searches embed exactly once', async () => {
    const { factory } = makeFactory();
    // Spy on the mock client's embed, but seed the corpus through a separate
    // fixture instance so the seeding embeds (document profile) are not counted.
    const seedClient = new MockEmbeddingClient({ dims: DIMS });
    const embedded = await seededEmbeddedRow(seedClient);

    const queryClient = new MockEmbeddingClient({ dims: DIMS });
    const embedSpy = vi.spyOn(queryClient, 'embed');

    const session = new SearchSession({
      engineFactory: factory,
      textSource: semanticTextSource(),
      embeddingClient: queryClient,
      embeddingsSource: { get: vi.fn(async () => embedded) },
      quantize,
      getSemanticConfig: semanticConfig(true),
    });
    await session.index('bk-1', [{ id: 's1', href: SEMANTIC_HREF, title: 'Chapter 1', text: SEMANTIC_TEXT }]);

    const first = await session.search('bk-1', 'great white whale');
    const second = await session.search('bk-1', 'great white whale');

    // The repeated query reused the cached vector — exactly one query embed.
    expect(embedSpy).toHaveBeenCalledTimes(1);
    expect(embedSpy).toHaveBeenCalledWith(
      ['great white whale'],
      expect.objectContaining({ profile: 'query', bookId: 'bk-1', interactive: true }),
    );
    // Fusion preserves the regex result (none here) + semantic hits.
    expect(first.results.length).toBeGreaterThan(0);
    expect(second.results).toEqual(first.results);
  });

  it('regex is the DEFAULT when semantic is OFF (zero embed calls, result == regex)', async () => {
    const { factory } = makeFactory();
    const embedded = await seededEmbeddedRow(new MockEmbeddingClient({ dims: DIMS }));
    const queryClient = new MockEmbeddingClient({ dims: DIMS });
    const embedSpy = vi.spyOn(queryClient, 'embed');

    const session = new SearchSession({
      engineFactory: factory,
      textSource: semanticTextSource(),
      embeddingClient: queryClient,
      embeddingsSource: { get: vi.fn(async () => embedded) },
      quantize,
      getSemanticConfig: semanticConfig(false), // OFF
    });
    await session.index('bk-1', [{ id: 's1', href: SEMANTIC_HREF, title: 'Chapter 1', text: SEMANTIC_TEXT }]);

    const result = await session.search('bk-1', 'Ishmael');
    const regexOnly = await session.search('bk-1', 'Ishmael'); // recompute regex for parity

    expect(embedSpy).not.toHaveBeenCalled();
    // Identical to a pure regex searchDetailed (one occurrence of "Ishmael").
    expect(result.results.map((r) => r.charOffset)).toEqual(regexOnly.results.map((r) => r.charOffset));
    expect(result.results).toHaveLength(1);
  });

  it('regex is the DEFAULT when the client is unconfigured (no embed)', async () => {
    const { factory } = makeFactory();
    const embedded = await seededEmbeddedRow(new MockEmbeddingClient({ dims: DIMS }));
    const queryClient = new MockEmbeddingClient({ dims: DIMS, configured: false });
    const embedSpy = vi.spyOn(queryClient, 'embed');

    const session = new SearchSession({
      engineFactory: factory,
      textSource: semanticTextSource(),
      embeddingClient: queryClient,
      embeddingsSource: { get: vi.fn(async () => embedded) },
      quantize,
      getSemanticConfig: semanticConfig(true),
    });
    await session.index('bk-1', [{ id: 's1', href: SEMANTIC_HREF, title: 'Chapter 1', text: SEMANTIC_TEXT }]);

    const result = await session.search('bk-1', 'Ishmael');
    expect(embedSpy).not.toHaveBeenCalled();
    expect(result.results).toHaveLength(1);
  });

  it('regex is the DEFAULT when the book is not embedded (empty row → no embed)', async () => {
    const { factory } = makeFactory();
    const queryClient = new MockEmbeddingClient({ dims: DIMS });
    const embedSpy = vi.spyOn(queryClient, 'embed');

    const session = new SearchSession({
      engineFactory: factory,
      textSource: semanticTextSource(),
      embeddingClient: queryClient,
      embeddingsSource: { get: vi.fn(async () => undefined) }, // never embedded
      quantize,
      getSemanticConfig: semanticConfig(true),
    });
    await session.index('bk-1', [{ id: 's1', href: SEMANTIC_HREF, title: 'Chapter 1', text: SEMANTIC_TEXT }]);

    const result = await session.search('bk-1', 'Ishmael');
    expect(embedSpy).not.toHaveBeenCalled();
    expect(result.results).toHaveLength(1);
  });

  it('regex is the DEFAULT when the embed throws an EXPECTED quota error (NetRateLimitedError)', async () => {
    const { factory } = makeFactory();
    const embedded = await seededEmbeddedRow(new MockEmbeddingClient({ dims: DIMS }));
    const throwingClient: EmbeddingClientPort = {
      isConfigured: () => true,
      embed: vi.fn(async () => {
        // A typed pre-network backpressure error — an EXPECTED fallback case.
        throw new NetRateLimitedError(1000, { lane: 'fg' });
      }),
    };

    const session = new SearchSession({
      engineFactory: factory,
      textSource: semanticTextSource(),
      embeddingClient: throwingClient,
      embeddingsSource: { get: vi.fn(async () => embedded) },
      quantize,
      getSemanticConfig: semanticConfig(true),
    });
    await session.index('bk-1', [{ id: 's1', href: SEMANTIC_HREF, title: 'Chapter 1', text: SEMANTIC_TEXT }]);

    // The semantic branch threw an EXPECTED quota error — full-text result is
    // returned UNCHANGED (regex is the default).
    const result = await session.search('bk-1', 'Ishmael');
    expect(throwingClient.embed).toHaveBeenCalledTimes(1);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].href).toBe(SEMANTIC_HREF);
  });

  it('an UNEXPECTED error from the semantic path SURFACES (is NOT swallowed by the regex fallback)', async () => {
    const { factory } = makeFactory();
    const embedded = await seededEmbeddedRow(new MockEmbeddingClient({ dims: DIMS }));
    const boom = new Error('boom'); // a non-quota / non-network bug
    const throwingClient: EmbeddingClientPort = {
      isConfigured: () => true,
      embed: vi.fn(async () => {
        throw boom;
      }),
    };

    const session = new SearchSession({
      engineFactory: factory,
      textSource: semanticTextSource(),
      embeddingClient: throwingClient,
      embeddingsSource: { get: vi.fn(async () => embedded) },
      quantize,
      getSemanticConfig: semanticConfig(true),
    });
    await session.index('bk-1', [{ id: 's1', href: SEMANTIC_HREF, title: 'Chapter 1', text: SEMANTIC_TEXT }]);

    // The narrowed catch rethrows an unexpected error rather than masking it as
    // a silent regex fallback.
    await expect(session.search('bk-1', 'Ishmael')).rejects.toBe(boom);
    expect(throwingClient.embed).toHaveBeenCalledTimes(1);
  });

  it('exercises the real SearchEngine.rankInt8 through the in-process factory seam', async () => {
    const { factory, created } = makeFactory();
    const seedClient = new MockEmbeddingClient({ dims: DIMS });
    const embedded = await seededEmbeddedRow(seedClient);
    const queryClient = new MockEmbeddingClient({ dims: DIMS });

    // Spy on the REAL engine's rankInt8 to prove the worker-seam method ran.
    const rankSpy = vi.fn();

    const session = new SearchSession({
      engineFactory: () => {
        const handle = factory();
        const engine = handle.engine as SearchEngine;
        const original = engine.rankInt8.bind(engine);
        engine.rankInt8 = (...a: Parameters<SearchEngine['rankInt8']>) => {
          rankSpy(...a);
          return original(...a);
        };
        return handle;
      },
      textSource: semanticTextSource(),
      embeddingClient: queryClient,
      embeddingsSource: { get: vi.fn(async () => embedded) },
      quantize,
      getSemanticConfig: semanticConfig(true),
    });
    await session.index('bk-1', [{ id: 's1', href: SEMANTIC_HREF, title: 'Chapter 1', text: SEMANTIC_TEXT }]);

    const { results } = await session.search('bk-1', 'whale');
    // The real engine ranked the packed corpus (one call per embedded section).
    expect(rankSpy).toHaveBeenCalled();
    expect(created.length).toBeGreaterThan(0);
    // The regex hit for "whale" survives fusion alongside semantic chunk hits.
    expect(results.some((r) => SEMANTIC_TEXT.substring(r.charOffset, r.charOffset + r.matchLength).toLowerCase().includes('whale'))).toBe(true);
  });

  /**
   * `semanticRank` assembles its rows in EMBEDDED-SECTION order (per-section
   * top-k, sections concatenated front to back) while `fuseRrf` reads each
   * row's RANK straight off its array index. Fusing the section-ordered list
   * would therefore make a semantic hit's reciprocal-rank contribution a
   * function of WHICH CHAPTER it came from: on a 30-section book the best
   * passage, in section 24, sits at array index ~456, so the fused 100-cap
   * would drop it while every weak section-0 row survived.
   */
  describe('regression: the fused cap cuts by similarity, not by chapter position', () => {
    const SECTIONS = 30;
    const ROWS_PER_SECTION = 19;
    /** The section holding the one strong passage (late in the book). */
    const BEST_SECTION = 24;
    const BEST_COSINE = 0.91;
    const WEAK_COSINE = 0.2;

    const href = (section: number) => `s${section}.xhtml`;

    /**
     * A 30-section embedded row with persisted chunk offsets (so the read path
     * never re-chunks). `scales[0]` carries the section index, which lets the
     * fake engine score a section WITHOUT depending on the order the
     * concurrent rankInt8 calls happen to fire in.
     */
    const manySectionRow = (): EmbeddedRowView => ({
      bookId: 'bk-1',
      model: 'mock-embed',
      dims: DIMS,
      quant: 'int8-pervec',
      extractionVersion: 3,
      sections: Array.from({ length: SECTIONS }, (_unused, section) => {
        const scales = new Float32Array(ROWS_PER_SECTION).fill(1);
        scales[0] = section;
        return {
          href: href(section),
          sectionTextHash: `h${section}`,
          chunks: Array.from({ length: ROWS_PER_SECTION }, (_c, row) => ({
            cfiStart: '',
            cfiEnd: '',
            tokenCount: 9,
            charStart: row * 5,
            charEnd: row * 5 + 20,
          })),
          vectors: new Int8Array(DIMS * ROWS_PER_SECTION),
          scales,
        };
      }),
    });

    const manySectionTextSource = (): SearchTextSource => ({
      get: vi.fn(async () => ({
        extractionVersion: 3,
        sections: Array.from({ length: SECTIONS }, (_unused, section) => ({
          href: href(section),
          title: `Chapter ${section}`,
          text: SEMANTIC_TEXT,
        })),
      })),
    });

    /**
     * A concept query matching no literal text: the regex list is EMPTY, so the
     * fused page is the semantic ranking alone. Every section returns
     * ROWS_PER_SECTION rows, all weak except the one strong passage.
     */
    const conceptEngine = (): SearchEngineProtocol => ({
      initIndex: vi.fn(),
      addDocuments: vi.fn(),
      searchDetailed: () => ({ results: [], truncated: false }),
      rankInt8: (_packedVecs, scales) =>
        Array.from({ length: ROWS_PER_SECTION }, (_unused, row) => ({
          row,
          cosine:
            scales[0] === BEST_SECTION && row === 0 ? BEST_COSINE : WEAK_COSINE - row / 1000,
        })),
      findBestSentences: async () => [],
    });

    const conceptSession = () =>
      new SearchSession({
        engineFactory: () => ({ engine: conceptEngine(), dispose: vi.fn() }),
        textSource: manySectionTextSource(),
        embeddingClient: new MockEmbeddingClient({ dims: DIMS }),
        embeddingsSource: { get: vi.fn(async () => manySectionRow()) },
        quantize,
        getSemanticConfig: semanticConfig(true),
      });

    it('a strong hit from a LATE section outranks and outlives weak early-section hits', async () => {
      const { results, truncated } = await conceptSession().search('bk-1', 'the pull of obsession');

      // 30 sections x 19 rows = 570 semantic hits, cut to the fused page.
      expect(results).toHaveLength(100);
      expect(truncated).toBe(true);

      // The 0.91 passage sits at index ~456 of the section-ordered semantic
      // list; it must LEAD the fused page, not be cut from it.
      expect(results[0].href).toBe(href(BEST_SECTION));
      expect(results[0].similarity).toBe(BEST_COSINE);

      // The page is ordered by match quality, so every section's best row beats
      // section 0's weaker tail — one chapter cannot own the whole page.
      expect(new Set(results.map((r) => r.href)).size).toBe(SECTIONS);
      expect(results.filter((r) => r.href === href(0))).not.toHaveLength(ROWS_PER_SECTION);
    });

    it('fuses the semantic side in descending-similarity order', async () => {
      const { results } = await conceptSession().search('bk-1', 'the pull of obsession');

      const similarities = results.map((r) => r.similarity ?? 0);
      expect([...similarities].sort((a, b) => b - a)).toEqual(similarities);
    });
  });

  describe('getEmbeddingStatus', () => {
    it('returns null when semantic ports are absent', async () => {
      const { factory } = makeFactory();
      const session = new SearchSession({ engineFactory: factory });
      await expect(session.getEmbeddingStatus('bk-1')).resolves.toBeNull();
    });

    it('returns null when semantic search is disabled', async () => {
      const { factory } = makeFactory();
      const queryClient = new MockEmbeddingClient({ dims: DIMS });
      const session = new SearchSession({
        engineFactory: factory,
        textSource: semanticTextSource(),
        embeddingClient: queryClient,
        embeddingsSource: { get: vi.fn() },
        getSemanticConfig: semanticConfig(false), // disabled
      });
      await expect(session.getEmbeddingStatus('bk-1')).resolves.toBeNull();
    });

    it('returns null when embeddingClient is not configured', async () => {
      const { factory } = makeFactory();
      const queryClient = new MockEmbeddingClient({ dims: DIMS, configured: false });
      const session = new SearchSession({
        engineFactory: factory,
        textSource: semanticTextSource(),
        embeddingClient: queryClient,
        embeddingsSource: { get: vi.fn() },
        getSemanticConfig: semanticConfig(true),
      });
      await expect(session.getEmbeddingStatus('bk-1')).resolves.toBeNull();
    });

    it('returns null when corpus is missing', async () => {
      const { factory } = makeFactory();
      const queryClient = new MockEmbeddingClient({ dims: DIMS });
      const session = new SearchSession({
        engineFactory: factory,
        textSource: { get: vi.fn(async () => undefined) },
        embeddingClient: queryClient,
        embeddingsSource: { get: vi.fn() },
        getSemanticConfig: semanticConfig(true),
      });
      await expect(session.getEmbeddingStatus('bk-1')).resolves.toBeNull();
    });

    it('returns 0 embedded sections if book is not embedded at all', async () => {
      const { factory } = makeFactory();
      const queryClient = new MockEmbeddingClient({ dims: DIMS });
      const session = new SearchSession({
        engineFactory: factory,
        textSource: semanticTextSource(),
        embeddingClient: queryClient,
        embeddingsSource: { get: vi.fn(async () => undefined) },
        getSemanticConfig: semanticConfig(true),
      });
      const status = await session.getEmbeddingStatus('bk-1');
      expect(status).toEqual({ totalSections: 1, embeddedSections: 0 });
    });

    it('returns progress based on matching text hashes', async () => {
      const { factory } = makeFactory();
      const queryClient = new MockEmbeddingClient({ dims: DIMS });

      // Case 1: hashes match
      const embeddedMatch = {
        extractionVersion: 3,
        sections: [{ href: SEMANTIC_HREF, sectionTextHash: 'h1' }],
      };
      const textSourceMatch = {
        get: vi.fn(async () => ({
          extractionVersion: 3,
          sections: [{ href: SEMANTIC_HREF, title: 'Ch 1', text: SEMANTIC_TEXT, sectionTextHash: 'h1' }],
        })),
      };

      const session1 = new SearchSession({
        engineFactory: factory,
        textSource: textSourceMatch,
        embeddingClient: queryClient,
        embeddingsSource: { get: vi.fn(async () => embeddedMatch as unknown as EmbeddedRowView) },
        getSemanticConfig: semanticConfig(true),
      });
      await expect(session1.getEmbeddingStatus('bk-1')).resolves.toEqual({
        totalSections: 1,
        embeddedSections: 1,
      });

      // Case 2: hashes mismatch
      const textSourceMismatch = {
        get: vi.fn(async () => ({
          extractionVersion: 3,
          sections: [{ href: SEMANTIC_HREF, title: 'Ch 1', text: SEMANTIC_TEXT, sectionTextHash: 'h2' }], // h2 !== h1
        })),
      };

      const session2 = new SearchSession({
        engineFactory: factory,
        textSource: textSourceMismatch,
        embeddingClient: queryClient,
        embeddingsSource: { get: vi.fn(async () => embeddedMatch as unknown as EmbeddedRowView) },
        getSemanticConfig: semanticConfig(true),
      });
      await expect(session2.getEmbeddingStatus('bk-1')).resolves.toEqual({
        totalSections: 1,
        embeddedSections: 0,
      });
    });

    it('excludes text-less sections from the total so a fully-embedded book reads as done', async () => {
      // Regression: a text-less spine item (an image-only cover page) lives in
      // the corpus but yields zero chunks, so it is never in the embeddings
      // row. Counting it in the total would strand the book at N-1/N forever.
      const { factory } = makeFactory();
      const queryClient = new MockEmbeddingClient({ dims: DIMS });

      const embedded = {
        extractionVersion: 3,
        sections: [{ href: 'ch1.xhtml', sectionTextHash: 'h1' }],
      };
      const textSource: SearchTextSource = {
        get: vi.fn(async () => ({
          extractionVersion: 3,
          sections: [
            { href: 'cover.xhtml', title: 'Cover', text: '   ', sectionTextHash: 'h0' },
            { href: 'ch1.xhtml', title: 'Ch 1', text: SEMANTIC_TEXT, sectionTextHash: 'h1' },
          ],
        })),
      };

      const session = new SearchSession({
        engineFactory: factory,
        textSource,
        embeddingClient: queryClient,
        embeddingsSource: { get: vi.fn(async () => embedded as unknown as EmbeddedRowView) },
        getSemanticConfig: semanticConfig(true),
      });

      // Two corpus sections, but only the one text-bearing section counts —
      // so the single embedded section reads as fully indexed, not 1/2.
      await expect(session.getEmbeddingStatus('bk-1')).resolves.toEqual({
        totalSections: 1,
        embeddedSections: 1,
      });
    });

    it('counts progress on a HASH-LESS corpus by deriving the hash from text', async () => {
      // Regression: a version-3 corpus extracted before `sectionTextHash`
      // existed has no per-section hash. A counter that required the corpus
      // hash to be defined would leave such a book at 0 sections embedded forever
      // even after thousands of vectors were written. The counter derives
      // the hash from the section text — the SAME key the indexer stores — so it
      // matches and progress is reported.
      const { factory } = makeFactory();
      const queryClient = new MockEmbeddingClient({ dims: DIMS });

      // The embedded row carries the derived hash the indexer would have written.
      const embedded = {
        extractionVersion: 3,
        sections: [{ href: SEMANTIC_HREF, sectionTextHash: effectiveSectionHash(SEMANTIC_TEXT) }],
      };
      // The corpus section has NO sectionTextHash (pre-field v3 corpus).
      const textSource: SearchTextSource = {
        get: vi.fn(async () => ({
          extractionVersion: 3,
          sections: [{ href: SEMANTIC_HREF, title: 'Ch 1', text: SEMANTIC_TEXT }],
        })),
      };

      const session = new SearchSession({
        engineFactory: factory,
        textSource,
        embeddingClient: queryClient,
        embeddingsSource: { get: vi.fn(async () => embedded as unknown as EmbeddedRowView) },
        getSemanticConfig: semanticConfig(true),
      });
      await expect(session.getEmbeddingStatus('bk-1')).resolves.toEqual({
        totalSections: 1,
        embeddedSections: 1,
      });
    });

    it('regression: repeated polls do not walk the book text again', async () => {
      const { factory } = makeFactory();
      let textReads = 0;
      const textSource: SearchTextSource = {
        get: vi.fn(async () => ({
          extractionVersion: 3,
          sections: [
            {
              href: SEMANTIC_HREF,
              title: 'Ch 1',
              get text() {
                textReads += 1;
                return SEMANTIC_TEXT;
              },
            },
          ],
        })),
      };
      const embedded = {
        extractionVersion: 3,
        sections: [{ href: SEMANTIC_HREF, sectionTextHash: effectiveSectionHash(SEMANTIC_TEXT) }],
      };
      const session = new SearchSession({
        engineFactory: factory,
        textSource,
        embeddingClient: new MockEmbeddingClient({ dims: DIMS }),
        embeddingsSource: { get: vi.fn(async () => embedded as unknown as EmbeddedRowView) },
        getSemanticConfig: semanticConfig(true),
      });
      const first = await session.getEmbeddingStatus('bk-1');
      const readsAfterFirst = textReads;
      await expect(session.getEmbeddingStatus('bk-1')).resolves.toEqual(first);
      expect(first).toEqual({ totalSections: 1, embeddedSections: 1 });
      expect(textReads).toBe(readsAfterFirst);
    });

    /**
     * The search panel polls this every 3 s while the indexer is REWRITING the
     * vectors row. Deserializing the whole packed-int8 row each poll, just to
     * count sections, was pure waste: the resume journal carries the same
     * {href, sectionTextHash} pairs in a few hundred bytes.
     */
    describe('regression: status does not read the vector row', () => {
      const jobRow = (sections: { href: string; sectionTextHash?: string }[]): CacheEmbedJobsRow => ({
        bookId: 'bk-1',
        extractionVersion: 3,
        sections: sections.map((s) => ({ ...s, embeddedThroughChunk: 1 })),
        embeddableSections: sections.length,
        updatedAt: 0,
      });

      it('counts from the job row, never touching the packed vectors', async () => {
        const { factory } = makeFactory();
        const queryClient = new MockEmbeddingClient({ dims: DIMS });
        const get = vi.fn(async () => undefined);
        const getJob = vi.fn(async () => jobRow([{ href: SEMANTIC_HREF, sectionTextHash: 'h1' }]));

        const session = new SearchSession({
          engineFactory: factory,
          textSource: {
            get: vi.fn(async () => ({
              extractionVersion: 3,
              sections: [{ href: SEMANTIC_HREF, title: 'Ch 1', text: SEMANTIC_TEXT, sectionTextHash: 'h1' }],
            })),
          },
          embeddingClient: queryClient,
          embeddingsSource: { get, getJob },
          getSemanticConfig: semanticConfig(true),
        });

        await expect(session.getEmbeddingStatus('bk-1')).resolves.toEqual({
          totalSections: 1,
          embeddedSections: 1,
        });
        expect(getJob).toHaveBeenCalledTimes(1);
        expect(get).not.toHaveBeenCalled();
      });

      it('still honors the corpus hash: a re-extracted section does not count', async () => {
        const { factory } = makeFactory();
        const queryClient = new MockEmbeddingClient({ dims: DIMS });
        const get = vi.fn(async () => undefined);

        const session = new SearchSession({
          engineFactory: factory,
          textSource: {
            get: vi.fn(async () => ({
              extractionVersion: 3,
              sections: [{ href: SEMANTIC_HREF, title: 'Ch 1', text: SEMANTIC_TEXT, sectionTextHash: 'h2' }],
            })),
          },
          embeddingClient: queryClient,
          embeddingsSource: { get, getJob: vi.fn(async () => jobRow([{ href: SEMANTIC_HREF, sectionTextHash: 'h1' }])) },
          getSemanticConfig: semanticConfig(true),
        });

        await expect(session.getEmbeddingStatus('bk-1')).resolves.toEqual({
          totalSections: 1,
          embeddedSections: 0,
        });
        expect(get).not.toHaveBeenCalled();
      });

      it('falls back to the vector row when the journal is absent or pre-dates the hash stamp', async () => {
        const { factory } = makeFactory();
        const queryClient = new MockEmbeddingClient({ dims: DIMS });
        const embedded = {
          extractionVersion: 3,
          sections: [{ href: SEMANTIC_HREF, sectionTextHash: 'h1' }],
        };
        const textSource: SearchTextSource = {
          get: vi.fn(async () => ({
            extractionVersion: 3,
            sections: [{ href: SEMANTIC_HREF, title: 'Ch 1', text: SEMANTIC_TEXT, sectionTextHash: 'h1' }],
          })),
        };

        // (a) no journal row at all
        const getNoJob = vi.fn(async () => embedded as unknown as EmbeddedRowView);
        const noJob = new SearchSession({
          engineFactory: factory,
          textSource,
          embeddingClient: queryClient,
          embeddingsSource: { get: getNoJob, getJob: vi.fn(async () => undefined) },
          getSemanticConfig: semanticConfig(true),
        });
        await expect(noJob.getEmbeddingStatus('bk-1')).resolves.toEqual({
          totalSections: 1,
          embeddedSections: 1,
        });
        expect(getNoJob).toHaveBeenCalledTimes(1);

        // (b) a journal row whose entries carry no hash (written before the hash stamp)
        const getLegacy = vi.fn(async () => embedded as unknown as EmbeddedRowView);
        const legacy = new SearchSession({
          engineFactory: factory,
          textSource,
          embeddingClient: queryClient,
          embeddingsSource: { get: getLegacy, getJob: vi.fn(async () => jobRow([{ href: SEMANTIC_HREF }])) },
          getSemanticConfig: semanticConfig(true),
        });
        await expect(legacy.getEmbeddingStatus('bk-1')).resolves.toEqual({
          totalSections: 1,
          embeddedSections: 1,
        });
        expect(getLegacy).toHaveBeenCalledTimes(1);

        // (c) a port without getJob at all (older injections/doubles)
        const getNoPort = vi.fn(async () => embedded as unknown as EmbeddedRowView);
        const noPort = new SearchSession({
          engineFactory: factory,
          textSource,
          embeddingClient: queryClient,
          embeddingsSource: { get: getNoPort },
          getSemanticConfig: semanticConfig(true),
        });
        await expect(noPort.getEmbeddingStatus('bk-1')).resolves.toEqual({
          totalSections: 1,
          embeddedSections: 1,
        });
        expect(getNoPort).toHaveBeenCalledTimes(1);
      });
    });
  });
});


describe('regression: a query finds the other Chinese script', () => {
  const find = async (text: string, query: string) => {
    const session = new SearchSession({ engineFactory: makeFactory().factory });
    await session.index('zh', [{ id: '1', href: 'c.xhtml', text }]);
    const { results } = await session.search('zh', query);
    return results.map((r) => text.slice(r.charOffset, r.charOffset + r.matchLength));
  };

  it('Simplified finds Traditional, and the reverse', async () => {
    expect(await find('卻說劉姥姥進了榮國府。', '刘姥姥进了荣国府')).toEqual(['劉姥姥進了榮國府']);
    expect(await find('却说刘姥姥进了荣国府。', '劉姥姥進了榮國府')).toEqual(['刘姥姥进了荣国府']);
  });

  it('finds every form in a text that mixes them', async () => {
    expect(await find('台灣與台湾，臺灣。', '臺灣')).toEqual(['台灣', '台湾', '臺灣']);
  });

  it('reaches Simplified from characters the display table does not reverse', async () => {
    expect(await find('屋子里面很黑', '裡面')).toEqual(['里面']);
    expect(await find('他吃面条', '麵條')).toEqual(['面条']);
  });

  it('matches Hong Kong and Taiwan forms of one character', async () => {
    expect(await find('在綫説明', '在線說明')).toEqual(['在綫説明']);
  });

  it('keeps words that Simplified merged apart in Traditional', async () => {
    expect(await find('頭髮發白', '发')).toEqual(['髮', '發']);
    expect(await find('頭髮發白', '髮')).toEqual(['髮']);
  });

  it('finds the other script from a radical code point copied out of a book', async () => {
    expect(await find('一輛車', '\u2f9e')).toEqual(['車']); // U+2F9E is 車
    expect(await find('一辆车', '\u2f9e')).toEqual(['车']);
  });

  it('keeps offsets after a surrogate-pair character', async () => {
    expect(await find('𠮷野家開門', '开门')).toEqual(['開門']);
  });
});
