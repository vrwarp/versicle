/**
 * EmbeddingIndexer suite: outward ordering from a current
 * CFI, resume-skip on {href, sectionTextHash}, consent + lane + bookId
 * threading through a fake EmbeddingClient port, the no-op when the client is
 * unconfigured, and the packed int8 + scales round-trip through a fake repo.
 */
import { describe, it, expect, vi } from 'vitest';
import { EmbeddingIndexer, orderOutward } from './EmbeddingIndexer';
import type { SearchTextSource } from './SearchSession';
import { MockEmbeddingClient, type EmbeddingProfile } from '@domains/google';
import { AppError, NetRateLimitedError } from '~types/errors';
import type { CacheEmbeddingsRow, CacheEmbedJobsRow } from '@data/rows/cache';

interface CapturedEmbedCall {
  texts: string[];
  opts: { profile: EmbeddingProfile; bookId?: string; interactive?: boolean; lane?: 'fg' | 'fgd' | 'bg' };
}

function makeEmbeddingClient(configured = true) {
  const calls: CapturedEmbedCall[] = [];
  const client = {
    isConfigured: () => configured,
    embed: vi.fn(async (texts: string[], opts: CapturedEmbedCall['opts']) => {
      calls.push({ texts, opts });
      // One deterministic 4-dim float vector per text.
      const vectors = texts.map(
        (_t, i) => new Float32Array([0.5 + i * 0.1, -0.25, 0.75, -0.5]),
      );
      return { vectors };
    }),
  };
  return { client, calls };
}

/**
 * The persisted-row stamp the indexer reads via repo.get for the §8.2 guard,
 * widened with the optional prior `sections` so resume can read-modify-write.
 * `vectors`/`scales` here are the typed-array VIEWS the production repo re-wraps
 * on read (the indexer's toArrayBuffer normalizes them back on write).
 */
type PriorSection = {
  href: string;
  sectionTextHash: string;
  chunks: CacheEmbeddingsRow['sections'][number]['chunks'];
  vectors: Int8Array;
  scales: Float32Array;
};
type PersistedStamp = Pick<CacheEmbeddingsRow, 'model' | 'dims' | 'quant'> & {
  sections?: PriorSection[];
};

function makeRepo(job?: CacheEmbedJobsRow, persisted?: PersistedStamp) {
  const puts: CacheEmbeddingsRow[] = [];
  const jobPuts: CacheEmbedJobsRow[] = [];
  /** Interleaving of the two stores, so "vectors before journal" is checkable. */
  const writeOrder: ('put' | 'putJob')[] = [];
  const repo = {
    get: vi.fn(async () => persisted),
    getJob: vi.fn(async () => job),
    put: vi.fn(async (row: CacheEmbeddingsRow) => {
      writeOrder.push('put');
      puts.push(row);
    }),
    putJob: vi.fn(async (row: CacheEmbedJobsRow) => {
      writeOrder.push('putJob');
      jobPuts.push(row);
    }),
  };
  return { repo, puts, jobPuts, writeOrder };
}

/** A textSource over the given sections (each with a long enough text to chunk). */
function makeTextSource(
  sections: { href: string; title: string; text: string; sectionTextHash?: string }[],
  extractionVersion = 3,
): SearchTextSource {
  return { get: vi.fn(async () => ({ extractionVersion, sections })) };
}

function section(href: string, hash: string) {
  return {
    href,
    title: href,
    text: 'Call me Ishmael. Some years ago, never mind how long precisely.',
    sectionTextHash: hash,
  };
}

/** A simple per-vector int8 quantizer (the QuantizePort shape) for the suite. */
const quantize = (vec: Float32Array): { vectors: Int8Array; scale: number } => {
  let maxAbs = 0;
  for (const v of vec) maxAbs = Math.max(maxAbs, Math.abs(v));
  const out = new Int8Array(vec.length);
  if (maxAbs === 0) return { vectors: out, scale: 0 };
  const scale = maxAbs / 127;
  for (let i = 0; i < vec.length; i++) out[i] = Math.max(-128, Math.min(127, Math.round(vec[i] / scale)));
  return { vectors: out, scale };
};

const config = () => ({ model: 'gemini-embedding-001', dims: 4 });

describe('orderOutward', () => {
  it('fans out from the center covering every index once', () => {
    expect(orderOutward(5, 2)).toEqual([2, 3, 1, 4, 0]);
    expect(orderOutward(5, 0)).toEqual([0, 1, 2, 3, 4]);
    expect(orderOutward(4, 3)).toEqual([3, 2, 1, 0]);
    expect(orderOutward(0, 0)).toEqual([]);
  });
});

