/**
 * TOC label quality and source arbitration.
 *
 * Books in the wild ship TOC labels that are useless to a reader: tooling
 * placeholders (`*FIX_Title.543173.int`), every entry identical, file names,
 * or bare ordinals ("Chapter 7", "PART TWO"). When another source — the other
 * TOC file, or the chapter heading extraction derived — has a real label for the SAME
 * spine target, it replaces the junk one. Labels are never blanked and an
 * entry is never dropped because of its label. The merge is silent; callers
 * log which source supplied hrefs and labels.
 */
import type { NavigationItem } from '~types/book';
import {
  isGroupOrdinal,
  mayCountSame,
  numberTitle,
  parseOrdinal,
  sameOrdinal,
  splitTitle,
  titleKey,
  type ChapterHeading,
  type Ordinal,
} from './headings';
import { splitFragment } from './paths';
import { scoreToc, type TocScore } from './tocResolver';

const PLACEHOLDER_PATTERNS: RegExp[] = [
  /^\*?fix_/i, // InDesign/Sigil export placeholders
  /\.int$/i,
  /^untitled(\s+\d+)?$/i,
  /^(unknown|null|undefined|none|n\/a|tbd|todo|toc)$/i,
  /^[-–—_.\s]+$/,
  /^(?:未命名|[無无][標标][題题]|未知)(?:[章節节文][檔档件節节]?)?\s*\d*$/u,
];

/** A file name rather than a title (`ch01.xhtml`, `part0003_split_001.html`). */
const FILENAME_PATTERN = /^[\p{L}\p{N}_\-.%]+\.(x?html?|xml|ncx|opf)$/iu;

/** True for a label that says nothing at all: blank, a tooling placeholder, a file name. Even "Chapter One" is better. */
export function isPlaceholderLabel(label: string): boolean {
  const text = label.replace(/\s+/g, ' ').trim();
  return !text || PLACEHOLDER_PATTERNS.some((p) => p.test(text)) || FILENAME_PATTERN.test(text);
}

/** True for a label that carries no title of its own: a placeholder, or only a number ("Chapter 7", "PART TWO", "XII"). */
export function isLowQualityLabel(label: string | undefined | null): boolean {
  return isPlaceholderLabel(label ?? '') || parseOrdinal(label ?? '')?.rest === '';
}

function flatten(items: NavigationItem[], out: NavigationItem[] = []): NavigationItem[] {
  for (const item of items) {
    out.push(item);
    if (item.subitems) flatten(item.subitems, out);
  }
  return out;
}

/** The entries A to Z of a glossary: next to "A" and "B", "I" and "V" are letters and not numbers. */
function glossaryLetters(items: NavigationItem[]): NavigationItem[] {
  const letters = items.filter(({ label }) => /^[a-z]\.?$/i.test(label.trim()));
  const nested = items.flatMap((item) => glossaryLetters(item.subitems ?? []));
  return letters.some(({ label }) => !isLowQualityLabel(label)) ? [...letters, ...nested] : nested;
}

type EntrySet = ReadonlySet<NavigationItem>;

/**
 * `read`, asked once per tree. Trees are replaced, never edited in place, and
 * opening a book rates the same one while choosing the source, while borrowing
 * labels and again against the stored copy.
 */
function oncePerTree(read: (items: NavigationItem[]) => EntrySet): (items: NavigationItem[]) => EntrySet {
  const known = new WeakMap<NavigationItem[], EntrySet>();
  return (items) => {
    let entries = known.get(items);
    if (!entries) known.set(items, (entries = read(items)));
    return entries;
  };
}

/** The entries whose label says nothing: placeholders, and every entry of a tree of three or more that repeats one label. */
export const emptyEntries = oncePerTree((items) => {
  const flat = flatten(items);
  const isRepeated = flat.length >= 3 && new Set(flat.map(({ label }) => label.trim().toLowerCase())).size === 1;
  return new Set(isRepeated ? flat : flat.filter(({ label }) => isPlaceholderLabel(label)));
});

/** The entries whose label carries no title: those that say nothing, and those that are only a number. */
export const junkEntries = oncePerTree((items) => {
  const letters = new Set(glossaryLetters(items));
  const junk = new Set(emptyEntries(items));
  for (const item of flatten(items)) {
    if (!junk.has(item) && !letters.has(item) && isLowQualityLabel(item.label)) junk.add(item);
  }
  return junk;
});

/** Share of entries whose labels are junk (0 for an empty tree). */
export function junkLabelRate(items: NavigationItem[]): number {
  const total = flatten(items).length;
  return total ? junkEntries(items).size / total : 0;
}

