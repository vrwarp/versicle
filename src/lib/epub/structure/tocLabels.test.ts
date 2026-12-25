import { describe, it, expect } from 'vitest';
import type { NavigationItem } from '~types/book';
import { headingOfTitle, type ChapterHeading } from './headings';
import { chooseTocSource, isLowQualityLabel, junkLabelRate, repairTocLabels, tocDepth } from './tocLabels';

/** What each page calls itself, from `[href, title]` rows. */
const headingsOf = (rows: readonly (readonly [string, string])[]): Map<string, ChapterHeading> =>
  new Map(rows.map(([href, title]) => [href, headingOfTitle(title)]));

describe('isLowQualityLabel', () => {
  it.each([
    '',
    '   ',
    '*FIX_When the River Rises.000001.int',
    'Untitled',
    'ch01.xhtml',
    'part0003_split_001.html',
    'Chapter 7',
    'chapter 7.',
    'Ch. 12',
    'CHAPTER XII',
    'Part II',
    'Part One',
    'CHAPTER TWENTY-ONE',
    '第三章',
    '7',
    'XIV',
    '---',
  ])('junk: %j', (label) => {
    expect(isLowQualityLabel(label)).toBe(true);
  });

  it.each([
    'Chapter 1 How the Mill Was Built',
    'Part One: The Shore',
    'Epilogue',
    'Mix', // a word made of roman-numeral letters is still a word
    'I, Robot',
    'The Middle',
  ])('fine: %j', (label) => {
    expect(isLowQualityLabel(label)).toBe(false);
  });
});

describe('repairTocLabels', () => {
  const toc: NavigationItem[] = [
    { id: '1', href: 'a.xhtml', label: 'Chapter 1' },
    { id: '2', href: 'b.xhtml#x', label: 'Chapter 2' },
    { id: '3', href: 'c.xhtml', label: 'Chapter 3' },
    { id: '4', href: 'd.xhtml', label: 'Real Title' },
  ];

  it('replaces junk labels from another source with the same target', () => {
    const out = repairTocLabels(toc, [
      [
        { id: 'n1', href: 'a.xhtml', label: 'The Beginning' },
        { id: 'n2', href: 'b.xhtml#x', label: 'The Middle' },
        { id: 'n4', href: 'd.xhtml', label: 'Other Title' },
      ],
    ]);
    expect(out.map((i) => i.label)).toEqual(['The Beginning', 'The Middle', 'Chapter 3', 'Real Title']);
  });

  it('uses what the page calls itself last, never its opening words or a bare number', () => {
    const headings = headingsOf([
      ['c.xhtml', 'The Long Road'],
      ['a.xhtml', '“It was late and the rain fell in torrents…”'],
      ['d.xhtml', 'Chapter 4'],
    ]);
    const out = repairTocLabels(toc, [], headings);
    expect(out.map((i) => i.label)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3: The Long Road', 'Real Title']);
  });

  it('never takes a fragment entry’s label from a different anchor of the same file', () => {
    const out = repairTocLabels(toc, [[{ id: 'n', href: 'b.xhtml', label: 'Whole File' }]]);
    expect(out[1].label).toBe('Chapter 2');
  });

  it('never lends a grouping entry\u2019s label to the child whose href it borrowed', () => {
    // Nav: <span>Part One</span> groups "Chapter 1"; resolution gives the
    // group its first child's href, so both point at a.xhtml.
    const nav: NavigationItem[] = [
      { id: '', href: 'a.xhtml', label: 'Part One', subitems: [{ id: 'a', href: 'a.xhtml', label: 'Chapter 1' }] },
    ];
    const stored: NavigationItem[] = [
      { id: 'nav-0', href: 'a.xhtml', label: 'Part One', subitems: [{ id: 'a', href: 'a.xhtml', label: 'The Beginning' }] },
    ];
    expect(repairTocLabels(nav, [stored])[0].subitems?.[0].label).toBe('The Beginning');
    // Same outcome when ids differ: leaves are matched before groups.
    const renamed = [{ ...stored[0], subitems: [{ id: 'x', href: 'a.xhtml', label: 'The Beginning' }] }];
    expect(repairTocLabels(nav, [renamed])[0].subitems?.[0].label).toBe('The Beginning');
  });

  it('treats an all-identical tree as junk and ignores junk alternatives', () => {
    const fix = [1, 2, 3].map((n) => ({ id: `${n}`, href: `${n}.xhtml`, label: 'Same' }));
    expect(junkLabelRate(fix)).toBe(1);
    const out = repairTocLabels(toc, [fix]);
    expect(out).toEqual(toc);
  });
});

describe('chooseTocSource', () => {
  const good = (prefix: string, n: number): NavigationItem[] =>
    Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, href: `c${i}.xhtml`, label: `Title ${prefix}${i}` }));

  it('keeps the nav when it is as good as the NCX', () => {
    expect(chooseTocSource([{ kind: 'nav', items: good('n', 3) }, { kind: 'ncx', items: good('x', 3) }]).source).toBe(
      'nav',
    );
  });

  it('T8: falls back to the NCX when the nav is empty', () => {
    expect(chooseTocSource([{ kind: 'nav', items: [] }, { kind: 'ncx', items: good('x', 2) }]).source).toBe('ncx');
  });

  it('switches when the NCX reaches more of the spine', () => {
    expect(chooseTocSource([{ kind: 'nav', items: good('n', 2) }, { kind: 'ncx', items: good('x', 5) }]).source).toBe(
      'ncx',
    );
  });

  it('keeps a nav with a few dead links over a flatter NCX', () => {
    const nav = [...good('n', 3), { id: 'dead', href: 'gone.xhtml', label: 'Gone', unresolved: true }];
    expect(chooseTocSource([{ kind: 'nav', items: nav }, { kind: 'ncx', items: good('x', 3) }]).source).toBe('nav');
  });

  it('switches away from a mostly broken nav', () => {
    const nav = good('n', 3).map((i, k) => (k > 0 ? { ...i, unresolved: true } : i));
    expect(chooseTocSource([{ kind: 'nav', items: nav }, { kind: 'ncx', items: good('x', 1) }]).source).toBe('ncx');
  });

  it('T7: merges good nav labels onto junk NCX labels and reports the repair', () => {
    const ncx = [0, 1, 2, 3].map((i) => ({ id: `x${i}`, href: `c${i}.xhtml`, label: '*FIX_Book.1.int' }));
    const nav = good('n', 2);
    const choice = chooseTocSource([{ kind: 'nav', items: nav }, { kind: 'ncx', items: ncx }]);
    // NCX reaches more of the spine, so it supplies the structure…
    expect(choice.source).toBe('ncx');
    // …and the nav supplies the labels it has.
    expect(choice.toc.map((i) => i.label)).toEqual(['Title n0', 'Title n1', '*FIX_Book.1.int', '*FIX_Book.1.int']);
    expect(choice.junkRateBefore).toBe(1);
    expect(choice.junkRateAfter).toBeCloseTo(0.5);
  });

  it('returns an empty choice when no source has entries', () => {
    expect(chooseTocSource([{ kind: 'nav', items: [] }])).toMatchObject({ toc: [], source: null });
  });
});

