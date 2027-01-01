import { describe, it, expect } from 'vitest';
import { parseMarkup } from './markup';
import {
  cleanTitle,
  completeTitle,
  detectLanguage,
  displayTitle,
  isSamePerson,
  joinNames,
  listedNames,
  ncxDocTitle,
  parsePackageMetadata,
  principalAuthor,
} from './packageMetadata';

const metadata = (body: string) =>
  parsePackageMetadata(
    parseMarkup(
      `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" ` +
        `xmlns:opf="http://www.idpf.org/2007/opf">${body}</metadata><manifest/><spine/></package>`,
    ),
  );
const authorOf = (body: string) => principalAuthor(metadata(body)).author;
const creator = (name: string, attrs = '') => `<dc:creator${attrs}>${name}</dc:creator>`;
/** What a single creator string is shown as. */
const cleanNames = (text: string) => authorOf(creator(text.replace(/&/g, '&amp;')));
const refined = (id: string, name: string, role: string, extra = '') =>
  `<dc:creator id="${id}">${name}</dc:creator><meta refines="#${id}" property="role" scheme="onix:codelist17">${role}</meta>${extra}`;

describe('principalAuthor — who is listed', () => {
  it('lists every author, by display-seq and then document order', () => {
    const [ada, bo, cy] = ['Ada Marsh', 'Bo Quill', 'Cy Reed'].map((name) => creator(name, ' opf:role="aut"'));
    expect(authorOf(ada + bo)).toBe('Ada Marsh and Bo Quill');
    expect(authorOf(ada + bo + cy)).toBe('Ada Marsh, Bo Quill, and Cy Reed');
    const seq = (id: string, n: number) => `<meta refines="#${id}" property="display-seq">${n}</meta>`;
    expect(authorOf(refined('a', 'Ada Marsh', 'aut', seq('a', 2)) + refined('b', 'Bo Quill', 'aut', seq('b', 1)))).toBe(
      'Bo Quill and Ada Marsh',
    );
  });

  it.each([
    ['EPUB 2 opf:role', creator('Ada Marsh', ' opf:role="aut"') + creator('Bo Quill', ' opf:role="ill"')],
    ['MARC refinements', refined('a', 'Ada Marsh', 'aut') + refined('b', 'Bo Quill', 'trl')],
    ['ONIX codes', refined('a', 'Ada Marsh', 'A01') + refined('b', 'Bo Quill', 'A23') + refined('c', 'Cy Reed', 'A32')],
    ['relator URIs', refined('a', 'Ada Marsh', 'http://id.loc.gov/vocabulary/relators/aut') + refined('b', 'Bo Quill', 'marc:aft')],
    ['an editor beside the author', refined('a', 'Ada Marsh', 'A01') + refined('b', 'Bo Quill', 'B01')],
    ['a book producer', creator('Ada Marsh', ' opf:role="aut"') + creator('Conversion Shop', ' opf:role="bkp"')],
  ])('shows the author alone: %s', (_, body) => {
    expect(authorOf(body)).toBe('Ada Marsh');
  });

  it('falls back to editors, then to series editors, never mixing in contributors', () => {
    const contributor = refined('x', 'Cy Reed', 'A32');
    expect(authorOf(contributor + refined('a', 'Ada Marsh', 'B01') + refined('b', 'Bo Quill', 'B01'))).toBe('Ada Marsh and Bo Quill');
    expect(authorOf(contributor + refined('a', 'Ada Marsh', 'B09'))).toBe('Ada Marsh');
    expect(authorOf(contributor)).toBe('Cy Reed');
  });

  it('reads an author out of dc:contributor only when the role says so', () => {
    expect(authorOf('<dc:contributor opf:role="aut">Ada Marsh</dc:contributor>')).toBe('Ada Marsh');
    expect(authorOf(creator('Ada Marsh') + '<dc:contributor>Bo Quill</dc:contributor>')).toBe('Ada Marsh');
  });

  it('drops the editor one creator string names beside its author', () => {
    expect(authorOf(creator('Ada Marsh; Bo Quill, gen. ed.'))).toBe('Ada Marsh');
    expect(authorOf(creator('Ada Marsh/Bo Quill, General Editor'))).toBe('Ada Marsh');
  });

  it('lists a person credited twice once', () => {
    expect(authorOf(creator('Ada Marsh') + creator('Marsh, Ada') + creator('ADA  MARSH'))).toBe('Ada Marsh');
  });

  it('regression: lists a person credited with and without a middle name once', () => {
    const list = (...names: string[]) => authorOf(names.map((n) => creator(n, ' opf:role="aut"')).join(''));
    expect(list('Joel Marsh', 'Joel R. Marsh')).toBe('Joel Marsh');
    expect(list('Joel R. Marsh', 'Marsh, Joel Robert')).toBe('Joel R. Marsh');
    expect(list('Doe, Jane, 1950-', 'Jane Doe')).toBe('Doe, Jane, 1950-');
    expect(list('Jane Marsh', 'Jane Marsh, MPH')).toBe('Jane Marsh');
    expect(list('Joel A. Marsh', 'Joel R. Marsh')).toBe('Joel A. Marsh and Joel R. Marsh');
    expect(list('Joel Marsh', 'Joel Marsh Jr.')).toBe('Joel Marsh and Joel Marsh Jr.');
  });

  it('adds the people a sort string names beyond the creator', () => {
    expect(authorOf(creator('Ada Marsh', ' opf:file-as="Marsh, Ada; Quill, Bo"'))).toBe('Ada Marsh and Bo Quill');
  });

  it('applies a role refining "creator" by name to the only creator', () => {
    const body = creator('Lantern') + '<meta refines="creator" property="role">pbl</meta>';
    expect(principalAuthor(metadata(body))).toMatchObject({ author: undefined, publisher: 'Lantern' });
  });

  it('reports a publisher credited as the creator apart, unless it is a person', () => {
    const publisher = '<dc:publisher>Lantern Press, Inc.</dc:publisher>';
    expect(principalAuthor(metadata(creator('Lantern Press') + publisher))).toMatchObject({ author: undefined, publisher: 'Lantern Press' });
    expect(authorOf(creator('Lantern') + '<dc:publisher>Lantern</dc:publisher>')).toBeUndefined();
    expect(authorOf(creator('Homer') + '<dc:publisher>Homer Press</dc:publisher>')).toBe('Homer');
    expect(authorOf(creator('Ada Marsh') + '<dc:publisher>Ada Marsh</dc:publisher>')).toBe('Ada Marsh');
  });

  it('names nobody for placeholders', () => {
    expect(authorOf(creator('Unknown') + creator('unknown author') + creator('--'))).toBeUndefined();
    expect(authorOf(creator('Unknown') + creator('Ada Marsh'))).toBe('Ada Marsh');
    expect(authorOf(creator('Ada Marsh') + creator('et al.'))).toBe('Ada Marsh');
    expect(authorOf('')).toBeUndefined();
  });

  it('reads the dcterms mirror when the DC elements are missing', () => {
    const only = metadata('<meta property="dcterms:title">The Tide</meta><meta property="dcterms:creator">Ada Marsh</meta>');
    expect(principalAuthor(only).author).toBe('Ada Marsh');
    expect(displayTitle(only).title).toBe('The Tide');
  });
});