/** Repeats of one heading from which it can be a running head, and the share of the files it must cover. */
const RUNNING_HEAD_REPEATS = 3;
const RUNNING_HEAD_SHARE = 0.2;

/**
 * Tells the headings that name no chapter because the page prints them
 * everywhere: the book's title, or whatever stands at the top of each file.
 * In a book with such lines no other line can name a chapter that has a number
 * to go by: it may be a misprint, or the rarest of several narrators.
 * A name under a number may come back, since a novel titles its chapters after
 * whoever tells them, unless every number has the same one.
 */
function runningHeadTest(
  headings: ReadonlyMap<string, ChapterHeading>,
  bookTitle: string,
  isOpened: (file: string) => boolean,
  isListed: (file: string, name: string) => boolean,
): (heading: ChapterHeading, label: Ordinal | null) => boolean {
  const opened = [...headings].filter(([file]) => isOpened(file));
  const alone = new Map<string, number>();
  const numbered: string[] = [];
  for (const [file, { ordinal, name }] of opened) {
    // "Discussion Questions" after every chapter is a page of its own, whether the TOC lists it or not.
    if (!name || isListed(file, name)) continue;
    if (ordinal) numbered.push(titleKey(name));
    else alone.set(titleKey(name), (alone.get(titleKey(name)) ?? 0) + 1);
  }
  const bookKey = titleKey(bookTitle);
  const least = Math.max(RUNNING_HEAD_REPEATS, opened.length * RUNNING_HEAD_SHARE);
  const repeats = (name: string) => (alone.get(titleKey(name)) ?? 0) >= least;
  const hasRunningHead = opened.some(([, { kind, ordinal, name }]) => kind === 'heading' && !ordinal && !!name && repeats(name));
  const isEveryNumber = numbered.length >= RUNNING_HEAD_REPEATS && new Set(numbered).size === 1;
  return ({ kind, ordinal, name }, label) => {
    if (!name) return false;
    if (ordinal) return isEveryNumber;
    return titleKey(name) === bookKey || repeats(name) || (hasRunningHead && kind === 'heading' && !!label);
  };
}

/** Longest heading without a number that replaces one: anything longer is a sentence rather than a title. */
const MAX_UNNUMBERED = 60;

/**
 * What a page calls itself, as the new label for an entry with the number
 * `own`. A numbered label keeps its number and accepts no heading that contradicts it;
 * an entry for part of a file only accepts one with the very same number, since
 * the file's heading may belong to another part of it. A label that says
 * nothing takes whatever the page offers, down to its opening words.
 */
function headingFor(own: Ordinal | null, isPart: boolean, { kind, title, ordinal, name }: ChapterHeading): string | undefined {
  if (!own) return isPart || kind === 'none' || isPlaceholderLabel(title) ? undefined : title;
  if (!name) return undefined;
  const number = ordinal ? parseOrdinal(ordinal) : null;
  // "I" inside the file of "Lesson One" numbers something in that lesson.
  if (number) return (isPart ? sameOrdinal(own, number) : mayCountSame(own, number)) ? title : undefined;
  if (isPart || name.length > MAX_UNNUMBERED) return undefined;
  // "Prologue" is no chapter: a tool that numbers the files of the book called it one.
  return kind === 'matter' ? title : numberTitle(own, title);
}

/** Does a grouping entry point where one of its own children points (it had no href of its own)? */
function sharesChildHref(item: NavigationItem): boolean {
  return flatten(item.subitems ?? []).some((child) => child.href === item.href);
}

/**
 * Is a page's heading about an entry that shares the page with its first
 * child? "Chapter 2" over the sections 1, 2, 3 of its own file has the
 * heading; "Part One" over chapters in other files stands on its first
 * chapter's page, and only a heading with the part's number is about it.
 */
function groupOwnsHeading(group: NavigationItem, heading: ChapterHeading): boolean {
  const own = splitTitle(group.label).ordinal;
  const file = splitFragment(group.href)[0];
  const below = flatten(group.subitems ?? []);
  const number = heading.ordinal ? parseOrdinal(heading.ordinal) : null;
  if (below.every((child) => splitFragment(child.href)[0] === file)) {
    if (!own) return true;
    return number ? sameOrdinal(own, number) : !isGroupOrdinal(own);
  }
  if (!own) return false;
  const isNumbered = (child: NavigationItem) => {
    const ordinal = splitTitle(child.label).ordinal;
    return !!ordinal && !!number && sameOrdinal(ordinal, number);
  };
  return !!number && sameOrdinal(own, number) && !below.some((child) => child.href === group.href && isNumbered(child));
}

