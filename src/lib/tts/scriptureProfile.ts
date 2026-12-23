/**
 * What a book's scripture profile MEANS — the small, eagerly loaded half of
 * scripture detection (the scan itself is ./scriptureDetector, loaded on
 * demand the first time a book needs scanning).
 *
 * A {@link ScriptureProfile} is the stored result of one scan: how many
 * scripture citations the book's text holds, across how many books of the
 * Bible, in how many characters. {@link citesScripture} turns those counts
 * into the yes/no that the Bible lexicon's automatic per-book state runs on
 * (./biblePreference).
 */
import type { ScriptureProfile } from '~types/book';

export type { ScriptureProfile };

/** Bump when the SCAN changes what it counts; stored profiles below it are rescanned. */
export const SCRIPTURE_PROFILE_VERSION = 1;

/** Fewest citations that can ever qualify a book, however short. */
const MIN_REFERENCES = 6;
/** Required citations per 100k characters (roughly one every 25–30 pages). */
const REFERENCES_PER_100K = 2;
/** Distinct books needed at the base threshold… */
const MIN_BOOKS = 3;
/** …unless citations are this many times over it (a single-book study or psalter). */
const SINGLE_BOOK_FACTOR = 4;

/**
 * Whether a scanned book cites scripture often enough for the Bible lexicon
 * to help more than it hurts. Derived from the stored counts on every read,
 * so tuning these thresholds never needs a rescan.
 *
 * Two independent signals must agree: enough citations for the book's length
 * (a long secular work with a few epigraphs stays off), and either several
 * distinct books or an overwhelming count (three "John 10:30" appointments
 * in a diary are not scripture; four hundred "Psalm n:n" are).
 */
export function citesScripture(profile: Pick<ScriptureProfile, 'references' | 'books' | 'chars'>): boolean {
    const floor = Math.max(MIN_REFERENCES, Math.ceil((profile.chars / 100_000) * REFERENCES_PER_100K));
    if (profile.references < floor) return false;
    return profile.books >= MIN_BOOKS || profile.references >= floor * SINGLE_BOOK_FACTOR;
}