describe('regression: flat class-styled nav vs nested NCX (T11)', () => {
  // Same files, same headings: the nav lists them as siblings, the NCX as a tree.
  const flatNav: NavigationItem[] = [
    { id: 'a', href: 'c1.xhtml', label: 'One' },
    { id: 'b', href: 'c1.xhtml#s1', label: 'One, first section' },
    { id: 'c', href: 'c1.xhtml#s2', label: 'One, second section' },
    { id: 'd', href: 'c2.xhtml', label: 'Two' },
    { id: 'e', href: 'c2.xhtml#s3', label: 'Two, only section' },
  ];
  const nestedNcx: NavigationItem[] = [
    {
      id: 'x1',
      href: 'c1.xhtml',
      label: 'One',
      subitems: [
        { id: 'x2', href: 'c1.xhtml#s1', label: 'One, first section' },
        { id: 'x3', href: 'c1.xhtml#s2', label: 'One, second section' },
      ],
    },
    { id: 'x4', href: 'c2.xhtml', label: 'Two', subitems: [{ id: 'x5', href: 'c2.xhtml#s3', label: 'Two, only section' }] },
  ];

  it('hands the TOC to the NCX when the nav is flat and the NCX is a real tree', () => {
    expect(tocDepth(flatNav)).toBe(1);
    expect(tocDepth(nestedNcx)).toBe(2);
    expect(chooseTocSource([{ kind: 'nav', items: flatNav }, { kind: 'ncx', items: nestedNcx }]).source).toBe('ncx');
  });

  it('keeps a flat nav that lists far more than a nested NCX', () => {
    const chaptersOnly: NavigationItem[] = [
      { id: 'x1', href: 'c1.xhtml', label: 'One', subitems: [{ id: 'x2', href: 'c2.xhtml', label: 'Two' }] },
    ];
    expect(chooseTocSource([{ kind: 'nav', items: flatNav }, { kind: 'ncx', items: chaptersOnly }]).source).toBe('nav');
  });

  it('keeps a nested nav over a nested NCX', () => {
    expect(chooseTocSource([{ kind: 'nav', items: nestedNcx }, { kind: 'ncx', items: nestedNcx }]).source).toBe('nav');
  });
});