describe('EmbeddingIndexer', () => {
  it('orders sections outward from the current CFI (current section embedded first)', async () => {
    const sections = [
      section('s0.xhtml', 'h0'),
      section('s1.xhtml', 'h1'),
      section('s2.xhtml', 'h2'),
      section('s3.xhtml', 'h3'),
    ];
    const { client, calls } = makeEmbeddingClient();
    const { repo, puts } = makeRepo();
    const indexer = new EmbeddingIndexer({
      embeddingClient: client,
      textSource: makeTextSource(sections),
      embeddingsRepo: repo,
      quantize,
      getConfig: config,
    });

    // A position CFI whose spine step /6 maps to ordinal (6-2)/2 = 2.
    await indexer.enqueue('bk-1', 'epubcfi(/6/6!/4/2/1:0)');

    // The current section (ordinal 2 → s2) is embedded first, then the fan-out.
    // Writes are BATCHED, so the embed order is read off the row's section
    // order (sections are appended in the order they were embedded) rather than
    // off one write per section.
    const embedOrder = puts[puts.length - 1].sections.map((s) => s.href);
    expect(embedOrder[0]).toBe('s2.xhtml');
    // Every section ends up embedded.
    const finalHrefs = puts[puts.length - 1].sections.map((s) => s.href);
    expect(new Set(finalHrefs)).toEqual(new Set(['s0.xhtml', 's1.xhtml', 's2.xhtml', 's3.xhtml']));
    expect(calls.length).toBe(4);
  });

  it('falls back to section-0-first when the CFI is absent/unparseable', async () => {
    const sections = [section('s0.xhtml', 'h0'), section('s1.xhtml', 'h1')];
    const { client } = makeEmbeddingClient();
    const { repo, puts } = makeRepo();
    const indexer = new EmbeddingIndexer({
      embeddingClient: client,
      textSource: makeTextSource(sections),
      embeddingsRepo: repo,
      quantize,
      getConfig: config,
    });

    await indexer.enqueue('bk-1', 'not-a-cfi');
    // Section 0 was embedded FIRST (appended first to the batched row).
    expect(puts[puts.length - 1].sections[0].href).toBe('s0.xhtml');
  });

  it('resume-skips a section whose {href, sectionTextHash} job entry already matches', async () => {
    const sections = [section('s0.xhtml', 'h0'), section('s1.xhtml', 'h1')];
    const priorJob: CacheEmbedJobsRow = {
      bookId: 'bk-1',
      extractionVersion: 3,
      sections: [{ href: 's0.xhtml', embeddedThroughChunk: 1, sectionTextHash: 'h0' }],
      updatedAt: 0,
    };
    // Resume-skip requires the section's VECTORS to be present in the
    // persisted row (a job-complete-but-vectors-absent section re-embeds). So
    // the persisted row carries s0's vectors alongside the matching job entry.
    const persisted: PersistedStamp = {
      model: 'gemini-embedding-001',
      dims: 4,
      quant: 'int8-pervec',
      sections: [
        {
          href: 's0.xhtml',
          sectionTextHash: 'h0',
          chunks: [{ cfiStart: '', cfiEnd: '', tokenCount: 9 }],
          vectors: new Int8Array([1, 2, 3, 4]),
          scales: new Float32Array([0.125]),
        },
      ],
    };
    const { client, calls } = makeEmbeddingClient();
    const { repo } = makeRepo(priorJob, persisted);
    const indexer = new EmbeddingIndexer({
      embeddingClient: client,
      textSource: makeTextSource(sections),
      embeddingsRepo: repo,
      quantize,
      getConfig: config,
    });

    await indexer.enqueue('bk-1');
    // s0 is skipped (matched hash + vectors present); only s1 is embedded.
    expect(calls).toHaveLength(1);
  });

  it('B-3 self-heal: a job-complete section whose VECTORS are absent re-embeds (skip-but-empty)', async () => {
    // The §2.8 crash window: the job marks s0 complete but the persisted row has
    // NO s0 section (a crash between the journal and vectors writes, or a partial
    // hydrate). The guard must treat s0 as a MISS and re-embed, not continue
    // forever leaving it silently un-searchable.
    const sections = [section('s0.xhtml', 'h0')];
    const priorJob: CacheEmbedJobsRow = {
      bookId: 'bk-1',
      extractionVersion: 3,
      sections: [{ href: 's0.xhtml', embeddedThroughChunk: 1, sectionTextHash: 'h0' }],
      updatedAt: 0,
    };
    // Stamp matches the live config (so it is NOT a whole-row re-embed), but the
    // sections list is empty — s0's vectors never landed.
    const persisted: PersistedStamp = {
      model: 'gemini-embedding-001',
      dims: 4,
      quant: 'int8-pervec',
      sections: [],
    };
    const { client, calls } = makeEmbeddingClient();
    const { repo, puts } = makeRepo(priorJob, persisted);
    const indexer = new EmbeddingIndexer({
      embeddingClient: client,
      textSource: makeTextSource(sections),
      embeddingsRepo: repo,
      quantize,
      getConfig: config,
    });

    await indexer.enqueue('bk-1');
    // s0 re-embedded (the absent vectors are now materialized).
    expect(calls).toHaveLength(1);
    expect(puts[puts.length - 1].sections.map((s) => s.href)).toContain('s0.xhtml');
  });

  it('re-embeds a section whose hash changed (re-extracted content)', async () => {
    const sections = [section('s0.xhtml', 'NEW-HASH')];
    const priorJob: CacheEmbedJobsRow = {
      bookId: 'bk-1',
      extractionVersion: 3,
      sections: [{ href: 's0.xhtml', embeddedThroughChunk: 1, sectionTextHash: 'OLD-HASH' }],
      updatedAt: 0,
    };
    const { client, calls } = makeEmbeddingClient();
    const { repo } = makeRepo(priorJob);
    const indexer = new EmbeddingIndexer({
      embeddingClient: client,
      textSource: makeTextSource(sections),
      embeddingsRepo: repo,
      quantize,
      getConfig: config,
    });

    await indexer.enqueue('bk-1');
    expect(calls).toHaveLength(1);
  });

  it('resume-skips a HASH-LESS corpus on the second pass (derived text hash heals pre-field v3 corpora)', async () => {
    // Regression: corpora extracted at version 3 BEFORE `sectionTextHash` was
    // added (the version was never bumped for the field) carry no hash. A
    // `?? ''` fallback would make the skip guard (`hash !== ''`) always fail, so
    // EVERY reader pass would re-embed EVERY section — thousands of embeddings,
    // no progress. The indexer derives the hash from the section text, so a
    // second pass over the same hash-less corpus resume-skips.
    const sections = [
      { href: 's0.xhtml', title: 's0', text: 'Call me Ishmael. Some years ago, never mind how long.' },
      { href: 's1.xhtml', title: 's1', text: 'It was the best of times, it was the worst of times.' },
    ];
    // A stateful repo: get()/getJob() return what the prior pass last wrote, so
    // the second enqueue sees the first pass's journal + vectors.
    let embeddingRow: CacheEmbeddingsRow | undefined;
    let jobRow: CacheEmbedJobsRow | undefined;
    const repo = {
      get: vi.fn(async () => embeddingRow),
      getJob: vi.fn(async () => jobRow),
      put: vi.fn(async (row: CacheEmbeddingsRow) => {
        embeddingRow = row;
      }),
      putJob: vi.fn(async (row: CacheEmbedJobsRow) => {
        jobRow = row;
      }),
    };
    const { client, calls } = makeEmbeddingClient();
    const indexer = new EmbeddingIndexer({
      embeddingClient: client,
      textSource: makeTextSource(sections),
      embeddingsRepo: repo,
      quantize,
      getConfig: config,
    });

    await indexer.enqueue('bk-1');
    expect(calls).toHaveLength(2); // first pass embeds both sections
    // The written row carries a NON-empty derived hash (not '').
    expect(embeddingRow?.sections.every((s) => s.sectionTextHash !== '')).toBe(true);

    await indexer.enqueue('bk-1');
    // Second pass adds NO embed calls — both sections resume-skip.
    expect(calls).toHaveLength(2);
  });

  it('a resumed run preserves prior persisted sections (read-modify-write, not overwrite)', async () => {
    const sections = [section('s0.xhtml', 'h0'), section('s1.xhtml', 'h1')];
    // The prior run already embedded s0: its job marks it done AND its vectors
    // live in the persisted row (returned by get() as typed-array views).
    const priorJob: CacheEmbedJobsRow = {
      bookId: 'bk-1',
      extractionVersion: 3,
      sections: [{ href: 's0.xhtml', embeddedThroughChunk: 1, sectionTextHash: 'h0' }],
      updatedAt: 0,
    };
    const s0Vectors = new Int8Array([1, 2, 3, 4]);
    const s0Scales = new Float32Array([0.125]);
    const persisted: PersistedStamp = {
      model: 'gemini-embedding-001',
      dims: 4,
      quant: 'int8-pervec',
      sections: [
        {
          href: 's0.xhtml',
          sectionTextHash: 'h0',
          chunks: [{ cfiStart: '', cfiEnd: '', tokenCount: 9 }],
          vectors: s0Vectors,
          scales: s0Scales,
        },
      ],
    };
    const { client, calls } = makeEmbeddingClient();
    const { repo, puts } = makeRepo(priorJob, persisted);
    const indexer = new EmbeddingIndexer({
      embeddingClient: client,
      textSource: makeTextSource(sections),
      embeddingsRepo: repo,
      quantize,
      getConfig: config, // stamp matches → s0 resume-skips, s1 re-embeds
    });

    await indexer.enqueue('bk-1');

    // Only s1 hit the embed client (s0 was resume-skipped).
    expect(calls).toHaveLength(1);
    expect(calls[0].texts.length).toBeGreaterThan(0);

    // The final persisted row carries BOTH the carried-forward s0 AND the
    // newly-embedded s1 — the resumed pass did NOT overwrite s0's vectors.
    const finalRow = puts[puts.length - 1];
    const finalHrefs = finalRow.sections.map((s) => s.href);
    expect(new Set(finalHrefs)).toEqual(new Set(['s0.xhtml', 's1.xhtml']));

    const s0 = finalRow.sections.find((s) => s.href === 's0.xhtml');
    expect(s0).toBeDefined();
    // s0's original vectors/scales survived, byte-for-byte.
    expect(Array.from(new Int8Array(s0!.vectors))).toEqual([1, 2, 3, 4]);
    expect(Array.from(new Float32Array(s0!.scales))).toEqual([0.125]);
    expect(s0!.sectionTextHash).toBe('h0');
  });

  describe('whole-row stamp-mismatch re-embed (Increment F §8.2)', () => {
    it('re-embeds EVERY section when the persisted row model differs, never resume-skipping stale-space vectors', async () => {
      const sections = [section('s0.xhtml', 'h0'), section('s1.xhtml', 'h1')];
      // A prior job would normally resume-skip s0 (matching hash)…
      const priorJob: CacheEmbedJobsRow = {
        bookId: 'bk-1',
        extractionVersion: 3,
        sections: [
          { href: 's0.xhtml', embeddedThroughChunk: 1, sectionTextHash: 'h0' },
          { href: 's1.xhtml', embeddedThroughChunk: 1, sectionTextHash: 'h1' },
        ],
        updatedAt: 0,
      };
      // …but the persisted row was embedded under a DIFFERENT model (an
      // incompatible space). The §8.2 guard must discard the job and re-embed.
      const persisted: PersistedStamp = { model: 'old-model', dims: 4, quant: 'int8-pervec' };
      const { client, calls } = makeEmbeddingClient();
      const { repo, puts } = makeRepo(priorJob, persisted);
      const indexer = new EmbeddingIndexer({
        embeddingClient: client,
        textSource: makeTextSource(sections),
        embeddingsRepo: repo,
        quantize,
        getConfig: config, // { model: 'gemini-embedding-001', dims: 4 }
      });

      await indexer.enqueue('bk-1');

      // BOTH sections re-embed (no resume-skip), and the re-written row carries
      // the LIVE config model — vectors were re-derived, never converted.
      expect(calls).toHaveLength(2);
      expect(puts[puts.length - 1].model).toBe('gemini-embedding-001');
    });

    it('re-embeds EVERY section when the persisted row dims differ', async () => {
      const sections = [section('s0.xhtml', 'h0')];
      const priorJob: CacheEmbedJobsRow = {
        bookId: 'bk-1',
        extractionVersion: 3,
        sections: [{ href: 's0.xhtml', embeddedThroughChunk: 1, sectionTextHash: 'h0' }],
        updatedAt: 0,
      };
      // dims 768 stored vs dims 4 live → incompatible space.
      const persisted: PersistedStamp = { model: 'gemini-embedding-001', dims: 768, quant: 'int8-pervec' };
      const { client, calls } = makeEmbeddingClient();
      const { repo } = makeRepo(priorJob, persisted);
      const indexer = new EmbeddingIndexer({
        embeddingClient: client,
        textSource: makeTextSource(sections),
        embeddingsRepo: repo,
        quantize,
        getConfig: config,
      });

      await indexer.enqueue('bk-1');
      expect(calls).toHaveLength(1);
    });

    it('keeps the {href, sectionTextHash} resume-skip when the persisted stamp MATCHES the live config', async () => {
      const sections = [section('s0.xhtml', 'h0'), section('s1.xhtml', 'h1')];
      const priorJob: CacheEmbedJobsRow = {
        bookId: 'bk-1',
        extractionVersion: 3,
        sections: [{ href: 's0.xhtml', embeddedThroughChunk: 1, sectionTextHash: 'h0' }],
        updatedAt: 0,
      };
      // Stamp matches the live config → the per-section resume-skip still holds,
      // PROVIDED s0's vectors are actually present in the persisted row.
      const persisted: PersistedStamp = {
        model: 'gemini-embedding-001',
        dims: 4,
        quant: 'int8-pervec',
        sections: [
          {
            href: 's0.xhtml',
            sectionTextHash: 'h0',
            chunks: [{ cfiStart: '', cfiEnd: '', tokenCount: 9 }],
            vectors: new Int8Array([1, 2, 3, 4]),
            scales: new Float32Array([0.125]),
          },
        ],
      };
      const { client, calls } = makeEmbeddingClient();
      const { repo } = makeRepo(priorJob, persisted);
      const indexer = new EmbeddingIndexer({
        embeddingClient: client,
        textSource: makeTextSource(sections),
        embeddingsRepo: repo,
        quantize,
        getConfig: config,
      });

      await indexer.enqueue('bk-1');
      // s0 is resume-skipped (matched hash); only s1 re-embeds.
      expect(calls).toHaveLength(1);
    });
  });

  it('threads consent { bookId, interactive } + document profile into the embed port', async () => {
    const sections = [section('s0.xhtml', 'h0')];
    const { client, calls } = makeEmbeddingClient();
    const { repo } = makeRepo();
    const indexer = new EmbeddingIndexer({
      embeddingClient: client,
      textSource: makeTextSource(sections),
      embeddingsRepo: repo,
      quantize,
      getConfig: config,
    });

    await indexer.enqueue('bk-99');
    // The default (FOREGROUND reader) posture: interactive:true, and the
    // foreground DOCUMENT lane 'fgd' — foreground speed, but it respects the
    // interactive-search RPD headroom (so embedding the current book never
    // starves search).
    expect(calls[0].opts).toMatchObject({
      profile: 'document',
      bookId: 'bk-99',
      interactive: true,
      lane: 'fgd',
    });
  });

  it('background enqueue { interactive:false, lane:"bg" } never sets interactive:true', async () => {
    const sections = [section('s0.xhtml', 'h0'), section('s1.xhtml', 'h1')];
    const { client, calls } = makeEmbeddingClient();
    const { repo } = makeRepo();
    const indexer = new EmbeddingIndexer({
      embeddingClient: client,
      textSource: makeTextSource(sections),
      embeddingsRepo: repo,
      quantize,
      getConfig: config,
    });

    await indexer.enqueue('bk-bg', undefined, { interactive: false, lane: 'bg' });
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.opts).toMatchObject({ profile: 'document', bookId: 'bk-bg', interactive: false, lane: 'bg' });
      // The §8.4.1 invariant: a bg path is NEVER interactive:true.
      expect(call.opts.interactive).not.toBe(true);
    }
  });

  it('no-ops when the embedding client is unconfigured', async () => {
    const sections = [section('s0.xhtml', 'h0')];
    const { client, calls } = makeEmbeddingClient(false);
    const { repo, puts } = makeRepo();
    const textSource = makeTextSource(sections);
    const indexer = new EmbeddingIndexer({
      embeddingClient: client,
      textSource,
      embeddingsRepo: repo,
      quantize,
      getConfig: config,
    });

    await indexer.enqueue('bk-1');
    expect(calls).toHaveLength(0);
    expect(puts).toHaveLength(0);
    expect(textSource.get).not.toHaveBeenCalled();
  });

  it('packs int8 vectors + float32 scales that round-trip through the repo', async () => {
    const sections = [section('s0.xhtml', 'h0')];
    const { client } = makeEmbeddingClient();
    const { repo, puts } = makeRepo();
    const indexer = new EmbeddingIndexer({
      embeddingClient: client,
      textSource: makeTextSource(sections),
      embeddingsRepo: repo,
      quantize,
      getConfig: config,
    });

    await indexer.enqueue('bk-1');
    const persisted = puts[puts.length - 1];
    expect(persisted.quant).toBe('int8-pervec');
    expect(persisted.model).toBe('gemini-embedding-001');
    expect(persisted.dims).toBe(4);

    const sec = persisted.sections[0];
    // The vectors buffer re-wraps as Int8Array; scales as Float32Array.
    const vectors = new Int8Array(sec.vectors);
    const scales = new Float32Array(sec.scales);
    expect(vectors.length % 4).toBe(0);
    const rows = vectors.length / 4;
    expect(scales.length).toBe(rows);
    // Each chunk carries a tokenCount and empty CFIs (the read path recovers
    // positions from the persisted char offsets).
    expect(sec.chunks.length).toBe(rows);
    expect(sec.chunks[0].cfiStart).toBe('');
    expect(sec.chunks[0].tokenCount).toBeGreaterThan(0);
    expect(sec.sectionTextHash).toBe('h0');
  });

  describe('shared-AI-cache consult (Artifact Lane B-7, FG zero-quota path)', () => {
    it('full hit: enqueue() returns WITHOUT calling embed() (no acquire, no quota)', async () => {
      const sections = [section('s0.xhtml', 'h0'), section('s1.xhtml', 'h1')];
      const { client, calls } = makeEmbeddingClient();
      const { repo, puts, jobPuts } = makeRepo();
      const probe = vi.fn(async () => true);
      const hydrate = vi.fn(async () => true);
      const indexer = new EmbeddingIndexer({
        embeddingClient: client,
        textSource: makeTextSource(sections),
        embeddingsRepo: repo,
        quantize,
        getConfig: config,
        consult: { probe, hydrate },
      });

      await indexer.enqueue('bk-hit');

      // The consult fired and hydrated; embed() was NEVER called.
      expect(probe).toHaveBeenCalledWith('bk-hit');
      expect(hydrate).toHaveBeenCalledWith('bk-hit');
      expect(calls).toHaveLength(0);
      // The indexer itself wrote nothing (hydrate owns the local row write).
      expect(puts).toHaveLength(0);
      expect(jobPuts).toHaveLength(0);
    });

    it('probe miss: falls through to the normal embed loop', async () => {
      const sections = [section('s0.xhtml', 'h0')];
      const { client, calls } = makeEmbeddingClient();
      const { repo } = makeRepo();
      const probe = vi.fn(async () => false);
      const hydrate = vi.fn(async () => true);
      const indexer = new EmbeddingIndexer({
        embeddingClient: client,
        textSource: makeTextSource(sections),
        embeddingsRepo: repo,
        quantize,
        getConfig: config,
        consult: { probe, hydrate },
      });

      await indexer.enqueue('bk-miss');
      expect(probe).toHaveBeenCalledWith('bk-miss');
      expect(hydrate).not.toHaveBeenCalled();
      expect(calls).toHaveLength(1); // embedded normally
    });

    it('probe hit but hydrate fails: falls through to the embed loop', async () => {
      const sections = [section('s0.xhtml', 'h0')];
      const { client, calls } = makeEmbeddingClient();
      const { repo } = makeRepo();
      const indexer = new EmbeddingIndexer({
        embeddingClient: client,
        textSource: makeTextSource(sections),
        embeddingsRepo: repo,
        quantize,
        getConfig: config,
        consult: { probe: async () => true, hydrate: async () => false },
      });

      await indexer.enqueue('bk-partial');
      expect(calls).toHaveLength(1); // hydrate failed → embedded
    });
  });

  it('drives end-to-end through the MockEmbeddingClient deterministic fixture', async () => {
    const sections = [section('s0.xhtml', 'h0')];
    const { repo, puts } = makeRepo();
    const indexer = new EmbeddingIndexer({
      // The shared deterministic fixture client (hash-seeded unit vectors).
      embeddingClient: new MockEmbeddingClient({ dims: 4 }),
      textSource: makeTextSource(sections),
      embeddingsRepo: repo,
      quantize,
      getConfig: () => ({ model: 'gemini-embedding-001', dims: 4 }),
    });

    await indexer.enqueue('bk-1');
    expect(puts).toHaveLength(1);
    const sec = puts[0].sections[0];
    expect(new Int8Array(sec.vectors).length).toBe(4 * sec.chunks.length);
  });

  /**
   * Writing after EVERY section would re-serialize the whole per-book row (every
   * ArrayBuffer embedded so far) through the gated IDB path, on the main thread,
   * while the user reads: O(sections²) bytes — a 30-section book would move ~15×
   * the bytes it has to, a 100-section book ~50×. Writes are batched, and the
   * journal row may never claim a section whose vectors were not written with it.
   */
  describe('regression: embedding writes are batched', () => {
    const twentySections = () =>
      Array.from({ length: 20 }, (_unused, i) => section(`s${i}.xhtml`, `h${i}`));

    it('flushes every few sections, not once per section, and the final row holds them all', async () => {
      const { client, calls } = makeEmbeddingClient();
      const { repo, puts, jobPuts, writeOrder } = makeRepo();
      const indexer = new EmbeddingIndexer({
        embeddingClient: client,
        textSource: makeTextSource(twentySections()),
        embeddingsRepo: repo,
        quantize,
        getConfig: config,
      });

      await indexer.enqueue('bk-1');

      expect(calls).toHaveLength(20); // every section still embedded
      expect(puts.length).toBeLessThanOrEqual(5); // not 20 (one per section)
      // Nothing is lost: the final row carries all twenty sections.
      const finalHrefs = puts[puts.length - 1].sections.map((s) => s.href);
      expect(new Set(finalHrefs).size).toBe(20);
      // Vectors are written BEFORE the journal for every batch…
      expect(writeOrder).toEqual(
        Array.from({ length: puts.length }, () => ['put', 'putJob'] as const).flat(),
      );
      // …and no journal write ever lists a section absent from the vectors row
      // written with it (the resume-corruption window stays closed).
      expect(jobPuts).toHaveLength(puts.length);
      jobPuts.forEach((jobRow, i) => {
        const vectorHrefs = new Set(puts[i].sections.map((s) => s.href));
        for (const entry of jobRow.sections) expect(vectorHrefs.has(entry.href)).toBe(true);
      });
    });

    it('an abort mid-batch persists the trailing batch and never leaves the journal ahead of the vectors', async () => {
      let embeds = 0;
      const client = {
        isConfigured: () => true,
        embed: vi.fn(async (texts: string[]) => {
          embeds += 1;
          if (embeds === 8) throw new TypeError('network down');
          return { vectors: texts.map(() => new Float32Array([0.5, -0.25, 0.75, -0.5])) };
        }),
      };
      const { repo, puts, jobPuts } = makeRepo();
      const indexer = new EmbeddingIndexer({
        embeddingClient: client,
        textSource: makeTextSource(twentySections()),
        embeddingsRepo: repo,
        quantize,
        getConfig: config,
      });

      await expect(indexer.enqueue('bk-1')).rejects.toThrow('network down');

      // The 7 sections embedded before the failure were persisted (the pass is
      // resumable) by the batch flush plus ONE trailing flush — not by seven
      // whole-row writes — and the journal never claims more than the vectors row.
      const finalRow = puts[puts.length - 1];
      expect(finalRow.sections).toHaveLength(7);
      expect(puts.length).toBeLessThanOrEqual(2);
      expect(jobPuts).toHaveLength(puts.length);
      jobPuts.forEach((jobRow, i) => {
        const vectorHrefs = new Set(puts[i].sections.map((s) => s.href));
        for (const entry of jobRow.sections) expect(vectorHrefs.has(entry.href)).toBe(true);
      });
    });
  });

  /**
   * The job row carries how many sections CAN be embedded, so the library
   * search view can render an indexed/partial badge from this row alone instead
   * of loading every book's whole search text plus its whole vector row.
   */
  describe('regression: job row carries the embeddable-section count', () => {
    it('stamps embeddableSections (text-less spine items excluded)', async () => {
      const sections = [
        section('s0.xhtml', 'h0'),
        section('s1.xhtml', 'h1'),
        // An image-only page: no embeddable text, never lands in the row.
        { href: 'cover.xhtml', title: 'Cover', text: '   ', sectionTextHash: 'hc' },
      ];
      const { client } = makeEmbeddingClient();
      const { repo, jobPuts } = makeRepo();
      const indexer = new EmbeddingIndexer({
        embeddingClient: client,
        textSource: makeTextSource(sections),
        embeddingsRepo: repo,
        quantize,
        getConfig: config,
      });

      await indexer.enqueue('bk-1');

      expect(jobPuts.length).toBeGreaterThan(0);
      for (const jobRow of jobPuts) expect(jobRow.embeddableSections).toBe(2);
      // The stamp matches what actually got embedded.
      expect(jobPuts[jobPuts.length - 1].sections).toHaveLength(2);
    });
  });

  /**
   * A reader-open over an already-embedded book must not COPY every persisted
   * vector buffer (toArrayBuffer = slice) just to seed the read-modify-write
   * accumulator, only to discover that every section resume-skips. The seed is
   * lazy: a fully-resumed pass touches no buffer and writes nothing.
   */
  describe('regression: a fully-resumed pass does no work', () => {
    it('never reads the persisted buffers and never writes', async () => {
      const sections = [section('s0.xhtml', 'h0'), section('s1.xhtml', 'h1')];
      const priorJob: CacheEmbedJobsRow = {
        bookId: 'bk-1',
        extractionVersion: 3,
        sections: [
          { href: 's0.xhtml', embeddedThroughChunk: 1, sectionTextHash: 'h0' },
          { href: 's1.xhtml', embeddedThroughChunk: 1, sectionTextHash: 'h1' },
        ],
        updatedAt: 0,
      };
      // Counting getters: reading `vectors`/`scales` is what a copy would do.
      let bufferReads = 0;
      const priorSection = (href: string, hash: string): PriorSection => ({
        href,
        sectionTextHash: hash,
        chunks: [{ cfiStart: '', cfiEnd: '', tokenCount: 9 }],
        get vectors() {
          bufferReads += 1;
          return new Int8Array([1, 2, 3, 4]);
        },
        get scales() {
          bufferReads += 1;
          return new Float32Array([0.125]);
        },
      });
      const persisted: PersistedStamp = {
        model: 'gemini-embedding-001',
        dims: 4,
        quant: 'int8-pervec',
        sections: [priorSection('s0.xhtml', 'h0'), priorSection('s1.xhtml', 'h1')],
      };
      const { client, calls } = makeEmbeddingClient();
      const { repo, puts, jobPuts } = makeRepo(priorJob, persisted);
      const indexer = new EmbeddingIndexer({
        embeddingClient: client,
        textSource: makeTextSource(sections),
        embeddingsRepo: repo,
        quantize,
        getConfig: config,
      });

      await indexer.enqueue('bk-1');

      expect(calls).toHaveLength(0); // everything resume-skipped
      expect(puts).toHaveLength(0);
      expect(jobPuts).toHaveLength(0);
      expect(bufferReads).toBe(0); // no vector buffer was copied
    });
  });
});

