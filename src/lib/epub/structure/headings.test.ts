import { describe, expect, it } from 'vitest';
import {
  MAX_HEADING_LENGTH,
  findHeading,
  headingOfTitle,
  isGroupOrdinal,
  isOpeningWords,
  isSectionWord,
  joinOrdinal,
  mayCountSame,
  numberTitle,
  openingWords,
  parseOrdinal,
  sameOrdinal,
  shortenTitle,
  splitTitle,
  type HeadingContext,
} from './headings';
import { collectTextBlocks, computedStyleReader } from './textBlocks';

const PROSE = `<p>${'The road ran on past the mill and nobody spoke. '.repeat(6)}</p>`;

function headingOf(html: string, context?: HeadingContext) {
  const doc = new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html');
  return findHeading(collectTextBlocks(doc.body), context, doc.body.textContent ?? '');
}

describe('parseOrdinal', () => {
  it.each([
    ['Chapter 7', 'Chapter 7', ''],
    ['CHAPTER TWENTY-ONE.', 'CHAPTER TWENTY-ONE', ''],
    ['Part II — The Shore', 'Part II', 'The Shore'],
    ['Appendix B: Tables', 'Appendix B', 'Tables'],
    ['第十二章 遠行', '第十二章', '遠行'],
    ['· 4 ·', '4', ''],
    ['XIV.', 'XIV', ''],
    ['Seven', 'Seven', ''],
    ['CHAPTER TWO HUNDRED', 'CHAPTER TWO HUNDRED', ''],
    ['Chapter 1.2', 'Chapter 1.2', ''],
    ['Chapter 10–12', 'Chapter 10–12', ''],
    ['Chapter 1 & 2', 'Chapter 1 & 2', ''],
    ['Section 3.4 Results', 'Section 3.4', 'Results'],
    ['Appendix B-2 Tables', 'Appendix B-2', 'Tables'],
    ['Day 1, Monday', 'Day 1', 'Monday'],
    ['Letter I: Never Sent', 'Letter I', 'Never Sent'],
    ['Parte 1', 'Parte 1', ''],
  ])('%j', (text, ordinal, rest) => {
    expect(parseOrdinal(text)).toMatchObject({ text: ordinal, rest });
  });

  it.each(['Part of the problem', 'Mix', 'MIX', 'I, Robot', '1984', 'Section I agree with', 'Letter I Never Sent', 'Day A New Start', '7 Habits', ''])(
    'is not fooled by %j',
    (text) => {
      expect(parseOrdinal(text)).toBeNull();
    },
  );

  it('compares numbers however they are written, but never a part with a chapter', () => {
    const same = (a: string, b: string) => sameOrdinal(parseOrdinal(a)!, parseOrdinal(b)!);
    expect(same('Chapter 21', 'TWENTY-ONE')).toBe(true);
    expect(same('XIV', 'Chapter Fourteen')).toBe(true);
    expect(same('CHAPTER ONE HUNDRED AND TWO', '102')).toBe(true);
    expect(same('第 3 章', '3')).toBe(true);
    expect(same('第二十一章', 'Chapter 21')).toBe(true);
    expect(same('第一百零二回', '102')).toBe(true);
    expect(same('Chapter 2', 'Chapter 3')).toBe(false);
    expect(same('Part 1', 'Chapter 1')).toBe(false);
  });

  it('lets a bare number stand for any kind, a group only when both are written alike', () => {
    const may = (label: string, heading: string) => mayCountSame(parseOrdinal(label)!, parseOrdinal(heading)!);
    expect(may('5', 'Lesson 5')).toBe(true);
    expect(may('II', 'Part II')).toBe(true);
    expect(may('1', 'Part One')).toBe(false);
    expect(may('II', 'Part III')).toBe(false);
    expect(may('Chapter 5', 'Lesson 5')).toBe(false);
    expect(may('Chapter 5', 'Part 5')).toBe(false);
    expect(may('Chapter 5', '4')).toBe(true);
  });

  it('knows which numbers introduce a group of chapters', () => {
    expect(isGroupOrdinal(parseOrdinal('PART TWO')!)).toBe(true);
    expect(isGroupOrdinal(parseOrdinal('第二部')!)).toBe(true);
    expect(isGroupOrdinal(parseOrdinal('Chapter 2')!)).toBe(false);
    expect(isGroupOrdinal(parseOrdinal('Appendix 2')!)).toBe(false);
    // As often a piece of a chapter as a group of them.
    expect(isGroupOrdinal(parseOrdinal('Section 2')!)).toBe(false);
  });
});

describe('joinOrdinal and splitTitle', () => {
  it('writes every number and name one way', () => {
    expect(joinOrdinal('CHAPTER SEVEN', 'The Long Road')).toBe('Chapter Seven: The Long Road');
    expect(joinOrdinal('CHAPTER 7', 'THE LONG ROAD')).toBe('CHAPTER 7: THE LONG ROAD');
    expect(joinOrdinal('7', 'The Long Road')).toBe('7. The Long Road');
    expect(joinOrdinal('PART IV', '')).toBe('Part IV');
    expect(joinOrdinal('第三章', '遠行')).toBe('第三章 遠行');
  });

  it.each(['Chapter Seven: The Long Road', '7. The Long Road', 'IV. The Long Road', 'Seven: The Long Road'])('takes %j apart again', (title) => {
    const { ordinal, name } = splitTitle(title);
    expect(name).toBe('The Long Road');
    expect(joinOrdinal(ordinal!.text, name)).toBe(title);
  });

  it('leaves a title without a number whole', () => {
    expect(splitTitle('1 Samuel')).toEqual({ ordinal: null, name: '1 Samuel' });
  });

  it('puts the number of a label in front of a title that lacks it, once', () => {
    const numbered = (label: string, title: string) => numberTitle(parseOrdinal(label)!, title);
    expect(numbered('Chapter 7', 'The Long Road')).toBe('Chapter 7: The Long Road');
    expect(numbered('Chapter 7', 'Chapter 7: The Long Road')).toBe('Chapter 7: The Long Road');
    expect(numbered('Chapter 7', '7 Forgotten Ruins')).toBe('7 Forgotten Ruins');
    // Two numbers in one label would contradict each other.
    expect(numbered('Chapter 7', '1 Samuel')).toBe('1 Samuel');
  });
});

