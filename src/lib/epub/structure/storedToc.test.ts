import { describe, expect, it } from 'vitest';
import type { NavigationItem } from '~types/book';
import { headingOfTitle, type ChapterHeading } from './headings';
import { buildStoredToc, type RenderedSpine } from './storedToc';

type Row = [href: string, title: string, characters: number, heading?: Partial<ChapterHeading>];

/** A rendered spine; the heading is read from the title where a row does not give it. */
function spine(...rows: Row[]): RenderedSpine {
  const headingOf = ([, title, characters, heading]: Row): ChapterHeading => ({
    ...(characters === 0 && title.startsWith('Section ') ? { kind: 'none', title } : headingOfTitle(title)),
    ...heading,
  });
  return {
    syntheticToc: rows.map(([href, label], i) => ({ id: `syn-toc-${i}`, href, label })),
    sections: rows.map(([href, , characterCount]) => ({ sectionId: href, characterCount })),
    chapterTitles: new Map(rows.map((row) => [row[0], headingOf(row)])),
  };
}

type Outline = (string | [string, Outline])[];
const outline = (items: NavigationItem[]): Outline =>
  items.map((item) => (item.subitems ? [item.label, outline(item.subitems)] : item.label));
const flat = (items: NavigationItem[]): NavigationItem[] => items.flatMap((item) => [item, ...flat(item.subitems ?? [])]);