describe('principalAuthor — later creators', () => {
  it.each([
    'Translated from the German by Bo Quill',
    'English translation by Bo Quill',
    'A new translation by Bo Quill',
    'Translator: Bo Quill',
    'Trans. by Bo Quill',
    'Cover design by Bo Quill',
    'Pictures by Bo Quill',
    'Bo Quill (foreword by)',
    'Bo Quill (Cover Artist)',
    'Bo Quill – Translator',
    'and Bo Quill',
    'more',
    'Quill',
    'Lantern Press Editors',
    'Traducción de Bo Quill',
    'Préface de Bo Quill',
    'Übersetzt von Bo Quill',
    'Перевод Петра Лугова',
    '王大山 译',
    '이바다 옮김',
    'Photos Bo Quill',
    'Historical Fiction',
  ])('regression: "%s" is not listed beside the author', (text) => {
    expect(authorOf(creator('Ada Marsh') + creator(text))).toBe('Ada Marsh');
    // Nobody else is credited: the text still says more than nothing.
    expect(authorOf(creator(text))).toBe(text);
  });

  it('regression: such text comes after a person, whatever the order', () => {
    expect(authorOf(creator('Translated from the German by Bo Quill') + creator('Ada Marsh'))).toBe('Ada Marsh');
  });

  it('is listed with one name when its role says that it is an author', () => {
    expect(authorOf(creator('Ada', ' opf:role="aut"') + creator('Bo', ' opf:role="aut"'))).toBe('Ada and Bo');
    expect(authorOf(creator('Ada') + creator('Bo'))).toBe('Ada');
    expect(authorOf(creator('Ada Marsh') + creator('Translated by Bo Quill', ' opf:role="aut"'))).toBe('Ada Marsh');
  });

  it('does not outrank an editor just because it has no role', () => {
    expect(authorOf(creator('Ada Marsh', ' opf:role="edt"') + creator('Bo Quill'))).toBe('Ada Marsh');
    expect(authorOf(creator('Ada Marsh', ' opf:role="ill"') + creator('Bo Quill'))).toBe('Bo Quill');
  });
});

