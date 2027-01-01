import { describe, expect, it, vi } from 'vitest';
import type { NavigationItem } from '~types/book';
import { applyTitles, openingExcerpt, planTitleRequests } from './titleRequests';

const item = (id: string, label: string, href = `${id}.xhtml`, subitems?: NavigationItem[]): NavigationItem => ({
  id,
  href,
  label,
  ...(subitems ? { subitems } : {}),
});

describe('planTitleRequests', () => {
  it('asks only for entries without a title, with the titles around them', () => {
    const toc = [
      item('a', 'The Shore', undefined, [item('b', 'Salt'), item('c', 'Chapter 2', 'b.xhtml#two'), item('d', 'Sand')]),
    ];
    expect(planTitleRequests(toc)).toEqual([
      { id: 'c', label: 'Chapter 2', href: 'b.xhtml#two', parent: 'The Shore', previous: 'Salt', next: 'Sand' },
    ]);
  });

  it('asks for quoted opening words and cut-off sentences too', () => {
    const cut = `${'The road ran on past the mill, and nobody spoke until they had left it'.slice(0, 60)}...`;
    const toc = [item('a', 'Salt'), item('b', '“The road ran on…”'), item('c', cut)];
    expect(planTitleRequests(toc).map((r) => r.id)).toEqual(['b', 'c']);
  });

  it('asks for everything when nothing is missing, or when titles are to be translated', () => {
    const good = [item('a', 'Salt'), item('b', 'Sand')];
    expect(planTitleRequests(good).map((r) => r.id)).toEqual(['a', 'b']);
    expect(planTitleRequests([item('a', 'Salt'), item('b', '2')], true).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('counts a book whose only junk labels are groups without a page of their own as one with nothing missing', () => {
    const toc = [
      item('p', 'Part One', 'a.xhtml', [item('a', 'Salt'), item('b', 'Sand')]),
      item('q', 'Part Two', 'c.xhtml', [item('c', 'Stone')]),
    ];
    // Nothing on a page says what the parts are called; asking again rewrites the chapters.
    expect(planTitleRequests(toc).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('does not take a title printed in quotation marks for opening words', () => {
    expect(planTitleRequests([item('a', '“If Only …”'), item('b', 'To Be Continued...'), item('c', '3')]).map((r) => r.id)).toEqual(['c']);
  });

  it('leaves out entries the book cannot display', () => {
    expect(planTitleRequests([item('a', '1'), { ...item('b', '2'), unresolved: true }]).map((r) => r.id)).toEqual(['a']);
  });

  it('never reads a group’s first child as the text of the group', () => {
    const toc = [
      item('p', '*FIX_part.int', 'c1.xhtml', [item('c1', 'Salt'), item('c2', 'Sand')]),
      item('q', 'Part Two', 'c3.xhtml', [item('c3', 'Stone')]),
    ];
    // The placeholder can be named from its children; "Part Two" has nothing to be named from.
    expect(planTitleRequests(toc)).toEqual([
      { id: 'p', label: '*FIX_part.int', href: null, next: 'Salt', children: ['Salt', 'Sand'] },
    ]);
  });

  it('gives entries that share an id separate ones', () => {
    const toc = [item('x', '1', 'a.xhtml'), item('x', '2', 'b.xhtml'), item('', '3', 'c.xhtml')];
    const ids = planTitleRequests(toc).map((r) => r.id);
    expect(new Set(ids).size).toBe(3);
  });
});

describe('applyTitles', () => {
  it('puts each title on the entry that was asked about, even when ids repeat', () => {
    const toc = [item('x', '1', 'a.xhtml'), item('x', '2', 'b.xhtml')];
    const [first, second] = planTitleRequests(toc);
    const out = applyTitles(toc, new Map([[first.id, 'Salt'], [second.id, 'Sand']]));
    expect(out.map((i) => [i.href, i.label])).toEqual([['a.xhtml', '1. Salt'], ['b.xhtml', '2. Sand']]);
    expect(new Set(out.map((i) => i.id)).size).toBe(2);
  });

  it('keeps the number of a numbered entry, once', () => {
    const toc = [item('a', 'Chapter 7'), item('b', 'CHAPTER EIGHT'), item('c', 'Chapter 9'), item('d', '第十章')];
    const titles = new Map([
      ['a', 'The Long Road'],
      ['b', 'Chapter 8: The Mill'],
      ['c', '9 Forgotten Ruins'],
      ['d', 'Far Travels (遠行)'],
    ]);
    expect(applyTitles(toc, titles).map((i) => i.label)).toEqual([
      'Chapter 7: The Long Road',
      'Chapter 8: The Mill',
      '9 Forgotten Ruins',
      '第十章 Far Travels (遠行)',
    ]);
  });

  it('keeps every other label, every href and the nesting', () => {
    const toc = [item('a', 'The Shore', undefined, [item('b', '1', 'a.xhtml#s1')])];
    const out = applyTitles(toc, new Map([['b', 'Salt']]));
    expect(out).toEqual([item('a', 'The Shore', undefined, [item('b', '1. Salt', 'a.xhtml#s1')])]);
  });

  it('refuses an answer that says less than the label', () => {
    expect(applyTitles([item('a', 'Salt'), item('b', 'Sand')], new Map([['a', '  '], ['b', 'Chapter 2']])).map((i) => i.label)).toEqual([
      'Salt',
      'Sand',
    ]);
  });

  it('regression: takes a number where the label says nothing', () => {
    const titles = new Map([['a', 'Chapter One'], ['b', 'Untitled'], ['c', 'Chapter Three']]);
    const labelsOf = (labels: string[]) =>
      applyTitles(labels.map((label, i) => ({ id: 'abc'[i], href: `c${i}.xhtml`, label })), titles).map(({ label }) => label);
    expect(labelsOf(['ch01.xhtml', 'ch02.xhtml', 'ch03.xhtml'])).toEqual(['Chapter One', 'ch02.xhtml', 'Chapter Three']);
    expect(labelsOf(['The Long Road', 'The Long Road', 'The Long Road'])).toEqual(['Chapter One', 'The Long Road', 'Chapter Three']);
    expect(labelsOf(['1', '2', 'Wind'])).toEqual(['1', '2', 'Wind']);
  });
});

describe('openingExcerpt', () => {
  it('drops the running head and keeps the lines apart', () => {
    expect(openingExcerpt('THE BOOK OF ROADS\n 7 \n\nSalt  and sand', 'The Book of Roads', 100)).toBe('7\nSalt and sand');
    expect(openingExcerpt('Salt and sand', '', 4)).toBe('Salt');
    expect(openingExcerpt('The Book of Roads', 'The Book of Roads', 100)).toBe('The Book of Roads');
  });
});

describe('regression: an excerpt of a long chapter', () => {
  it('compares no more lines with the running head than the excerpt holds', () => {
    const line = 'The boat was in the harbor.';
    const normalize = vi.spyOn(String.prototype, 'normalize');
    try {
      const text = `The Tide\n${`${line}\n`.repeat(500)}`;
      expect(openingExcerpt(text, 'The Tide', 60)).toBe(`${line}\n${line}\nThe`);
      expect(normalize.mock.contexts.filter((value) => String(value) === line).length).toBeLessThan(5);
    } finally {
      normalize.mockRestore();
    }
  });
});

describe('regression: openingExcerpt cutting through a surrogate pair', () => {
  it('drops the half character the limit would leave at the end', () => {
    // "\u{20BB7}" (a rare ideograph) and an emoji take two code units each.
    expect(openingExcerpt('abc\u{20BB7}def', '', 4)).toBe('abc');
    expect(openingExcerpt('abc\u{1F600}def', '', 4)).toBe('abc');
    expect(openingExcerpt('abc\u{20BB7}def', '', 5)).toBe('abc\u{20BB7}');
    expect(openingExcerpt('\u{20BB7}', '', 1)).toBe('');
  });
});
