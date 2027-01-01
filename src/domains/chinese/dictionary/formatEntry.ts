/**
 * formatEntry — display form of a compiled CC-CEDICT tuple.
 *
 * The artifact stores the source notation verbatim: numbered pinyin
 * (`yin2 hang2`, `nu:3`). Formatting happens at READ time so dictionaries
 * already imported into `versicle-dict` need no re-import.
 */
import type { DictEntryTuple } from '@data/repos/dictionary';
import { canonicalizeChar } from '../vocabulary/canonicalize';

const TONE_MARKS = ['\u0304', '\u0301', '\u030C', '\u0300'];

/** Index of the letter that carries the tone mark, or -1. */
function markIndex(syllable: string): number {
  const lower = syllable.toLowerCase();
  const open = lower.search(/[ae]/);
  if (open >= 0) return open;
  const ou = lower.indexOf('ou');
  if (ou >= 0) return ou;
  // Otherwise the last vowel (iu, ui); syllabic m / ng have none.
  const last = /[iouü](?=[^iouü]*$)/.exec(lower);
  return last ? last.index : lower.search(/[nm]/);
}

/** `Lu:4 you3` → `Lǜ yǒu`; tone 5 (neutral) carries no mark. */
function formatPinyin(numbered: string): string {
  return numbered.replace(/([A-Za-zÜü:]+)([1-5])(?!\d)/g, (match, letters: string, tone: string) => {
    const syllable = letters.replace(/u:|v/g, 'ü').replace(/U:|V/g, 'Ü');
    const mark = TONE_MARKS[Number(tone) - 1];
    const at = mark ? markIndex(syllable) : -1;
    if (!mark) return syllable;
    if (at < 0) return match;
    return (syllable.slice(0, at + 1) + mark + syllable.slice(at + 1)).normalize('NFC');
  });
}

/** `裡|里[li3]`, `家[jia1]`: optional Traditional|Simplified pair + pinyin. */
const CROSS_REFERENCE = /(?:([\p{Script=Han}A-Za-z0-9·，]+)\|)?([\p{Script=Han}A-Za-z0-9·，]*\p{Script=Han}[\p{Script=Han}A-Za-z0-9·，]*)?\[([^\]]*\d[^\]]*)\]/gu;

/** Cross-references keep one form (the script of `word`) and marked pinyin. */
function formatReferences(definitions: string, word: string): string {
  const traditional = Array.from(word).some((char) => canonicalizeChar(char) !== char);
  return definitions.replace(
    CROSS_REFERENCE,
    (_match, trad: string | undefined, simp: string | undefined, pinyin: string) => {
      const form = (traditional ? trad : undefined) ?? simp;
      return `${form ? `${form} ` : ''}[${formatPinyin(pinyin)}]`;
    },
  );
}

/** Stable partition: items matching `minor` move behind the rest. */
function demote(joined: string, separator: string, minor: RegExp): string {
  const parts = joined.split(separator);
  return [...parts.filter((p) => !minor.test(p)), ...parts.filter((p) => minor.test(p))].join(
    separator,
  );
}

const CAPITALISED = /^\p{Lu}/u;
const SURNAME = /^surname /;

/**
 * The readings and their definition groups, minor ones last. The compiler
 * appends one ` | ` group per ` / ` reading, so when the counts agree both
 * lists move as PAIRS: sorting each by its own test put 华's huá above the
 * gloss of Huá ("abbr. for China"), whose group does not start "surname ".
 */
function demoteReadings(pinyin: string, definitions: string): DictEntryTuple {
  const readings = pinyin.split(' / ');
  const groups = definitions.split(' | ');
  if (readings.length !== groups.length) {
    return [demote(pinyin, ' / ', CAPITALISED), demote(definitions, ' | ', SURNAME)];
  }
  const minor = readings.map((reading, i) => CAPITALISED.test(reading) || SURNAME.test(groups[i]));
  const indices = readings.map((_, i) => i);
  const order = [
    ...indices.filter((i) => !minor[i]),
    ...indices.filter((i) => minor[i]),
  ];
  return [order.map((i) => readings[i]).join(' / '), order.map((i) => groups[i]).join(' | ')];
}

/**
 * The source sorts capitalised (surname / proper-name) readings first, but the
 * card leads with the first one: 都 must read dōu, not the surname Dū.
 */
export function formatEntry(
  [pinyin, definitions]: DictEntryTuple,
  word: string,
): DictEntryTuple {
  const [orderedPinyin, orderedDefinitions] = demoteReadings(pinyin, definitions);
  return [formatPinyin(orderedPinyin), formatReferences(orderedDefinitions, word)];
}