describe('principalAuthor — how a creator string is read', () => {
  it.each([
    // sort form
    ['Marsh, Ada', 'Ada Marsh'],
    ['Marsh, A.B.', 'A.B. Marsh'],
    ['van der Berg, Ada', 'Ada van der Berg'],
    ['Marsh, Ada, Jr.', 'Ada Marsh Jr.'],
    ['Ada MarshMarsh, Ada', 'Ada Marsh'],
    // not sort form
    ['Ada Marsh, Jr.', 'Ada Marsh Jr.'],
    ['Ada Marsh, MD', 'Ada Marsh, MD'],
    ['Ada Marsh, Ph.D.', 'Ada Marsh, Ph.D.'],
    ['Ada Marsh; Bo Quill; Cy Reed', 'Ada Marsh, Bo Quill, and Cy Reed'],
    ['Marsh, Ada & Quill, B. C.', 'Ada Marsh and B. C. Quill'],
    ['Ada Marsh, Bo Quill, and Cy Reed', 'Ada Marsh, Bo Quill, and Cy Reed'],
    ['Lantern Press, Inc.', 'Lantern Press, Inc.'],
    ['Marsh & Quill Publishing, Ltd.', 'Marsh & Quill Publishing, Ltd.'],
    // role words inside the name
    ['Edited by Ada Marsh', 'Ada Marsh'],
    ['Ada Marsh and Bo Quill, eds.', 'Ada Marsh and Bo Quill'],
    ['Ada Marsh, Gen. Ed.', 'Ada Marsh'],
    ['Ada Marsh (Editor)', 'Ada Marsh'],
    ['by Ada Marsh', 'Ada Marsh'],
    // conjunctions
    ['Ada Marsh And Bo Quill', 'Ada Marsh and Bo Quill'],
    ['Ada Marsh &amp; Bo Quill', 'Ada Marsh and Bo Quill'],
    ['Ada and Bo Marsh', 'Ada and Bo Marsh'],
    // stray marks
    ['Ada Marsh.', 'Ada Marsh'],
    ['Ada Um.', 'Ada Um'],
    ['AA. VV.', 'AA. VV.'],
    ['Marsh, Unknown', 'Marsh, Unknown'],
    ['Ada B.', 'Ada B.'],
    [' \u200bAda   Marsh ', 'Ada Marsh'],
    // other scripts are never reordered
    ['林小雨、陳大文', '林小雨、陳大文'],
    ['（美）林小雨', '林小雨'],
    ['林小雨 著', '林小雨'],
    ['Ólafur Björnsson', 'Ólafur Björnsson'],
  ])('%s', (raw, expected) => {
    expect(cleanNames(raw)).toBe(expected);
  });

  it('is stable: a cleaned name cleans to itself', () => {
    for (const name of ['Ada Marsh', 'Ada Marsh and Bo Quill', 'Ada Marsh, Bo Quill, and Cy Reed', 'Ada Marsh Jr.', 'A. B. Marsh', 'Ada Marsh, MD']) {
      expect(cleanNames(name)).toBe(name);
    }
  });

  describe('regression: a string that can be read two ways stays as declared', () => {
    it.each([
      // Credentials are not first names, and not a second person.
      ...['MPH', 'BSN', 'CFA', 'MS', 'MSc', 'MFA', 'PharmD', 'DO', 'PMP', 'KC', 'LCPC', 'BA', 'OFM', 'M.S.', 'M.Ed.', 'M. Ed.', 'LCSW-R', 'Esq.'].map(
        (degree) => `Jane Marsh, ${degree}`,
      ),
      'Jane Marsh, RN, BSN',
      'Jane Marsh, MD, MPH',
      'Marsh, MPH',
      // Compound surname and given names, or two people?
      'Núñez Arroyo, Carla Inés',
      'Vidal Orr, Mario Pedro',
      'Reed Harbor, Andrew James',
      'Núñez Arroyo, Carla',
      'Le Marsh, Ursula K.',
      // Commas alone: two people, or one and what she is, where she works, where she lives.
      'Ada Marsh, Bo Quill',
      'Ada B. Marsh, Bo Quill',
      'Ada Marsh, Bo Quill, Cy Reed',
      'Ada B. Marsh, Bo Quill, general editor',
      'Jane Q. Marsh, Senior Pastor',
      'Jane Q. Marsh, Registered Dietitian',
      'Captain Jane Marsh, U.S. Navy',
      'Jane Marsh, Registered Nurse, Licensed Midwife',
      'Jane Q. Marsh, PhD, Licensed Psychologist',
      'Jane B. Marsh, New York Times Bestselling Author',
      'J. B. Marsh, Port Quill',
      // A classic and its translator, or one name turned around?
      'Homer, John Roe',
      'Voltaire, Ada Marsh',
      // Initials, or a generation?
      'Ward, JR',
      // One person's degrees.
      'Jane Marsh, MD/PhD',
      'Jane Marsh, MD/MPH and Bob Stone',
      // Phrases that credit more than one person.
      'Jane Marsh, translated by Bob Stone',
      'Jane Marsh, with a foreword by Bob Stone',
      'Jane Marsh; translated from the German by Bob Stone',
      'Written by Jane Marsh and illustrated by Bob Stone',
      'Jane Marsh (Author), Bob Stone (Illustrator)',
      'Jane Marsh and Bob Stone, editor',
      // Life dates, with and without a sort form.
      'Doe, Jane, 1950-2001',
      'Doe, Jane, 1950-',
      'Jane Doe, 1950-',
      'Doe, Jane, active 1950',
      // Single names in a list.
      'Marsh, Quill, and Stone',
      'Marsh, Quill & Stone',
      'Plato, Aristotle, and Socrates',
      'Jane Marsh, Quill, and Bob Stone',
      'Marsh, Ada and Bo Quill',
      'Marsh, Ed.',
      'Jane Marsh, Ed',
      // Words that are no name at all.
      'Jane Marsh, et al.',
      'Jane Marsh and the Tide Collective',
      'bell marsh, Bo Quill',
    ])('%s', (text) => {
      expect(cleanNames(text)).toBe(text);
    });

    it('keeps such a string apart from the other names it is listed with', () => {
      const author = ' opf:role="aut"';
      expect(authorOf(creator('Núñez Arroyo, Carla Inés', author) + creator('Bo Quill', author))).toBe('Núñez Arroyo, Carla Inés; Bo Quill');
      expect(authorOf(creator('Ada Marsh, MD', author) + creator('Bo Quill', author))).toBe('Ada Marsh, MD; Bo Quill');
    });
  });

  describe('regression: a sort form is recognized with its suffix, and "Ed" as a name', () => {
    it.each([
      ['Marsh, Ed', 'Ed Marsh'],
      ['van der Berg, Ed', 'Ed van der Berg'],
      ['Marsh, Ed and Quill, Amy', 'Ed Marsh and Amy Quill'],
      ['Smith, Jr., John', 'John Smith Jr.'],
      ['Stone Jr., Adam Lucas', 'Adam Lucas Stone Jr.'],
      ['Berg, Ludwig van der', 'Ludwig van der Berg'],
      ["O'Marsh, Mary-Ann", "Mary-Ann O'Marsh"],
    ])('%s', (raw, expected) => {
      expect(cleanNames(raw)).toBe(expected);
    });

    it('does not rank a person called Ed as an editor', () => {
      expect(authorOf(creator('Marsh, Ed', ' opf:role="aut"') + creator('Quill, Amy', ' opf:role="aut"'))).toBe('Ed Marsh and Amy Quill');
    });
  });

  it.each([
    ['Jane Marsh; Bob Stone, translator', 'Jane Marsh'],
    ['Marsh, Jane; Stone, Bob (translator)', 'Jane Marsh'],
    ['Jane Marsh, Series Editor; Bob Stone', 'Bob Stone'],
    ['Marsh, Jane, editor', 'Jane Marsh'],
  ])('regression: a role belongs to the name it stands next to: %s', (raw, expected) => {
    expect(authorOf(creator(raw))).toBe(expected);
  });

  it('regression: a long string is read in no time', () => {
    const hostile = [
      ...['and', '& and', ', and', 'edited and', 'by', '(', 'gen.', '—', '— by', ',', ';', 'A.', 'Mc', 'Jr.,', 'II', 'new', 'translation'].map((w) => `${w} `.repeat(8_000)),
      ...['— ', ' ', 'A', 'a', '.', 'Aa.'].flatMap((c) => [`${c.repeat(16_000)}by`, `Ada Marsh, ${c.repeat(16_000)}!`]),
      // Short enough to be taken for a list of names.
      ...['and ', ', and edited ', 'A.', 'Aa', '(', "a'"].map((w) => `edited ${w.repeat(300)}`.slice(0, 299)),
    ];
    for (const text of hostile.map((raw) => raw.replace(/&/g, '&amp;'))) {
      const later = metadata(creator('Ada Marsh') + creator(text));
      const only = metadata(creator(text, ' opf:role="aut"') + `<dc:publisher>${text}</dc:publisher>`);
      const started = performance.now();
      principalAuthor(later);
      principalAuthor(only);
      expect(performance.now() - started).toBeLessThan(250);
    }
  });

  it('shortens a long list of people', () => {
    const names = ['A One', 'B Two', 'C Three', 'D Four', 'E Five', 'F Six', 'G Seven'];
    expect(joinNames(names)).toBe('A One, B Two, C Three, et al.');
    expect(joinNames(names.slice(0, 6))).toMatch(/, and F Six$/);
  });
});

