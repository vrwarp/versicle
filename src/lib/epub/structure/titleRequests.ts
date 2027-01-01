/**
 * Enhance TOC, the parts that need no model: which entries to ask a new title
 * for, what to tell the model about each, and how the answers go back into
 * the tree.
 *
 * A title the publisher wrote is worth more than a generated one, so when some
 * labels are junk ("Chapter 7", a file name) only those are asked for. When
 * none are, or the titles are to be translated, every entry is sent along
 * with its label and it is the model's job to keep the good ones.
 */
import type { NavigationItem } from '~types/book';
import { isOpeningWords, numberTitle, parseOrdinal, titleKey } from './headings';
import { cleanText } from './textBlocks';
import { emptyEntries, isLowQualityLabel, isPlaceholderLabel, junkEntries } from './tocLabels';

export interface TitleRequest {
  /** The entry's id, made unique: a TOC may repeat ids. */
  id: string;
  label: string;
  /** Where to read the entry's text; null for a group that has no page of its own. */
  href: string | null;
  /** Labels around the entry. Omitted when there is none or it says nothing. */
  parent?: string;
  previous?: string;
  next?: string;
  children?: string[];
}

const MAX_CHILDREN = 8;

interface Placed {
  id: string;
  item: NavigationItem;
  parent?: NavigationItem;
}

/** Every entry in reading order under a unique id. Both directions walk the tree this way, so ids agree. */
function place(toc: readonly NavigationItem[]): Placed[] {
  const placed: Placed[] = [];
  const used = new Set<string>();
  const visit = (items: readonly NavigationItem[], parent?: NavigationItem) => {
    for (const item of items) {
      let id = item.id || `entry-${placed.length}`;
      while (used.has(id)) id = `${id}~${placed.length}`;
      used.add(id);
      placed.push({ id, item, parent });
      visit(item.subitems ?? [], item);
    }
  };
  visit(toc);
  return placed;
}

/** The entries to ask titles for. `all` asks for every one (translation). */
export function planTitleRequests(toc: readonly NavigationItem[], all = false): TitleRequest[] {
  const placed = place(toc);
  const junk = junkEntries([...toc]);
  const needsTitle = ({ item }: Placed) => junk.has(item) || isOpeningWords(item.label);
  const readable = placed.filter(({ item }) => !item.unresolved);
  const position = new Map(placed.map((entry, index) => [entry, index]));
  const context = (item: NavigationItem | undefined) =>
    item && !isLowQualityLabel(item.label) && !isOpeningWords(item.label) ? item.label : undefined;

  const describe = (entry: Placed): TitleRequest[] => {
    const { id, item, parent } = entry;
    const index = position.get(entry) ?? 0;
    const children = (item.subitems ?? []).map(context).filter((label): label is string => !!label);
    // A group that points where its first child points shows the child's page.
    const ownPage = !item.subitems?.some((child) => child.href === item.href);
    if (!ownPage && children.length === 0) return [];
    // "Part One" over chapters that are listed already: there is nothing to read a title from.
    if (!ownPage && !all && parseOrdinal(item.label)) return [];
    const request: TitleRequest = { id, label: item.label, href: ownPage ? item.href : null };
    const around = {
      parent: context(parent),
      previous: context(placed[index - 1]?.item),
      next: context(placed[index + 1]?.item),
    };
    for (const [key, label] of Object.entries(around)) if (label) Object.assign(request, { [key]: label });
    if (children.length > 0) request.children = children.slice(0, MAX_CHILDREN);
    return [request];
  };

  const wanted = all ? [] : readable.filter(needsTitle).flatMap(describe);
  return wanted.length > 0 ? wanted : readable.flatMap(describe);
}

/** The first lines of a section, without the book's name printed at the top of every page. */
export function openingExcerpt(text: string, bookTitle: string, limit: number): string {
  const running = titleKey(bookTitle);
  const lines = cleanText(text).split('\n').filter((line) => line.trim());
  let own = '';
  // A chapter has thousands of lines, and the first few fill the excerpt.
  for (const line of lines) {
    if (own.length > limit) break;
    if (!running || titleKey(line) !== running) own += `${line}\n`;
  }
  // A title page may hold nothing but the book's name. A cut through a
  // character of two code units (an emoji, a rare ideograph) leaves no half.
  return (own || lines.join('\n')).slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trim();
}

/**
 * Put generated titles (by request id) into a copy of the tree. Entries
 * without one keep their label, a numbered entry keeps its number, and every
 * id in the result is unique.
 */
export function applyTitles(toc: readonly NavigationItem[], titles: ReadonlyMap<string, string>): NavigationItem[] {
  const placed = new Map(place(toc).map(({ id, item }) => [item, id]));
  const empty = emptyEntries([...toc]);
  const walk = (items: readonly NavigationItem[], parent?: string): NavigationItem[] =>
    items.map((item) => {
      const id = placed.get(item) ?? item.id;
      const next: NavigationItem = { ...item, id, label: mergedLabel(item.label, titles.get(id), empty.has(item)) };
      if (parent !== undefined && item.parent !== undefined) next.parent = parent;
      if (item.subitems) next.subitems = walk(item.subitems, id);
      return next;
    });
  return walk(toc);
}

/** `isEmpty`: the present label says nothing, so that even "Chapter One" is better. */
function mergedLabel(label: string, generated: string | undefined, isEmpty: boolean): string {
  const title = (generated ?? '').replace(/\s+/g, ' ').trim();
  if (isPlaceholderLabel(title)) return label;
  if (isEmpty) return title;
  if (isLowQualityLabel(title)) return label;
  const number = parseOrdinal(label);
  return number && !number.rest ? numberTitle(number, title) : title;
}
