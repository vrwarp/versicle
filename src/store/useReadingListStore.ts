import { create } from 'zustand';
import { defineSyncedStore, type SyncedStoreDef } from './yjs-provider';
import type { ReadingListEntry } from '~types/user-data';

/**
 * Replication declaration (aggregated by src/store/registry.ts).
 * merge-defaults + scopedDiff: entries are re-upserted from progress updates —
 * a self-healing projection, so consumers carry no `state.entries || {}`
 * hydration fallbacks.
 */
export const READING_LIST_STORE_DEF: SyncedStoreDef<'entries'> = {
    name: 'reading-list',
    syncedKeys: ['entries'],
    hydration: 'merge-defaults',
    scopedDiff: true,
};

interface ReadingListState {
    entries: Record<string, ReadingListEntry>;

    addEntry: (entry: ReadingListEntry) => void;
    removeEntry: (filename: string) => void;
    /** Remove several entries in one write: every write diffs the whole list into the CRDT. */
    removeEntries: (filenames: Iterable<string>) => void;
    updateEntry: (filename: string, updates: Partial<ReadingListEntry>) => void;
    upsertEntry: (entry: ReadingListEntry) => void;
}

export const useReadingListStore = create<ReadingListState>()(
    defineSyncedStore(
        READING_LIST_STORE_DEF,
        (set) => ({
            entries: {},

            addEntry: (entry) => set((state) => ({
                entries: { ...state.entries, [entry.filename]: entry }
            })),

            removeEntry: (filename) => set((state) => {
                const { [filename]: _removed, ...remain } = state.entries;
                return { entries: remain };
            }),

            removeEntries: (filenames) => set((state) => {
                const entries = { ...state.entries };
                let removed = false;
                for (const filename of filenames) {
                    if (!(filename in entries)) continue;
                    delete entries[filename];
                    removed = true;
                }
                return removed ? { entries } : state;
            }),

            updateEntry: (filename, updates) => set((state) => {
                const existing = state.entries[filename];
                if (!existing) return state;
                return {
                    entries: {
                        ...state.entries,
                        [filename]: { ...existing, ...updates }
                    }
                };
            }),

            upsertEntry: (entry) => set((state) => ({
                entries: { ...state.entries, [entry.filename]: entry }
            }))
        })
    )
);
