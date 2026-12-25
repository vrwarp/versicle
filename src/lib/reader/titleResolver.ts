import type { NavigationItem } from '~types/book';
import type { UserInventoryItem } from '~types/user-data';

/**
 * Compares two path strings resiliently:
 * 1. Strips hash anchors.
 * 2. Case-insensitive comparison.
 * 3. Handles relative folder prefixes (e.g. 'OEBPS/chapter_01.xhtml' vs 'chapter_01.xhtml').
 */
export const matchPaths = (path1: string | undefined | null, path2: string | undefined | null): boolean => {
  if (!path1 || !path2) return false;
  const p1 = path1.split('#')[0].toLowerCase();
  const p2 = path2.split('#')[0].toLowerCase();
  return p1 === p2 || p1.endsWith('/' + p2) || p2.endsWith('/' + p1);
};

/** A TOC tree by what its entries are looked up by. */
interface TocIndex {
  /** Full href or id → the first entry, in reading order, that has it. */
  exact: Map<string, NavigationItem>;
  /** Lower-cased file name → its entries in reading order. Paths `matchPaths` accepts share their file name. */
  byFileName: Map<string, NavigationItem[]>;
}

/** TOC trees are replaced, never edited in place, so the array stands for its content. */
const tocIndexes = new WeakMap<readonly NavigationItem[], TocIndex>();

const fileNameOf = (href: string): string => {
  const path = href.split('#')[0].toLowerCase();
  return path.slice(path.lastIndexOf('/') + 1);
};

/** Every page turn looks the same tree up several times, so it is walked once. */
function tocIndexOf(toc: NavigationItem[]): TocIndex {
  const known = tocIndexes.get(toc);
  if (known) return known;
  const index: TocIndex = { exact: new Map(), byFileName: new Map() };
  const visit = (items: NavigationItem[]) => {
    for (const item of items) {
      if (!index.exact.has(item.href)) index.exact.set(item.href, item);
      if (!index.exact.has(item.id)) index.exact.set(item.id, item);
      if (item.href) {
        const name = fileNameOf(item.href);
        const sameName = index.byFileName.get(name);
        if (sameName) sameName.push(item);
        else index.byFileName.set(name, [item]);
      }
      if (item.subitems) visit(item.subitems);
    }
  };
  visit(toc);
  tocIndexes.set(toc, index);
  return index;
}

/**
 * Robust two-step search for a NavigationItem inside the TOC structure:
 * an exact full href or id match anywhere in the tree first, then the first
 * entry whose path matches resiliently (matchPaths).
 */
export const findTocItem = (toc: NavigationItem[], key: string | undefined | null): NavigationItem | null => {
  if (!key) return null;
  const { exact, byFileName } = tocIndexOf(toc);
  return exact.get(key) ?? byFileName.get(fileNameOf(key))?.find((item) => matchPaths(item.href, key)) ?? null;
};

/**
 * The fragment ids of every TOC entry that points INTO `sectionHref`
 * (`chap03.html#chp12` → `chp12`), in TOC order — the anchors the reader
 * tracks to highlight the sub-section being read.
 */
export const tocFragmentsFor = (toc: NavigationItem[], sectionHref: string | undefined | null): string[] => {
  const out = new Set<string>();
  if (!sectionHref) return [];
  for (const { href, unresolved } of tocIndexOf(toc).byFileName.get(fileNameOf(sectionHref)) ?? []) {
    const hash = href.indexOf('#');
    if (unresolved || hash <= 0 || !matchPaths(href, sectionHref)) continue;
    const fragment = href.slice(hash + 1);
    if (fragment) out.add(fragment);
  }
  return [...out];
};

/**
 * Centralizes preference evaluation:
 * Returns the useSyntheticToc preference if explicitly defined,
 * otherwise defaults to true if syntheticToc items exist.
 */
export const resolveSyntheticPreference = (book: Partial<UserInventoryItem> | null | undefined): boolean => {
  if (!book) return false;
  if (book.useSyntheticToc !== undefined) {
    return book.useSyntheticToc;
  }
  const syntheticToc = (book as { syntheticToc?: unknown[] }).syntheticToc;
  return !!(syntheticToc && syntheticToc.length > 0);
};
