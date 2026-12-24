/**
 * `chapterShape` — spine normalization, how a chapter is named
 * and the extraction loop's yield rule.
 */
import { describe, it, expect } from 'vitest';
import {
  collectSpineItems,
  deriveChapterHeading,
  shouldYieldToMainThread,
  YIELD_AFTER_MS,
} from './chapterShape';
import { MAX_HEADING_LENGTH } from '@lib/epub/structure/headings';

const docFrom = (html: string): Document =>
  new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html');

describe('collectSpineItems', () => {
  it('walks an `each`-style spine in order', () => {
    const items = [{ href: 'a.html' }, { href: 'b.html' }, { href: 'c.html' }];
    const spine = { each: (cb: (i: { href: string }) => void) => items.forEach(cb) };

    expect(collectSpineItems(spine)).toEqual(items);
  });

  it('reads a plain `items` array when there is no walker', () => {
    const items = [{ href: 'a.html' }, { href: 'b.html' }];

    expect(collectSpineItems({ items })).toEqual(items);
  });

  it('copies the array rather than aliasing it', () => {
    const items = [{ href: 'a.html' }];

    const collected = collectSpineItems({ items });
    items.push({ href: 'late.html' });

    expect(collected).toHaveLength(1);
  });

  it('prefers the walker when a spine somehow offers BOTH', () => {
    const spine = {
      each: (cb: (i: { href: string }) => void) => cb({ href: 'from-each.html' }),
      items: [{ href: 'from-items.html' }],
    };

    expect(collectSpineItems(spine)).toEqual([{ href: 'from-each.html' }]);
  });

  it('regression: lists a file the spine names twice only once', () => {
    const items = [{ href: 'a.html' }, { href: 'b.html' }, { href: 'b.html' }, { href: 'c.html' }];
    const each = (cb: (i: { href: string }) => void) => items.forEach(cb);

    expect(collectSpineItems({ each }).map((item) => item.href)).toEqual(['a.html', 'b.html', 'c.html']);
    expect(collectSpineItems({ items })).toHaveLength(3);
  });

  it('regression: leaves out entries whose manifest item is missing', () => {
    const items = [{ href: 'a.html' }, { href: undefined }, { href: undefined }, { href: 'b.html' }];

    expect(collectSpineItems({ items })).toEqual([{ href: 'a.html' }, { href: 'b.html' }]);
  });

  it('yields an empty list for an empty, absent or shapeless spine', () => {
    expect(collectSpineItems({ items: [] })).toEqual([]);
    expect(collectSpineItems({})).toEqual([]);
    expect(collectSpineItems(null)).toEqual([]);
    expect(collectSpineItems(undefined)).toEqual([]);
  });
});

describe('deriveChapterHeading', () => {
  const PROSE = `<p>${'The road ran on past the mill and nobody spoke. '.repeat(6)}</p>`;

  it('reads the heading at the top of the page, whatever its level', () => {
    const doc = docFrom(`<h2>The Salt Road</h2>${PROSE}<h1>A Later Section</h1>`);

    expect(deriveChapterHeading(doc, 'body text', 0).title).toBe('The Salt Road');
  });

  it('joins a chapter number with the title set under it', () => {
    const doc = docFrom(`<p class="cn">CHAPTER 7</p><p class="chapter-title">The Salt Road</p>${PROSE}`);

    expect(deriveChapterHeading(doc, 'body text', 6).title).toBe('Chapter 7: The Salt Road');
  });

  it('collapses every run of whitespace, newlines included', () => {
    const doc = docFrom(`<h1>  A \n\t  long   title  </h1>${PROSE}`);

    expect(deriveChapterHeading(doc, '', 0).title).toBe('A long title');
  });

  it('shortens an over-long heading at a word, never mid-word', () => {
    const doc = docFrom(`<h1>${'seventeen '.repeat(20)}</h1>${PROSE}`);

    const { title } = deriveChapterHeading(doc, '', 0);

    expect(title.length).toBeLessThanOrEqual(MAX_HEADING_LENGTH + 1);
    expect(title).toMatch(/seventeen…$/);
  });

  it('quotes the opening words of a chapter with no heading, so they cannot pass for a title', () => {
    const doc = docFrom(PROSE);

    expect(deriveChapterHeading(doc, 'body text', 3).title).toBe('“The road ran on past the mill and nobody spoke…”');
  });

  it('names a copyright page that has no heading', () => {
    const doc = docFrom('<p>Copyright © 2001 by An Author</p><p>All rights reserved.</p>');

    expect(deriveChapterHeading(doc, 'Copyright © 2001 by An Author All rights reserved.', 2).title).toBe('Copyright');
  });

  it('takes the page name from the document title when the page shows none', () => {
    const doc = new DOMParser().parseFromString(
      '<html><head><title>Dedication</title></head><body><p>A. and B., always</p></body></html>',
      'text/html',
    );

    expect(deriveChapterHeading(doc, 'A. and B., always', 2).title).toBe('Dedication');
  });

  it('calls a picture-only first page the cover', () => {
    const doc = docFrom('<div><img src="a.jpg" alt=""/></div>');

    expect(deriveChapterHeading(doc, '', 0).title).toBe('Cover');
  });

  it('gives an empty page a 1-BASED positional name that does not claim to be a chapter', () => {
    expect(deriveChapterHeading(docFrom(''), '', 0).title).toBe('Section 1');
    expect(deriveChapterHeading(docFrom(''), '   ', 4).title).toBe('Section 5');
    expect(deriveChapterHeading(docFrom('<img src="plate.jpg"/>'), '', 7).title).toBe('Section 8');
  });

  it('says what kind of title it found', () => {
    const kindOf = (html: string, text = 'body text', index = 3) => deriveChapterHeading(docFrom(html), text, index).kind;

    expect(kindOf(`<h1>“If Only …”</h1>${PROSE}`)).toBe('heading');
    expect(kindOf(`<h1>Dedication</h1>${PROSE}`)).toBe('matter');
    expect(kindOf(PROSE)).toBe('opening');
    expect(kindOf('', '')).toBe('none');
    expect(kindOf('<img src="a.jpg"/>', '', 0)).toBe('matter');
  });

  it('passes the title of the book and the position of the file on', () => {
    const titleAt = (index: number, bookTitle?: string) => deriveChapterHeading(docFrom('<p>To Paradise</p>'), 'To Paradise', index, bookTitle).title;

    expect(titleAt(2)).toBe('Dedication');
    expect(titleAt(2, 'To Paradise: A Novel')).toBe('“To Paradise…”');
    expect(titleAt(40)).toBe('“To Paradise…”');
  });
});

describe('shouldYieldToMainThread', () => {
  it('yields only once the frame budget is EXCEEDED', () => {
    expect(shouldYieldToMainThread(0, YIELD_AFTER_MS + 0.5)).toBe(true);
    expect(shouldYieldToMainThread(0, YIELD_AFTER_MS)).toBe(false);
    expect(shouldYieldToMainThread(0, YIELD_AFTER_MS - 0.5)).toBe(false);
  });

  it('measures the elapsed span, not the absolute clock', () => {
    expect(shouldYieldToMainThread(1_000_000, 1_000_000 + YIELD_AFTER_MS + 1)).toBe(true);
    expect(shouldYieldToMainThread(1_000_000, 1_000_001)).toBe(false);
  });
});