describe('regression: Chinese credit lines', () => {
  it.each([
    ['（美）海明威', '海明威'],
    ['[美]海明威 著', '海明威'],
    ['【英】狄更斯', '狄更斯'],
    ['〔清〕曹雪芹　著', '曹雪芹'],
    ['[英] J.K.罗琳 著；马爱农 译', 'J.K.罗琳'],
    ['（美）Ernest Hemingway 著', 'Ernest Hemingway'],
    ['鲁迅 著', '鲁迅'],
    ['魯迅 著', '魯迅'],
    ['作者：余华', '余华'],
    ['余华著', '余华'],
    ['余华/著', '余华'],
    ['刘慈欣(作者)', '刘慈欣'],
    ['刘慈欣（作者）', '刘慈欣'],
    ['金庸 著；张三 译', '金庸'],
    ['作者：海明威 译者：余光中', '海明威'],
    ['加西亚·马尔克斯著，范晔译', '加西亚·马尔克斯'],
    ['曹雪芹 著 高鹗 续', '曹雪芹'],
    ['曹雪芹，高鹗', '曹雪芹、高鹗'],
    ['曹雪芹, 高鹗 著', '曹雪芹、高鹗'],
    ['曹雪芹 & 高鹗', '曹雪芹、高鹗'],
    ['余, 华', '余华'],
    ['欧阳, 修', '欧阳修'],
    ['张三主编；李四 译', '张三'],
    ['张三等著', '张三等'],
    ['\u{20BB7}野家 著', '\u{20BB7}野家'],
  ])('%s is shown as %s', (declared, shown) => {
    expect(cleanNames(declared)).toBe(shown);
  });

  it('reads Chinese role words given as the role', () => {
    expect(authorOf(creator('范晔', ' opf:role="译者"') + creator('余华', ' opf:role="作者"'))).toBe('余华');
  });

  it('shortens a long list with 等, and skips placeholders', () => {
    expect(cleanNames('甲一、乙二、丙三、丁四、戊五、己六、庚七')).toBe('甲一、乙二、丙三等');
    expect(authorOf(creator('未知作者'))).toBeUndefined();
    expect(authorOf(creator('作者不詳'))).toBeUndefined();
  });

  it.each(['罗贯中', '欧阳修', '李嘉译', '张著', '加西亚 马尔克斯', '海明威（Hemingway, E.）', '刘慈欣 / Ken Liu', '人民文学出版社'])(
    'leaves %s as declared',
    (name) => {
      expect(cleanNames(name)).toBe(name);
    },
  );
});

