/**
 * SearchSession — reader-session-scoped search.
 *
 * Created per reading session (the reader controller owns one), owns its
 * engine lifecycle (`index()` / `search()` / `dispose()`), and is
 * constructor-injected with an `engineFactory` so tests run the REAL engine
 * in-process while production wires the Comlink worker
 * (`createWorkerSearchEngineFactory`).
 *
 * Failure semantics (a dead worker must not leave `isIndexed:true` or
 * promises that never settle):
 *  - an engine error RESETS the session: caches cleared, handle disposed,
 *    pending index and search promises rejected, `onError` notified (UI maps
 *    it);
 *  - `dispose()` invalidates in-flight indexing via a generation counter and
 *    rejects pending promises, and clears caches unconditionally.
 */
import { AppError, NetRateLimitedError } from '~types/errors';
import type {
  DetailedSearchResult,
  SearchBatchResult,
  SearchSection,
  EmbeddingStatus,
} from '~types/search';
import { sectionHasEmbeddableText } from './chunker';
import { effectiveSectionHash } from './sectionHash';
import { QueryEmbeddingCache } from './queryEmbeddingCache';
import { fuseRrf } from './rrf';
import { scriptVariantsOf } from './scriptVariants';
import { semanticRank } from './semanticRank';
import type {
  SearchEngineProtocol,
  SearchEngineHandle,
  SearchEngineFactory,
  SearchTextSource,
} from './protocol';
import type {
  EmbeddingClientPort,
  EmbeddingsSourcePort,
  QuantizePort,
  SemanticConfigPort,
} from './embeddingPort';

// Re-exported so the published domain surface (index.ts) and importers of these
// contracts from './SearchSession' keep working — the declarations live in
// ./protocol to avoid a SearchSession↔semanticRank import cycle.
export type {
  SearchEngineProtocol,
  SearchEngineHandle,
  SearchEngineFactory,
  SearchTextSource,
} from './protocol';

export type IndexOutcome = 'indexed' | 'no-text';

const BATCH_SIZE = 50;

/** Top-k chunk rows kept per section before RRF fusion. */
const SEMANTIC_SECTION_LIMIT = 50;

/** The corpus row shape `textSource.get` resolves (mirrors {@link SearchTextSource}). */
type CorpusRow = Awaited<ReturnType<SearchTextSource['get']>>;

/** What the embedding-progress status derives from a corpus row's text. */
interface CorpusStats {
  totalSections: number;
  hashes: Map<string, string>;
}

/** FIFO cap for the per-session corpus cache — generous for one reader open. */
const CORPUS_CACHE_MAX = 8;

export class SearchSession {
  private handle: SearchEngineHandle | null = null;
  /**
   * Rejects the calls the current engine still owes an answer to. A terminated
   * worker never settles them, so {@link settle} races every call against it.
   */
  private rejectOwed: ((reason: unknown) => void) | null = null;
  private engineGone: Promise<never> | null = null;
  private unsubscribeError: (() => void) | null = null;
  private indexedBooks = new Set<string>();
  private pendingIndexes = new Map<string, Promise<IndexOutcome>>();
  /** Bumped on dispose()/engine failure; in-flight work from older generations is void. */
  private generation = 0;
  /**
   * One query-embedding cache per session: a repeated query reuses the cached
   * vector with NO second embed call, protecting the shared daily RPD budget
   * (plan/semantic-search-design.md §5.2/§8.1).
   */
  private readonly queryEmbeddingCache = new QueryEmbeddingCache();
  /**
   * Per-session corpus cache: promise-memoizes the full-corpus
   * read (`textSource.get`) per bookId so repeated semantic queries in one
   * reading session don't re-load the entire book text on every keystroke.
   * Insertion-ordered (FIFO eviction); cleared on {@link reset} so a
   * disposed/failed session re-loads. A rejected read is evicted so a retry
   * re-calls. The extractionVersion stamp guard inside {@link semanticRank}
   * still invalidates on corpus drift, so this never serves a semantically
   * stale corpus past a re-extraction.
   */
  private readonly corpusCache = new Map<string, Promise<CorpusRow>>();