/**
 * Rate-limit handling: a busy minute is retried in place with a backoff that
 * honors the quota's own wait; a spent DAILY budget stops the pass at once
 * (the error carries the wait the scheduler sleeps); every pass that did work
 * or stopped early leaves one `embedIndexRun` summary in the activity log.
 */
describe('EmbeddingIndexer rate-limit backoff + pass summary', () => {
  function rateLimited(retryAfterMs: number, extra: Record<string, unknown> = {}) {
    return new AppError('429', { code: 'GENAI_UNKNOWN', context: { status: 429, retryAfterMs, ...extra }, retryable: true });
  }

  function makeIndexer(embedImpl: (texts: string[]) => Promise<{ vectors: Float32Array[] }>) {
    const { repo } = makeRepo();
    const sleeps: number[] = [];
    const logs: { type: string; method: string; payload: Record<string, unknown> }[] = [];
    let t = 0;
    const indexer = new EmbeddingIndexer({
      embeddingClient: { isConfigured: () => true, embed: vi.fn(embedImpl) },
      textSource: makeTextSource([section('ch1', 'h1'), section('ch2', 'h2')]),
      embeddingsRepo: repo,
      quantize: () => ({ vectors: new Int8Array([1, 2, 3, 4]), scale: 1 }),
      getConfig: () => ({ model: 'gemini-embedding-2', dims: 4 }),
      log: (entry) => logs.push(entry),
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
      now: () => t,
    });
    return { indexer, sleeps, logs };
  }

  const vectors = (n: number) => ({ vectors: Array.from({ length: n }, () => new Float32Array([1, 0, 0, 0])) });

  it('retries a per-minute limit in place, waiting the larger of the hint and the exponential floor', async () => {
    let calls = 0;
    const { indexer, sleeps, logs } = makeIndexer(async (texts) => {
      calls += 1;
      if (calls <= 2) throw rateLimited(calls === 1 ? 30_000 : 1_000);
      return vectors(texts.length);
    });
    await indexer.enqueue('book');
    // First wait: the 30 s hint beats the 2 s floor; second: the 4 s floor beats the 1 s hint.
    expect(sleeps).toEqual([30_000, 4_000]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      type: 'response',
      method: 'embedIndexRun',
      payload: { sectionsEmbedded: 2, rateLimits: 2, waitedMs: 34_000, bookId: 'book' },
    });
  });

  it('a governor pre-network refusal (NET_RATE_LIMITED) is retried the same way', async () => {
    let calls = 0;
    const { indexer, sleeps } = makeIndexer(async (texts) => {
      calls += 1;
      if (calls === 1) throw new NetRateLimitedError(2_500, { lane: 'fgd', reason: 'cooldown' });
      return vectors(texts.length);
    });
    await indexer.enqueue('book');
    expect(sleeps).toEqual([2_500]);
  });

  it('a spent DAILY budget stops the pass at once and rethrows with the wait', async () => {
    const { indexer, sleeps, logs } = makeIndexer(async () => {
      throw rateLimited(9 * 3_600_000, { dailyQuotaExhausted: true });
    });
    await expect(indexer.enqueue('book')).rejects.toMatchObject({ context: { retryAfterMs: 9 * 3_600_000 } });
    expect(sleeps).toEqual([]);
    expect(logs[0]).toMatchObject({ type: 'error', payload: { stoppedReason: 'daily-quota', sectionsEmbedded: 0 } });
  });

  it('a long wait (> 60 s) is not slept inline; the pass stops so the scheduler sleeps it', async () => {
    const { indexer, sleeps, logs } = makeIndexer(async () => {
      throw rateLimited(120_000);
    });
    await expect(indexer.enqueue('book')).rejects.toBeInstanceOf(AppError);
    expect(sleeps).toEqual([]);
    expect(logs[0].payload).toMatchObject({ stoppedReason: 'rate-limit-long-wait' });
  });

  it('gives up after four inline retries', async () => {
    const { indexer, sleeps, logs } = makeIndexer(async () => {
      throw rateLimited(1_000);
    });
    await expect(indexer.enqueue('book')).rejects.toBeInstanceOf(AppError);
    expect(sleeps).toEqual([2_000, 4_000, 8_000, 16_000]);
    expect(logs[0].payload).toMatchObject({ stoppedReason: 'rate-limit-retries-exhausted', rateLimits: 5 });
  });

  it('a non-rate-limit error is not retried and is reported as an error stop', async () => {
    let calls = 0;
    const { indexer, sleeps, logs } = makeIndexer(async () => {
      calls += 1;
      throw new TypeError('network down');
    });
    await expect(indexer.enqueue('book')).rejects.toThrow('network down');
    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
    expect(logs[0].payload).toMatchObject({ stoppedReason: 'error' });
  });
});