describe('regression: label repair never duplicates a neighbour into the same file', () => {
  // The nav spells a part as three rows into one file; the bare numeral is junk.
  const nav: NavigationItem[] = [
    { id: 'p', href: 'part1.html', label: 'I' },
    { id: 'q', href: 'part1.html#ptr1', label: 'Series subtitle' },
    { id: 'r', href: 'part1.html#ptr2', label: 'Part 1: Belief' },
    { id: 's', href: 'chap01.html', label: 'Chapter 1' },
  ];
  const ncx: NavigationItem[] = [
    { id: 'n1', href: 'part1.html#ptr2', label: 'Part 1: Belief' },
    { id: 'n2', href: 'chap01.html', label: 'First Things' },
  ];

  it('keeps the junk label rather than repeating the label two rows below', () => {
    expect(repairTocLabels(nav, [ncx]).map((i) => i.label)).toEqual([
      'I',
      'Series subtitle',
      'Part 1: Belief',
      'First Things',
    ]);
  });

  it('trusts an exact-anchor match even when a sibling shows the same label', () => {
    const sameLabels: NavigationItem[] = [
      { id: 'a', href: 'chap03.html#chp12', label: 'Chapter 7' },
      { id: 'b', href: 'chap03.html#chp17', label: 'A Bridge in Winter' },
    ];
    const out = repairTocLabels(sameLabels, [[{ id: 'n', href: 'chap03.html#chp12', label: 'A Bridge in Winter' }]]);
    expect(out.map((i) => i.label)).toEqual(['A Bridge in Winter', 'A Bridge in Winter']);
  });

  it('still repairs two junk entries into one file with the same real title', () => {
    // Only a label the publisher wrote blocks the borrow (the all-`*FIX_`
    // NCX keeps getting every label the nav has).
    const twoJunk: NavigationItem[] = [
      { id: 'a', href: 'c.xhtml', label: 'Chapter 3' },
      { id: 'b', href: 'c.xhtml', label: '3' },
    ];
    const out = repairTocLabels(twoJunk, [[{ id: 'n', href: 'c.xhtml', label: 'The Long Road' }]]);
    expect(out.map((i) => i.label)).toEqual(['The Long Road', 'The Long Road']);
  });
});

describe('regression: numbers written as words and entries that point into a file', () => {
  const titles = headingsOf([
    ['c1.xhtml', 'CHAPTER ONE: THE HARBOUR'],
    ['c2.xhtml', 'Two: The Mill'],
    ['c3.xhtml', 'Chapter 4: The Ford'],
  ]);

  it('gives an anchored entry the file’s heading only when it carries the same number', () => {
    const toc: NavigationItem[] = [
      { id: 'a', href: 'c1.xhtml#start', label: 'Chapter One' },
      { id: 'b', href: 'c2.xhtml#start', label: 'Chapter 2' },
      { id: 'c', href: 'c3.xhtml#start', label: 'Chapter 3' },
    ];
    expect(repairTocLabels(toc, [], titles).map((i) => i.label)).toEqual([
      'CHAPTER ONE: THE HARBOUR',
      'Two: The Mill',
      'Chapter 3',
    ]);
  });

  it('believes the page where the TOC counts something else, but not for an anchor inside it', () => {
    expect(repairTocLabels([{ id: 'c', href: 'c3.xhtml', label: 'Chapter 3' }], [], titles)[0].label).toBe('Chapter 4: The Ford');
  });

  it('never gives a group the title of the chapter whose page it borrowed', () => {
    const toc: NavigationItem[] = [
      { id: 'p', href: 'c1.xhtml', label: 'Part One', subitems: [{ id: 'a', href: 'c1.xhtml', label: 'Chapter One' }] },
    ];
    const [part] = repairTocLabels(toc, [], titles);
    expect(part.label).toBe('Part One');
    expect(part.subitems?.[0].label).toBe('CHAPTER ONE: THE HARBOUR');
  });
});

