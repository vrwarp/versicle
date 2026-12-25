/**
 * `flight_snapshots` repository — persisted TTS flight-recorder ring-buffer
 * snapshots (persisted via lib/tts/TTSFlightRecorder.ts).
 *
 * Worker-safe (the flight recorder lives on the playback hot path in the
 * TTS worker). Zero contention with other repos: this store is touched by
 * nobody else.
 */
import { getConnection } from '../connection';
import { write } from '../write-gate';
import type { FlightSnapshotRow } from '../rows/app';

/** Rolling cap on persisted snapshots (oldest pruned on save). */
export const MAX_SNAPSHOTS = 10;

class DiagnosticsRepo {
  /**
   * `createdAt` by snapshot id. Rows are written once and never rewritten, and
   * reading one row for its stamp deserializes its whole eventsJSON payload.
   * Rebuilt from the stored ids by every save at the cap, so it stays bounded.
   */
  private createdAtById = new Map<string, number>();

  /**
   * Persist one snapshot, pruning the oldest rows down to MAX_SNAPSHOTS in
   * the SAME gated transaction. The createdAt scan happens outside the gate,
   * runs only at the cap, and reads only rows whose stamp is not known yet
   * (they can be ~100s of KB each).
   */
  async saveSnapshot(snap: FlightSnapshotRow): Promise<void> {
    const db = await getConnection();

    const ids = await db.getAllKeys('flight_snapshots');
    const existing: { id: string; createdAt: number }[] = [];
    if (ids.length >= MAX_SNAPSHOTS) {
      for (const id of ids) {
        const createdAt =
          this.createdAtById.get(id) ?? (await db.get('flight_snapshots', id))?.createdAt;
        if (createdAt !== undefined) existing.push({ id, createdAt });
      }
      this.createdAtById = new Map(existing.map((e) => [e.id, e.createdAt]));
    }

    const toDelete: string[] = [];
    if (existing.length >= MAX_SNAPSHOTS) {
      existing.sort((a, b) => a.createdAt - b.createdAt);
      const excess = existing.length - MAX_SNAPSHOTS + 1;
      for (let i = 0; i < excess; i++) {
        toDelete.push(existing[i].id);
      }
    }

    await write(['flight_snapshots'], (tx) => {
      const store = tx.objectStore('flight_snapshots');
      for (const id of toDelete) store.delete(id);
      store.put(snap);
    });
    this.createdAtById.set(snap.id, snap.createdAt);
  }

  /** All snapshots, newest first, WITHOUT the heavy eventsJSON payload. */
  async listSnapshots(): Promise<Omit<FlightSnapshotRow, 'eventsJSON'>[]> {
    const db = await getConnection();
    const all = await db.getAll('flight_snapshots');
    return all
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(({ eventsJSON: _unused, ...meta }) => meta);
  }

  /** One full snapshot (including eventsJSON), or null. */
  async getSnapshot(id: string): Promise<FlightSnapshotRow | null> {
    const db = await getConnection();
    return (await db.get('flight_snapshots', id)) ?? null;
  }

  async deleteSnapshot(id: string): Promise<void> {
    await write(['flight_snapshots'], (tx) => {
      tx.objectStore('flight_snapshots').delete(id);
    });
  }

  async clearSnapshots(): Promise<void> {
    await write(['flight_snapshots'], (tx) => {
      tx.objectStore('flight_snapshots').clear();
    });
  }
}

export const diagnostics = new DiagnosticsRepo();