describe('regression: books prepared again by a newer build', () => {
  const chinese = '他沿着河边慢慢地走回村子里去。'.repeat(200);
  const setup = (text: string, rows: number, rowVersion: number) => {
    const { client, calls } = makeEmbeddingClient();
    const persisted = {
      model: 'gemini-embedding-001', dims: 4, quant: 'int8-pervec' as const, extractionVersion: rowVersion,
      sections: [{ href: 's0', sectionTextHash: 'h0', chunks: [], vectors: new Int8Array(rows * 4), scales: new Float32Array(rows) }],
    };
    const job = { bookId: 'b', extractionVersion: rowVersion, sections: [{ href: 's0', embeddedThroughChunk: rows, sectionTextHash: 'h0' }], updatedAt: 0 };
    const { repo, puts, jobPuts } = makeRepo(job, persisted);
    const textSource = makeTextSource([{ href: 's0', title: 't', text, sectionTextHash: 'h0' }], 6);
    const indexer = new EmbeddingIndexer({ embeddingClient: client, textSource, embeddingsRepo: repo, quantize, getConfig: config });
    return { indexer, calls, puts, jobPuts };
  };

  it('writes unchanged vectors under the new version, without embedding, so search still accepts them', async () => {
    const { indexer, calls, puts, jobPuts } = setup('Call me Ishmael.', 1, 5);
    await indexer.enqueue('b');
    expect(calls).toHaveLength(0);
    expect(puts.at(-1)).toMatchObject({ extractionVersion: 6, sections: [{ href: 's0' }] });
    expect(jobPuts.at(-1)?.extractionVersion).toBe(6);
  });

  it('embeds Chinese text again whose windows were several pages long, once', async () => {
    const old = setup(chinese, 3, 6);
    await old.indexer.enqueue('b');
    expect(old.calls).toHaveLength(1);
    const again = setup(chinese, old.calls[0].texts.length, 6);
    await again.indexer.enqueue('b');
    expect(again.calls).toHaveLength(0);
    expect(again.puts).toHaveLength(0);
  });
});