describe('findHeading', () => {
  it('reads a tagged heading', () => {
    expect(headingOf(`<h2>The Salt Road</h2>${PROSE}`)).toMatchObject({ kind: 'heading', title: 'The Salt Road' });
  });

  it('reads a heading marked only by its class', () => {
    expect(headingOf(`<p class="chapter-title">The Salt Road</p>${PROSE}`).title).toBe('The Salt Road');
  });

  it.each([
    ['separate elements', '<p class="cn">7</p><p class="chapter-title">The Salt Road</p>', '7. The Salt Road'],
    ['one element with a line break', '<h1>CHAPTER 7<br/>The Salt Road</h1>', 'Chapter 7: The Salt Road'],
    ['adjacent spans without a space', '<h1><span>7</span><span>The Salt Road</span></h1>', '7 The Salt Road'],
    ['the number broken over two lines', '<h1>CHAPTER<br/>SEVEN</h1><h2>The Salt Road</h2>', 'Chapter SEVEN: The Salt Road'],
    ['a title left open by a comma', '<h1>PART TWO</h1><h2>Fire,</h2><h2>Flood &amp;</h2><h2>Famine</h2>', 'Part Two: Fire, Flood & Famine'],
  ])('joins number and title set as %s', (_, html, title) => {
    expect(headingOf(html + PROSE).title.toLowerCase()).toBe(title.toLowerCase());
  });

  it('gives a named section its own title, but not the name of whoever signed it', () => {
    expect(headingOf(`<h1>Introduction</h1><h2>Why Trees Lean</h2>${PROSE}`).title).toBe('Introduction: Why Trees Lean');
    expect(headingOf(`<h1>Foreword</h1><h2>Ann B. Example</h2>${PROSE}`).title).toBe('Foreword');
    expect(headingOf(`<h1>Preface</h1><h2>to the Second Edition</h2>${PROSE}`).title).toBe('Preface');
  });

  it('leaves a bare number bare when the text follows', () => {
    expect(headingOf(`<h1>7</h1>${PROSE}`)).toEqual({ kind: 'heading', title: '7', ordinal: '7' });
    expect(headingOf(`<h1>7</h1><p>“Who goes there?”</p>${PROSE}`).title).toBe('7');
  });

  it('drops the note reference at the end of a title', () => {
    expect(headingOf(`<h1>The Salt Road<sup>1</sup></h1>${PROSE}`).title).toBe('The Salt Road');
    expect(headingOf(`<h1>The Salt Road<a href="#n1">1</a></h1>${PROSE}`).title).toBe('The Salt Road');
  });

  it('does not take a signed epigraph for the heading below it', () => {
    const html = `<p class="epigraph">Every road is somebody’s way home.</p><p>—A. Traveller</p><h1>The Salt Road</h1>${PROSE}`;
    expect(headingOf(html).title).toBe('The Salt Road');
  });

  it('ignores a sub-heading after the text has started', () => {
    expect(headingOf(`${PROSE.repeat(3)}<p class="section-title">A Later Section</p>`).kind).toBe('opening');
    expect(headingOf(`${PROSE.repeat(15)}<h2>A Later Section</h2>`).kind).toBe('opening');
  });

  it('quotes the opening words when there is no heading', () => {
    const heading = headingOf(PROSE);
    expect(heading).toEqual({ kind: 'opening', title: '“The road ran on past the mill and nobody spoke…”' });
    expect(isOpeningWords(heading.title)).toBe(true);
  });

  it('names a page by its epub:type, its class or what is printed on it', () => {
    expect(headingOf('<section epub:type="dedication"><p>A. and B., always</p></section>')).toEqual({ kind: 'matter', title: 'Dedication' });
    expect(headingOf('<p>Copyright © 2001 by An Author. All rights reserved.</p>').title).toBe('Copyright');
    expect(headingOf('<p>For my brothers</p>').title).toBe('Dedication');
  });

  it('reads a heading drawn as a picture from its alt text, but not a file name', () => {
    expect(headingOf(`<div><img alt="Chapter 7"/></div>${PROSE}`).title).toBe('Chapter 7');
    expect(headingOf(`<div><img alt="img_0042.jpg"/></div>${PROSE}`).kind).toBe('opening');
  });

  it('trusts the document title only for what the book’s title cannot be', () => {
    expect(headingOf(PROSE, { docTitle: 'Chapter 4, The Book of Roads' }).title).toBe('Chapter 4');
    expect(headingOf(PROSE, { docTitle: 'Part Two: Fire, Flood | The Book of Roads' }).title).toBe('Part Two: Fire, Flood');
    expect(headingOf(PROSE, { docTitle: 'The Book of Roads' }).kind).toBe('opening');
  });

  it('says so when there is nothing to read', () => {
    expect(headingOf('<div><img src="plate.jpg"/></div>')).toEqual({ kind: 'none', title: '' });
  });
});

describe('shortening', () => {
  it('cuts a long title at a clause, else at a word', () => {
    const clause = `${'a road '.repeat(9)}ends: ${'and so on '.repeat(9)}`;
    expect(shortenTitle(clause)).toMatch(/ends$/);
    const words = shortenTitle('winding '.repeat(20).trim());
    expect(words.length).toBeLessThanOrEqual(MAX_HEADING_LENGTH + 1);
    expect(words).toMatch(/winding…$/);
  });

  it('marks opening words so they can be told from a title', () => {
    expect(isOpeningWords(openingWords('It was late.'))).toBe(true);
    expect(isOpeningWords(`${'The first sixty characters of a sentence, stored by an older import'.slice(0, 60)}...`)).toBe(true);
    expect(isOpeningWords('“Too Late to Turn Back”')).toBe(false);
    expect(isOpeningWords('The Road Goes On')).toBe(false);
  });
});

describe('isSectionWord', () => {
  it.each(['Introduction', 'TABLE OF CONTENTS', 'About the Author', 'Also by Ann Example', '目錄'])('%j', (text) => {
    expect(isSectionWord(text)).toBe(true);
  });
  it.each(['The Introduction of Trains', 'Indexing the World', 'The Salt Road'])('not %j', (text) => {
    expect(isSectionWord(text)).toBe(false);
  });
});

