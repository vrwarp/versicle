import { describe, it, expect } from 'vitest';
import { cn, formatToastBookTitle, textWithoutRuby } from './utils';

describe('utils', () => {
  it('should merge class names', () => {
    expect(cn('c1', 'c2')).toBe('c1 c2');
  });

  it('should handle conditional classes', () => {
    const isTrue = true;
    const isFalse = false;
    expect(cn('c1', isTrue ? 'c2' : '', isFalse ? 'c3' : '')).toBe('c1 c2');
  });

  it('should handle arrays', () => {
    expect(cn(['c1', 'c2'])).toBe('c1 c2');
  });

  it('should handle objects', () => {
    expect(cn({ c1: true, c2: false })).toBe('c1');
  });

  it('should handle tailwind conflicts', () => {
      // clsx + tailwind-merge behavior
      expect(cn('px-2 py-1', 'p-4')).toBe('p-4');
  });

  it('should handle mixed inputs', () => {
      expect(cn('c1', undefined, null, 'c2')).toBe('c1 c2');
  });

  describe('formatToastBookTitle', () => {
    it('prefers a resolved book title over the raw filename', () => {
      expect(formatToastBookTitle('pg11-images-3.epub', "Alice's Adventures in Wonderland")).toBe(
        "Alice's Adventures in Wonderland",
      );
    });

    it('falls back to the filename stripped of .epub when title is blank or missing', () => {
      expect(formatToastBookTitle('my-book.EPUB', '   ')).toBe('my-book');
      expect(formatToastBookTitle('plain-name', undefined)).toBe('plain-name');
    });
  });
});

describe('regression: selected text in a book with printed pinyin', () => {
  const rangeOver = (html: string, selector: string) => {
    const host = document.createElement('div');
    host.innerHTML = html;
    const range = document.createRange();
    range.selectNodeContents(selector ? host.querySelector(selector)! : host);
    return range;
  };
  const read = (html: string, selector = '') => {
    const range = rangeOver(html, selector);
    return textWithoutRuby(range, range.toString());
  };

  it('is the characters alone', () => {
    expect(read('<ruby>床<rp>(</rp><rt>chuáng</rt><rp>)</rp></ruby><ruby>前<rt>qián</rt></ruby>明月光')).toBe('床前明月光');
    expect(read('<ruby>\n  床<rt>chuáng</rt>\n  前<rt>qián</rt>\n</ruby>').trim()).toBe('床前');
  });

  it('is unchanged without ruby, and inside an annotation', () => {
    expect(read('The <em>tide</em>\n came in')).toBe('The tide\n came in');
    expect(read('<ruby>床<rt>chuáng</rt></ruby>', 'rt')).toBe('chuáng');
  });
});
