/**
 * genaiLogs repo contract suite: append/prune/load against fake-indexeddb.
 * The store ↔ repo mirror is covered by app/google/genaiLogPersistence.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  closeGenaiLogsConnection,
  genaiLogsRepo,
  GENAI_LOGS_DB_NAME,
  type GenAILogRow,
} from './genaiLogs';

function row(id: string, timestamp: number): GenAILogRow {
  return { id, timestamp, type: 'request', method: 'generateContent', payload: { id } };
}

async function deleteDb(): Promise<void> {
  await closeGenaiLogsConnection();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(GENAI_LOGS_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

describe('data/repos/genaiLogs', () => {
  beforeEach(deleteDb);
  afterEach(async () => {
    vi.restoreAllMocks();
    await deleteDb();
  });

  it('prunes by timestamp, not by insertion order, down to maxLogs', async () => {
    genaiLogsRepo.append(row('late', 300), 10);
    genaiLogsRepo.append(row('early', 100), 10);
    genaiLogsRepo.append(row('mid', 200), 10);
    genaiLogsRepo.append(row('last', 400), 2);
    await genaiLogsRepo.flush();

    expect((await genaiLogsRepo.loadRecent(10)).map((r) => r.id)).toEqual(['late', 'last']);
  });

  describe('regression: an append at the cap is one transaction', () => {
    it('puts and prunes together without reading the pruned payloads', async () => {
      genaiLogsRepo.append(row('a', 1), 2);
      genaiLogsRepo.append(row('b', 2), 2);
      await genaiLogsRepo.flush();

      const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction');
      const valueCursors = vi.spyOn(IDBIndex.prototype, 'openCursor');
      genaiLogsRepo.append(row('c', 3), 2);
      await genaiLogsRepo.flush();

      expect(transactions).toHaveBeenCalledTimes(1);
      expect(valueCursors).not.toHaveBeenCalled();
      transactions.mockRestore();
      expect((await genaiLogsRepo.loadRecent(10)).map((r) => r.id)).toEqual(['b', 'c']);
    });
  });
});
