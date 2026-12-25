import { create } from 'zustand';
import { defineSyncedStore, type SyncedStoreDef } from './yjs-provider';
import type { LexiconRule } from '~types/user-data';
import { v4 as uuidv4 } from 'uuid';

/**
 * Replication declaration (aggregated by src/store/registry.ts).
 * merge-defaults + scopedDiff: small user data, low write rate, two keys. The
 * per-entry `r.order || 0` guards below are NOT hydration fallbacks.
 */
export const LEXICON_STORE_DEF: SyncedStoreDef<'rules' | 'settings'> = {
    name: 'lexicon',
    syncedKeys: ['rules', 'settings'],
    hydration: 'merge-defaults',
    scopedDiff: true,
};

/** A rule before the store gives it its id, creation time and place in the order. */
export type NewLexiconRule = Omit<LexiconRule, 'id' | 'created' | 'order'>;

export interface LexiconState {
    // === SYNCED STATE (Yjs Map 'lexicon') ===

    /** 
     * Flat map of all rules.
     * Key: UUID (string)
     * Value: LexiconRule
     */
    rules: Record<string, LexiconRule>;

    /**
     * Per-book configuration.
     * Key: bookId (string)
     * Value: Configuration object
     */
    settings: Record<string, {
        bibleLexiconEnabled: 'on' | 'off' | 'default';
    }>;

    // === ACTIONS ===
    addRule: (rule: NewLexiconRule) => void;
    /** Appends the rules in the given order, in one write. */
    addRules: (rules: readonly NewLexiconRule[]) => void;
    updateRule: (id: string, updates: Partial<LexiconRule>) => void;
    deleteRule: (id: string) => void;
    reorderRules: (updates: { id: string; order: number }[]) => void;
    setBiblePreference: (bookId: string, value: 'on' | 'off' | 'default') => void;
}

export const useLexiconStore = create<LexiconState>()(
    defineSyncedStore(
        LEXICON_STORE_DEF,
        (set, get) => ({
            rules: {},
            settings: {},

            addRule: (rule) => get().addRules([rule]),

            addRules: (added) => set((state) => {
                if (added.length === 0) return state;
                // Determine order: max(existing) + 1
                let maxOrder = -1;
                for (const key in state.rules) {
                    if (!Object.prototype.hasOwnProperty.call(state.rules, key)) continue;
                    const r = state.rules[key];
                    if ((r.order || 0) > maxOrder) {
                        maxOrder = r.order || 0;
                    }
                }

                const rules = { ...state.rules };
                const created = Date.now();
                for (const rule of added) {
                    const id = uuidv4();
                    maxOrder += 1;
                    rules[id] = { ...rule, id, created, order: maxOrder };
                }
                return { rules };
            }),

            // Every notification of this store tells the TTS worker that its
            // compiled lexicon is stale, so writes that change nothing return
            // `state`.
            updateRule: (id, updates) => set((state) => {
                const existing = state.rules[id];
                if (!existing) return state;
                const fields = Object.keys(updates) as (keyof LexiconRule)[];
                if (fields.every((field) => field in existing && Object.is(existing[field], updates[field]))) {
                    return state;
                }
                return {
                    rules: {
                        ...state.rules,
                        [id]: { ...state.rules[id], ...updates }
                    }
                };
            }),

            deleteRule: (id) => set((state) => {
                if (!(id in state.rules)) return state;
                const { [id]: _removed, ...remainingRules } = state.rules;
                return { rules: remainingRules };
            }),

            reorderRules: (updates) => set((state) => {
                const newRules = { ...state.rules };
                let changed = false;

                updates.forEach(({ id, order }) => {
                    if (newRules[id] && newRules[id].order !== order) {
                        newRules[id] = { ...newRules[id], order };
                        changed = true;
                    }
                });

                if (!changed) return state;
                return { rules: newRules };
            }),

            setBiblePreference: (bookId, value) => set((state) => {
                if (state.settings[bookId]?.bibleLexiconEnabled === value) return state;
                return {
                    settings: {
                        ...state.settings,
                        [bookId]: {
                            ...state.settings[bookId],
                            bibleLexiconEnabled: value
                        }
                    }
                };
            })
        })
    )
);