describe('listedNames', () => {
  it('reads a plain list of names', () => {
    expect(listedNames('by Ada Marsh, Bo Quill, and Cy Reed')).toEqual(['Ada Marsh', 'Bo Quill', 'Cy Reed']);
    expect(listedNames('Ada Marsh, MD, and Cy Reed')).toEqual(['Ada Marsh, MD', 'Cy Reed']);
    expect(listedNames('Edited by Bo Quill')).toEqual(['Bo Quill']);
  });

  it.each(['Grand Rapids, Michigan', 'Lantern, Colorado Springs', 'Marsh, Ada', 'Marsh, Quill, and Stone', 'Foreword by Cy Reed', 'Marsh & Quill', 'New York Times Bestselling Author', ''])(
    'finds nothing certain in "%s"',
    (text) => expect(listedNames(text)).toBeUndefined(),
  );
});

describe('isSamePerson', () => {
  it.each([
    ['Ada Marsh', 'Marsh, Ada'],
    ['ADA MÁRSH', 'Ada Marsh'],
    ['Ada B. Marsh', 'Ada Marsh'],
    ['Ada B. Marsh', 'Ada Bell Marsh'],
    ['Dr. Ada Marsh', 'Ada Marsh, PhD'],
  ])('%s is %s', (one, other) => {
    expect(isSamePerson(one, other)).toBe(true);
    expect(isSamePerson(other, one)).toBe(true);
  });

  it.each([
    ['Ada Marsh', 'Bo Marsh'],
    ['Ada B. Marsh', 'Ada C. Marsh'],
    ['Ada Marsh', 'Ada Marsh Jr.'],
    ['Ada', 'Bo'],
  ])('%s is not %s', (one, other) => {
    expect(isSamePerson(one, other)).toBe(false);
    expect(isSamePerson(other, one)).toBe(false);
  });
});