  /** Status inputs derived from a cached corpus row; released with the row. */
  private readonly corpusStats = new WeakMap<NonNullable<CorpusRow>, CorpusStats>();

  constructor(
    private readonly opts: {
      engineFactory: SearchEngineFactory;
      /** Persisted-corpus source; index() falls back to it when no sections are passed. */
      textSource?: SearchTextSource;
      /** Notified once per engine failure AFTER the session has reset itself. */
      onError?: (error: unknown) => void;
      /**
       * The foreground document-embedding indexer, wired by
       * the app reader controller from the @domains/google embedding facade +
       * repos. Optional — absent in the regex-only/test paths, where
       * {@link enqueueEmbedding} is a no-op. Preserves the engineFactory /
       * textSource seam: bookId/CFI flow as arguments, no store edge.
       */
      embeddingIndexer?: { enqueue(bookId: string, currentCfi?: string): Promise<void> };
      /**
       * Hybrid semantic query ports, ALL optional so the
       * regex-only/test constructions need none. When all are present AND
       * semantic is enabled+configured+embedded, {@link search} fuses a
       * semantic-cosine ranking into the regex result (RRF). On ANY miss or
       * thrown error the regex result is returned UNCHANGED (regex is the
       * DEFAULT). Wired by the app reader controller from the @domains/google
       * embedding facade + the embeddings repo + the int8 quantizer; semantic
       * on/off + {model,dims} arrive via {@link getSemanticConfig}, never a
       * store import inside the domain.
       */
      embeddingClient?: EmbeddingClientPort;
      embeddingsSource?: EmbeddingsSourcePort;
      quantize?: QuantizePort;
      getSemanticConfig?: SemanticConfigPort;
    },
  ) {}

  private engine(): SearchEngineProtocol {
    if (!this.handle) {
      this.handle = this.opts.engineFactory();
      this.unsubscribeError = this.handle.onError?.((error) => this.handleEngineFailure(error)) ?? null;
      this.engineGone = new Promise<never>((_, reject) => {
        this.rejectOwed = reject;
      });
      // Usually nobody is waiting when an engine goes away.
      this.engineGone.catch(() => {});
    }
    return this.handle.engine;
  }

  /** An engine call's result, or a rejection as soon as that engine is gone. */
  private settle<T>(call: T | Promise<T>): Promise<T> {
    return this.engineGone ? Promise.race([call, this.engineGone]) : Promise.resolve(call);
  }

  /**
   * A {@link SearchTextSource} that promise-memoizes the per-bookId corpus read
   * against {@link corpusCache}, so a stream of semantic queries
   * in one session reads the full corpus at most once per book. A rejected read
   * is evicted (a retry re-calls); the cache is FIFO-bounded and cleared on
   * {@link reset}. `base` is the real injected source.
   */
  private memoizingTextSource(base: SearchTextSource): SearchTextSource {
    return {
      get: (bookId: string): Promise<CorpusRow> => {
        const cached = this.corpusCache.get(bookId);
        if (cached) return cached;

        const promise = base.get(bookId).catch((error) => {
          // Don't poison the cache with a failed read — a retry must re-call.
          this.corpusCache.delete(bookId);
          throw error;
        });
        this.corpusCache.set(bookId, promise);
        while (this.corpusCache.size > CORPUS_CACHE_MAX) {
          const oldest = this.corpusCache.keys().next().value;
          if (oldest === undefined) break;
          this.corpusCache.delete(oldest);
        }
        return promise;
      },
    };
  }