describe('regression: a heading is kept as it is printed', () => {
  it.each([
    'Day 1, Monday',
    'Vol. 1, No. 2',
    'Section 3.4 Results',
    'Chapter 1.2',
    'Chapter 10–12',
    'Appendix B-2 Tables',
    'Chapter 1 & 2',
    'Letter I Never Sent',
    'Day A New Start',
    'Chapter 7 - Rain',
    'PART TWO The Shore',
  ])('%j', (line) => {
    expect(headingOf(`<h1>${line.replace('&', '&amp;')}</h1>${PROSE}`).title).toBe(line);
  });

  it('knows its number and name all the same', () => {
    expect(headingOf(`<h1>Chapter 7 - Rain</h1>${PROSE}`)).toMatchObject({ ordinal: 'Chapter 7', name: 'Rain' });
  });

  it('reads a number of two words', () => {
    expect(headingOf(`<h1>CHAPTER TWO HUNDRED</h1>${PROSE}`).title).toBe('Chapter Two Hundred');
  });

  it('keeps ordinals, formulas and exponents whole', () => {
    expect(headingOf(`<h1>The 20<sup>th</sup> Century</h1>${PROSE}`).title).toBe('The 20th Century');
    expect(headingOf(`<h1><b>3</b>D Printing at Home</h1>${PROSE}`).title).toBe('3D Printing at Home');
    expect(headingOf(`<h1>E = mc<sup>2</sup></h1>${PROSE}`).title).toBe('E = mc2');
  });

  it('leaves letter-spaced capitals alone: closed up, the words would run together', () => {
    expect(headingOf(`<h1>T H E L O N G R O A D</h1>${PROSE}`).title).toBe('T H E L O N G R O A D');
  });
});

describe('regression: long headings of older novels', () => {
  const summary = 'The Captain is taken ill upon the road, the Widow Marsh lends her best cart, and the company comes at last to an inn whose keeper has sworn never again to open his door to travellers from the north, nor to anybody who asks the way there after dark, whatever the weather';

  it('keeps the number and the first clause of a tagged heading that sums up the chapter', () => {
    const { kind, title, ordinal, name } = headingOf(`<h2>CHAPTER II.<br/>${summary}</h2>${PROSE}`);
    expect({ kind, ordinal }).toEqual({ kind: 'heading', ordinal: 'Chapter II' });
    expect(title).toMatch(/^Chapter II: The Captain is taken ill/);
    expect(title.length).toBeLessThanOrEqual(MAX_HEADING_LENGTH + 1);
    expect(name).toBe(summary);
    expect(headingOf(`<h2>Chapter II The Reverend Mr. Amos Marsh, the Reverend Mr. Silas Pell, and ${summary}</h2>${PROSE}`).title).toMatch(
      /^Chapter II The Reverend Mr\. Amos Marsh, .*…$/,
    );
  });

  it('takes untagged text of that length for a paragraph', () => {
    expect(headingOf(`<p class="title">${summary}</p>${PROSE}`).kind).toBe('opening');
  });

  it('reads on when a heading breaks off at a colon', () => {
    expect(headingOf(`<h1>What the Miller Left Behind the Clock:</h1><h2>A Letter</h2>${PROSE}`).title).toBe('What the Miller Left Behind the Clock: A Letter');
  });
});

describe('regression: the first line of the story is not a title', () => {
  const under = (html: string, rest = PROSE) => headingOf(`<h2 class="chapterNumber">·38·</h2>${html}${rest}`).title;

  it.each([
    ['a word of dialogue', '<p class="opener"><span>M</span><span class="sc">ARCUS.”</span></p>'],
    ['a question', '<p class="opener">YOU HAVE LOST WHAT, OLD FRIEND?”</p>'],
    ['capitals that break off', '<p class="opener">I PUT OUT THE LAMP AND WENT DOWN TO</p>'],
    ['a line in capitals', '<p>IT WAS LATE IN THE YEAR</p>'],
    ['a class for first lines', '<p class="chapter-first-line">IT WAS LATE IN THE YEAR</p>'],
  ])('%s', (_, html) => {
    expect(under(html)).toBe('38');
  });

  it('nor is a line the next paragraph goes on with, or a numbered section', () => {
    expect(under('<h4 class="x">I PUT OUT THE LAMP</h4>', '<p>and went down.</p>')).toBe('38');
    expect(under('<p style="font-weight:bold">The lamp</p>', '<p>went out, and nobody spoke.</p>')).toBe('38');
    expect(headingOf(`<h1>Chapter 3</h1><h2>1. Overview</h2>${PROSE}`).title).toBe('Chapter 3');
  });

  it('but a line with a class for chapter titles is one, in capitals, quoted or open-ended', () => {
    expect(under('<p class="chapter-title">THE LONG ROAD</p>')).toBe('38. THE LONG ROAD');
    expect(under('<p class="chapter-title">“Who Goes There?”</p>')).toBe('38. “Who Goes There?”');
    expect(under('<p class="chapter-title">What the Mill Was Waiting For</p>')).toBe('38. What the Mill Was Waiting For');
  });
});

describe('regression: page numbers and running heads', () => {
  it.each([
    ['<p class="page">123</p><h1>Rain</h1>', 'Rain'],
    ['<span class="pagebreak">12</span><h1>Rain</h1>', 'Rain'],
    ['<h1><span epub:type="pagebreak">12</span>Rain</h1>', 'Rain'],
    ['<p class="hd"><b>ANN EXAMPLE</b></p><h1>Rain</h1>', 'Rain'],
  ])('%s', (html, title) => {
    expect(headingOf(html + PROSE, { docTitle: 'The Book of Roads', bookTitle: 'The Book of Roads: A Novel' }).title).toBe(title);
  });

  it('leaves the head of a letter or report the chapter opens with alone', () => {
    const under = (line: string) => headingOf(`<p class="cn">14</p><p class="head-1">${line}</p>${PROSE}`).title;
    expect(under('Report of the Miller to the Council.')).toBe('14');
    expect(under('Report of the Miller')).toBe('14');
  });

  it('reads a section name to its end when the line breaks inside it', () => {
    expect(headingOf(`<h1>Praise for the<br/>SALT ROAD BOOKS</h1>${PROSE}`).title).toBe('Praise for the SALT ROAD BOOKS');
  });

  it('keeps the book’s title as the heading of a title page', () => {
    const page = '<h1>The Book of Roads</h1><h2>Ann Example</h2>';
    expect(headingOf(page, { bookTitle: 'The Book of Roads' }).title).toBe('The Book of Roads');
    expect(headingOf('<h1>The Book of Roads</h1><h2>Volume 2</h2>', { bookTitle: 'The Book of Roads' }).ordinal).not.toBe('2');
  });

  it('does not mistake the first number of "1–3 John" for the book’s title', () => {
    expect(headingOf(`<p class="cn">1</p><p class="chapter-title">Light</p>${PROSE}`, { bookTitle: '1–3 John' }).title).toBe('1. Light');
  });
});

