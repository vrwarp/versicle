import { describe, it, expect } from 'vitest';
import { formatDuration } from '@kernel/locale/format';
import { formatReadingTime } from './readingTime';

describe('formatReadingTime', () => {
  it('reads Latin text at 180 five-letter words a minute', () => {
    expect(formatReadingTime(90_000)).toBe(formatDuration(100));
    expect(formatReadingTime(90_000, 'en')).toBe(formatDuration(100));
  });

  it('is null for a book with no known length', () => {
    expect(formatReadingTime(undefined, 'zh')).toBeNull();
    expect(formatReadingTime(0)).toBeNull();
  });

  describe('regression: a Chinese book is read at 300 characters a minute', () => {
    it.each(['zh', 'zh-TW', 'zh_CN', 'cmn-Hans', 'zho'])('for %s', (language) => {
      expect(formatReadingTime(90_000, language)).toBe(formatDuration(300));
    });
  });
});
