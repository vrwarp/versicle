/**
 * domains/chinese entry suite: the CH-8 interim base-language helper that
 * gates registration from the app layer.
 *
 * Activation is a registration decision in app/reader/useReaderController
 * (books whose base language is not 'zh' never register, and unregistration
 * clears the overlay positions).
 */
import { describe, it, expect } from 'vitest';
import { getBookBaseLanguage } from './index';

describe('getBookBaseLanguage (CH-8 interim helper)', () => {
  it('passes plain base subtags through', () => {
    expect(getBookBaseLanguage('zh')).toBe('zh');
    expect(getBookBaseLanguage('en')).toBe('en');
  });

  it('normalizes region/script subtags and case (the legacy exact-match bug)', () => {
    expect(getBookBaseLanguage('zh-CN')).toBe('zh');
    expect(getBookBaseLanguage('zh-Hant-TW')).toBe('zh');
    expect(getBookBaseLanguage('zh_TW')).toBe('zh');
    expect(getBookBaseLanguage('ZH')).toBe('zh');
    expect(getBookBaseLanguage(' zh-CN ')).toBe('zh');
  });

  it('defaults to en for absent values', () => {
    expect(getBookBaseLanguage(undefined)).toBe('en');
    expect(getBookBaseLanguage(null)).toBe('en');
    expect(getBookBaseLanguage('')).toBe('en');
  });
});

describe('regression: a book stored under a three-letter Chinese tag', () => {
  it.each(['zho', 'chi', 'cmn-Hans', 'yue-Hant-HK', 'lzh', '中文'])('activates Chinese reading for %s', (tag) => {
    expect(getBookBaseLanguage(tag)).toBe('zh');
  });
});
