/**
 * Match key for the shelf filter: applied to BOTH the query and the
 * title/author, so a book is found however either side was typed.
 *
 * Folds width (NFKC: ＡＩ → AI, U+3000 → space), case, Latin accents (so
 * "bronte" finds "Brontë"), Traditional →
 * Simplified, the interchangeable name-separator dots, Chinese book-title
 * brackets, and the spaces next to Han characters (Chinese has no word
 * spaces; IMEs and publisher metadata insert them arbitrarily). Latin word
 * spacing is preserved.
 */
import { canonicalizeChar } from '@domains/chinese/vocabulary/canonicalize';

const TITLE_BRACKETS = /[《》〈〉「」『』]/g;
const NAME_DOTS = /[・‧•]/g;
const HAN_ADJACENT_SPACE = /(\p{Script=Han})\s+|\s+(?=\p{Script=Han})/gu;

export function foldForSearch(text: string): string {
  const lower = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase();
  return Array.from(lower, canonicalizeChar)
    .join('')
    .replace(TITLE_BRACKETS, '')
    .replace(NAME_DOTS, '·')
    .replace(HAN_ADJACENT_SPACE, '$1')
    .trim();
}