  /**
   * The embeddable-section total and the per-section hashes of a corpus row,
   * derived once per loaded row: the search panel polls the status every few
   * seconds, and both walk the book's entire text.
   */
  private corpusStatsOf(corpus: NonNullable<CorpusRow>): CorpusStats {
    const known = this.corpusStats.get(corpus);
    if (known) return known;

    const stats: CorpusStats = {
      // Count only sections that can actually be embedded: a text-less spine
      // item (image-only cover page, blank section-break page) yields zero
      // chunks and is never written into the embeddings row, so including it in
      // the total would leave the book perpetually one section shy of done.
      totalSections: corpus.sections.filter((s) => sectionHasEmbeddableText(s.text)).length,
      // Cross-reference text hashes to count only matching/up-to-date sections.
      // Use the EFFECTIVE hash (stamped, or derived from the section text for
      // hash-less version-3 corpora) — the same key the indexer writes onto the
      // embedded row — so a book on a hash-less corpus reports real progress
      // instead of sitting at zero forever.
      hashes: new Map(
        corpus.sections.map((s) => [s.href, effectiveSectionHash(s.text, s.sectionTextHash)]),
      ),
    };
    this.corpusStats.set(corpus, stats);
    return stats;
  }

  /** True when the session has a live index for the book. */
  isIndexed(bookId: string): boolean {
    return this.indexedBooks.has(bookId);
  }

  /**
   * Index a book. `sections` (e.g. fresh extraction output) wins; otherwise
   * the persisted corpus is loaded. Returns 'no-text' when neither exists —
   * the caller decides whether to extract (reader-side).
   * Concurrent calls for the same book share one task.
   */
  index(bookId: string, sections?: SearchSection[]): Promise<IndexOutcome> {
    if (this.indexedBooks.has(bookId)) return Promise.resolve('indexed');

    const pending = this.pendingIndexes.get(bookId);
    if (pending) return pending;

    const generation = this.generation;
    const task = this.indexInternal(bookId, generation, sections).finally(() => {
      // Only this generation's entry — a reset has already cleared the map.
      if (this.generation === generation) this.pendingIndexes.delete(bookId);
    });
    this.pendingIndexes.set(bookId, task);
    return task;
  }

  private async indexInternal(
    bookId: string,
    generation: number,
    sections?: SearchSection[],
  ): Promise<IndexOutcome> {
    let docs = sections;
    if (!docs) {
      const row = await this.opts.textSource?.get(bookId);
      this.assertLive(generation);
      if (!row) return 'no-text';
      docs = row.sections.map((s, i) => ({ id: `${bookId}-${i}`, href: s.href, title: s.title, text: s.text }));
    }

    const engine = this.engine();
    await this.settle(engine.initIndex(bookId));
    this.assertLive(generation);

    for (let i = 0; i < docs.length; i += BATCH_SIZE) {
      await this.settle(engine.addDocuments(bookId, docs.slice(i, i + BATCH_SIZE)));
      this.assertLive(generation);
    }

    this.indexedBooks.add(bookId);
    return 'indexed';
  }

