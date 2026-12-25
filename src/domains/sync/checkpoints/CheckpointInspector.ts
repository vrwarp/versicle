import * as Y from 'yjs';
import { getYDoc } from '@store/yjs-provider';
import { isDeepEqual } from '@lib/json-diff';
import { docToJson } from './docToJson';

// Type definitions for the Diff result
export interface DiffResult {
  added: Record<string, unknown>;
  removed: Record<string, unknown>;
  modified: Record<string, { old: unknown; new: unknown }>;
  unchangedCount: number;
}

/**
 * Where each store keeps its records. A store's root map is a wrapper around
 * its synced keys (`library` → `books` → one entry per book), so a diff of the
 * root's own keys can only ever say "books changed" — never that a restore
 * would lose a book. The diff is taken per record instead. Stores not listed
 * (preferences, search history) are plain settings and are diffed as they are.
 */
const RECORDS_KEY: Readonly<Record<string, string>> = {
  library: 'books',
  progress: 'progress',
  annotations: 'annotations',
  'reading-list': 'entries',
  vocabulary: 'knownCharacters',
  lexicon: 'rules',
  contentAnalysis: 'sections',
  devices: 'devices',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The store's JSON with its records lifted to the top level (see
 * {@link RECORDS_KEY}), without the format marker the app keeps beside them.
 */
function liftRecords(store: string, json: unknown): unknown {
  const recordsKey = RECORDS_KEY[store];
  if (recordsKey === undefined || !isRecord(json)) return json;
  const { [recordsKey]: records, __schemaVersion: _formatMarker, ...rest } = json;
  return isRecord(records) ? { ...rest, ...records } : { ...rest, ...(records === undefined ? {} : { [recordsKey]: records }) };
}

export class CheckpointInspector {
  /**
   * Generates a diff: Live State vs Checkpoint Blob
   */
  static diffCheckpoint(checkpointBlob: Uint8Array): Record<string, DiffResult> {
    // 1. Hydrate blob into an ephemeral doc
    const tempDoc = new Y.Doc();
    try {
      Y.applyUpdate(tempDoc, checkpointBlob);

      // 2. Convert both to JSON
      const liveJson = docToJson(getYDoc());
      const checkpointJson = docToJson(tempDoc);

      const diffs: Record<string, DiffResult> = {};
      // Iterate known shared types
      const allStores = new Set([...Object.keys(liveJson), ...Object.keys(checkpointJson)]);

      // 3. Diff each store individually
      for (const store of allStores) {
        diffs[store] = this.deepDiff(
          liftRecords(store, liveJson[store]),
          liftRecords(store, checkpointJson[store]),
        );
      }

      return diffs;
    } finally {
      // The diff is plain JSON by now; release the scratch doc (also on a
      // malformed blob, where applyUpdate throws).
      tempDoc.destroy();
    }
  }

  private static deepDiff(live: unknown, checkpoint: unknown): DiffResult {
    const added: Record<string, unknown> = {};
    const removed: Record<string, unknown> = {};
    const modified: Record<string, { old: unknown; new: unknown }> = {};
    let unchangedCount = 0;

    // Handle non-object types safely
    const liveObj = (typeof live === 'object' && live !== null) ? (live as Record<string, unknown>) : {};
    const checkpointObj = (typeof checkpoint === 'object' && checkpoint !== null) ? (checkpoint as Record<string, unknown>) : {};

    const allKeys = new Set([...Object.keys(liveObj), ...Object.keys(checkpointObj)]);

    for (const key of allKeys) {
      const liveVal = liveObj[key];
      const cpVal = checkpointObj[key];

      if (cpVal === undefined) {
        // Exists in Live, not in Checkpoint.
        // If we restore Checkpoint, this will be LOST (Removed from Live).
        removed[key] = liveVal;
      } else if (liveVal === undefined) {
        // Exists in Checkpoint, not in Live.
        // If we restore Checkpoint, this will be ADDED (Restored to Live).
        added[key] = cpVal;
      } else if (!isDeepEqual(liveVal, cpVal)) {
        // Compared by value, not by JSON text: a Y.Map lists its keys in the
        // order they were integrated, which differs between the live doc and
        // the same state hydrated from a blob.
        modified[key] = { old: liveVal, new: cpVal }; // Changed
      } else {
        unchangedCount++;
      }
    }
    return { added, removed, modified, unchangedCount };
  }
}