describe('displayTitle', () => {
  const titled = (body: string) => {
    const { title, incomplete } = displayTitle(metadata(body));
    return { title, incomplete };
  };

  it('prefers the main title whatever the order, and leaves subtitles out', () => {
    const body =
      '<dc:title id="s">How the Coast Was Won</dc:title><meta refines="#s" property="title-type">subtitle</meta>' +
      '<dc:title id="m">The Tide</dc:title><meta refines="#m" property="title-type">main</meta>';
    expect(titled(body)).toEqual({ title: 'The Tide', incomplete: false });
  });

  it('takes an untyped title, or the only one whatever its type', () => {
    expect(titled('<dc:title>The Tide</dc:title><dc:title>Other</dc:title>').title).toBe('The Tide');
    expect(titled('<dc:title id="t">The Tide</dc:title><meta refines="#t" property="title-type">subtitle</meta>').title).toBe('The Tide');
    expect(titled('')).toEqual({ incomplete: false });
  });

  it('flags a title that is cut off or only names the series', () => {
    expect(titled('<dc:title>Neap (Harbor Light</dc:title>')).toEqual({ title: 'Neap', incomplete: true });
    expect(titled('<dc:title>The Harbor Chronicles</dc:title>').incomplete).toBe(true);
    expect(titled('<dc:title>Harbor</dc:title><dc:description>Book one of the Harbor trilogy.</dc:description>').incomplete).toBe(true);
    expect(titled('<dc:title>Harbor</dc:title><dc:description>A harbor and its people.</dc:description>').incomplete).toBe(false);
  });
});

describe('completeTitle', () => {
  const complete = (title: string, alternative: string) => completeTitle(metadata(`<dc:title>${title}</dc:title>`), alternative);

  it('completes from a longer statement of the same title', () => {
    expect(complete('Neap (Harbor Light', 'Neap (Harbor Light Novella 1)')).toBe('Neap (Harbor Light Novella 1)');
    expect(complete('The Harbor Chronicles', 'The Harbor Chronicles: Neap')).toBe('The Harbor Chronicles: Neap');
  });

  it('ignores a different, shorter or equally broken one', () => {
    expect(complete('Neap (Harbor Light', 'Spring Tide')).toBeUndefined();
    expect(complete('Neap (Harbor Light', 'Neap')).toBeUndefined();
    expect(complete('Neap (Harbor Light', 'Neap (Harbor Light Nov')).toBeUndefined();
    expect(complete('Harbor', 'Harbormaster')).toBeUndefined();
  });
});

describe('cleanTitle', () => {
  it.each([
    ['The Tide  : Its   Causes', 'The Tide: Its Causes'],
    ['The Tide, eBook', 'The Tide'],
    ['The Tide (Kindle Edition)', 'The Tide'],
    ['The Tide.epub', 'The Tide'],
    ['Writing an eBook', 'Writing an eBook'],
    ['The Tide &amp;amp; the Moon', 'The Tide & the Moon'],
    ['L&amp;Eacute;cume', 'LÉcume'],
    ['The &amp;Oslash;resund', 'The Øresund'],
    ['The &lt;i&gt;Tide&lt;/i&gt;', 'The Tide'],
    ['Tide, The', 'The Tide'],
    ['Tide, The Moon, and Me', 'Tide, The Moon, and Me'],
    ['The Tide (Second Edition)', 'The Tide (Second Edition)'],
    ['The Tide) and After', 'The Tide and After'],
    ['The Tide:', 'The Tide'],
    ['What Now?', 'What Now?'],
    ['3 < 5', '3 < 5'],
  ])('%s', (raw, expected) => {
    expect(cleanTitle(raw)).toBe(expected);
  });

  it('keeps the space French puts before a colon', () => {
    expect(cleanTitle('La mer : une histoire', 'fr-FR')).toBe('La mer : une histoire');
  });
});

