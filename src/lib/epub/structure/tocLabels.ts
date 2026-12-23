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
];

/** A file name rather than a title (`ch01.xhtml`, `part0003_split_001.html`). */
const FILENAME_PATTERN = /^[\w\-.%]+\.(x?html?|xml|ncx|opf)$/i;

/** True for a label that says nothing at all: blank, a tooling placeholder, a file name. */
function isPlaceholderLabel(text: string): boolean {
  return !text || PLACEHOLDER_PATTERNS.some((p) => p.test(text)) || FILENAME_PATTERN.test(text);
}

/** True for a label that carries no title of its own: a placeholder, or only a number ("Chapter 7", "PART TWO", "XII"). */
export function isLowQualityLabel(label: string | undefined | null): boolean {
  const text = (label ?? '').replace(/\s+/g, ' ').trim();
  return isPlaceholderLabel(text) || parseOrdinal(text)?.rest === '';
}

/** The number a label consists of or begins with. "ch02.xhtml" is a file name, not a chapter number to hold a title to. */
function labelOrdinal(label: string): Ordinal | null {
  return isPlaceholderLabel(label.trim()) ? null : parseOrdinal(label);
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

/**
 * Per-entry label quality for a whole tree: an entry is junk when its label
 * is low quality, or when the tree repeats one label across 3+ entries
 * (an all-identical TOC like the `*FIX_` NCX).
 */
export function junkEntries(items: NavigationItem[]): Set<NavigationItem> {
  const flat = flatten(items);
  const counts = new Map<string, number>();
  for (const item of flat) {
    const key = item.label.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const letters = new Set(glossaryLetters(items));
  const junk = new Set<NavigationItem>();
  for (const item of flat) {
    const repeated = flat.length >= 3 && (counts.get(item.label.trim().toLowerCase()) ?? 0) === flat.length;
    if (repeated || (isLowQualityLabel(item.label) && !letters.has(item))) junk.add(item);
  }
  return junk;
}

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
): (heading: ChapterHeading, label: Ordinal | null) => boolean {
  const alone = new Map<string, number>();
  const numbered: string[] = [];
  for (const { ordinal, name } of headings.values()) {
    if (!name) continue;
    if (ordinal) numbered.push(titleKey(name));
    else alone.set(titleKey(name), (alone.get(titleKey(name)) ?? 0) + 1);
  }
  const least = Math.max(RUNNING_HEAD_REPEATS, headings.size * RUNNING_HEAD_SHARE);
  const repeats = (name: string) => (alone.get(titleKey(name)) ?? 0) >= least;
  const hasRunningHead = [...headings.values()].some(({ kind, ordinal, name }) => kind === 'heading' && !ordinal && !!name && repeats(name));
  const isEveryNumber = numbered.length >= RUNNING_HEAD_REPEATS && new Set(numbered).size === 1;
  return ({ kind, ordinal, name }, label) => {
    if (!name) return false;
    if (ordinal) return isEveryNumber;
    return titleKey(name) === titleKey(bookTitle) || repeats(name) || (hasRunningHead && kind === 'heading' && !!label);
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
  if (!own) return isPart || kind === 'none' || isLowQualityLabel(title) ? undefined : title;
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
 * Replace junk labels with a better label for the same target.
 *
 * Lookup order per junk entry: an alternative-source entry with the same
 * href (file + fragment); for fragment-less entries, an alternative entry
 * on the same file; then `headings` (spine href → what the page calls itself,
 * in spine order), unless the page shows only the book's title. Alternatives
 * are themselves junk-filtered. Returns a new tree.
 */
export function repairTocLabels(
  items: NavigationItem[],
  alternatives: NavigationItem[][] = [],
  headings?: ReadonlyMap<string, ChapterHeading>,
  bookTitle = '',
): NavigationItem[] {
  const junk = junkEntries(items);
  if (junk.size === 0) return items;

  // Same entry first (a stored copy of this very TOC keeps its ids), then
  // same target. Leaves are indexed before grouping entries: a group
  // ("Part One") borrows its first child's href, and must not lend its
  // label to that child — nor borrow the child's.
  const byIdHref = new Map<string, string>();
  const byHref = new Map<string, string>();
  const groupByHref = new Map<string, string>();
  const byFile = new Map<string, string>();
  for (const alt of alternatives) {
    const altJunk = junkEntries(alt);
    const usable = flatten(alt).filter((e) => !e.unresolved && !altJunk.has(e) && e.href);
    const leavesFirst = [...usable.filter((e) => !e.subitems?.length), ...usable.filter((e) => e.subitems?.length)];
    for (const entry of leavesFirst) {
      const label = entry.label.replace(/\s+/g, ' ').trim();
      const idKey = `${entry.id}\u0000${entry.href}`;
      if (!byIdHref.has(idKey)) byIdHref.set(idKey, label);
      if (!byHref.has(entry.href)) byHref.set(entry.href, label);
      if (entry.subitems?.length && !groupByHref.has(entry.href)) groupByHref.set(entry.href, label);
      const file = splitFragment(entry.href)[0];
      if (!byFile.has(file)) byFile.set(file, label);
    }
  }

  // Labels the publisher already shows per spine file. A flat nav that
  // spells a part as three rows ("I" / subtitle / "Part 1: …", all into
  // part1.xhtml) would otherwise borrow "Part 1: …" for the "I" row (via
  // the same-FILE rung) and show it twice; a junk label is better than a
  // duplicate of its neighbour. Only the weaker rungs (same file, derived
  // heading) are guarded: an alternative entry for the exact same
  // `file#fragment` names that very anchor and is trusted, and only
  // publisher-written labels block a borrow — two junk entries into one
  // file may still both receive the same real title.
  const shown = new Map<string, string[]>();
  for (const entry of flatten(items)) {
    if (junk.has(entry) || !entry.href) continue;
    const file = splitFragment(entry.href)[0];
    shown.set(file, [...(shown.get(file) ?? []), titleKey(entry.label)]);
  }
  // "7. The Road" repeats a neighbour that reads "The Road".
  const isShown = (file: string, label: string) => {
    const keys = [titleKey(label), titleKey(splitTitle(label).name)];
    return (shown.get(file) ?? []).some((key) => keys.includes(key));
  };
  const isRunningHead = headings ? runningHeadTest(headings, bookTitle) : () => false;
  // Where "Chapter 1" and "Chapter 2" both open one file, its heading belongs to one of them.
  const numbersInto = new Map<string, number>();
  for (const entry of junk) {
    if (labelOrdinal(entry.label) && !sharesChildHref(entry)) numbersInto.set(entry.href, (numbersInto.get(entry.href) ?? 0) + 1);
  }

  const pick = (item: NavigationItem): string | undefined => {
    if (item.unresolved || !item.href) return undefined;
    const [file, fragment] = splitFragment(item.href);
    const fresh = (label: string | undefined) => (label && !isShown(file, label) ? label : undefined);
    const same = byIdHref.get(`${item.id}\u0000${item.href}`);
    if (same) return same;
    const borrowed = sharesChildHref(item);
    const direct = borrowed ? groupByHref.get(item.href) : byHref.get(item.href);
    if (direct) return direct;
    const sameFile = fragment || borrowed ? undefined : fresh(byFile.get(file));
    if (sameFile) return sameFile;
    const heading = headings?.get(file);
    const own = labelOrdinal(item.label);
    const isPart = !!fragment || (!!own && (numbersInto.get(file) ?? 0) > 1);
    const title = heading && !isRunningHead(heading, own) ? fresh(headingFor(own, isPart, heading)) : undefined;
    // A group without a page of its own sits on its first chapter's: only a
    // title that repeats the group's number is about the group.
    if (!title || !borrowed) return title;
    const { ordinal } = splitTitle(title);
    return own && ordinal && sameOrdinal(own, ordinal) ? title : undefined;
  };

  const walk = (list: NavigationItem[]): NavigationItem[] =>
    list.map((item) => {
      const better = junk.has(item) ? pick(item) : undefined;
      const subitems = item.subitems ? walk(item.subitems) : undefined;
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
 *    resolves at least as well and has better labels, or
 *  - the current pick is a flat list while the other is a real tree over
 *    (nearly) the same entries — a nav that encodes its hierarchy only in
 *    CSS classes (`<li class="toch2">` siblings) loses to a nested NCX.
 * A few dead links in an otherwise good nav do NOT hand the TOC to a
 * flatter NCX — those entries are kept and greyed out instead.
 */
export function chooseTocSource(candidates: TocSourceCandidate[]): TocChoice {
  const scored = candidates
    .filter((c) => c.items.length > 0)
    .map((c) => ({ ...c, score: scoreToc(c.items), junk: junkLabelRate(c.items), depth: tocDepth(c.items) }));
  if (scored.length === 0) {
    return { toc: [], source: null, score: null, junkRateBefore: 0, junkRateAfter: 0 };
  }

  let best = scored[0];
  for (const other of scored.slice(1)) {
    const betterResolve =
      other.score.distinctTargets > best.score.distinctTargets ||
      (best.score.resolveRate < 0.5 && other.score.resolveRate > best.score.resolveRate + 1e-9);
    const labelRescue =
      best.junk > 0.5 && other.junk < best.junk && other.score.resolveRate >= best.score.resolveRate - 1e-9;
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
    junkRateAfter: junkLabelRate(toc),
  };
}