/** `ask`, answered once per entry. */
function oncePerEntry(ask: (item: NavigationItem) => boolean): (item: NavigationItem) => boolean {
  const known = new Map<NavigationItem, boolean>();
  return (item) => {
    let answer = known.get(item);
    if (answer === undefined) known.set(item, (answer = ask(item)));
    return answer;
  };
}

/** The labels of one source, by what they name. */
interface LabelIndex {
  byIdHref: Map<string, string>;
  byHref: Map<string, string>;
  groupByHref: Map<string, string>;
  byFile: Map<string, string>;
}

/**
 * Same entry first (a stored copy of this very TOC keeps its ids), then same
 * target. Leaves are indexed before grouping entries: a group ("Part One")
 * borrows its first child's href, and must not lend its label to that child,
 * nor borrow the child's.
 */
function indexLabels(alternatives: NavigationItem[][], isUsable: (alt: NavigationItem[]) => (item: NavigationItem) => boolean): LabelIndex {
  const index: LabelIndex = { byIdHref: new Map(), byHref: new Map(), groupByHref: new Map(), byFile: new Map() };
  const add = (map: Map<string, string>, key: string, label: string) => {
    if (!map.has(key)) map.set(key, label);
  };
  for (const alt of alternatives) {
    const usable = flatten(alt).filter((entry) => !entry.unresolved && entry.href).filter(isUsable(alt));
    for (const entry of [...usable.filter((e) => !e.subitems?.length), ...usable.filter((e) => e.subitems?.length)]) {
      const label = entry.label.replace(/\s+/g, ' ').trim();
      add(index.byIdHref, `${entry.id}\u0000${entry.href}`, label);
      add(index.byHref, entry.href, label);
      if (entry.subitems?.length) add(index.groupByHref, entry.href, label);
      add(index.byFile, splitFragment(entry.href)[0], label);
    }
  }
  return index;
}

/**
 * Replace junk labels with a better label for the same target.
 *
 * Lookup order per junk entry: an alternative-source entry with the same
 * href (file + fragment); for fragment-less entries, an alternative entry
 * on the same file; then `headings` (spine href → what the page calls itself,
 * in spine order), unless the page shows only the book's title. A label that
 * is only a number gives way to a title; one that says nothing also takes a
 * number, as printed on the page or else from another source. Returns a new
 * tree.
 */
