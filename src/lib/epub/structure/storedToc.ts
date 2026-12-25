/**
 * The TOC a book is stored with, decided once every chapter has been
 * rendered and its heading read.
 *
 * A book that ships a TOC keeps it, entry by entry; only junk labels take the
 * chapter's real heading (`repairTocLabels`). A book without a TOC gets one
 * built from the headings — not one row per file: covers, blank plates and the
 * files that merely continue a chapter are left out, and chapters nest under
 * their part.
 *
 * Every href is a spine href exactly as rendered: highlighting and playback
 * titles look entries up by it.
 */
import type { NavigationItem } from '~types/book';
import {
  headingOfTitle,
  isGroupOrdinal,
  parseOrdinal,
  titleKey,
  type ChapterHeading,
  type Ordinal,
} from './headings';
import { splitFragment } from './paths';
import { repairTocLabels } from './tocLabels';

/** What extraction learned about the spine, in spine order. */
export interface RenderedSpine {
  /** One entry per spine document, labelled with its derived title. */
  syntheticToc: NavigationItem[];
  sections: readonly { sectionId: string; characterCount: number }[];
  /** Spine href → what the page calls itself. Read back from the label where it is missing. */
  chapterTitles?: ReadonlyMap<string, ChapterHeading>;
}

/** Sections longer than this are chapters rather than title, epigraph or plate pages. */
const CHAPTER_CHARS = 2000;
/** Share of the chapter-length sections with a heading from which a section without one is a continuation. */
const HEADED_BOOK = 0.6;
/** Untitled sections shorter than this are not worth a row. */
const MIN_UNTITLED_CHARS = 300;
/** A title page has little more on it than the names. */
const TITLE_PAGE_CHARS = 300;
/** Pages that come before the first chapter and any part. */
const FRONT_MATTER = /^(?:copyright\b.*|(?:table of )?contents|版[權权].*|目\s*[錄录次])$/i;
/** Pages a book has once. */
const FRONT_PAGES: ReadonlySet<string> = new Set(['Cover', 'Title Page', 'Half Title', 'Copyright', 'Dedication']);

/**
 * File names publishers' tools give the pages that carry no heading. Consulted
 * only for a page whose own text did not say what it is.
 */
const PAGE_FILES: readonly [RegExp, string][] = [
  [/^(?:back-?cover|bak-?cov)/, 'Back Cover'],
  [/^(?:cover|cvi)\b/, 'Cover'],
  [/^half-?title/, 'Half Title'],
  [/^(?:title-?p(?:age|g)?|title|ttl|tp)$/, 'Title Page'],
  [/^(?:copyright|copy|cop)(?:-?page)?$/, 'Copyright'],
  [/^(?:dedication|dedi?)$/, 'Dedication'],
  [/^(?:epigraph|epi)$/, 'Epigraph'],
  [/^(?:endorsements?|praise)$/, 'Endorsements'],
  [/^(?:about-?(?:the-?)?auth(?:or)?s?|ata)$/, 'About the Author'],
  [/^maps?$/, 'Map'],
];

function pageFromFileName(href: string): string | undefined {
  const base = splitFragment(href)[0].split('/').pop() ?? '';
  // "9780000000000_epub_ata_r1.xhtml", "02-Title.html" → "ata", "title".
  const words = base.replace(/\.[^.]*$/, '').toLowerCase().split(/[_-]+/);
  const name = words.filter((word) => word && !/^(?:[a-z]*\d[a-z0-9]*|epub|oeb)$/.test(word)).join('-');
  return PAGE_FILES.find(([pattern]) => pattern.test(name))?.[1];
}

interface Section {
  item: NavigationItem;
  length: number;
  /**
   * `titled` has a heading of its own, `matter` is a named page (cover,
   * notes…), `untitled` has text but no heading, `blank` has nothing to list.
   */
  kind: 'titled' | 'matter' | 'untitled' | 'blank';
  ordinal: Ordinal | null;
}

const SECTION_KIND = { heading: 'titled', matter: 'matter', opening: 'untitled', none: 'blank' } as const;

function readSections(spine: RenderedSpine, headings: ReadonlyMap<string, ChapterHeading>, bookTitle: string): Section[] {
  const bookKey = titleKey(bookTitle);
  // Named pages already accounted for: a second title page is not worth a row.
  const seen = new Set<string>();
  let begun = false;

  return spine.syntheticToc.map((source, index): Section => {
    const length = spine.sections[index]?.characterCount ?? 0;
    const heading = headings.get(source.href) ?? headingOfTitle(source.label);
    const ordinal = heading.ordinal ? parseOrdinal(heading.ordinal) : null;
    const section: Section = { item: { ...source }, length, kind: SECTION_KIND[heading.kind], ordinal };
    // The book's own name on a short page is the title page, until the copyright
    // page or the first heading. Later it is the poem a collection is named after.
    const isTitlePage = !begun && !ordinal && length < TITLE_PAGE_CHARS && !!bookKey && titleKey(heading.name ?? '') === bookKey;
    const isUnnamed = section.kind === 'blank' || (section.kind === 'untitled' && length < CHAPTER_CHARS);
    const page = isTitlePage ? 'Title Page' : isUnnamed ? pageFromFileName(source.href) : undefined;
    if (page) Object.assign(section, { kind: 'matter', item: { ...source, label: page } });
    if (section.kind === 'titled' || FRONT_MATTER.test(section.item.label)) begun = true;
    if (section.kind === 'matter' && FRONT_PAGES.has(section.item.label)) {
      if (seen.has(section.item.label)) section.kind = 'blank';
      seen.add(section.item.label);
    }
    return section;
  });
}