describe('regression: derived titles that are not titles', () => {
  const numbered: NavigationItem[] = [1, 2, 3].map((n) => ({ id: `${n}`, href: `c${n}.xhtml`, label: `Chapter ${n}` }));
  const labels = (titles: [string, string][], toc = numbered, bookTitle?: string) =>
    repairTocLabels(toc, [], headingsOf(titles), bookTitle).map((i) => i.label);
  const one = (label: string, title: string, bookTitle?: string) =>
    labels([['c.xhtml', title]], [{ id: 'c', href: 'c.xhtml', label }], bookTitle)[0];

  it('keeps "Chapter N" for a novel whose chapters have no titles', () => {
    expect(labels([['c1.xhtml', '1'], ['c2.xhtml', '“It was late…”'], ['c3.xhtml', 'Three']])).toEqual([
      'Chapter 1',
      'Chapter 2',
      'Chapter 3',
    ]);
  });

  it('ignores a running head, whole or under the number', () => {
    expect(labels([1, 2, 3].map((n) => [`c${n}.xhtml`, 'The Book of Roads']))).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3']);
    expect(labels([1, 2, 3].map((n) => [`c${n}.xhtml`, `${n}. The Book of Roads`]))).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3']);
  });

  it('gives a label that says nothing whatever the page offers', () => {
    const toc: NavigationItem[] = [
      { id: 'a', href: 'c1.xhtml', label: '.' },
      { id: 'b', href: 'c2.xhtml', label: 'ch02.xhtml' },
    ];
    expect(labels([['c1.xhtml', '“It was late…”'], ['c2.xhtml', 'Dedication']], toc)).toEqual(['“It was late…”', 'Dedication']);
  });

  it('leaves "Contents" alone', () => {
    expect(isLowQualityLabel('Contents')).toBe(false);
  });

  it.each([
    ['2', '第二章 遠行', '第二章 遠行'],
    ['Chapter 12', '第十二章 遠行', '第十二章 遠行'],
    ['5', 'Lesson 5: The Mill', 'Lesson 5: The Mill'],
    ['II', 'Part II: The Mill', 'Part II: The Mill'],
  ])('knows the number of %j in %j', (label, title, repaired) => {
    expect(one(label, title)).toBe(repaired);
  });

  it('does not take "Chapter 5" for "Part 5", nor "I" for the file’s own "Lesson One"', () => {
    expect(one('Chapter 5', 'Part 5: The Mill')).toBe('Chapter 5');
    expect(one('1', 'Part One: The Mill')).toBe('1');
    const toc: NavigationItem[] = [{ id: 'a', href: 'c.xhtml#s1', label: 'I' }];
    expect(labels([['c.xhtml', 'Lesson One: The Mill']], toc)).toEqual(['I']);
  });

  it.each([
    ['Day One', 'London, 1914', 'Day One: London, 1914'],
    ['Ten', 'The Tenth Man', 'Ten: The Tenth Man'],
    ['Chapter 7', 'Rain', 'Chapter 7: Rain'],
    ['7', '7 Forgotten Ruins', '7 Forgotten Ruins'],
  ])('keeps the number of %j when the page shows only %j', (label, title, repaired) => {
    expect(one(label, title)).toBe(repaired);
  });

  it('refuses a page that shows only the book’s title, unless it is the title of that one chapter', () => {
    expect(one('Chapter 1', 'The Book of Roads', 'The Book of Roads')).toBe('Chapter 1');
    expect(one('Chapter 1', 'Chapter 1: The Book of Roads', 'The Book of Roads')).toBe('Chapter 1: The Book of Roads');
  });

  it('refuses a page name it had to guess, and a heading too long to stand without its number', () => {
    const guessed = new Map<string, ChapterHeading>([['c.xhtml', { kind: 'matter', title: 'Dedication' }]]);
    expect(repairTocLabels([{ id: 'c', href: 'c.xhtml', label: 'Chapter 7' }], [], guessed)[0].label).toBe('Chapter 7');
    expect(one('Chapter 7', 'Dedication')).toBe('Dedication');
    expect(one('Chapter 7', `In which ${'the company goes on and '.repeat(6)}rests`)).toBe('Chapter 7');
  });

  it('goes by what kind of title it is, not by its punctuation', () => {
    const toc: NavigationItem[] = [{ id: 'c', href: 'c.xhtml', label: 'Chapter 7' }];
    const repaired = (heading: ChapterHeading) => repairTocLabels(toc, [], new Map([['c.xhtml', heading]]))[0].label;
    expect(repaired({ kind: 'heading', title: '“If Only …”', name: '“If Only …”' })).toBe('Chapter 7: “If Only …”');
    expect(repaired({ kind: 'opening', title: '“If only it had rained…”' })).toBe('Chapter 7');
  });
});

