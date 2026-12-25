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

/** What a Chinese book calls the pages that do not say it themselves: Simplified, Traditional. */
const CHINESE_PAGES: ReadonlyMap<string, readonly [string, string]> = new Map([
  ['Cover', ['封面', '封面']],
  ['Back Cover', ['封底', '封底']],
  ['Half Title', ['扉页', '扉頁']],
  ['Title Page', ['书名页', '書名頁']],
  ['Copyright', ['版权页', '版權頁']],
  ['Copyright Notice', ['版权声明', '版權聲明']],
  ['Dedication', ['献词', '獻詞']],
  ['Epigraph', ['题词', '題詞']],
  ['Contents', ['目录', '目錄']],
  ['Foreword', ['序', '序']],
  ['Preface', ['前言', '前言']],
  ['Prologue', ['序章', '序章']],
  ['Introduction', ['引言', '引言']],
  ['Epilogue', ['尾声', '尾聲']],
  ['Afterword', ['后记', '後記']],
  ['Conclusion', ['结语', '結語']],
  ['Acknowledgments', ['致谢', '致謝']],
  ['Bibliography', ['参考文献', '參考文獻']],
  ['Glossary', ['词汇表', '詞彙表']],
  ['Index', ['索引', '索引']],
  ['Notes', ['注释', '註釋']],
  ['About the Author', ['关于作者', '關於作者']],
  ['Map', ['地图', '地圖']],
]);
/** Frequent characters that only one of the two scripts writes. */
const SIMPLIFIED = /[这们来时说国会过对开关门见东书长张马风飞龙云电车战爱梦乡乐无旧网远归节后记录华汉岁阳阴]/gu;
const TRADITIONAL = /[這們來時說國會過對開關門見東書長張馬風飛龍雲電車戰愛夢鄉樂無舊網遠歸節後記錄華漢歲陽陰]/gu;

/**
 * Names a page in the language of the book: the name we give a page without a
 * heading is English, and stands out in a list of Chinese titles. Null when
 * the book is not Chinese; kana make it Japanese.
 */
function chinesePageNames(bookTitle: string, headings: Iterable<ChapterHeading>): ((label: string) => string) | null {
  const printed = [...headings].filter(({ kind, name, ordinal }) => kind !== 'none' && (kind !== 'matter' || name || ordinal)).map(({ title }) => title);
  const text = [bookTitle, ...printed].join('\n');
  const count = (title: string, script: RegExp) => title.match(script)?.length ?? 0;
  const isHan = (title: string) => count(title, /\p{Script=Han}/gu) * 2 > count(title, /\p{Script=Latin}/gu);
  const han = printed.filter(isHan).length;
  if (han === 0 || han * 2 < printed.length || /[\u3041-\u30fa]/.test(text)) return null;
  const script = count(text, TRADITIONAL) > count(text, SIMPLIFIED) ? 1 : 0;
  return (label) => CHINESE_PAGES.get(label)?.[script] ?? label;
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
  /\b(?:index(?:es)?|indices|notes|bibliography|glossary|credits|permissions|acknowledge?ments?|appendi(?:x|ces)|epilogue|afterword|postscript|conclusion|works cited|further reading|about the (?:authors?|publishers?|translators?)|books by|also by)\b|^(?:(?:[譯译作編编]者)?[後后][記记]|跋(?![\p{L}\p{N}])|跋[文語语]|尾[聲声]|[終终]章|[結结][語语論论]|番外|附[錄录]|[註注][釋释]|[譯译]者[註注]|[參参]考|索引|致[謝谢]|[謝谢鳴鸣][辭辞謝谢]|作者[簡简]介|[關关][於于]作者)/iu;

/**
 * Where the last part ends: after the last numbered chapter when chapters are
 * numbered, else before the run of indexes, notes and the like at the end.
 */
function lastChapterIndex(rows: readonly Section[]): number {
  const numbered = rows.flatMap((row, i) => (row.ordinal && !isPart(row) && !/^(?:appendix|附[錄录]|番外)$/u.test(row.ordinal.keyword) ? [i] : []));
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
  const pageName = chinesePageNames(bookTitle, headings.values());
  // A page that prints its own name keeps it, in whatever language.
  const isUnprinted = (heading?: ChapterHeading) => heading?.name === undefined && !heading?.ordinal;
  if (publisher.length > 0) {
    if (pageName) {
      for (const [href, heading] of headings) {
        if (heading.kind === 'matter' && isUnprinted(heading)) headings.set(href, { ...heading, title: pageName(heading.title) });
      }
    }
    return repairTocLabels(publisher, [], headings, bookTitle);
  }
  const rows = listedSections(readSections(spine, headings, bookTitle));
  // Nothing readable at all: one row per file still lets the reader move about.
  if (rows.length === 0) return spine.syntheticToc;
  const toc = nestUnderParts(rows);
  if (!pageName) return toc;
  const rename = (items: NavigationItem[]): NavigationItem[] =>
    items.map((item) => ({
      ...item,
      label: headings.get(item.href)?.name === item.label ? item.label : pageName(item.label),
      ...(item.subitems ? { subitems: rename(item.subitems) } : {}),
    }));
  return rename(toc);
}
