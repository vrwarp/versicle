/**
 * dictionary repo contract suite: batch import/lookup against fake-indexeddb.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { closeDictionaryConnection, dictionary, DICT_DB_NAME } from './dictionary';

async function deleteDb(): Promise<void> {
  await closeDictionaryConnection();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DICT_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

describe('data/repos/dictionary', () => {
  beforeEach(deleteDb);
  afterEach(async () => {
    vi.restoreAllMocks();
    await deleteDb();
  });

  it('imports a chunk and looks entries up in one batch', async () => {
    await dictionary.bulkPutEntries([
      ['你好', ['ni3 hao3', 'hello']],
      ['世界', ['shi4 jie4', 'world']],
    ]);

    expect(await dictionary.countEntries()).toBe(2);
    const found = await dictionary.getEntries(['你好', '缺']);
    expect([...found.keys()]).toEqual(['你好']);
    expect(found.get('你好')).toEqual(['ni3 hao3', 'hello']);
  });

  describe('regression: an aborted import chunk rejects once, not once per queued put', () => {
    it('surfaces the abort through bulkPutEntries without unhandled rejections', async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);
      try {
        // Stand-in for a quota-exceeded put: the transaction aborts while the
        // chunk's requests are still queued, so every one of them errors.
        const realPut = IDBObjectStore.prototype.put;
        let puts = 0;
        vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
          this: IDBObjectStore,
          ...args: Parameters<IDBObjectStore['put']>
        ) {
          const request = realPut.apply(this, args);
          puts += 1;
          if (puts === 3) this.transaction.abort();
          return request;
        });

        await expect(
          dictionary.bulkPutEntries([
            ['一', ['yi1', 'one']],
            ['二', ['er4', 'two']],
            ['三', ['san1', 'three']],
          ]),
        ).rejects.toMatchObject({ name: 'AbortError' });

        // Unhandled rejections are reported a macrotask after they settle.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(unhandled).toEqual([]);
        vi.restoreAllMocks();
        expect(await dictionary.countEntries()).toBe(0);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    });
  });
});