describe('regression: a Chinese publisher credited as the author', () => {
  it.each([
    ['人民文学出版社', '人民文学出版社有限公司'],
    ['上海译文出版社有限公司', '上海译文出版社'],
    ['三聯書店股份有限公司', '三聯書店'],
  ])('%s, published by %s', (name, publisher) => {
    const found = principalAuthor(metadata(creator(name) + `<dc:publisher>${publisher}</dc:publisher>`));
    expect(found.author).toBeUndefined();
    expect(found.publisher).toBe(name);
  });

  it('keeps an author whose name only opens the publisher', () => {
    expect(authorOf(creator('张元济') + '<dc:publisher>张元济书局</dc:publisher>')).toBe('张元济');
  });
});

describe('regression: Chinese title clutter', () => {
  it.each([
    ['《三体》', '三体'],
    ['三体 (z-lib.org)', '三体'],
    ['三体 [www.example.com]', '三体'],
    ['活着（豆瓣高分）', '活着'],
    ['活着【豆瓣9.4分】', '活着'],
    ['活着【精校版】.epub', '活着'],
    ['活着.txt', '活着'],
    ['活着 (Chinese Edition)', '活着'],
    ['三体（电子书）', '三体'],
    ['三体：', '三体'],
    ['百年孤独（精', '百年孤独'],
    ['《三体', '《三体'],
    ['红楼梦《上', '红楼梦'],
  ])('%s becomes %s', (raw, clean) => {
    expect(cleanTitle(raw)).toBe(clean);
  });

  it.each(['《三体》中的物理学', '三体（第一部）', '红楼梦（上册）', '金瓶梅（崇祯本）', '《论语》与《孟子》', '【推理】'])('keeps %s', (title) => {
    expect(cleanTitle(title)).toBe(title);
  });

  it('leaves the same notes on a title in Latin script', () => {
    expect(cleanTitle('Three Bodies (Chinese Edition)')).toBe('Three Bodies (Chinese Edition)');
  });
});

describe('regression: the author inside a Chinese title', () => {
  const titleOf = (title: string, author: string) =>
    displayTitle(metadata(`<dc:title>${title}</dc:title>` + creator(author))).title;

  it.each([
    ['余华 - 活着', '余华'],
    ['活着 - 余华', '余华'],
    ['活着_余华', '余华'],
    ['活着－余华 著', '余华 著'],
    ['《活着》余华', '余华'],
    ['《活着》作者：余华', '余华'],
    ['余华：《活着》', '余华'],
    ['活着（余华著）', '余华'],
    ['活着 作者：余华', '余华'],
  ])('%s by %s is 活着', (title, author) => {
    expect(titleOf(title, author)).toBe('活着');
  });

  it.each([
    ['鲁迅传', '鲁迅'],
    ['鲁迅', '鲁迅'],
    ['活着 - 莫言', '余华'],
    ['鲁迅《野草》研究', '鲁迅'],
    ['我与余华', '余华'],
    ['鲁迅：一生', '鲁迅'],
  ])('keeps %s by %s', (title, author) => {
    expect(titleOf(title, author)).toBe(title);
  });
});

describe('regression: a Chinese series name is completed by the NCX title', () => {
  const series = metadata('<dc:title>三体</dc:title><meta name="calibre:series" content="三体"/>');
  it.each([
    ['三体：黑暗森林', '三体：黑暗森林'],
    ['三体——死神永生', '三体：死神永生'],
    ['三体', undefined],
    ['三体人', undefined],
  ])('%s', (ncx, title) => {
    expect(completeTitle(series, ncx)).toBe(title);
  });
});