describe('regression: the kind of a page is not guessed', () => {
  const chapter = PROSE.repeat(12);

  it('does not name a chapter after the class or type of its first paragraph', () => {
    expect(headingOf(`<p class="Chapter-Epigraph">Every road is somebody’s way home.</p>${chapter}`).kind).toBe('opening');
    expect(headingOf(`<p class="introduction">The road ran on.</p>${chapter}`).kind).toBe('opening');
    expect(headingOf(`<section epub:type="dedication">${chapter}</section>`).kind).toBe('opening');
  });

  it.each([
    '<p>For a long time nobody spoke. Then the door opened and the lamp went out.</p>',
    '<p>For more information visit www.example.com</p>',
    '<p>For a free study guide please write to the publisher.</p>',
    '<p>For Orders of ten copies or more please contact the publisher.</p>',
    '<p>For Miriam the morning began early. She lit the lamp and went down to the mill.</p>',
    '<p>For God so loved the world.</p>',
    '<p>To the people of the shore the river was a wall.</p>',
    '<p>Photograph by Ann Example</p><p>© Ann Example</p>',
  ])('%s', (html) => {
    expect(headingOf(html).kind).toBe('opening');
  });

  it.each([
    ['Dedication', '<p>To<br/>Miriam</p>'],
    ['Dedication', '<p>For Miriam and Amos, who kept the lamps lit.</p>'],
    ['Dedication', '<p>To my parents</p>'],
    ['Dedication', '<p>In loving memory of Amos Marsh</p>'],
    ['Dedication', `<p>This book is dedicated to the crew. They kept the lamps lit all winter.</p>${PROSE}`],
    ['Copyright', '<p>THE BOOK OF ROADS</p><p>Copyright © 2001 by Ann Example</p><p>All rights reserved.</p>'],
    ['Copyright', '<p>First published in 2001</p><p>Example Press</p>'],
  ])('%s: %s', (title, html) => {
    expect(headingOf(html)).toEqual({ kind: 'matter', title });
  });
});

describe('regression: sub-headings and pictures', () => {
  it('does not join a title with the first heading below it', () => {
    expect(headingOf(`<h2>Trade Winds</h2><h2>Overview</h2>${PROSE}`).title).toBe('Trade Winds');
  });

  it('believes a picture called "title page" only on a page of its own', () => {
    expect(headingOf('<div><img alt="Title Page"/></div>').title).toBe('Title Page');
    expect(headingOf(`<div><img alt="Title Page"/></div>${PROSE.repeat(12)}`).kind).toBe('opening');
  });
});

describe('regression: titles that look like opening words', () => {
  it.each(['“If Only …”', 'To Be Continued...', '“Too Late to Turn Back”'])('%j is a title', (title) => {
    expect(isOpeningWords(title)).toBe(false);
    expect(headingOfTitle(title)).toEqual({ kind: 'heading', title, name: title });
  });

  it('reads the parts of a stored title back', () => {
    expect(headingOfTitle('Chapter 7: The Long Road')).toEqual({
      kind: 'heading',
      title: 'Chapter 7: The Long Road',
      ordinal: 'Chapter 7',
      name: 'The Long Road',
    });
    expect(headingOfTitle('Dedication')).toEqual({ kind: 'matter', title: 'Dedication', name: 'Dedication' });
    expect(headingOfTitle(openingWords('It was late.'))).toEqual({ kind: 'opening', title: '“It was late…”' });
  });

  it('always recognizes the opening words it makes', () => {
    for (const text of ['Wait…', 'He said “no” and left, and then nothing at all happened for a very long time.', 'What? Yes. '.repeat(9), '遠行的人在路上走了很久很久沒有說話也沒有停下來看一看路邊的花']) {
      expect(isOpeningWords(openingWords(text))).toBe(true);
    }
  });
});

/** Reads a page the way the renderer does, inline styles included. */
function styledHeadingOf(html: string, context?: HeadingContext) {
  document.body.innerHTML = html;
  const blocks = collectTextBlocks(document.body, { styleOf: computedStyleReader(document) });
  const heading = findHeading(blocks, context, document.body.textContent ?? '');
  document.body.innerHTML = '';
  return heading;
}
const LARGE = 'style="font-size: 24px"';

describe('regression: a number takes only the title printed below it', () => {
  it.each([
    ['a two-word title is no author', '<h2>4</h2><h2>Dark Water</h2>', '4. Dark Water'],
    ['a section number is not the chapter’s', '<h1>Rain</h1><h2>1</h2>', 'Rain'],
    ['nor is the lesson an answer key belongs to', '<h1>Answer Key</h1><h2>Chapter 1</h2>', 'Answer Key'],
    ['"Chapter" alone is no name', '<h1>Chapter</h1><h1>One</h1><h2>The Mill</h2>', 'One: The Mill'],
    ['nor on a line above the number', '<h1>CHAPTER</h1><h2>1</h2><h3>Dark Water</h3>', '1. Dark Water'],
    ['nor "Part" above the title', '<h1>Part</h1><h2>The Mill</h2>', 'The Mill'],
  ])('%s', (_, html, title) => {
    expect(headingOf(html + PROSE).title).toBe(title);
  });

  it('nor a printed page number that no class gives away', () => {
    expect(styledHeadingOf(`<p style="text-align: center">123</p><h1>Rain</h1>${PROSE}`).title).toBe('Rain');
    expect(headingOf(`<p>CHAPTER 2</p><h1>Rain</h1>${PROSE}`).title).toBe('Chapter 2: Rain');
  });
});

describe('regression: a chapter under the name of its part', () => {
  it.each([
    ['<p class="part-title">Part One: The Valley</p><h1>Chapter 1</h1><h2>Rain</h2>', 'Chapter 1: Rain'],
    ['<p>PART I</p><h1>1. Rain</h1>', '1. Rain'],
    ['<p>PART I</p><h1>Rain</h1>', 'Rain'],
  ])('%s', (html, title) => {
    expect(headingOf(html + PROSE.repeat(8)).title).toBe(title);
  });

  it('is told from the page of the part itself', () => {
    expect(headingOf('<p>PART ONE</p><h1>The Valley</h1><p>All roads lead home.</p>').title).toBe('Part One: The Valley');
  });
});

