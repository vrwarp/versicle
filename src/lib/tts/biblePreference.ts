/**
 * The ONE Bible-lexicon preference resolution, in two steps:
 *
 *  1. {@link effectiveBiblePreference} folds content detection into the
 *     per-book preference: an explicit 'on'/'off' always wins; 'default' is
 *     AUTOMATIC and becomes 'off' for a book whose text was scanned and found
 *     not to cite scripture (./scriptureProfile).
 *  2. {@link resolveBiblePreference} resolves that against the global
 *     setting: 'default' defers to it.
 *
 * Step 1 runs on the main thread, which owns the lexicon store and the scan
 * (LexiconAssembler for the rules, LexiconService for the engine's lexicon
 * port); step 2 runs wherever the global flag is at hand — the
 * system-lexicon provider and the queue-building path (abbreviation
 * injection). Both consumers therefore agree on every book.
 */
export type BiblePreference = 'on' | 'off' | 'default';

/**
 * The per-book preference with content detection folded in.
 *
 * `citesScripture` is `undefined` when the book could not be scanned (no
 * text on this device yet): the preference then passes through unchanged and
 * the global setting alone decides, exactly as before detection existed.
 */
export function effectiveBiblePreference(
    perBook: BiblePreference | undefined,
    citesScripture: boolean | undefined,
): BiblePreference {
    const pref = perBook ?? 'default';
    return pref === 'default' && citesScripture === false ? 'off' : pref;
}

export function resolveBiblePreference(perBook: BiblePreference | undefined, globalEnabled: boolean): boolean {
    const pref = perBook ?? 'default';
    return pref === 'on' || (pref === 'default' && globalEnabled);
}
