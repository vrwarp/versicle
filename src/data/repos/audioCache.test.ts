/**
 * audioCache repo contract suite.
 *
 * Pins the segment round-trip and the alignmentData read-shim, the debounced
 * lastAccessed bump, and the streaming-cursor LRU eviction.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { audioCache, AUDIO_CACHE_BUDGET_BYTES, EVICTION_PUT_INTERVAL } from './audioCache';
import { getConnection } from '../connection';
import { idbWriteLockIdle } from '../write-gate';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

async function seedRow(key: string, opts: { size?: number; lastAccessed?: number; alignmentData?: { timeSeconds: number; charIndex: number }[]; stampSize?: boolean } = {}): Promise<void> {
  const db = await getConnection();
  const byteLength = opts.size ?? 8;
  const row: Record<string, unknown> = {
    key,
    audio: new ArrayBuffer(byteLength),
    createdAt: opts.lastAccessed ?? Date.now(),
    lastAccessed: opts.lastAccessed ?? Date.now(),
  };
  if (opts.alignmentData) row.alignmentData = opts.alignmentData;
  if (opts.stampSize !== false) row.size = byteLength;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await db.put('cache_audio_blobs', row as any);
}

describe('data/repos/audioCache', () => {
  beforeEach(async () => {
    const db = await getConnection();
    await db.clear('cache_audio_blobs');
    // The eviction sweep's persisted running byte total lives here; clearing
    // it puts every test back on the "total unknown ⇒ full scan" path (rows
    // seeded through db.put bypass the repo's accounting).
    await db.clear('app_metadata');
  });

  afterEach(async () => {
    await idbWriteLockIdle();
    vi.useRealTimers();
  });

  describe('round-trip (carved from DBService — characterization preserved)', () => {
    it('putSegment→getSegment returns the alignment written', async () => {
      const timepoints = [{ timeSeconds: 0.5, charIndex: 3, type: 'word' }];
      await audioCache.putSegment('k1', new ArrayBuffer(4), timepoints);
      const row = await audioCache.getSegment('k1');
      expect(row?.alignment).toEqual(timepoints);
    });

    it('normalizes legacy rows written under the old alignmentData field (read-shim, prep ▲2)', async () => {
      const timepoints = [{ timeSeconds: 1.0, charIndex: 7 }];
      await seedRow('k-legacy', { alignmentData: timepoints, lastAccessed: 1, stampSize: false });
      const row = await audioCache.getSegment('k-legacy');
      expect(row?.alignment).toEqual(timepoints);
    });

    it('never writes the legacy alignmentData field for new rows, and stamps size', async () => {
      const timepoints = [{ timeSeconds: 0.25, charIndex: 1, type: 'word' }];
      await audioCache.putSegment('k-new', new ArrayBuffer(4), timepoints);
      const db = await getConnection();
      const raw = await db.get('cache_audio_blobs', 'k-new');
      expect(raw?.alignment).toEqual(timepoints);
      expect(raw?.alignmentData).toBeUndefined();
      expect(raw?.size).toBe(4); // additive field, not a format change
    });

    it('returns undefined for a miss', async () => {
      expect(await audioCache.getSegment('nope')).toBeUndefined();
    });

    it('deleteSegment drops that segment only', async () => {
      await audioCache.putSegment('bad', new ArrayBuffer(4));
      await audioCache.putSegment('good', new ArrayBuffer(4));
      await audioCache.deleteSegment('bad');
      expect(await audioCache.getSegment('bad')).toBeUndefined();
      expect(await audioCache.getSegment('good')).toBeDefined();
    });
  });

  describe('debounced lastAccessed bump (replaces the per-hit gate-bypassing put)', () => {
    it('bumps lastAccessed when the stored stamp is over an hour old', async () => {
      const old = Date.now() - 2 * HOUR;
      await seedRow('k-old', { lastAccessed: old });
      await audioCache.getSegment('k-old');
      await idbWriteLockIdle(); // the bump is fire-and-forget through the gate
      const db = await getConnection();
      const raw = await db.get('cache_audio_blobs', 'k-old');
      expect(raw!.lastAccessed).toBeGreaterThan(old);
    });

    it('skips the write entirely while the stored stamp is fresh (< 1h)', async () => {
      const fresh = Date.now() - 5 * 60 * 1000;
      await seedRow('k-fresh', { lastAccessed: fresh });
      await audioCache.getSegment('k-fresh');
      await idbWriteLockIdle();
      const db = await getConnection();
      const raw = await db.get('cache_audio_blobs', 'k-fresh');
      expect(raw!.lastAccessed).toBe(fresh); // untouched — no readwrite txn spent
    });
  });

  describe('LRU eviction (streaming cursor, format-free — no new index)', () => {
    it('no-ops when the cache is under budget', async () => {
      await seedRow('a', { size: 100, lastAccessed: Date.now() - 2 * DAY });
      const result = await audioCache.runEviction(1000);
      expect(result).toEqual({ deleted: 0, freedBytes: 0, scanned: 1 });
    });

    it('deletes oldest-first until under budget', async () => {
      const now = Date.now();
      // 5 rows × 1000 bytes, oldest first.
      for (let i = 0; i < 5; i++) {
        await seedRow(`row-${i}`, { size: 1000, lastAccessed: now - (10 - i) * DAY });
      }
      const result = await audioCache.runEviction(2500);
      // 5000 bytes total → delete 3 oldest to reach 2000 ≤ 2500.
      expect(result.deleted).toBe(3);
      expect(result.freedBytes).toBe(3000);
      const db = await getConnection();
      expect(await db.get('cache_audio_blobs', 'row-0')).toBeUndefined();
      expect(await db.get('cache_audio_blobs', 'row-1')).toBeUndefined();
      expect(await db.get('cache_audio_blobs', 'row-2')).toBeUndefined();
      expect(await db.get('cache_audio_blobs', 'row-3')).toBeDefined();
      expect(await db.get('cache_audio_blobs', 'row-4')).toBeDefined();
    });

    it('never evicts rows touched in the last 24h, even over budget (mid-playback safety)', async () => {
      const now = Date.now();
      await seedRow('recent-1', { size: 1000, lastAccessed: now - HOUR });
      await seedRow('recent-2', { size: 1000, lastAccessed: now - 2 * HOUR });
      const result = await audioCache.runEviction(500);
      expect(result.deleted).toBe(0);
      const db = await getConnection();
      expect(await db.get('cache_audio_blobs', 'recent-1')).toBeDefined();
      expect(await db.get('cache_audio_blobs', 'recent-2')).toBeDefined();
    });

    it('falls back to audio.byteLength for legacy rows without the size field', async () => {
      const now = Date.now();
      await seedRow('legacy-big', { size: 2000, lastAccessed: now - 5 * DAY, stampSize: false });
      await seedRow('new-small', { size: 100, lastAccessed: now - 2 * DAY });
      const result = await audioCache.runEviction(1000);
      expect(result.deleted).toBe(1);
      expect(result.freedBytes).toBe(2000); // measured from byteLength
      const db = await getConnection();
      expect(await db.get('cache_audio_blobs', 'legacy-big')).toBeUndefined();
      expect(await db.get('cache_audio_blobs', 'new-small')).toBeDefined();
    });

    it('persists the scanned total so the next sweep can skip the scan', async () => {
      await seedRow('a', { size: 100, lastAccessed: Date.now() - 2 * DAY });
      await audioCache.runEviction(1000);
      const db = await getConnection();
      expect(await db.get('app_metadata', 'audio-cache-total-bytes')).toBe(100);
    });

    it('uses the default 512 MiB budget constant', () => {
      expect(AUDIO_CACHE_BUDGET_BYTES).toBe(512 * 1024 * 1024);
    });

    it('runs a sweep after every N puts', async () => {
      const sweepSpy = vi.spyOn(audioCache, 'runEviction')
        .mockResolvedValue({ deleted: 0, freedBytes: 0, scanned: 0 });
      try {
        for (let i = 0; i < EVICTION_PUT_INTERVAL; i++) {
          await audioCache.putSegment(`burst-${i}`, new ArrayBuffer(1));
        }
        expect(sweepSpy).toHaveBeenCalledTimes(1);
      } finally {
        sweepSpy.mockRestore();
      }
    });
  });

  /**
   * Every sweep used to open a VALUE cursor over the whole store — at boot and
   * after every EVICTION_PUT_INTERVAL puts — so each row's multi-hundred-KB
   * audio ArrayBuffer was deserialized on the main thread before the
   * `totalBytes <= budgetBytes` early-out could run. The persisted running
   * total (app_metadata['audio-cache-total-bytes']) now answers "are we under
   * budget?" without touching a single row.
   */
  describe('regression: eviction does not scan while under budget', () => {
    it('skips the cursor entirely once the tracked total is known (scanned === 0)', async () => {
      const now = Date.now();
      await seedRow('kept-1', { size: 100, lastAccessed: now - 2 * DAY });
      await seedRow('kept-2', { size: 100, lastAccessed: now - 3 * DAY });

      // First sweep establishes the total the expensive way.
      const first = await audioCache.runEviction(1000);
      expect(first.scanned).toBe(2);

      // Second sweep: the tracked total answers it — no rows deserialized.
      const db = await getConnection();
      const txSpy = vi.spyOn(db, 'transaction');
      try {
        const second = await audioCache.runEviction(1000);
        expect(second).toEqual({ deleted: 0, freedBytes: 0, scanned: 0 });
        const readonlyScans = txSpy.mock.calls.filter(
          ([stores, mode]) => mode === 'readonly' && String(stores).includes('cache_audio_blobs'),
        );
        expect(readonlyScans).toHaveLength(0);
      } finally {
        txSpy.mockRestore();
      }

      // …and nothing was evicted.
      expect(await db.get('cache_audio_blobs', 'kept-1')).toBeDefined();
      expect(await db.get('cache_audio_blobs', 'kept-2')).toBeDefined();
    });

    it('counts puts into the tracked total so growth still trips a sweep', async () => {
      // Seed the persisted total at 0 with an empty-store sweep…
      expect((await audioCache.runEviction(500)).scanned).toBe(0);
      const db = await getConnection();
      expect(await db.get('app_metadata', 'audio-cache-total-bytes')).toBe(0);

      // …then put enough bytes to exceed the budget: the next sweep must scan.
      await audioCache.putSegment('grown', new ArrayBuffer(600));
      const sweep = await audioCache.runEviction(500);
      expect(sweep.scanned).toBe(1);
    });

    it('still scans and deletes correctly on a real overflow', async () => {
      const now = Date.now();
      for (let i = 0; i < 5; i++) {
        await seedRow(`over-${i}`, { size: 1000, lastAccessed: now - (10 - i) * DAY });
      }

      const result = await audioCache.runEviction(2500);
      expect(result.scanned).toBe(5);
      expect(result.deleted).toBe(3);
      expect(result.freedBytes).toBe(3000);

      const db = await getConnection();
      expect(await db.get('cache_audio_blobs', 'over-0')).toBeUndefined();
      expect(await db.get('cache_audio_blobs', 'over-3')).toBeDefined();
      // The delete batch carried the corrected total in the same transaction.
      expect(await db.get('app_metadata', 'audio-cache-total-bytes')).toBe(2000);

      // The next sweep is free.
      expect((await audioCache.runEviction(2500)).scanned).toBe(0);
    });
  });

  /**
   * The tracked total used to be accumulated ONLY in memory by putSegment: the
   * persisted key was written from inside runEviction, which runs at boot and
   * after every EVICTION_PUT_INTERVAL puts. A session that synthesized fewer
   * segments than that and then closed took its whole accounting to the grave,
   * so the next boot read the same under-budget hint, skipped the scan, and
   * never looked at the rows — across sessions the cache could grow without
   * bound while the hint stayed frozen and the 512 MiB budget stopped being
   * enforced. The fold now rides in putSegment's OWN gated transaction.
   */
  describe('regression: the persisted total advances without a sweep', () => {
    it('folds every put into the stored total, so a session that never sweeps is not lost', async () => {
      const db = await getConnection();
      // Boot sweep on an empty cache establishes the hint (and clears whatever
      // an earlier test left pending in memory).
      expect((await audioCache.runEviction(1000)).scanned).toBe(0);
      expect(await db.get('app_metadata', 'audio-cache-total-bytes')).toBe(0);

      // Far fewer puts than EVICTION_PUT_INTERVAL: no sweep ever fires.
      await audioCache.putSegment('sess-1', new ArrayBuffer(100));
      await audioCache.putSegment('sess-2', new ArrayBuffer(200));
      await audioCache.putSegment('sess-3', new ArrayBuffer(300));
      await idbWriteLockIdle();

      // What the NEXT page load reads: the in-memory delta died with the page,
      // so the stored value alone has to carry the session.
      expect(await db.get('app_metadata', 'audio-cache-total-bytes')).toBe(600);
    });

    it('keeps the stored total honest across a "page close" (no in-memory state left)', async () => {
      const db = await getConnection();
      await audioCache.runEviction(10_000); // establish the hint at 0
      for (let i = 0; i < 5; i++) {
        await audioCache.putSegment(`close-${i}`, new ArrayBuffer(1000));
      }
      await idbWriteLockIdle();

      // Nothing is pending in memory any more (every put folded its own
      // bytes), so this repo instance is in exactly the state a fresh boot
      // starts from — and the stored hint must already know it is over budget.
      expect(await db.get('app_metadata', 'audio-cache-total-bytes')).toBe(5000);
      expect((await audioCache.runEviction(2500)).scanned).toBe(5);
    });
  });

  /**
   * persistTotal and the delete-batch flush both RESET the in-memory delta and
   * then wrote a total computed before that reset, so every put that completed
   * in between — normal, because eviction is fire-and-forget while synthesis
   * continues — had its bytes erased from the accounting entirely. Each write
   * now settles exactly the snapshot it folded in.
   */
  describe('regression: a sweep never erases bytes it did not account for', () => {
    it('keeps a put that lands mid-sweep in the tracked total', async () => {
      const now = Date.now();
      for (let i = 0; i < 5; i++) {
        await seedRow(`mid-${i}`, { size: 1000, lastAccessed: now - (10 - i) * DAY });
      }

      // The sweep scans and deletes oldest-first while synthesis keeps going:
      // this put commits somewhere inside the sweep. Whether the cursor
      // happened to see its row or not, its bytes have to survive the total
      // the sweep writes at the end.
      const sweep = audioCache.runEviction(2500);
      await audioCache.putSegment('mid-raced', new ArrayBuffer(700));
      const result = await sweep;
      await idbWriteLockIdle();

      expect(result.deleted).toBeGreaterThan(0);
      const db = await getConnection();
      expect(await db.get('cache_audio_blobs', 'mid-raced')).toBeDefined();

      const persisted = await db.get('app_metadata', 'audio-cache-total-bytes');
      if (typeof persisted !== 'number') throw new Error('the sweep must persist a total');

      // The racing put's 700 bytes must still be tracked — persisted by its own
      // fold or still pending in memory, but never erased by the sweep's write.
      // A budget half-way between "with them" and "without them" separates the
      // two: tracked high ⇒ the next sweep scans, tracked low ⇒ it never does.
      expect((await audioCache.runEviction(persisted + 350)).scanned).toBeGreaterThan(0);
    });
  });

  describe('regression: a sweep reads only rows it has not measured', () => {
    it('does not re-read the whole cache every time it crosses the budget', async () => {
      const now = Date.now();
      for (let i = 0; i < 6; i++) {
        await seedRow(`memo-${i}`, { size: 1000, lastAccessed: now - (10 - i) * DAY });
      }
      const first = await audioCache.runEviction(5000);
      expect(first).toEqual({ deleted: 1, freedBytes: 1000, scanned: 6 });

      // memo-1 grows through a rewrite; memo-new is unknown. Only those two
      // rows are read, and the totals still come out exact.
      await seedRow('memo-1', { size: 1500, lastAccessed: now - 2 * DAY });
      await audioCache.putSegment('memo-new', new ArrayBuffer(700));
      const second = await audioCache.runEviction(5200);
      expect(second).toEqual({ deleted: 1, freedBytes: 1000, scanned: 2 });

      const db = await getConnection();
      expect((await db.getAllKeys('cache_audio_blobs')).sort()).toEqual([
        'memo-1', 'memo-3', 'memo-4', 'memo-5', 'memo-new',
      ]);
      expect(await db.get('app_metadata', 'audio-cache-total-bytes')).toBe(5200);
    });
  });
});