describe('regression: labels that contradict the page', () => {
  const toc = (...labels: string[]): NavigationItem[] => labels.map((label, i) => ({ id: `${i}`, href: `c${i}.xhtml`, label }));
  const repaired = (labels: string[], titles: string[], bookTitle?: string) =>
    repairTocLabels(toc(...labels), [], headingsOf(titles.map((title, i) => [`c${i}.xhtml`, title])), bookTitle).map((i) => i.label);

  it('never shows two numbers: the printed heading wins over a count of files', () => {
    expect(repaired(['Chapter 1', 'Chapter 2', 'Chapter 3', '7'], ['Prologue', '1 Rain', '2 Snow', '8 Forgotten Ruins'])).toEqual([
      'Prologue',
      '1 Rain',
      '2 Snow',
      '8 Forgotten Ruins',
    ]);
    expect(repaired(['Chapter 2', 'Chapter 3'], ['1. Rain', 'Two: Snow'])).toEqual(['1. Rain', 'Two: Snow']);
    expect(repaired(['Chapter 1'], ['Introduction: Why Trees Lean'])).toEqual(['Introduction: Why Trees Lean']);
  });

  it('keeps the names of a novel told by two people in turn', () => {
    const numbers = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'].map((n) => `Chapter ${n}`);
    const titles = numbers.map((number, i) => `${number}: ${i % 2 ? 'Ben' : 'Anna'}`);
    expect(repaired(numbers, titles, 'The Mill')).toEqual(titles);
  });

  it('names no chapter after the series printed on every page, nor any other after a misprint of it', () => {
    const titles = ['River Chronicles', 'River Chronicles', 'River Chornicles', 'River Chronicles', 'Epilogue'];
    const numbers = ['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4', 'Chapter 5'];
    expect(repaired(numbers, titles)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4', 'Epilogue']);
  });

  it('names either all or none of the chapters headed by whoever tells them', () => {
    const numbers = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `Chapter ${n}`);
    expect(repaired(numbers, ['Anna', 'Ben', 'Anna', 'Ben', 'Cy', 'Ben', 'Anna', 'Ben', 'Anna'])).toEqual(numbers);
  });

  it('gives two numbers for one file its heading only when it is theirs', () => {
    const items = (file: string): NavigationItem[] => [
      { id: 'a', href: file, label: 'Chapter 1' },
      { id: 'b', href: file, label: 'Chapter 2' },
    ];
    const both = (title: string) => repairTocLabels(items('c.xhtml'), [], headingsOf([['c.xhtml', title]])).map((i) => i.label);
    expect(both('Chapter 1: Rain')).toEqual(['Chapter 1: Rain', 'Chapter 2']);
    expect(both('Rain')).toEqual(['Chapter 1', 'Chapter 2']);
  });

  it('leaves the letters of a glossary alone, also those that are Roman numerals', () => {
    const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
    const entries = letters.map((letter) => (letter === 'A' ? 'A' : `${letter}. ${letter}ulper`));
    expect(repaired(letters, entries)).toEqual(letters);
    expect(repaired(['I', 'V', 'X'], ['I. Rain', 'V. Snow', 'X. Fog'])).toEqual(['I. Rain', 'V. Snow', 'X. Fog']);
  });
});

describe('regression: a label that says nothing is worse than a number', () => {
  const numbered = ['Chapter One', 'Chapter Two', 'Chapter Three', 'Chapter Four', 'Chapter Five'];
  const book = (labels: readonly string[]): NavigationItem[] =>
    labels.map((label, i) => ({ id: `n${i}`, href: `c${i}.xhtml`, label }));
  const labelsOf = (toc: NavigationItem[]) => toc.map(({ label }) => label);
  const silent = [
    ['ch01.xhtml', 'ch02.xhtml', 'ch03.xhtml', 'ch04.xhtml', 'ch05.xhtml'],
    numbered.map(() => 'The Long Road'),
    numbered.map(() => 'Untitled'),
    numbered.map((_, i) => `*FIX_River.${i}.int`),
  ];

  it.each(silent)('takes the number the page prints: %s, …', (...labels) => {
    const pages = headingsOf(numbered.map((title, i) => [`c${i}.xhtml`, title]));
    expect(labelsOf(repairTocLabels(book(labels), [], pages, 'The Long Road'))).toEqual(numbered);
  });

  it.each(silent)('takes the number another source has: %s, …', (...labels) => {
    expect(labelsOf(repairTocLabels(book(labels), [book(numbered)]))).toEqual(numbered);
    const { toc } = chooseTocSource([{ kind: 'nav', items: book(labels) }, { kind: 'ncx', items: book(numbered) }]);
    expect(labelsOf(toc)).toEqual(numbered);
  });

  it('prefers a title to a number, wherever each comes from', () => {
    const pages = headingsOf([['c0.xhtml', 'Rain'], ['c1.xhtml', 'Chapter Two: Snow']]);
    const out = repairTocLabels(book(silent[0]), [book(numbered)], pages);
    expect(labelsOf(out)).toEqual(['Rain', 'Chapter Two: Snow', 'Chapter Three', 'Chapter Four', 'Chapter Five']);
  });

  it('never trades a number for a file name', () => {
    expect(labelsOf(repairTocLabels(book(numbered), [book(silent[0])]))).toEqual(numbered);
  });
});

