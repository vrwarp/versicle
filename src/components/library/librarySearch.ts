/**
 * Match key for the shelf filter: applied to BOTH the query and the
 * title/author, so a book is found however either side was typed.
 *
 * Folds width (NFKC: ＡＩ → AI, U+3000 → space), case, Latin accents (so
 * "bronte" finds "Brontë"), typographic quotes and dashes (so "ender's" finds
 * "Ender’s"), Traditional → Simplified, the interchangeable name-separator dots, Chinese book-title
 * brackets, and the spaces next to Han characters (Chinese has no word
 * spaces; IMEs and publisher metadata insert them arbitrarily). Latin word
 * spacing is preserved.
 */
import { canonicalizeChar } from '@domains/chinese/vocabulary/canonicalize';

const TITLE_BRACKETS = /[《》〈〉「」『』]/g;
const NAME_DOTS = /[・‧•]/g;
/** Soft hyphens and zero-width characters: in the book's words, never typed. */
const INVISIBLE = /[\u00ad\u200b-\u200d\u2060\ufeff]/g;
const SINGLE_QUOTES = /[\u2018\u2019\u02BC\u2032]/g;
const DOUBLE_QUOTES = /[\u201C\u201D]/g;
const DASHES = /[\u2010-\u2015\u2212]/g;
const HAN_ADJACENT_SPACE = /(\p{Script=Han})\s+|\s+(?=\p{Script=Han})/gu;

export function foldForSearch(text: string): string {
  const lower = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(INVISIBLE, '').normalize('NFC').toLowerCase();
  return Array.from(lower, canonicalizeChar)
    .join('')
    .replace(TITLE_BRACKETS, '')
    .replace(NAME_DOTS, '·')
    .replace(SINGLE_QUOTES, "'")
    .replace(DOUBLE_QUOTES, '"')
    .replace(DASHES, '-')
    .replace(HAN_ADJACENT_SPACE, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
