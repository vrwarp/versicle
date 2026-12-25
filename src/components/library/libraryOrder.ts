/**
 * Collation ranks for the title and author sorts of the library shelf.
 *
 * perf: `Intl.Collator` comparisons dominate those sorts, and the shelf is
 * re-derived on every library delta: each progress write (one per sentence
 * during background read-aloud), each settled search query, each filter flip.
 * None of them changes a title, so the strings are collated once and the shelf
 * sorts by number.
 *
 * Strings that collate as equal share a rank, so a stable sort by rank is
 * exactly the stable sort by {@link compareTitles}.
 */
import { compareTitles } from '@kernel/locale/format';
import { getUILocale } from '@kernel/locale/uiLocale';

type SortField = 'title' | 'author';

interface Ranking {
  locale: string;
  /** Distinct strings in collation order. */
  ordered: string[];
  ranks: ReadonlyMap<string, number>;
}

const rankings: Partial<Record<SortField, Ranking>> = {};

/**
 * The rank of every `field` string in `books`. Rebuilt only when a string has
 * no rank yet (or the UI locale moved), from the strings of `books` alone, so
 * the ranking stays bounded by the library.
 */
export function collationRanks(
  books: ReadonlyArray<{ title?: string; author?: string }>,
  field: SortField,
): ReadonlyMap<string, number> {
  const locale = getUILocale();
  const known = rankings[field];
  const current = known?.locale === locale ? known : undefined;
  if (current && books.every((book) => current.ranks.has(book[field] || ''))) return current.ranks;

  const strings = new Set(books.map((book) => book[field] || ''));
  // The surviving strings go in first, already in order: merging a few new
  // ones into a sorted run takes about one comparison per string.
  const kept = current ? current.ordered.filter((s) => strings.delete(s)) : [];
  const added = Array.from(strings).sort((a, b) => compareTitles(a, b));
  const ordered = kept.concat(added).sort((a, b) => compareTitles(a, b));

  const ranks = new Map<string, number>();
  let rank = 0;
  ordered.forEach((s, i) => {
    if (i > 0 && compareTitles(ordered[i - 1], s) !== 0) rank += 1;
    ranks.set(s, rank);
  });
  rankings[field] = { locale, ordered, ranks };
  return ranks;
}