export function repairTocLabels(
  items: NavigationItem[],
  alternatives: NavigationItem[][] = [],
  headings?: ReadonlyMap<string, ChapterHeading>,
  bookTitle = '',
): NavigationItem[] {
  const junk = junkEntries(items);
  if (junk.size === 0) return items;

  const empty = emptyEntries(items);
  const titles = indexLabels(alternatives, (alt) => {
    const altJunk = junkEntries(alt);
    return (entry) => !altJunk.has(entry);
  });
  // Only an entry that says nothing takes a number, and most books have none.
  let numbers: LabelIndex | undefined;
  const numberLabels = () => (numbers ??= indexLabels(alternatives, (alt) => {
    const altEmpty = emptyEntries(alt);
    return (entry) => !altEmpty.has(entry);
  }));
  // Every entry in a group's file asks about the group, and a book in one file has them all in one group.
  const sharesHref = oncePerEntry(sharesChildHref);
  const ownsHeading = oncePerEntry((group) => {
    const heading = headings?.get(splitFragment(group.href)[0]);
    return !!heading && groupOwnsHeading(group, heading);
  });
  // "ch02.xhtml" is a file name, not a chapter number to hold a title to.
  const numberOf = (entry: NavigationItem) => (empty.has(entry) ? null : parseOrdinal(entry.label));

  // Labels the publisher already shows per spine file. A flat nav that
  // spells a part as three rows ("I" / subtitle / "Part 1: …", all into
  // part1.xhtml) would otherwise borrow "Part 1: …" for the "I" row (via
  // the same-FILE rung) and show it twice; a junk label is better than a
  // duplicate of its neighbour. Only the weaker rungs (same file, derived
  // heading) are guarded: an alternative entry for the exact same
  // `file#fragment` names that very anchor and is trusted, and only
  // publisher-written labels block a borrow — two junk entries into one
  // file may still both receive the same real title.
  const shown = new Map<string, Set<string>>();
  // "7. The Road" repeats a neighbour that reads "The Road" or "Chapter Seven: The Road".
  const keysOf = (label: string) => [titleKey(label), titleKey(splitTitle(label).name)].filter(Boolean);
  for (const entry of flatten(items)) {
    if (junk.has(entry) || !entry.href) continue;
    const file = splitFragment(entry.href)[0];
    const keys = shown.get(file) ?? new Set();
    shown.set(file, keys);
    for (const key of keysOf(entry.label)) keys.add(key);
  }
  const isShown = (file: string, label: string) => keysOf(label).some((key) => shown.get(file)?.has(key));
  const openedFiles = new Set(flatten(items).map((entry) => splitFragment(entry.href)[0]));
  const isRunningHead = headings ? runningHeadTest(headings, bookTitle, (file) => openedFiles.has(file), isShown) : () => false;
  // Where "Chapter 1" and "Chapter 2" both open one file, its heading belongs to one of them.
  const numbersInto = new Map<string, number>();
  for (const entry of junk) {
    if (numberOf(entry) && !sharesHref(entry)) numbersInto.set(entry.href, (numbersInto.get(entry.href) ?? 0) + 1);
  }
  // A part may open the file of its first chapter, which then has the heading.
  const numberedIn = new Map<string, number>();
  for (const entry of flatten(items)) {
    if (!entry.href || !(numberOf(entry) ?? splitTitle(entry.label).ordinal)) continue;
    const file = splitFragment(entry.href)[0];
    numberedIn.set(file, (numberedIn.get(file) ?? 0) + 1);
  }
  const entriesAt = new Map<string, number>();
  for (const { href } of flatten(items)) entriesAt.set(href, (entriesAt.get(href) ?? 0) + 1);
  /** Files whose heading a numbered entry has taken: a chapter's title is not also the title of its section 2. */
  const taken = new Set<string>();

  const lookUp = (item: NavigationItem, { byIdHref, byHref, groupByHref, byFile }: LabelIndex): string | undefined => {
    const [file, fragment] = splitFragment(item.href);
    const borrowed = sharesHref(item);
    const isFree = (label: string) => !isShown(file, label) && mayName(numberOf(item), splitTitle(label).ordinal);
    // Where a part and its first chapter have one address, the label found
    // there may be the other's. A part is indexed apart, unless it is a row of
    // its own beside the chapter.
    const isAlone = borrowed || entriesAt.get(item.href) === 1;
    const direct = [byIdHref.get(`${item.id}\u0000${item.href}`), (borrowed ? groupByHref : byHref).get(item.href)]
      .find((label) => label && (isAlone || isFree(label)));
    if (direct) return direct;
    const label = fragment || borrowed ? undefined : byFile.get(file);
    return label && isFree(label) ? label : undefined;
  };

  /** May the title of some other place in the file be this entry's? A part takes only one with its own number. */
  const mayName = (own: Ordinal | null, number: Ordinal | null): boolean => {
    if (!own) return true;
    if (isGroupOrdinal(own)) return !!number && sameOrdinal(own, number);
    return !number || mayCountSame(own, number);
  };

  /** The page's own heading, if it is about this entry and not about one of the entries around it. */
  const pageTitle = (item: NavigationItem, ancestors: readonly NavigationItem[]): string | undefined => {
    const [file, fragment] = splitFragment(item.href);
    const heading = headings?.get(file);
    const own = numberOf(item);
    if (!heading || isRunningHead(heading, own)) return undefined;
    if (sharesHref(item) && !ownsHeading(item)) return undefined;
    if (own && isGroupOrdinal(own) && (numberedIn.get(file) ?? 0) > 1 && !mayName(own, heading.ordinal ? parseOrdinal(heading.ordinal) : null)) {
      return undefined;
    }
    const isInside = ancestors.some((outer) =>
      splitFragment(outer.href)[0] === file && (!sharesHref(outer) || ownsHeading(outer)));
    if (own && (isInside || taken.has(file))) return undefined;
    const isPart = !!fragment || (!!own && (numbersInto.get(file) ?? 0) > 1);
    const title = headingFor(own, isPart, heading);
    if (!title || isShown(file, title)) return undefined;
    if (own) taken.add(file);
    return title;
  };

  const pick = (item: NavigationItem, ancestors: readonly NavigationItem[]): string | undefined => {
    if (item.unresolved || !item.href) return undefined;
    return lookUp(item, titles) ?? pageTitle(item, ancestors) ?? (empty.has(item) ? lookUp(item, numberLabels()) : undefined);
  };

  const walk = (list: NavigationItem[], ancestors: readonly NavigationItem[] = []): NavigationItem[] =>
    list.map((item) => {
      const better = junk.has(item) ? pick(item, ancestors) : undefined;
      const subitems = item.subitems ? walk(item.subitems, [...ancestors, item]) : undefined;
      if (!better && subitems === item.subitems) return item;
      const next: NavigationItem = { ...item, label: better ?? item.label };
      if (subitems) next.subitems = subitems;
      return next;
    });
  return walk(items);
}

