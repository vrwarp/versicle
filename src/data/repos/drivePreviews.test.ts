/**
 * drivePreviews repo contract: round-trip (cover Blob ↔ ArrayBuffer), the
 * negative-cache row, and eviction (orphan drop + LRU-by-bytes).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { drivePreviews } from './drivePreviews';
import { closeConnection } from '../connection';
import { DB_NAME } from '../schema';

function deleteAppDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onblocked = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

describe('drivePreviews repo', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    await closeConnection();
    await deleteAppDatabase();
    vi.restoreAllMocks();
  });

  it('round-trips a preview with a cover Blob', async () => {
    const cover = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
    await drivePreviews.put({
      fileId: 'f1',
      md5Checksum: 'abc',
      status: 'ok',
      title: 'Book One',
      author: 'Author',
      identifiers: ['urn:isbn:1'],
      cover,
    });
    const got = await drivePreviews.get('f1');
    expect(got?.status).toBe('ok');
    expect(got?.title).toBe('Book One');
    expect(got?.md5Checksum).toBe('abc');
    expect(got?.cover).toBeInstanceOf(Blob);
    expect(got?.cover?.type).toBe('image/png');
    expect(await got!.cover!.arrayBuffer()).toEqual(await cover.arrayBuffer());
  });

  it('stores a negative-cache row with no cover', async () => {
    await drivePreviews.put({ fileId: 'bad', md5Checksum: 'z', status: 'unextractable' });
    const got = await drivePreviews.get('bad');
    expect(got?.status).toBe('unextractable');
    expect(got?.cover).toBeUndefined();
  });

  it('returns undefined for an unknown file', async () => {
    expect(await drivePreviews.get('nope')).toBeUndefined();
  });

  it('deletes a row', async () => {
    await drivePreviews.put({ fileId: 'f1', status: 'unextractable' });
    await drivePreviews.delete('f1');
    expect(await drivePreviews.get('f1')).toBeUndefined();
  });

  it('lists cached fileIds', async () => {
    await drivePreviews.put({ fileId: 'a', status: 'unextractable' });
    await drivePreviews.put({ fileId: 'b', status: 'unextractable' });
    expect((await drivePreviews.listFileIds()).sort()).toEqual(['a', 'b']);
  });

  it('evicts orphan rows whose fileId left the index', async () => {
    await drivePreviews.put({ fileId: 'keep', status: 'unextractable' });
    await drivePreviews.put({ fileId: 'orphan', status: 'unextractable' });
    const result = await drivePreviews.runEviction(new Set(['keep']));
    expect(result.deleted).toBe(1);
    expect(await drivePreviews.get('orphan')).toBeUndefined();
    expect(await drivePreviews.get('keep')).toBeDefined();
  });

  it('reports counts and cover bytes, splitting the negative cache out', async () => {
    await drivePreviews.put({
      fileId: 'ok1',
      status: 'ok',
      cover: new Blob([new Uint8Array(1024)], { type: 'image/png' }),
    });
    await drivePreviews.put({
      fileId: 'ok2',
      status: 'ok',
      cover: new Blob([new Uint8Array(512)], { type: 'image/png' }),
    });
    await drivePreviews.put({ fileId: 'bad', status: 'unextractable' });

    expect(await drivePreviews.stats()).toEqual({ cached: 2, unextractable: 1, bytes: 1536 });
  });

  it('reports an empty cache as all zeroes', async () => {
    expect(await drivePreviews.stats()).toEqual({ cached: 0, unextractable: 0, bytes: 0 });
  });

  it('clears every row — negative-cache rows included — and reports what it freed', async () => {
    await drivePreviews.put({
      fileId: 'ok1',
      status: 'ok',
      cover: new Blob([new Uint8Array(2048)], { type: 'image/png' }),
    });
    await drivePreviews.put({ fileId: 'bad', status: 'unextractable' });

    const result = await drivePreviews.clear();
    expect(result).toEqual({ deleted: 2, freedBytes: 2048 });
    expect(await drivePreviews.listFileIds()).toEqual([]);
    // The negative cache going too is the point: those files can be retried.
    expect(await drivePreviews.get('bad')).toBeUndefined();
    expect(await drivePreviews.stats()).toEqual({ cached: 0, unextractable: 0, bytes: 0 });
  });

  it('clearing an empty cache is a no-op, not an error', async () => {
    expect(await drivePreviews.clear()).toEqual({ deleted: 0, freedBytes: 0 });
  });

  it('evicts by LRU when over the byte budget', async () => {
    // Two ~2KB cover rows; a 3KB budget forces one eviction (the older).
    const big = () => new Blob([new Uint8Array(2048)], { type: 'image/png' });
    await drivePreviews.put({ fileId: 'old', status: 'ok', cover: big(), lastAccessedAt: 1000 });
    await drivePreviews.put({ fileId: 'new', status: 'ok', cover: big(), lastAccessedAt: 2000 });
    const result = await drivePreviews.runEviction(undefined, 3 * 1024);
    expect(result.deleted).toBe(1);
    expect(await drivePreviews.get('old')).toBeUndefined();
    expect(await drivePreviews.get('new')).toBeDefined();
  });

  describe('regression: a sweep reads only covers it has not measured', () => {
    it('reads one row, not the whole cache, after one new preview', async () => {
      const cover = () => new Blob([new Uint8Array(1000)], { type: 'image/png' });
      for (let i = 0; i < 5; i++) {
        await drivePreviews.put({ fileId: `f${i}`, status: 'ok', cover: cover(), lastAccessedAt: 1000 + i });
      }
      expect(await drivePreviews.runEviction(undefined, 10_000)).toEqual({ deleted: 0, freedBytes: 0 });

      await drivePreviews.put({ fileId: 'added', status: 'ok', cover: cover(), lastAccessedAt: 9000 });
      const reads = vi.spyOn(IDBObjectStore.prototype, 'get');
      const valueCursors = vi.spyOn(IDBObjectStore.prototype, 'openCursor');
      const valid = new Set(['f0', 'f1', 'f2', 'f3', 'added']);
      const swept = await drivePreviews.runEviction(valid, 4000);

      expect(reads.mock.calls).toEqual([['added']]);
      expect(valueCursors).not.toHaveBeenCalled();
      // f4 is an orphan, f0 the oldest survivor over budget.
      expect(swept).toEqual({ deleted: 2, freedBytes: 2000 });
      expect((await drivePreviews.listFileIds()).sort()).toEqual(['added', 'f1', 'f2', 'f3']);
    });

    it('answers stats and clear from known sizes', async () => {
      const cover = new Blob([new Uint8Array(1000)], { type: 'image/png' });
      await drivePreviews.put({ fileId: 's-ok', status: 'ok', cover });
      await drivePreviews.put({ fileId: 's-bad', status: 'unextractable' });
      expect(await drivePreviews.stats()).toEqual({ cached: 1, unextractable: 1, bytes: 1000 });

      const reads = vi.spyOn(IDBObjectStore.prototype, 'get');
      const valueCursors = vi.spyOn(IDBObjectStore.prototype, 'openCursor');
      expect(await drivePreviews.stats()).toEqual({ cached: 1, unextractable: 1, bytes: 1000 });
      expect(await drivePreviews.clear()).toEqual({ deleted: 2, freedBytes: 1000 });
      expect(reads).not.toHaveBeenCalled();
      expect(valueCursors).not.toHaveBeenCalled();
    });
  });
});