describe('buildStoredToc for a book without a TOC', () => {
  it('nests chapters under their part and keeps front and back matter outside', () => {
    const toc = buildStoredToc(
      [],
      spine(
        ['cover.xhtml', 'Cover', 0],
        ['copy.xhtml', 'Copyright', 900],
        ['p1.xhtml', 'Part One: The Shore', 30],
        ['c1.xhtml', '1. Salt', 9000],
        ['c2.xhtml', '2. Sand', 9000],
        ['p2.xhtml', 'Part Two: The Hills', 30],
        ['c3.xhtml', '3. Stone', 9000],
        ['end.xhtml', 'Epilogue', 4000],
        ['notes.xhtml', 'Notes', 8000],
      ),
    );
    expect(outline(toc)).toEqual([
      'Cover',
      'Copyright',
      ['Part One: The Shore', ['1. Salt', '2. Sand']],
      ['Part Two: The Hills', ['3. Stone']],
      'Epilogue',
      'Notes',
    ]);
    expect(toc[2].subitems![0]).toMatchObject({ href: 'c1.xhtml', parent: toc[2].id });
  });

  it('nests parts inside books', () => {
    const toc = buildStoredToc(
      [],
      spine(
        ['b1.xhtml', 'Book One', 20],
        ['p1.xhtml', 'Part I', 20],
        ['c1.xhtml', 'Chapter 1', 9000],
        ['b2.xhtml', 'Book Two', 20],
        ['p2.xhtml', 'Part I', 20],
        ['c2.xhtml', 'Chapter 2', 9000],
      ),
    );
    expect(outline(toc)).toEqual([
      ['Book One', [['Part I', ['Chapter 1']]]],
      ['Book Two', [['Part I', ['Chapter 2']]]],
    ]);
  });

  it('does not nest the whole book under the series number on its title page', () => {
    const toc = buildStoredToc(
      [],
      spine(
        ['title.xhtml', 'Book Five: The Saga', 60],
        ['copy.xhtml', 'Copyright', 900],
        ['toc.xhtml', 'Contents', 500],
        ['c1.xhtml', '1. Salt', 9000],
        ['c2.xhtml', '2. Sand', 9000],
      ),
    );
    expect(toc.every((item) => !item.subitems)).toBe(true);
  });

  it('folds the untitled files of a chapter into its first, in a book that titles its chapters', () => {
    const toc = buildStoredToc(
      [],
      spine(
        ['c1.xhtml', '1. Salt', 9000],
        ['c1b.xhtml', '“After the plate the text goes on…”', 6000],
        ['plate.xhtml', 'Section 3', 0],
        ['c2.xhtml', '2. Sand', 9000],
      ),
    );
    expect(toc.map((item) => [item.label, item.href])).toEqual([
      ['1. Salt', 'c1.xhtml'],
      ['2. Sand', 'c2.xhtml'],
    ]);
  });

  it('keeps the chapters of a book that never titles them', () => {
    const rows = [1, 2, 3, 4].map((n): Row => [`c${n}.xhtml`, `“Opening words of number ${n}…”`, 9000]);
    expect(buildStoredToc([], spine(...rows))).toHaveLength(4);
  });

  it('names the page that shows only the book’s name', () => {
    const toc = buildStoredToc(
      [],
      spine(['h.xhtml', 'The Book of Roads', 17], ['t.xhtml', 'The Book of Roads', 80], ['c1.xhtml', 'Chapter 1: Salt', 9000]),
      'The Book of Roads',
    );
    expect(toc.map((item) => item.label)).toEqual(['Title Page', 'Chapter 1: Salt']);
  });

  it('names a page without a heading after its file', () => {
    const toc = buildStoredToc(
      [],
      spine(
        ['Text/9780000000000_epub_tp_r1.xhtml', 'Section 1', 0],
        ['Text/9780000000000_epub_ded_r1.xhtml', '“To M…”', 5],
        ['Text/c1.xhtml', '1. Salt', 9000],
        ['Text/9780000000000_epub_ata_r1.xhtml', '“Ann Example was born by the sea…”', 700],
      ),
    );
    expect(toc.map((item) => item.label)).toEqual(['Title Page', 'Dedication', '1. Salt', 'About the Author']);
  });

  it('tells chapters from opening words by the kind of title, not by its punctuation', () => {
    const quoted = '“If Only …”';
    const toc = buildStoredToc(
      [],
      spine(
        ['c1.xhtml', '1. The Mill', 9000],
        ['c2.xhtml', quoted, 9000, { kind: 'heading', name: quoted }],
        ['c3.xhtml', 'To Be Continued...', 9000],
        ['c3b.xhtml', '“The road ran on past…”', 9000],
        ['c4.xhtml', '4. The Weir', 9000],
      ),
    );
    expect(toc.map((item) => item.label)).toEqual(['1. The Mill', quoted, 'To Be Continued...', '4. The Weir']);
  });

  it('reads the kind of a title back from the label where extraction did not record it', () => {
    const { syntheticToc, sections } = spine(
      ['c1.xhtml', '1. The Mill', 9000],
      ['c1b.xhtml', '“The road ran on past…”', 9000],
      ['c2.xhtml', '2. The Weir', 9000],
    );
    expect(buildStoredToc([], { syntheticToc, sections }).map((item) => item.label)).toEqual(['1. The Mill', '2. The Weir']);
  });

  it('falls back to one row per file when nothing can be read', () => {
    const blank = spine(['a.xhtml', 'Section 1', 0], ['b.xhtml', 'Section 2', 0]);
    expect(buildStoredToc([], blank)).toEqual(blank.syntheticToc);
  });
});

describe('buildStoredToc for a book with a TOC', () => {
  it('repairs its labels and changes neither its rows nor their order', () => {
    const toc: NavigationItem[] = [
      { id: 'p', href: 'p.xhtml', label: 'Part One', subitems: [{ id: 'a', href: 'c1.xhtml', label: 'Chapter 1' }] },
      { id: 'b', href: 'c3.xhtml', label: 'The Weir' },
    ];
    const rows = spine(
      ['p.xhtml', 'Part One: The Shore', 40],
      ['c1.xhtml', 'Chapter 1: Salt', 5000],
      ['c2.xhtml', 'Chapter 2: Sand', 5000],
      ['c3.xhtml', 'Chapter 3: Stone', 5000],
    );
    expect(outline(buildStoredToc(toc, rows))).toEqual([['Part One: The Shore', ['Chapter 1: Salt']], 'The Weir']);
    expect(flat(buildStoredToc(toc, rows)).map((item) => item.href)).toEqual(['p.xhtml', 'c1.xhtml', 'c3.xhtml']);
  });
});