describe('regression: a title is complete unless it breaks off', () => {
  it.each([
    ['Moving On', 'The First Week'],
    ['Vitamin A', 'Good Sources'],
    ['Where I Come From', 'Overview'],
    ['What We Live For', 'Hope'],
  ])('%s / %s', (title, subheading) => {
    expect(headingOf(`<h1>${title}</h1><h2>${subheading}</h2>${PROSE}`).title).toBe(title);
  });

  it('goes on after "and", "the", a comma or a colon', () => {
    expect(headingOf(`<h1>The Mill and the</h1><h1>River</h1>${PROSE}`).title).toBe('The Mill and the River');
  });
});

describe('regression: a class that says "chapter" does not make a title', () => {
  it.each(['chapter-opener', 'chapter-text', 'chapter-start', 'chapter', 'email-heading'])('.%s', (name) => {
    for (const line of ['“Who goes there?”', '“You are late,” she said', 'Nobody answered', 'From: Ann Example']) {
      expect(headingOf(`<h2 class="chapter-number">1</h2><p class="${name}">${line}</p>${PROSE}`).title).toBe('1');
    }
  });

  it('nor does an id', () => {
    expect(headingOf(`<h2>1</h2><p id="chapter-title-1">Nobody answered</p>${PROSE}`).title).toBe('1');
    expect(headingOf(`<div id="chapter-title-1"><h2>1</h2><p>Nobody answered</p></div>${PROSE}`).title).toBe('1');
  });

  it.each(['“Stop!”', '“Stop,” she said.', 'Nobody answered.', 'Nobody answered,'])('nor does large type make one of %s', (line) => {
    expect(styledHeadingOf(`<h2>1</h2><p ${LARGE}>${line}</p>${PROSE}`).title).toBe('1');
  });

  it('nor of a sentence with no number above it', () => {
    expect(styledHeadingOf(`<p ${LARGE}>Nobody answered the door.</p>${PROSE}`).kind).toBe('opening');
    expect(styledHeadingOf(`<p ${LARGE}>Thank you for reading.</p><p>Sign up for our newsletter.</p>`).title).toBe('Newsletter');
    expect(styledHeadingOf(`<p ${LARGE}>THE MILL.</p>${PROSE}`).title).toBe('THE MILL.');
  });

  it('takes a bold first line only from a page that offers nothing better', () => {
    const bold = 'style="font-weight: bold"';
    expect(styledHeadingOf(`<p ${bold}>A Word before the Rain</p>${PROSE}`).title).toBe('A Word before the Rain');
    expect(styledHeadingOf(`<p ${bold}>A Word before the Rain</p><p ${LARGE}>The Mill</p>${PROSE}`).title).toBe('The Mill');
    expect(styledHeadingOf(`<p ${bold}>Thank you for buying this</p><p>book. Sign up for our newsletter.</p>`).title).toBe('Newsletter');
    expect(styledHeadingOf(`<p ${bold}>Nobody answered the door.</p>${PROSE}`).kind).toBe('opening');
  });

  it('nor of the words the next paragraph goes on with', () => {
    expect(styledHeadingOf(`<h2>1</h2><p ${LARGE}>Nobody answered</p><p>when the door opened.</p>${PROSE}`).title).toBe('1');
    expect(styledHeadingOf(`<h2>1</h2><p ${LARGE}>The Mill</p>${PROSE}`).title).toBe('1. The Mill');
  });
});

describe('regression: a title in a styled paragraph above a sub-heading', () => {
  it('names the chapter', () => {
    expect(headingOf(`<p class="chapter-title">The Mill</p><h2>Overview</h2>${PROSE}`).title).toBe('The Mill');
  });
});

describe('regression: numbers in a document title', () => {
  it.each(['1–2 Peter', '24 – A Novel', 'Seven - Ann Example', '3 - 2 - 1 Launch', 'Seven'])('%j does not number a page', (docTitle) => {
    expect(headingOf('<p>Thank you, everyone.</p>', { docTitle }).kind).toBe('opening');
  });
});

describe('regression: names on several lines, and their punctuation', () => {
  it.each([
    ['4<br/>Death<br/>by Water', '4. Death by Water'],
    ['Chapter 4<br/>Standing<br/>By the River', 'Chapter 4: Standing By the River'],
    ['4<br/>Rain in<br/>NYC', '4. Rain in NYC'],
    ['Chapter 3<br/>One<br/>by One', 'Chapter 3: One by One'],
    ['Notes<br/>from the Mill', 'Notes from the Mill'],
    ['Cover<br/>Story', 'Cover Story'],
    ['.NET Basics', '.NET Basics'],
    ['...And Nothing Else', '...And Nothing Else'],
    ['-ing Verbs', '-ing Verbs'],
    ['3<br/>.NET Basics', '3. .NET Basics'],
    ['3<br/>: Rain', '3. Rain'],
  ])('%s', (html, title) => {
    expect(headingOf(`<h1>${html}</h1>${PROSE}`).title).toBe(title);
  });
});

describe('regression: a picture’s description is not a title', () => {
  it.each(['Decorative line', 'Chapter ornament', 'Example Books logo', 'The Long Road', '7'])('%s', (alt) => {
    expect(headingOf(`<h2><img alt="${alt}"/></h2>${PROSE}`).kind).toBe('opening');
    expect(headingOf(`<p class="title"><img alt="${alt}"/></p>${PROSE}`).kind).toBe('opening');
  });
});

describe('regression: words that only begin like a number', () => {
  it.each(['Acts', 'Unite', 'Booker', 'Particle', 'Partial Credit'])('%s', (title) => {
    expect(headingOf(`<h1>${title}</h1>${PROSE}`)).toEqual({ kind: 'heading', title, name: title });
  });

  it('reads "Parte 1" as a number', () => {
    expect(parseOrdinal('Parte 1')).toMatchObject({ text: 'Parte 1', keyword: 'parte', rest: '' });
  });
});

