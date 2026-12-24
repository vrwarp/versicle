import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { backfillFinishDates } from './migrations.finishDates';

const docWith = (entries: Record<string, Record<string, unknown>>): Y.Doc => {
  const doc = new Y.Doc();
  const root = new Y.Map();
  doc.getMap('reading-list').set('entries', root);
  for (const [filename, fields] of Object.entries(entries)) {
    const entry = new Y.Map();
    root.set(filename, entry);
    for (const [key, value] of Object.entries(fields)) entry.set(key, value);
  }
  return doc;
};

const entriesOf = (doc: Y.Doc) => (doc.getMap('reading-list').get('entries') as Y.Map<unknown>).toJSON();

describe('backfillFinishDates (CRDT v9 → v10)', () => {
  it('copies lastUpdated into finishedAt for entries that are Read', () => {
    const doc = docWith({
      'done.epub': { status: 'read', lastUpdated: 1700000000000, percentage: 1 },
    });
    backfillFinishDates(doc);
    expect(entriesOf(doc)['done.epub']).toMatchObject({ finishedAt: 1700000000000, lastUpdated: 1700000000000 });
  });

  it('leaves entries that are not Read, or have no status, without a finish date', () => {
    const doc = docWith({
      'reading.epub': { status: 'currently-reading', lastUpdated: 5 },
      'queued.epub': { status: 'to-read', lastUpdated: 5 },
      'legacy.epub': { lastRead: 5, percentage: 0.42 },
    });
    backfillFinishDates(doc);
    for (const entry of Object.values(entriesOf(doc))) {
      expect(entry).not.toHaveProperty('finishedAt');
    }
  });

  it('never overwrites a finish date that is already there (idempotent, LWW-safe)', () => {
    const doc = docWith({ 'done.epub': { status: 'read', lastUpdated: 99, finishedAt: 7 } });
    backfillFinishDates(doc);
    backfillFinishDates(doc);
    expect(entriesOf(doc)['done.epub'].finishedAt).toBe(7);
  });

  it('skips a Read entry whose stamp is unusable rather than inventing a date', () => {
    const doc = docWith({
      'nan.epub': { status: 'read', lastUpdated: Number.NaN },
      'missing.epub': { status: 'read' },
      'zero.epub': { status: 'read', lastUpdated: 0 },
    });
    backfillFinishDates(doc);
    for (const entry of Object.values(entriesOf(doc))) {
      expect(entry).not.toHaveProperty('finishedAt');
    }
  });

  it('reads a pre-v4 Y.Text status', () => {
    const doc = docWith({ 'old.epub': { lastUpdated: 42 } });
    const entry = (doc.getMap('reading-list').get('entries') as Y.Map<Y.Map<unknown>>).get('old.epub')!;
    entry.set('status', new Y.Text('read'));
    backfillFinishDates(doc);
    expect(entry.get('finishedAt')).toBe(42);
  });

  it('converges when two clients migrate the same doc concurrently', () => {
    const a = docWith({ 'done.epub': { status: 'read', lastUpdated: 123 } });
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    backfillFinishDates(a);
    backfillFinishDates(b);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(entriesOf(a)).toEqual(entriesOf(b));
    expect(entriesOf(a)['done.epub'].finishedAt).toBe(123);
  });

  it('is a no-op on a doc with no reading list', () => {
    const doc = new Y.Doc();
    expect(() => backfillFinishDates(doc)).not.toThrow();
  });
});
