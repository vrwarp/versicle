/**
 * Estimated reading time for a book, from its character count — shared by
 * BookCard and BookListItem; the rendering rides the locale-aware kernel
 * formatter.
 *
 * Heuristic: 180 wpm × 5 chars/word; 300 characters a minute for Chinese,
 * Japanese and Korean, where a character is a syllable and not a letter (the
 * rate the audio pill and the lock screen use).
 */
import { normalizeLanguageCode } from '@lib/language-utils';
import { formatDuration } from '@kernel/locale/format';

const SYLLABIC_LANGUAGES = new Set(['zh', 'ja', 'ko']);

export function formatReadingTime(chars?: number, language?: string): string | null {
  if (!chars) return null;
  const charsPerMinute = SYLLABIC_LANGUAGES.has(normalizeLanguageCode(language)) ? 300 : 180 * 5;
  const minutes = Math.ceil(chars / charsPerMinute);
  return formatDuration(minutes);
}
