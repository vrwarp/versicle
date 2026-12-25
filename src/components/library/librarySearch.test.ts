import { describe, expect, it } from 'vitest';
import { foldForSearch } from './librarySearch';

describe('foldForSearch', () => {
  it('drops Latin accents but keeps the marks that make a different kana or Hangul', () => {
    expect(foldForSearch('Brontë')).toBe('bronte');
    expect(foldForSearch('が')).toBe('が');
    expect(foldForSearch('한국')).toBe('한국');
  });
});