describe('regression: chapters lost from a book without a TOC', () => {
  it('keeps a chapter whose number repeats under another name, or after a Roman part number', () => {
    const labels = (...rows: Row[]) => flat(buildStoredToc([], spine(...rows))).map((item) => item.label);
    expect(
      labels(
        ['b.xhtml', 'Book One', 40],
        ['c1.xhtml', 'Chapter 1: Rain', 9000],
        ['c2.xhtml', 'Chapter 1: Snow', 9000],
        ['c3.xhtml', 'Chapter 2: Sun', 9000],
      ),
    ).toEqual(['Book One', 'Chapter 1: Rain', 'Chapter 1: Snow', 'Chapter 2: Sun']);
    const chapters: Row[] = [['c1.xhtml', '1. The Mill', 9000], ['c2.xhtml', '2. The Weir', 9000]];
    expect(labels(['p.xhtml', 'I. The Shore', 300], ...chapters)).toEqual(['I. The Shore', '1. The Mill', '2. The Weir']);
    // A bare "I" is a part page too, not the stub of chapter 1.
    expect(labels(['p.xhtml', 'I', 10], ...chapters)).toEqual(['I', '1. The Mill', '2. The Weir']);
  });

  it('keeps the poem or story a collection is named after', () => {
    const labels = (...rows: Row[]) => buildStoredToc([], spine(...rows), 'The Long Road').map((item) => item.label);
    expect(
      labels(['t.xhtml', 'The Long Road', 40], ['a.xhtml', 'Rain', 900], ['b.xhtml', 'The Long Road', 900], ['c.xhtml', 'Snow', 900]),
    ).toEqual(['Title Page', 'Rain', 'The Long Road', 'Snow']);
    expect(labels(['a.xhtml', 'Rain', 9000], ['b.xhtml', 'The Long Road', 1900], ['c.xhtml', 'Snow', 9000])).toEqual([
      'Rain',
      'The Long Road',
      'Snow',
    ]);
  });
});

describe('regression: "Section 1" may be a piece of a chapter', () => {
  it('does not nest the next chapter under the sections of the one before it', () => {
    const toc = buildStoredToc(
      [],
      spine(
        ['1.xhtml', 'Chapter 1', 5000],
        ['1a.xhtml', 'Section 1: A', 5000],
        ['1b.xhtml', 'Section 2: B', 5000],
        ['2.xhtml', 'Chapter 2', 5000],
        ['2a.xhtml', 'Section 1: C', 5000],
        ['3.xhtml', 'Chapter 3', 5000],
      ),
    );
    expect(toc.every((item) => !item.subitems)).toBe(true);
  });

});

describe('regression: rows a plain book would have had', () => {
  const labels = (bookTitle: string, ...rows: Row[]) => flat(buildStoredToc([], spine(...rows), bookTitle)).map((item) => item.label);

  it('keeps the names of a novel told by two people in turn', () => {
    const titles = [1, 2, 3, 4, 5, 6, 7].map((n) => `Chapter ${n}: ${n % 2 ? 'Anna' : 'Ben'}`);
    expect(labels('The Mill', ...titles.map((title, i): Row => [`c${i}.xhtml`, title, 9000]))).toEqual(titles);
  });

  it('keeps the poem a collection is named after, however short', () => {
    expect(
      labels('The Long Road', ['t.xhtml', 'The Long Road', 60], ['a.xhtml', 'Rain', 200], ['b.xhtml', 'The Long Road', 250], ['c.xhtml', 'Snow', 200]),
    ).toEqual(['Title Page', 'Rain', 'The Long Road', 'Snow']);
  });

  it('gives a book one title page and one dedication', () => {
    expect(
      labels('The Mill', ['t.xhtml', 'The Mill', 60], ['d.xhtml', 'Dedication', 60], ['c.xhtml', '1. Rain', 9000], ['x.xhtml', 'Dedication', 700]),
    ).toEqual(['Title Page', 'Dedication', '1. Rain']);
  });

  it('keeps the last chapter in its part though its title says "about the"', () => {
    const toc = buildStoredToc(
      [],
      spine(
        ['p.xhtml', 'Part One', 40],
        ['a.xhtml', 'Rain', 9000],
        ['b.xhtml', 'All About the Coast', 9000],
        ['z.xhtml', 'About the Author', 900],
      ),
    );
    expect(outline(toc)).toEqual([['Part One', ['Rain', 'All About the Coast']], 'About the Author']);
  });
});