describe('regression: a chapter title given to the numbered sections inside the chapter', () => {
  const sections = (file: string, first = '#s1') =>
    [first, '#s2', '#s3'].map((anchor, i) => ({ id: `${file}${i}`, href: `${file}${anchor}`, label: `${i + 1}` }));
  const labelsOf = (toc: NavigationItem[]): unknown[] =>
    toc.map(({ label, subitems }) => (subitems ? [label, labelsOf(subitems)] : label));

  it.each(['#s1', ''])('leaves the sections their numbers, the first at "%s"', (first) => {
    const toc = ['Chapter One', 'Chapter Two', 'Chapter Three'].map((label, i) => ({
      id: `${i}`, href: `c${i}.xhtml`, label, subitems: sections(`c${i}.xhtml`, first),
    }));
    const pages = headingsOf([
      ['c0.xhtml', 'Chapter One: Rain'], ['c1.xhtml', 'Chapter Two: Snow'], ['c2.xhtml', 'Chapter Three: Wind'],
    ]);
    expect(labelsOf(repairTocLabels(toc, [], pages))).toEqual([
      ['Chapter One: Rain', ['1', '2', '3']], ['Chapter Two: Snow', ['1', '2', '3']], ['Chapter Three: Wind', ['1', '2', '3']],
    ]);
    const unnumbered = headingsOf([['c0.xhtml', 'Rain'], ['c1.xhtml', 'Snow'], ['c2.xhtml', 'Wind']]);
    expect(labelsOf(repairTocLabels(toc, [], unnumbered))).toEqual([
      ['Chapter One: Rain', ['1', '2', '3']], ['Chapter Two: Snow', ['1', '2', '3']], ['Chapter Three: Wind', ['1', '2', '3']],
    ]);
  });

  it('also under a chapter that has its title already, however the page writes the number', () => {
    const pages = headingsOf([['c2.xhtml', '2. Snow']]);
    for (const label of ['Chapter 2: Snow', 'Chapter Two: Snowfall']) {
      const toc = [{ id: 'c', href: 'c2.xhtml', label, subitems: sections('c2.xhtml') }];
      expect(repairTocLabels(toc, [], pages)).toEqual(toc);
    }
    const flat = [{ id: 'c', href: 'c2.xhtml', label: 'Chapter Two: Snow' }, ...sections('c2.xhtml')];
    expect(repairTocLabels(flat, [], pages)).toEqual(flat);
  });

  it('a part on its first chapter’s page leaves the heading to the chapter', () => {
    const toc = (part: string, chapter: string): NavigationItem[] => [{
      id: 'p', href: 'c0.xhtml', label: part,
      subitems: [{ id: 'a', href: 'c0.xhtml', label: chapter }, { id: 'b', href: 'c1.xhtml', label: '2' }],
    }];
    for (const title of ['1. Rain', 'Rain']) {
      const pages = headingsOf([['c0.xhtml', title], ['c1.xhtml', '2. Snow']]);
      expect(labelsOf(repairTocLabels(toc('I', '1'), [], pages))).toEqual([['I', ['1. Rain', '2. Snow']]]);
      expect(labelsOf(repairTocLabels(toc('Part One', '1'), [], pages))).toEqual([['Part One', ['1. Rain', '2. Snow']]]);
    }
  });
});

