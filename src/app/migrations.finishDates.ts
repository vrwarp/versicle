/**
 * ════════════════════════════════════════════════════════════════════════
 *  ONE-TIME READING-LIST FINISH-DATE BACKFILL — CRDT MIGRATION v10
 * ════════════════════════════════════════════════════════════════════════
 *
 * `ReadingListEntry.finishedAt` is when a book was finished. Until v10 the
 * one stamp an entry had, `lastUpdated`, did double duty as "last read" and
 * as the exported "Date Read" — so reopening a finished book moved its
 * finish date to today. From v10 the two are separate: `lastUpdated` keeps
 * moving, `finishedAt` is set once.
 *
 * EXISTING entries that are already Read have only `lastUpdated` to go on,
 * and it is the best record of their finish there is: this transform copies
 * it into `finishedAt`. The field is also what makes a Read status stick
 * (useReadingStateStore.syncReadingListEntry), so the backfill is what keeps
 * every already-finished book Read after the upgrade.
 *
 * Registered as `{ from: 9, to: 10 }` in src/app/migrations.ts. The version
 * bump is what makes the field safe, exactly as for `bookId` at v8: pre-v10
 * clients rebuild whole entry objects on every page turn and edit, and would
 * silently DROP the unknown field — so the standing doc-level quarantine
 * (`meta.schemaVersion`) locks them out of a v10 workspace until they update.
 *
 * Transform discipline (the F.3 pattern): deterministic (sorted iteration;
 * the value is derived from the entry itself, never from a clock),
 * idempotent (copy-if-absent), additive — hence LWW-safe under concurrent
 * migration by multiple clients.
 */
import * as Y from 'yjs';

/**
 * Give every Read reading-list entry that lacks one a `finishedAt`, copied
 * from its `lastUpdated`. Pure doc transform — the coordinator runs it inside
 * the v10 step's transaction (atomic with the version bump).
 */
export function backfillFinishDates(doc: Y.Doc): void {
  const entriesRoot = doc.getMap('reading-list').get('entries');
  if (!(entriesRoot instanceof Y.Map)) return;

  for (const filename of [...entriesRoot.keys()].sort()) {
    const entry = entriesRoot.get(filename);
    if (!(entry instanceof Y.Map)) continue;
    if (entry.get('finishedAt') !== undefined) continue; // copy-if-absent (idempotent, LWW-safe)

    const status = entry.get('status');
    const isRead = status === 'read' || (status instanceof Y.Text && status.toString() === 'read');
    if (!isRead) continue;

    const lastUpdated = entry.get('lastUpdated');
    if (typeof lastUpdated === 'number' && Number.isFinite(lastUpdated) && lastUpdated > 0) {
      entry.set('finishedAt', lastUpdated);
    }
  }
}