describe('regression: a hostile title is read in no time', () => {
  it.each([' ,', '(', ')', '(a', '<', '&amp;', ': ', ' - eBook', 'a, The '])('%j repeated', (part) => {
    const text = part.repeat(8_000);
    const started = performance.now();
    cleanTitle(`The Tide${text}x`);
    ncxDocTitle(`<ncx><docTitle><text>${text}</text>${'<docTitle '.repeat(3_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('ncxDocTitle', () => {
  it('reads the title without its markup', () => {
    expect(ncxDocTitle('<ncx><docTitle>\n<text>The Tide &amp; I</text>\n</docTitle></ncx>')).toBe('The Tide & I');
    expect(ncxDocTitle('<ncx:ncx><ncx:docTitle><ncx:text>The Tide</ncx:text></ncx:docTitle></ncx:ncx>')).toBe('The Tide');
    expect(ncxDocTitle('<ncx><docTitle><text/></docTitle></ncx>')).toBeUndefined();
  });
});

describe('detectLanguage', () => {
  const ENGLISH = 'The boat was in the harbor and the men who had come with it were not at all sure that they would leave. ';
  const FRENCH = 'Le bateau était dans le port et les hommes qui étaient venus avec lui ne savaient pas si la mer les laisserait partir. ';

  it('tells languages apart by script and by function words', () => {
    expect(detectLanguage(ENGLISH.repeat(20))?.language).toBe('en');
    expect(detectLanguage(FRENCH.repeat(20))?.language).toBe('fr');
    expect(detectLanguage('潮水在那一天來了兩次，港口的人都不知道該怎麼辦。'.repeat(30))?.language).toBe('zh');
    expect(detectLanguage('その日、潮は二度満ちて、港の人々はどうすればよいのか分からなかった。'.repeat(30))?.language).toBe('ja');
  });

  it('regression: takes a language course for the language it is written in', () => {
    const kana = (share: number) => {
      const letters = ENGLISH.match(/\p{L}/gu)!.length;
      const each = 'しおがみちてきた '.repeat(Math.ceil((letters * share) / (1 - share) / 8));
      return `${ENGLISH} ${each}`.repeat(20);
    };
    for (const share of [0.17, 0.29, 0.38, 0.45]) expect(detectLanguage(kana(share))?.language).toBe('en');
    // Even where most of it is Japanese, the English is plainly there.
    expect(detectLanguage(kana(0.6))?.language).toBe('ja');
    expect(detectLanguage(kana(0.6))?.scoreOf('en')).toBeGreaterThan(0.1);
    expect(detectLanguage('その日、潮は二度満ちて、港の人々はどうすればよいのか分からなかった。The end. '.repeat(30))?.scoreOf('en')).toBeLessThan(0.1);
  });

  it('does not decide on too little or too mixed text', () => {
    expect(detectLanguage(ENGLISH)).toBeUndefined();
    expect(detectLanguage('Harbor 12 Marsh 14 Quill 19 Reed 23 '.repeat(60))).toBeUndefined();
  });
});

describe('regression: a file-edition note that also names the volume', () => {
  it.each(['红楼梦（精校版下册）', '红楼梦（精校版上）', '西游记【精排插图版第二卷】'])('keeps %s', (title) => {
    expect(cleanTitle(title, 'zh')).toBe(title);
  });

  it('still drops a note about the file alone', () => {
    expect(cleanTitle('史记（全本精校版）', 'zh')).toBe('史记');
  });
});

describe('regression: a Chinese co-author in a creator element of its own', () => {
  const authorOf = (...creators: string[]) =>
    principalAuthor(
      parsePackageMetadata(
        parseMarkup(
          `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${creators
            .map((name) => `<dc:creator>${name}</dc:creator>`)
            .join('')}</metadata></package>`,
          'application/xml',
        )!,
      ),
    ).author;

  it('is credited when the name says so', () => {
    expect(authorOf('曹雪芹 著', '高鹗 著')).toBe('曹雪芹、高鹗');
  });

  it('is left out without an author role', () => {
    expect(authorOf('海明威', '张三')).toBe('海明威');
    expect(authorOf('海明威', '张三 译')).toBe('海明威');
  });
});

describe('regression: a word between & and ; that is a property of every object', () => {
  it('is kept as written, like any unknown entity', () => {
    expect(cleanTitle('The &constructor; Pattern')).toBe('The &constructor; Pattern');
    expect(cleanTitle('The &Constructor; Pattern')).toBe('The &Constructor; Pattern');
    expect(cleanTitle('Fish &amp; Chips &Eacute;t&eacute;')).toBe('Fish & Chips Été');
  });
});