  /**
   * Per-occurrence results with an honest truncation flag.
   *
   * Regex full-text is the DEFAULT: the regex `searchDetailed` always runs.
   * The semantic branch is entered ONLY when ALL hold — the semantic ports
   * were injected, semantic search is ON, the embedding client reports
   * configured, and the book has a non-empty embedded row. When it
   * succeeds the semantic ranking is FUSED into the regex result via RRF
   * (regex never disappears). On ANY miss (off / unconfigured / not-embedded)
   * or ANY thrown error (quota-exhausted NET_RATE_LIMITED/429, network
   * failure) the regex result is returned UNCHANGED — semantic is purely
   * additive and can never break or regress full-text search.
   */
  async search(bookId: string, query: string, opts?: { limit?: number }): Promise<SearchBatchResult> {
    const engine = this.engine();
    const variants = scriptVariantsOf(query);
    const regex = await this.settle(
      engine.searchDetailed(bookId, query, variants ? { ...opts, variants } : opts),
    );

    const { embeddingClient, embeddingsSource, quantize, getSemanticConfig, textSource } = this.opts;
    if (!embeddingClient || !embeddingsSource || !quantize || !getSemanticConfig || !textSource) {
      return regex;
    }
    const semanticConfig = getSemanticConfig();
    if (!semanticConfig.enabled || !embeddingClient.isConfigured()) return regex;

    const trimmed = query.trim();
    if (trimmed.length === 0) return regex;

    try {
      const semantic = await this.settle(
        semanticRank({
          engine,
          embeddingClient,
          embeddingsSource,
          // Memoize the full-corpus read per book for this session: repeated
          // queries reuse the loaded corpus instead of re-reading it.
          textSource: this.memoizingTextSource(textSource),
          quantize,
          queryCache: this.queryEmbeddingCache,
          config: { model: semanticConfig.model, dims: semanticConfig.dims },
          bookId,
          query: trimmed,
          limit: opts?.limit ?? SEMANTIC_SECTION_LIMIT,
        }),
      );
      // Not embedded / stamp-mismatch / no hits → keep the pure regex result.
      if (semantic.length === 0) return regex;
      return fuseRrf(regex.results, byDescendingSimilarity(semantic), {
        truncated: regex.truncated,
      });
    } catch (error) {
      // Only EXPECTED quota/network errors fall back to regex (semantic is
      // purely additive and must never regress full-text). Anything else (a
      // genuine bug in the semantic path) is rethrown so it surfaces instead of
      // being silently swallowed.
      if (isExpectedSearchFallbackError(error)) return regex;
      throw error;
    }
  }

  /**
   * Trigger the foreground document-embedding pass for `bookId`, outward from
   * `currentCfi`. No-op when no indexer was injected. bookId
   * and CFI are ARGUMENTS — the trigger context comes from the app reader
   * controller, never a store.
   */
  async enqueueEmbedding(bookId: string, currentCfi?: string): Promise<void> {
    await this.opts.embeddingIndexer?.enqueue(bookId, currentCfi);
  }

  /**
   * Returns the embedding progress status for the book. Returns null if
   * semantic search is disabled, unconfigured, or the ports are absent.
   *
   * Counts from the RESUME JOURNAL (`getJob`) when the port exposes one and its
   * entries carry section hashes — the panel polls this every few seconds while
   * the indexer is rewriting the vectors row, and the journal carries the same
   * {href, sectionTextHash} pairs for a fraction of the bytes. Falls back to the
   * full vectors row otherwise.
   */
  async getEmbeddingStatus(bookId: string): Promise<EmbeddingStatus | null> {
    const { embeddingClient, embeddingsSource, getSemanticConfig, textSource } = this.opts;
    if (!embeddingClient || !embeddingsSource || !getSemanticConfig || !textSource) {
      return null;
    }

    const semanticConfig = getSemanticConfig();
    if (!semanticConfig.enabled || !embeddingClient.isConfigured()) {
      return null;
    }

    try {
      const corpus = await this.memoizingTextSource(textSource).get(bookId);
      if (!corpus || corpus.sections.length === 0) {
        return null;
      }

      const { totalSections, hashes: corpusHashes } = this.corpusStatsOf(corpus);
      const countMatching = (
        sections: { href: string; sectionTextHash?: string }[],
      ): number => {
        let matching = 0;
        for (const section of sections) {
          const liveHash = corpusHashes.get(section.href);
          if (liveHash !== undefined && section.sectionTextHash === liveHash) matching++;
        }
        return matching;
      };

      // The resume journal carries the SAME {href, sectionTextHash} pairs the
      // vectors row does, in a few hundred bytes instead of megabytes of packed
      // int8. The panel polls this every few seconds while the indexer is
      // rewriting the vectors row, so count from the journal whenever it is
      // available and complete (every entry hash-stamped). A journal that is
      // absent, or predates the hash stamp, falls back to the full-row read.
      const job = await embeddingsSource.getJob?.(bookId);
      if (job && job.sections.every((s) => typeof s.sectionTextHash === 'string')) {
        return { totalSections, embeddedSections: countMatching(job.sections) };
      }

      const embedded = await embeddingsSource.get(bookId);
      if (!embedded || embedded.sections.length === 0) {
        return { totalSections, embeddedSections: 0 };
      }

      return { totalSections, embeddedSections: countMatching(embedded.sections) };
    } catch {
      return null;
    }
  }