describe('regression: back matter of a Chinese book', () => {
  it('keeps the afterword and the appendix out of the last part', () => {
    const toc = buildStoredToc(
      [],
      spine(
        ['p1.xhtml', '第一部 春', 30],
        ['a.xhtml', '雨夜', 9000],
        ['p2.xhtml', '第二部 秋', 30],
        ['b.xhtml', '歸途', 9000],
        ['c.xhtml', '後記', 3000],
        ['d.xhtml', '附錄一 年表', 3000],
      ),
    );
    expect(outline(toc)).toEqual([['第一部 春', ['雨夜']], ['第二部 秋', ['歸途']], '後記', '附錄一 年表']);
  });
});

describe('regression: Chinese parts inside parts', () => {
  it('nests 卷 under 部 and 篇 under 卷', () => {
    const toc = buildStoredToc(
      [],
      spine(
        ['b1.xhtml', '第一部 春', 30],
        ['v1.xhtml', '卷一', 30],
        ['s1.xhtml', '上篇', 30],
        ['c1.xhtml', '第一章 雨夜', 9000],
        ['v2.xhtml', '卷二', 30],
        ['c2.xhtml', '第二章 歸途', 9000],
        ['b2.xhtml', '第二部 秋', 30],
        ['c3.xhtml', '第三章 遠行', 9000],
      ),
    );
    expect(outline(toc)).toEqual([
      ['第一部 春', [['卷一', [['上篇', ['第一章 雨夜']]]], ['卷二', ['第二章 歸途']]]],
      ['第二部 秋', ['第三章 遠行']],
    ]);
  });
});

describe('regression: page names in a Chinese book', () => {
  const matter = (title: string): Partial<ChapterHeading> => ({ kind: 'matter', title, name: undefined });

  it('names unlabelled pages in the script of the book', () => {
    const build = (chapter: string, next: string) =>
      outline(buildStoredToc([], spine(
        ['cover.xhtml', 'Cover', 0, matter('Cover')],
        ['c.xhtml', 'Copyright', 900, matter('Copyright')],
        ['d.xhtml', 'Dedication', 20, matter('Dedication')],
        ['1.xhtml', chapter, 9000],
        ['2.xhtml', next, 9000],
      )));
    expect(build('第一章 归来', '第二章 远行')).toEqual(['封面', '版权页', '献词', '第一章 归来', '第二章 远行']);
    expect(build('第一章 歸來', '第二章 遠行')).toEqual(['封面', '版權頁', '獻詞', '第一章 歸來', '第二章 遠行']);
    expect(build('第一章 はじまり', '第二章 遠行')[0]).toBe('Cover');
    expect(build('Chapter 1: Rain', 'Chapter 2: 遠行 and I')[0]).toBe('Cover');
  });

  it('gives a junk label of the publisher the Chinese name, and keeps one that is printed', () => {
    const items: NavigationItem[] = [
      { id: '1', href: 'c.xhtml', label: 'c.xhtml' },
      { id: '2', href: 'n.xhtml', label: 'n.xhtml' },
      { id: '3', href: '1.xhtml', label: '第一章 歸來' },
    ];
    const toc = buildStoredToc(items, spine(
      ['c.xhtml', 'Copyright', 900, matter('Copyright')],
      ['n.xhtml', 'Notes', 900],
      ['1.xhtml', '第一章 歸來', 9000],
      ['2.xhtml', '第二章 遠行', 9000],
    ));
    expect(outline(toc)).toEqual(['版權頁', 'Notes', '第一章 歸來']);
  });
});

describe('regression: a chapter whose title only begins like 跋', () => {
  it('stays in its part', () => {
    const toc = buildStoredToc([], spine(['p1.xhtml', '第一部 春', 30], ['a.xhtml', '雨夜', 9000], ['b.xhtml', '跋涉', 9000]));
    expect(outline(toc)).toEqual([['第一部 春', ['雨夜', '跋涉']]]);
  });
});
