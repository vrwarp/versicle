import { describe, it, expect } from 'vitest';
import { chineseLang, readingInCompound } from './tileReading';

const hit = (word: string, pinyin: string) => ({ word, pinyin, definition: '' });

describe('readingInCompound', () => {
  it('reads a polyphonic character the way its word does', () => {
    const chars = Array.from('去银行');
    expect(readingInCompound(chars, 2, hit('银行', 'yín háng'))).toBe('háng');
    expect(readingInCompound(chars, 1, hit('银行', 'yín háng'))).toBe('yín');
  });

  it('finds the occurrence of a repeated character that covers the index', () => {
    const chars = Array.from('行人去银行');
    expect(readingInCompound(chars, 0, hit('行人', 'xíng rén'))).toBe('xíng');
    expect(readingInCompound(chars, 4, hit('银行', 'yín háng'))).toBe('háng');
  });

  it('uses the first reading of a compound that has several', () => {
    expect(readingInCompound(['东', '西'], 1, hit('东西', 'dōng xī / dōng xi'))).toBe('xī');
  });

  it('drops the capital of a proper name', () => {
    expect(readingInCompound(['北', '京'], 0, hit('北京', 'Běi jīng'))).toBe('běi');
  });

  it('gives up when syllables and characters do not line up', () => {
    expect(readingInCompound(['花', '儿'], 0, hit('花儿', 'huār'))).toBeNull();
    expect(readingInCompound(['花', '儿'], 0, hit('银行', 'yín háng'))).toBeNull();
  });
});

describe('chineseLang', () => {
  it('tags Traditional text zh-Hant and everything else zh', () => {
    expect(chineseLang('銀行')).toBe('zh-Hant');
    expect(chineseLang('银行')).toBe('zh');
    expect(chineseLang('中文')).toBe('zh');
    expect(chineseLang('')).toBe('zh');
  });
});