describe('regression: a re-stamped row never carries vectors of text that changed', () => {
  it('drops the stale section from the row written when its re-embed fails', async () => {
    // s0 came out of the re-extraction unchanged, s1 did not (its hash moved).
    const persisted = {
      model: 'gemini-embedding-001', dims: 4, quant: 'int8-pervec' as const, extractionVersion: 5,
      sections: ['s0', 's1'].map((href) => ({
        href,
        sectionTextHash: href === 's0' ? 'h0' : 'h1-old',
        chunks: [{ cfiStart: '', cfiEnd: '', tokenCount: 4, charStart: 0, charEnd: 16 }],
        vectors: new Int8Array(4),
        scales: new Float32Array(1),
      })),
    };
    const job: CacheEmbedJobsRow = {
      bookId: 'b',
      extractionVersion: 5,
      sections: [
        { href: 's0', embeddedThroughChunk: 1, sectionTextHash: 'h0' },
        { href: 's1', embeddedThroughChunk: 1, sectionTextHash: 'h1-old' },
      ],
      updatedAt: 0,
    };
    const { repo, puts } = makeRepo(job, persisted);
    const client = {
      isConfigured: () => true,
      embed: vi.fn(async () => {
        throw new AppError('daily quota', { code: 'NET_RATE_LIMITED', context: { dailyQuotaExhausted: true } });
      }),
    };
    const textSource = makeTextSource([section('s0', 'h0'), section('s1', 'h1-new')], 6);
    const indexer = new EmbeddingIndexer({ embeddingClient: client, textSource, embeddingsRepo: repo, quantize, getConfig: config });

    await expect(indexer.enqueue('b')).rejects.toThrow('daily quota');

    // The unchanged section is re-stamped; the changed one must not ride along
    // under version 6, where search would trust its old offsets.
    expect(puts.at(-1)?.extractionVersion).toBe(6);
    expect(puts.at(-1)?.sections.map((s) => s.href)).toEqual(['s0']);
  });
});