/** Nesting depth of a tree (1 = flat list, 0 = empty). */
export function tocDepth(items: NavigationItem[] | undefined): number {
  let depth = 0;
  for (const item of items ?? []) depth = Math.max(depth, 1 + tocDepth(item.subitems));
  return depth;
}

type TocSourceKind = 'nav' | 'ncx';

export interface TocSourceCandidate {
  kind: TocSourceKind;
  /** Already resolved against the spine (see `resolveToc`). */
  items: NavigationItem[];
}

export interface TocChoice {
  toc: NavigationItem[];
  /** Which source supplied the structure and hrefs (`null` when none had entries). */
  source: TocSourceKind | null;
  score: TocScore | null;
  /** Junk-label share of the chosen source before repair. */
  junkRateBefore: number;
  junkRateAfter: number;
}

/**
 * Share of the flat source's entries a nested source must list to replace it
 * on structure alone: a nested NCX that lists only the chapters must not
 * displace a flat nav that also lists every section.
 */
const FLAT_RESCUE_COVERAGE = 2 / 3;

/** Share of the documents another source must reach to replace one whose labels say nothing. */
const EMPTY_RESCUE_REACH = 1 / 4;

/**
 * Pick the TOC source and repair its labels from the others.
 *
 * Candidates are given in priority order (nav before NCX). A lower-priority
 * source wins only when
 *  - it reaches strictly more distinct spine documents (a nav listing only
 *    parts loses to an NCX listing every chapter), or
 *  - the current pick is mostly broken (under half its entries resolve) and
 *    the other resolves a larger share, or
 *  - the current pick fails the label floor (over half junk) while the other
 *    has a smaller share of junk and more real labels, resolves at least as
 *    well, is nested as deep, reaches as many documents and lists (nearly) as
 *    many entries: a stub of an NCX must not cost a nav its chapters, their
 *    sections or its parts, and the labels it does have are borrowed anyway.
 *    From a nav that says nothing at all, not even numbers, any fair part of
 *    the documents is enough, or
 *  - the current pick is a flat list while the other is a real tree over
 *    (nearly) the same entries — a nav that encodes its hierarchy only in
 *    CSS classes (`<li class="toch2">` siblings) loses to a nested NCX.
 * A few dead links in an otherwise good nav do NOT hand the TOC to a
 * flatter NCX — those entries are kept and greyed out instead.
 */
export function chooseTocSource(candidates: TocSourceCandidate[]): TocChoice {
  const scored = candidates
    .filter((c) => c.items.length > 0)
    .map((c) => {
      const total = flatten(c.items).length;
      const junk = junkLabelRate(c.items);
      const isEmpty = emptyEntries(c.items).size > total / 2;
      return { ...c, score: scoreToc(c.items), junk, titled: Math.round(total * (1 - junk)), isEmpty, depth: tocDepth(c.items) };
    });
  if (scored.length === 0) {
    return { toc: [], source: null, score: null, junkRateBefore: 0, junkRateAfter: 0 };
  }

  let best = scored[0];
  for (const other of scored.slice(1)) {
    const betterResolve =
      other.score.distinctTargets > best.score.distinctTargets ||
      (best.score.resolveRate < 0.5 && other.score.resolveRate > best.score.resolveRate + 1e-9);
    const isAsComplete = best.isEmpty
      ? other.score.distinctTargets >= best.score.distinctTargets * EMPTY_RESCUE_REACH
      : other.depth >= best.depth &&
        other.score.total >= best.score.total * FLAT_RESCUE_COVERAGE &&
        other.score.distinctTargets >= best.score.distinctTargets;
    const labelRescue =
      best.junk > 0.5 &&
      other.junk < best.junk &&
      other.titled > best.titled &&
      isAsComplete &&
      other.score.resolveRate >= best.score.resolveRate - 1e-9;
    const structureRescue =
      best.depth === 1 &&
      other.depth > 1 &&
      other.score.total >= best.score.total * FLAT_RESCUE_COVERAGE &&
      other.score.distinctTargets >= best.score.distinctTargets &&
      other.score.resolveRate >= best.score.resolveRate - 1e-9 &&
      other.junk <= best.junk + 1e-9;
    if (betterResolve || labelRescue || structureRescue) best = other;
  }

  const alternatives = scored.filter((c) => c !== best).map((c) => c.items);
  const toc = repairTocLabels(best.items, alternatives);
  return {
    toc,
    source: best.kind,
    score: best.score,
    junkRateBefore: best.junk,
    // A tree without junk comes back as it is.
    junkRateAfter: toc === best.items ? best.junk : junkLabelRate(toc),
  };
}
