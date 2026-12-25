import { describe, expect, it } from 'vitest';
import { foldForSearch } from './librarySearch';

describe('foldForSearch', () => {
  it('drops Latin accents but keeps the marks that make a different kana or Hangul', () => {
    expect(foldForSearch('Brontë')).toBe('bronte');
    expect(foldForSearch('が')).toBe('が');
    expect(foldForSearch('한국')).toBe('한국');
  });

  it('reads typeset text the way it is typed: quotes, dashes, line wraps, soft hyphens', () => {
    expect(foldForSearch('Ender\u2019s \u201cGame\u201d \u2013 well\u2011known')).toBe('ender\'s "game" - well-known');
    expect(foldForSearch('the caf\u00e9\n   was extra\u00adordinary')).toBe('the cafe was extraordinary');
  });
});