describe('regression: front pages that are something else', () => {
  it('does not name a photo credit "Copyright"', () => {
    const page = '<p>COPYRIGHT © 2012 BY EXAMPLE PHOTOGRAPHY</p><p>Ann Example lives by a river and writes every day.</p>';
    expect(headingOf(page).title).not.toBe('Copyright');
  });

  it('finds dedications only near the front of the book', () => {
    const page = '<div class="dedication"><p>More from Example Books</p><p>Rain</p></div>';
    expect(headingOf(page, { index: 40 }).title).not.toBe('Dedication');
    expect(headingOf(page, { index: 3 }).title).toBe('Dedication');
  });

  it('does not name a half title or a poem "Dedication"', () => {
    expect(headingOf('<p>For Love of the River</p>', { bookTitle: 'For Love of the River: A Novel' }).title).not.toBe('Dedication');
    expect(headingOf('<p>To Autumn</p><p>Slow river, slow river</p><p>come round again</p>').title).not.toBe('Dedication');
  });
});

describe('regression: the first section of a chapter is not its name', () => {
  it.each([
    '1.1 Overview', 'I. Overview', 'A. Overview', '§ 1 Overview', '(a) Overview', 'Overview', 'Abstract', 'Summary',
    'Learning Objectives', 'Chapter Objectives', 'Before You Begin', 'Introduction', 'Key Terms', 'Exercise 1', 'Warm-up',
  ])('%s', (line) => {
    expect(headingOf(`<h1>Chapter 3</h1><h2>${line}</h2>${PROSE}`).title).toBe('Chapter 3');
  });

  it('nor is one of several headings of its rank', () => {
    expect(headingOf(`<h1>Week 1</h1><h2>Monday</h2>${PROSE}<h2>Tuesday</h2>${PROSE}`).title).toBe('Week 1');
    expect(headingOf(`<h1>Chapter 3</h1><h2>The Mill</h2>${PROSE.repeat(20)}<h2>The Weir</h2>`).title).toBe('Chapter 3');
    expect(headingOf(`<h1>Chapter 3</h1><h2>The Mill</h2>${PROSE}<h3>The Weir</h3>${PROSE}<h3>The Lock</h3>`).title).toBe('Chapter 3: The Mill');
  });

  it('unless its class says that it is the title', () => {
    expect(headingOf(`<h1>Chapter 1</h1><h2 class="chapter-title">Introduction</h2>${PROSE}<h2>Rain</h2>`).title).toBe('Chapter 1: Introduction');
  });
});

describe('regression: small headings', () => {
  it.each([
    ['an author', '<h4>Ann Example</h4><h2>The Weir</h2>', 'The Weir'],
    ['a series', '<h5>A Lock Keeper Mystery</h5><h1>The Lock</h1>', 'The Lock'],
    ['a kicker over a number', '<h4>LEARNING THE ROPES</h4><h1>Chapter 7: The Weir</h1>', 'Chapter 7: The Weir'],
    ['a section word', '<h5>Introduction</h5><h1>The Lock</h1>', 'The Lock'],
    ['an author over a styled title', '<h4>Ann Example</h4><p class="chapter-title">The Weir</p>', 'The Weir'],
    ['the part', `<h5>PART ONE</h5><h1>The Lock</h1>${PROSE.repeat(8)}`, 'The Lock'],
  ])('%s does not displace the title', (_, html, title) => {
    expect(headingOf(html + PROSE).title).toBe(title);
  });

  it('do not name the number above them', () => {
    expect(headingOf(`<p class="chapter-number">1</p><p class="chapter-title">Rain</p><h4>Water finds a way.</h4>${PROSE}`).title).toBe('1. Rain');
    expect(headingOf(`<h2>Chapter 1</h2><h4>Water finds a way</h4>${PROSE}`).title).toBe('Chapter 1');
  });

  it('count when they carry the number, or when there is no other heading', () => {
    expect(headingOf(`<h4>CHAPTER ONE</h4><h2>The Weir</h2>${PROSE}`).title).toBe('Chapter One: The Weir');
    expect(headingOf(`<h5>7</h5><h2>The Weir</h2>${PROSE}`).title).toBe('7. The Weir');
    expect(headingOf(`<h4>The Weir</h4>${PROSE}`).title).toBe('The Weir');
  });
});

describe('regression: the first line of the story in large type', () => {
  it.each([
    '— Qui va là ?', '« Ouvrez ! »', '— Non, dit Anne', '—¿Quién va?', '—No —dijo Ana', '»Halt!«, rief Anna', '„Halt“, rief Anna', '「站住！」', '天亮了。',
    '"Stop," he said', "'Stop,' said Anna", '‘Stop,’ he said', 'Stop! — he said', 'She ran—', 'Fire!', 'Who knows?', 'Halt!« rief Anna',
  ])('%s', (line) => {
    expect(styledHeadingOf(`<h2>1</h2><p ${LARGE}>${line}</p>${PROSE}`).title).toBe('1');
    expect(styledHeadingOf(`<h2>1</h2><p ${LARGE}>${line}</p>`).title).toBe('1');
  });
});

describe('regression: a question or a quotation in large type is a name when it is capitalized like one', () => {
  it.each(['Who Goes There?', 'WHO GOES THERE?', 'Why Do We Come to the River?', '“The River Is Mine”', 'Fire! Fire!', 'Rain—the End of Summer'])(
    '%s',
    (name) => {
      expect(styledHeadingOf(`<h2>1</h2><p ${LARGE}>${name}</p>${PROSE}`).title).toBe(`1. ${name}`);
    },
  );
});

describe('regression: an ornament under the number', () => {
  it.each(['* * *', '❖', '— —'])('%s', (line) => {
    expect(headingOf(`<h1>Chapter 1</h1><h2>${line}</h2>${PROSE}`).title).toBe('Chapter 1');
    expect(headingOf(`<h1>Chapter 1</h1><p class="chapter-title">${line}</p>${PROSE}`).title).toBe('Chapter 1');
    expect(headingOf(`<h1>Chapter 1<br/>${line}</h1>${PROSE}`).title).toBe('Chapter 1');
    expect(styledHeadingOf(`<h2>7</h2><p ${LARGE}>${line}</p>${PROSE}`).title).toBe('7');
  });
});

describe('regression: what the page prints outweighs what its file says', () => {
  it('a printed title and the title of the document', () => {
    expect(styledHeadingOf(`<p ${LARGE}>Rain</p>${PROSE}`, { docTitle: 'Introduction' }).title).toBe('Rain');
    expect(headingOf(PROSE, { docTitle: 'Introduction' }).title).toBe('Introduction');
  });

  it('a printed part number and the type of a title page', () => {
    expect(headingOf('<section epub:type="titlepage"><h1>Part Two</h1><h2>The Coast</h2></section>').title).toBe('Part Two: The Coast');
    expect(headingOf('<section epub:type="titlepage"><h1>The Coast</h1><h2>Ann Example</h2></section>').title).toBe('Title Page');
  });
});