  /**
   * Release everything. Idempotent. In-flight `index()` and `search()` calls
   * reject with SEARCH_SESSION_DISPOSED; caches are cleared unconditionally.
   */
  dispose(): void {
    this.reset();
  }

  private handleEngineFailure(error: unknown): void {
    this.reset();
    this.opts.onError?.(error);
  }

  private reset(): void {
    this.generation += 1;
    this.unsubscribeError?.();
    this.unsubscribeError = null;
    this.handle?.dispose();
    this.handle = null;
    this.rejectOwed?.(
      new AppError('Search engine went away before it answered', {
        code: 'SEARCH_SESSION_DISPOSED',
      }),
    );
    this.rejectOwed = null;
    this.engineGone = null;
    this.indexedBooks.clear();
    this.pendingIndexes.clear();
    // Drop the per-session corpus cache so a disposed/failed session re-loads
    // the corpus on its next semantic query.
    this.corpusCache.clear();
  }

  private assertLive(generation: number): void {
    if (this.generation !== generation) {
      throw new AppError('Search session disposed during indexing', {
        code: 'SEARCH_SESSION_DISPOSED',
      });
    }
  }
}

/**
 * The semantic list, re-ordered into the QUALITY ranking {@link fuseRrf}
 * consumes (descending cosine), as a copy — the caller's array is untouched.
 *
 * {@link semanticRank} deliberately assembles its rows in EMBEDDED-SECTION
 * order (per-section top-k, sections concatenated front to back) so its
 * concurrent per-section `rankInt8` calls stay byte-identical to a sequential
 * pass. `fuseRrf` derives each row's rank from its ARRAY INDEX, so handing that
 * list over unchanged would make a hit's reciprocal-rank contribution a function
 * of WHICH CHAPTER it came from rather than how well it matched: on a 30-section
 * book a 0.91-cosine passage in section 24 sits at index ~460 and scores below
 * every weak section-0 row. With the fused cap that costs RESULTS, not just
 * ordering — the strong late hit is dropped outright.
 *
 * The sort is stable, so equal-similarity rows keep their section order and the
 * fused output stays deterministic. The REGEX list's ordering (the engine's own
 * occurrence order, which is already its ranking) is never touched.
 */
function byDescendingSimilarity(semantic: DetailedSearchResult[]): DetailedSearchResult[] {
  return [...semantic].sort((a, b) => (b.similarity ?? 0) - (a.similarity ?? 0));
}

/**
 * True for the EXPECTED quota/network errors the semantic path may throw, which
 * are tolerated by falling back to the regex result. Branches STRUCTURALLY (no
 * cross-domain import of the google GenAIHttpError class, which would trip the
 * domains barrier): a pre-network {@link NetRateLimitedError}; the GenAI HTTP
 * 429/5xx path (an {@link AppError} with `code === 'GENAI_UNKNOWN'` or
 * `retryable`); or a raw network failure (DOMException `AbortError` / a fetch
 * `TypeError`). Any other error is unexpected and is rethrown by the caller.
 */
function isExpectedSearchFallbackError(error: unknown): boolean {
  if (error instanceof NetRateLimitedError) return true;
  if (error instanceof AppError) {
    return error.code === 'GENAI_UNKNOWN' || error.retryable;
  }
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  return error instanceof TypeError;
}