/**
 * Drop what does not deserve a row: blank pages, scraps without a heading, and
 * in a book that gives its chapters headings, the files that go on with the
 * chapter before them.
 */
function listedSections(sections: readonly Section[]): Section[] {
  const long = sections.filter((s) => s.length >= CHAPTER_CHARS);
  const headed = long.filter((s) => s.kind === 'titled' || s.kind === 'matter').length;
  const isHeadedBook = long.length > 0 && headed >= long.length * HEADED_BOOK;
  return sections.filter(({ kind, length }) => kind !== 'blank' && (kind !== 'untitled' || (!isHeadedBook && length >= MIN_UNTITLED_CHARS)));
}

function isPart(section: Section): boolean {
  return section.ordinal !== null && isGroupOrdinal(section.ordinal);
}

/** Outermost first. In a Chinese book a 部 holds 卷, and a 卷 holds 篇. */
const PART_RANK: readonly RegExp[] = [/^vol|[册冊]$/, /^book/, /^(?:part|teil|partie|parte|deel)|(?:部|集|部分)$/, /^卷|卷$/, /[編编輯辑]$/, /./];

function partRank(section: Section): number {
  const { keyword = '', text = '' } = section.ordinal ?? {};
  return PART_RANK.findIndex((pattern) => pattern.test(keyword === '第' ? text : keyword));
}

/** Rows among which the copyright page and the contents are looked for. */
const FRONT_ROWS = 15;
const BACK_MATTER =
  /\b(?:index(?:es)?|indices|notes|bibliography|glossary|credits|permissions|acknowledge?ments?|appendi(?:x|ces)|epilogue|afterword|postscript|conclusion|works cited|further reading|about the (?:authors?|publishers?|translators?)|books by|also by)\b|^(?:(?:[譯译作編编]者)?[後后][記记]|跋|尾[聲声]|[終终]章|[結结][語语論论]|番外|附[錄录]|[註注][釋释]|[譯译]者[註注]|[參参]考|索引|致[謝谢]|[謝谢鳴鸣][辭辞謝谢]|作者[簡简]介|[關关][於于]作者)/iu;

/**
 * Where the last part ends: after the last numbered chapter when chapters are
 * numbered, else before the run of indexes, notes and the like at the end.
 */
function lastChapterIndex(rows: readonly Section[]): number {
  const numbered = rows.flatMap((row, i) => (row.ordinal && !isPart(row) && row.ordinal.keyword !== 'appendix' ? [i] : []));
  if (numbered.length > 2) return numbered[numbered.length - 1];
  let last = rows.length - 1;
  while (last >= 0 && (rows[last].kind !== 'titled' || BACK_MATTER.test(rows[last].item.label))) last--;
  return last;
}

/**
 * "Book Five of the Saga" printed on the title page numbers this book in a
 * series: a real part never comes before the copyright page and the contents.
 */
function frontMatterEnd(rows: readonly Section[]): number {
  let end = -1;
  for (let i = 0; i < Math.min(rows.length, FRONT_ROWS); i++) {
    if (rows[i].ordinal && !isPart(rows[i])) break;
    if (FRONT_MATTER.test(rows[i].item.label)) end = i;
  }
  return end;
}

/** Put chapters under the part page they follow. */
function nestUnderParts(rows: readonly Section[]): NavigationItem[] {
  const lastChapter = lastChapterIndex(rows);
  const front = frontMatterEnd(rows);
  const top: NavigationItem[] = [];
  const open: { rank: number; item: NavigationItem }[] = [];
  rows.forEach((row, index) => {
    const item = { ...row.item };
    if (index > lastChapter) open.length = 0;
    if (isPart(row) && index > front) {
      const rank = partRank(row);
      while (open.length > 0 && open[open.length - 1].rank >= rank) open.pop();
      attach(item);
      open.push({ rank, item });
    } else {
      attach(item);
    }
  });
  return top;

  function attach(item: NavigationItem): void {
    const parent = open[open.length - 1]?.item;
    if (!parent) {
      top.push(item);
      return;
    }
    item.parent = parent.id;
    (parent.subitems ??= []).push(item);
  }
}

/** The TOC to store: the publisher's, repaired — or one built from the rendered chapters when it has none. */
export function buildStoredToc(publisher: NavigationItem[], spine: RenderedSpine, bookTitle = ''): NavigationItem[] {
  const headings = new Map(
    spine.syntheticToc.map(({ href, label }) => [href, spine.chapterTitles?.get(href) ?? headingOfTitle(label)]),
  );
  if (publisher.length > 0) return repairTocLabels(publisher, [], headings, bookTitle);
  const rows = listedSections(readSections(spine, headings, bookTitle));
  // Nothing readable at all: one row per file still lets the reader move about.
  return rows.length > 0 ? nestUnderParts(rows) : spine.syntheticToc;
}
