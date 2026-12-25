import { create } from 'zustand';
import { canonicalizeChar, canonicalKnownChars } from '@domains/chinese/vocabulary/canonicalize';
import { defineSyncedStore, type SyncedStoreDef } from './yjs-provider';

/**
 * Replication declaration (aggregated by src/store/registry.ts).
 * merge-defaults + scopedDiff (phase2-fork-surgery.md §2.6 #2): single small
 * map, low write rate. No hydration-fallback canary is needed — the actions
 * would already crash if hydration deleted `knownCharacters`, so merge-defaults
 * only reduces risk.
 *
 * KEY FORMAT (CRDT v7, phase7-library-google.md §7.5): `knownCharacters`
 * keys are SIMPLIFIED single characters — every action canonicalizes its
 * input (write-path layer of the CH-6 fix; the read paths canonicalize the
 * displayed char, and the v7 migration rewrote pre-existing docs).
 */
export const VOCABULARY_STORE_DEF: SyncedStoreDef<'knownCharacters'> = {
  name: 'vocabulary',
  syncedKeys: ['knownCharacters'],
  hydration: 'merge-defaults',
  scopedDiff: true,
};

export interface VocabularyState {
  // Key-value store of characters to preserve sync performance
  // Key: Chinese character (string)
  // Value: Timestamp added (number)
  knownCharacters: Record<string, number>;

  // Actions
  toggleKnownCharacter: (char: string) => void;
  markAsKnown: (char: string) => void;
  markAsUnknown: (char: string) => void;
  clearAll: () => void;
}

/** `known` without a character, under whichever key an earlier table gave it. */
function withoutCharacter(known: Record<string, number>, canonical: string): Record<string, number> {
  return Object.fromEntries(Object.entries(known).filter(([key]) => canonicalizeChar(key) !== canonical));
}

export const useVocabularyStore = create<VocabularyState>()(
  defineSyncedStore(
    VOCABULARY_STORE_DEF,
    (set) => ({
      knownCharacters: {},

      toggleKnownCharacter: (char) => set((state) => {
        const key = canonicalizeChar(char);
        if (canonicalKnownChars(state.knownCharacters).has(key)) {
          return { knownCharacters: withoutCharacter(state.knownCharacters, key) };
        } else {
          return {
            knownCharacters: {
              ...state.knownCharacters,
              [key]: Date.now()
            }
          };
        }
      }),

      markAsKnown: (char) => set((state) => ({
        knownCharacters: {
          ...state.knownCharacters,
          [canonicalizeChar(char)]: Date.now()
        }
      })),

      markAsUnknown: (char) => set((state) => ({
        knownCharacters: withoutCharacter(state.knownCharacters, canonicalizeChar(char)),
      })),

      clearAll: () => set({ knownCharacters: {} })
    })
  )
);
