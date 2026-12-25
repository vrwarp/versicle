/**
 * Pure helpers of the vocab-triage tiles: which reading a tile shows, and
 * which language its glyphs are tagged with.
 */
import type { CompoundHit } from '@domains/chinese/dictionary/compoundLookup';
import { canonicalizeChar } from '@domains/chinese/vocabulary/canonicalize';

/**
 * The syllable the character at `index` carries inside the compound covering
 * it: 行 is háng in 银行, although its first standalone reading is xíng. Null
 * when the compound's syllables do not map one-to-one onto its characters
 * (erhua: 花儿 is the single syllable huār) or it does not cover `index`.
 *
 * Lower-cased, because CC-CEDICT capitalises the first syllable of a name
 * (Běi jīng) and a lone 北 is not one.
 */
export function readingInCompound(
  chars: readonly string[],
  index: number,
  compound: CompoundHit,
): string | null {
  const word = Array.from(compound.word);
  const syllables = compound.pinyin.split(' / ')[0].trim().split(/\s+/);
  if (syllables.length !== word.length) return null;
  for (let start = Math.max(0, index - word.length + 1); start <= index; start++) {
    if (word.every((char, offset) => chars[start + offset] === char)) {
      return syllables[index - start].toLowerCase();
    }
  }
  return null;
}

/**
 * The `lang` of a run of Chinese text. Han unification gives one code point
 * several regional shapes, so Traditional text needs `zh-Hant` to be drawn
 * with Traditional glyphs. One character with a distinct simplified form is
 * enough to tell; text without any reads the same in both scripts.
 */
export function chineseLang(text: string): 'zh' | 'zh-Hant' {
  for (const char of text) {
    if (canonicalizeChar(char) !== char) return 'zh-Hant';
  }
  return 'zh';
}