describe('regression: hostile text', () => {
  it.each([
    ['spaces', ' '.repeat(100_000)],
    ['numbers', '1 '.repeat(50_000)],
    ['dashes', 'Chapter 1' + ' -'.repeat(50_000)],
    ['capitals', 'A '.repeat(50_000)],
    ['full stops', `Chapter ${'1.'.repeat(50_000)}`],
    ['quotes', '“'.repeat(100_000)],
    ['praise', `Praise for ${'x '.repeat(50_000)}`],
  ])('reads %s in linear time', (_, text) => {
    const started = performance.now();
    parseOrdinal(text);
    splitTitle(text);
    isSectionWord(text);
    shortenTitle(text);
    openingWords(text);
    isOpeningWords(text);
    headingOfTitle(text);
    findHeading([{ tag: 'p', level: 0, text, length: text.length, hint: text, classes: text, types: '', style: null, image: text }], { docTitle: text }, text);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('regression: Chinese chapter numbers', () => {
  it.each([
    ['第１２章　雨夜', '第１２章', '雨夜'],
    ['第一部分 春天', '第一部分', '春天'],
    ['第兩百零三章', '第兩百零三章', ''],
    ['第 一 章　雨夜', '第 一 章', '雨夜'],
    ['第一章：雨夜', '第一章', '雨夜'],
    ['第三章、雨夜', '第三章', '雨夜'],
    ['【第三章】雨夜', '第三章', '雨夜'],
    ['第三幕', '第三幕', ''],
    ['第二編 制度', '第二編', '制度'],
    ['第五課', '第五課', ''],
    ['第二冊', '第二冊', ''],
    ['卷一　風起', '卷一', '風起'],
    ['卷之三', '卷之三', ''],
    ['上篇', '上篇', ''],
    ['下卷 歸來', '下卷', '歸來'],
  ])('%j', (text, ordinal, rest) => {
    expect(parseOrdinal(text)).toMatchObject({ text: ordinal, rest });
  });

  it.each(['第三回合', '第一集團軍', '第一場雪', '第二部隊', '卷一百姓', '上部隊', '第一節課'])('leaves the word %j whole', (text) => {
    expect(parseOrdinal(text)).toBeNull();
  });

  it('counts parts, chapters and sections apart', () => {
    const same = (a: string, b: string) => sameOrdinal(parseOrdinal(a)!, parseOrdinal(b)!);
    expect(same('第１２章', '第十二章')).toBe(true);
    expect(same('第兩百章', '第二百章')).toBe(true);
    expect(same('第廿一回', '第二十一回')).toBe(true);
    expect(same('卷二', '第二卷')).toBe(true);
    expect(same('第 二 十 章', '第20章')).toBe(true);
    expect(mayCountSame(parseOrdinal('第一章')!, parseOrdinal('第一節')!)).toBe(false);
    for (const part of ['第一部分', '第二編', '卷一', '上篇']) expect(isGroupOrdinal(parseOrdinal(part)!)).toBe(true);
  });

  it('joins a number that ends in a fullwidth colon to the title below it', () => {
    expect(headingOf(`<h1>第一章：</h1><h2>雨夜</h2>${PROSE}`)).toMatchObject({ title: '第一章 雨夜', ordinal: '第一章', name: '雨夜' });
    expect(headingOf(`<h1>第１章</h1><h2>雨夜</h2>${PROSE}`).title).toBe('第１章 雨夜');
    expect(headingOf(`<h1>上篇</h1><h2>雨夜</h2>${PROSE}`).title).toBe('上篇 雨夜');
  });
});

describe('regression: Chinese names of front and back matter', () => {
  it.each(['楔子', '序章', '終章', '终章', '自序', '代序', '推薦序', '推荐序', '导读', '導讀', '跋', '结语', '番外', '鸣谢', '作者簡介', '參考文獻', '目次'])(
    '%s names a page',
    (name) => {
      expect(headingOf(`<p>${name}</p><p>${'夜色漸漸深了，街上沒有人說話。'.repeat(20)}</p>`)).toMatchObject({ kind: 'matter', title: name });
    },
  );

  it.each([
    ['前　言', '前言'],
    ['目　　錄', '目錄'],
    ['後 記', '後記'],
  ])('closes up the spaced-out %j', (printed, name) => {
    expect(headingOf(`<h2>${printed}</h2>${PROSE}`)).toMatchObject({ kind: 'matter', title: name });
  });

  it('joins the title below without a Latin colon', () => {
    expect(headingOf(`<h2>楔子</h2><h3>風起</h3>${PROSE}`)).toMatchObject({ kind: 'matter', title: '楔子 風起' });
    expect(headingOf(`<h2>附錄：</h2><h3>年表</h3>${PROSE}`)).toMatchObject({ kind: 'matter', title: '附錄 年表' });
    expect(headingOfTitle('楔子 風起').kind).toBe('matter');
  });

  it('leaves titles that only begin with such a word alone', () => {
    expect(isSectionWord('序列之謎')).toBe(false);
    expect(isSectionWord('版權戰爭')).toBe(false);
    expect(headingOf(`<h1>結論 之前</h1>${PROSE}`).title).toBe('結論 之前');
  });
});

describe('regression: chapters numbered with a Chinese numeral alone', () => {
  it.each([
    ['一', '一'],
    ['十二', '十二'],
    ['（三）', '三'],
    ['二、', '二'],
  ])('%j is a number', (text, number) => {
    expect(parseOrdinal(text)).toMatchObject({ text: number, rest: '' });
  });

  it.each(['百', '千', '一生', '三十而立', '一百萬'])('%j is a word', (text) => {
    expect(parseOrdinal(text)).toBeNull();
  });

  it('joins the number to its title the Chinese way and takes it apart again', () => {
    expect(headingOf(`<h2>一</h2><h2>雨夜</h2>${PROSE}`)).toMatchObject({ title: '一、雨夜', ordinal: '一', name: '雨夜' });
    expect(splitTitle('一、雨夜')).toMatchObject({ ordinal: { text: '一' }, name: '雨夜' });
    expect(headingOfTitle('十二、雨夜')).toMatchObject({ ordinal: '十二', name: '雨夜' });
    expect(sameOrdinal(parseOrdinal('十二')!, parseOrdinal('第12章')!)).toBe(true);
  });
});

describe('regression: Chinese text that is no title', () => {
  const BODY = `<p>${'夜色漸漸深了，街上沒有人說話。'.repeat(20)}</p>`;
  const styled = (html: string, context?: HeadingContext) => {
    document.body.innerHTML = html;
    return findHeading(collectTextBlocks(document.body, { styleOf: computedStyleReader(document) }), context, document.body.textContent ?? '');
  };

  it('does not take a sentence set in large or bold type for the heading', () => {
    expect(styled(`<p style="font-size:24px">那天夜裡，他終於回到了家。</p>${BODY}`)).toMatchObject({ kind: 'opening' });
    expect(styled(`<p style="font-weight:bold">那天夜裡，他終於回到了家。</p>${BODY}`)).toMatchObject({ kind: 'opening' });
    expect(styled(`<p style="font-size:24px">歸途</p>${BODY}`)).toMatchObject({ kind: 'heading', title: '歸途' });
  });

  it.each(['謹以此書獻給我的母親', '谨以此书献给我的母亲', '獻給所有遠行的人', '献给小明'])('reads %j as the dedication', (text) => {
    expect(headingOf(`<p>${text}</p>`, { index: 2 })).toEqual({ kind: 'matter', title: 'Dedication' });
  });

  it.each(['图书在版编目（CIP）数据', '侵权必究', '國際書號：978-957-00-0000-0'])('reads a page with %j as the copyright page', (text) => {
    expect(headingOf(`<p>歸途</p><p>${text}</p>`, { index: 1 })).toEqual({ kind: 'matter', title: 'Copyright' });
  });

  it('never cuts a rare character in half', () => {
    expect(openingWords(`${'山'.repeat(23)}𠮷野家${'水'.repeat(20)}`)).toBe(`“${'山'.repeat(23)}…”`);
    expect(shortenTitle(`${'山'.repeat(99)}𠮷野家`)).toBe(`${'山'.repeat(99)}…`);
  });

  it('shortens a long title at its punctuation', () => {
    expect(shortenTitle(`${'山'.repeat(60)}：${'水'.repeat(60)}`)).toBe('山'.repeat(60));
  });
});

describe('regression: Chinese numbers in running text and unusual places', () => {
  it.each(['第一章里我们讲过这个故事。', '第二部电影上映后，他就出名了。'])('takes %j for text', (text) => {
    expect(headingOf(`<p>${text}</p>${PROSE}`)).toMatchObject({ kind: 'opening' });
  });

  it('keeps both lines of a classical chapter title', () => {
    expect(headingOf(`<h1>第一回</h1><h2>甄士隱夢幻識通靈</h2><h2>賈雨村風塵懷閨秀</h2>${PROSE}`).title).toBe(
      '第一回 甄士隱夢幻識通靈 賈雨村風塵懷閨秀',
    );
    expect(headingOf(`<h1>第一回</h1><h2>雨夜</h2><h2>歸途</h2>${PROSE}`).title).toBe('第一回 雨夜');
  });

  it('reads digits before a Chinese title', () => {
    expect(headingOf(`<h2>１</h2><h2>雨夜</h2>${PROSE}`)).toMatchObject({ title: '1. 雨夜', ordinal: '1', name: '雨夜' });
    expect(headingOfTitle('1、雨夜')).toMatchObject({ title: '1、雨夜', ordinal: '1', name: '雨夜' });
    expect(headingOfTitle('１２．雨夜')).toMatchObject({ ordinal: '12', name: '雨夜' });
    expect(headingOfTitle('3.5億人').ordinal).toBeUndefined();
  });

  it('joins a numbered appendix or side story to its title', () => {
    expect(headingOf(`<h2>附錄一</h2><h2>年表</h2>${PROSE}`)).toMatchObject({ title: '附錄一 年表', name: '年表' });
    expect(headingOf(`<h2>番外2</h2><h2>雪夜</h2>${PROSE}`).title).toBe('番外2 雪夜');
    expect(mayCountSame(parseOrdinal('第一章')!, parseOrdinal('附錄一')!)).toBe(false);
  });
});

describe('regression: Chinese document titles', () => {
  it.each(['第一章 雨夜｜歸途', '歸途－第一章 雨夜', '第一章 雨夜_歸途'])('reads the chapter out of %j', (docTitle) => {
    expect(headingOf('<p>夜色漸深</p>', { docTitle, bookTitle: '歸途' })).toMatchObject({ title: '第一章 雨夜', ordinal: '第一章', name: '雨夜' });
  });

  it('splits a number from its title at a fullwidth tilde or slash', () => {
    expect(parseOrdinal('第一章～雨夜')).toMatchObject({ rest: '雨夜' });
    expect(parseOrdinal('第一章／雨夜')).toMatchObject({ rest: '雨夜' });
  });
});

describe('regression: formal Chinese numerals', () => {
  it('reads 第壹章 as a chapter number', () => {
    expect(headingOf(`<h2>第壹章</h2><h2>雨夜</h2>${PROSE}`)).toMatchObject({ title: '第壹章 雨夜', ordinal: '第壹章', name: '雨夜' });
    expect(sameOrdinal(parseOrdinal('卷貳拾參')!, parseOrdinal('第二十三卷')!)).toBe(true);
    expect(sameOrdinal(parseOrdinal('第贰章')!, parseOrdinal('第2章')!)).toBe(true);
  });
});

describe('regression: a Chinese chapter in halves, its name on the next line', () => {
  it.each(['第一章（上）', '第一章 (下)'])('keeps the name under %s', (number) => {
    const found = headingOf(`<h2>${number}</h2><h2>雨夜</h2>${PROSE}`);
    expect(found.title).toBe(`${number} 雨夜`);
    expect(found.name).toBe('雨夜');
  });
});

describe('regression: 正文 in front of a chapter number', () => {
  it('does not hide the number', () => {
    expect(parseOrdinal('正文 第一章 雨夜')).toMatchObject({ text: '第一章', rest: '雨夜' });
    expect(headingOf(`<h1>正文 第一章</h1><h2>雨夜</h2>${PROSE}`).title).toBe('第一章 雨夜');
    expect(parseOrdinal('正文第一页')).toBeNull();
  });
});