describe('regression: the TOC lost its chapters to a stub, and their titles to a recurring page', () => {
  it('a three-line NCX does not replace a nav that lists every chapter', () => {
    const chapters = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((n, i) => ({ id: n, href: `c${i}.xhtml`, label: `Chapter ${n}` }));
    const cover = { id: 'cover', href: 'cover.xhtml', label: 'Cover' };
    const nav = [cover, ...chapters];
    const ncx = [cover, { id: 'start', href: 'c0.xhtml', label: 'Begin Reading' }];
    const choice = chooseTocSource([{ kind: 'nav', items: nav }, { kind: 'ncx', items: ncx }]);
    expect(choice.source).toBe('nav');
    expect(choice.toc).toHaveLength(7);
  });

  it('an NCX of the chapters does not replace a nav that also lists their sections', () => {
    const files = [0, 1, 2];
    const nav = files.flatMap((f) => [1, 2, 3].map((n) => ({ id: `${f}.${n}`, href: `c${f}.xhtml${n > 1 ? `#s${n}` : ''}`, label: `Chapter ${3 * f + n}` })));
    const ncx = ['Rain', 'Snow', 'Coast'].map((label, f) => ({ id: label, href: `c${f}.xhtml`, label }));
    const choice = chooseTocSource([{ kind: 'nav', items: nav }, { kind: 'ncx', items: ncx }]);
    expect(choice.source).toBe('nav');
    expect(choice.toc).toHaveLength(9);
  });

  it('a page the TOC lists after every chapter is not a running head', () => {
    const names = ['Rain', 'Snow', 'Coast', 'Wind'];
    const toc = names.flatMap((_, i) => [
      { id: `c${i}`, href: `c${i}.xhtml`, label: `Chapter ${i + 1}` },
      { id: `q${i}`, href: `q${i}.xhtml`, label: 'Discussion Questions' },
    ]);
    const pages = headingsOf(names.flatMap((name, i): [string, string][] => [[`c${i}.xhtml`, name], [`q${i}.xhtml`, 'Discussion Questions']]));
    expect(repairTocLabels(toc, [], pages).map(({ label }) => label).filter((label) => label !== 'Discussion Questions'))
      .toEqual(['Chapter 1: Rain', 'Chapter 2: Snow', 'Chapter 3: Coast', 'Chapter 4: Wind']);
  });

  it('nor is one that the TOC does not list', () => {
    const names = ['Rain', 'Snow', 'Coast', 'Wind'];
    const toc = names.map((_, i) => ({ id: `c${i}`, href: `c${i}.xhtml`, label: `Chapter ${i + 1}` }));
    const pages = headingsOf(names.flatMap((name, i): [string, string][] => [[`c${i}.xhtml`, name], [`q${i}.xhtml`, 'Exercises']]));
    expect(repairTocLabels(toc, [], pages).map(({ label }) => label))
      .toEqual(['Chapter 1: Rain', 'Chapter 2: Snow', 'Chapter 3: Coast', 'Chapter 4: Wind']);
  });

  it('an NCX without the parts does not replace a nav that has them', () => {
    const entry = (label: string, href: string, subitems?: NavigationItem[]): NavigationItem => ({ id: label, href, label, ...(subitems && { subitems }) });
    const chapters = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((n, i) => entry(`Chapter ${n}`, `c${i}.xhtml`));
    const prologue = entry('Prologue', 'p.xhtml');
    const nav = [prologue, entry('Part One', 'c0.xhtml', chapters.slice(0, 3)), entry('Part Two', 'c3.xhtml', chapters.slice(3))];
    const choice = chooseTocSource([{ kind: 'nav', items: nav }, { kind: 'ncx', items: [prologue, ...chapters] }]);
    expect(choice.source).toBe('nav');
    expect(choice.toc.map(({ label }) => label)).toEqual(['Prologue', 'Part One', 'Part Two']);
    // Flat, it still has no better label to offer.
    const flat = [prologue, entry('Part One', 'part1.xhtml'), ...chapters];
    expect(chooseTocSource([{ kind: 'nav', items: flat }, { kind: 'ncx', items: [prologue, ...chapters] }]).toc).toHaveLength(8);
  });

  it('an NCX with a few titles does replace a nav that says nothing', () => {
    const files = Array.from({ length: 9 }, (_, i) => `c${i}.xhtml`);
    const ncx = ['1. Rain', '2. Snow', '3. Coast'].map((label, i) => ({ id: label, href: files[3 * i], label }));
    for (const labelOf of [() => 'The Tide', (i: number) => `*FIX_Tide.${501 + i}.int`]) {
      const nav = files.map((href, i) => ({ id: href, href, label: labelOf(i) }));
      const choice = chooseTocSource([{ kind: 'nav', items: nav }, { kind: 'ncx', items: ncx }]);
      expect(choice.source).toBe('ncx');
      expect(choice.toc.map(({ label }) => label)).toEqual(['1. Rain', '2. Snow', '3. Coast']);
    }
  });
});

describe('regression: a part that opens the file of its first chapter', () => {
  const part = { id: 'p1', href: 'c1.xhtml', label: 'Part One' };
  const first = { id: 'c1', href: 'c1.xhtml#ch1', label: 'Chapter 1' };
  const second = { id: 'c2', href: 'c2.xhtml', label: 'Chapter 2' };
  const labels = (items: NavigationItem[]): string[] => items.flatMap(({ label, subitems }) => [label, ...labels(subitems ?? [])]);
  const trees = [[part, first, second], [{ ...part, subitems: [first, second] }]];

  it('is not named after that chapter', () => {
    const pages = headingsOf([['c1.xhtml', 'Rain'], ['c2.xhtml', 'Snow']]);
    for (const toc of trees) expect(labels(repairTocLabels(toc, [], pages))).toEqual(['Part One', 'Chapter 1', 'Chapter 2: Snow']);
    // Its own page may name it, and the page may say outright whose title it is.
    const alone = [part, { ...first, href: 'c1b.xhtml' }];
    expect(labels(repairTocLabels(alone, [], headingsOf([['c1.xhtml', 'The Shore']])))).toEqual(['Part One: The Shore', 'Chapter 1']);
    expect(labels(repairTocLabels(trees[0], [], headingsOf([['c1.xhtml', 'Part One: The Shore']])))[0]).toBe('Part One: The Shore');
  });

  it('nor takes the label another source has for the chapter', () => {
    for (const label of ['Chapter 1: Rain', 'Rain']) {
      const other = [{ id: 'x', href: 'c1.xhtml#ch1', label }];
      for (const toc of trees) expect(labels(repairTocLabels(toc, [other]))).toEqual(['Part One', label, 'Chapter 2']);
    }
    const same = [{ id: 'x', href: 'c1.xhtml#top', label: 'Part 1: The Shore' }];
    expect(labels(repairTocLabels([part, second], [same]))[0]).toBe('Part 1: The Shore');
  });

  it('nor is that chapter named after the part, where both have one address', () => {
    const chapters = [{ id: 'c1', href: 'c1.xhtml', label: 'Chapter One' }, { id: 'c2', href: 'c2.xhtml', label: 'Chapter Two' }];
    for (const label of ['Part One: The Shore', 'The Shore']) {
      const titled = { id: 'p1', href: 'c1.xhtml', label };
      // epub.js takes the address for the id of an entry that has none.
      for (const sameId of [false, true]) {
        const entries = sameId ? [titled, ...chapters].map((entry) => ({ ...entry, id: entry.href })) : [titled, ...chapters];
        for (const toc of [entries, [{ ...entries[0], subitems: entries.slice(1) }]]) {
          expect(labels(repairTocLabels(toc, [toc])), label).toEqual([label, 'Chapter One', 'Chapter Two']);
        }
      }
    }
    // Alone at its address, an entry takes whatever the other source calls it.
    expect(labels(repairTocLabels(chapters, [[{ id: 'x', href: 'c1.xhtml', label: 'The Shore' }]]))).toEqual(['The Shore', 'Chapter Two']);
  });
});

describe('regression: Chinese junk labels', () => {
  it.each(['一', '第１２章', '卷一', '第一部分', '第一章.xhtml', '未命名', '無標題', '未知'])('junk: %j', (label) => {
    expect(isLowQualityLabel(label)).toBe(true);
  });

  it('gives a bare Chinese number the title printed on its page', () => {
    const items: NavigationItem[] = [
      { id: '1', href: 'a.xhtml', label: '一' },
      { id: '2', href: 'b.xhtml', label: '第二章' },
    ];
    const repaired = repairTocLabels(items, [], headingsOf([['a.xhtml', '雨夜'], ['b.xhtml', '第一節 緣起']]));
    // The first section inside chapter 2 is not the name of chapter 2.
    expect(repaired.map(({ label }) => label)).toEqual(['一、雨夜', '第二章']);
  });
});

describe('regression: a book in one file under one entry', () => {
  it('goes through the sections of the group a fixed number of times, not once per section', () => {
    let reads = 0;
    const counted: NavigationItem = {
      id: 'last',
      label: 'The Last Section',
      get href() {
        reads++;
        return 'book.xhtml#last';
      },
    };
    const numbers = Array.from({ length: 200 }, (_, i) => ({ id: `s${i}`, href: `book.xhtml#s${i}`, label: `Chapter ${i + 1}` }));
    const toc = [{ id: 'book', href: 'book.xhtml', label: 'The Long Road', subitems: [...numbers, counted] }];
    const fixed = repairTocLabels(toc, [], headingsOf([['book.xhtml', 'The Mill']]));
    expect(fixed[0].subitems?.[0].label).toBe('Chapter 1');
    expect(reads).toBeLessThan(20);
  });
});

describe('regression: the same tree rated several times while a book opens', () => {
  it('reads the labels of each source once, and those of the chosen tree no more', () => {
    let reads = 0;
    const source = (prefix: string): NavigationItem[] =>
      Array.from({ length: 50 }, (_, i) => ({
        id: `${prefix}${i}`,
        href: `ch${i}.xhtml`,
        get label() {
          reads++;
          return `The Mill, Part ${i} of the Story`;
        },
      }));
    const nav = source('nav');
    const { toc } = chooseTocSource([
      { kind: 'nav', items: nav },
      { kind: 'ncx', items: source('ncx') },
    ]);
    expect(toc).toBe(nav);
    // One label takes a handful of checks; both trees have 100.
    expect(reads).toBeLessThanOrEqual(500);
    reads = 0;
    expect(repairTocLabels(toc)).toBe(nav);
    expect(reads).toBe(0);
  });
});
