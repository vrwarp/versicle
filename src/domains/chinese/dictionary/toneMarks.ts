/**
 * toneMarks — CC-CEDICT readings as a reader expects to see them.
 *
 * The compiled dictionary keeps CC-CEDICT's own notation: a tone NUMBER after
 * every syllable ("zhong1 wen2", "lu:4", "de5"). The overlay above the text
 * writes tone MARKS ("zhōng wén"), so everything the vocab card shows goes
 * through here first.
 */

/** Combining marks for tones 1-4; the neutral tone (5, sometimes 0) has none. */
const TONE_MARKS = ['', '\u0304', '\u0301', '\u030C', '\u0300'];

/** The letter that carries the mark: a/e, else the o of "ou", else the last vowel. */
function markedLetterIndex(syllable: string): number {
  const lower = syllable.toLowerCase();
  const open = lower.search(/[ae]/);
  if (open !== -1) return open;
  const ou = lower.indexOf('ou');
  if (ou !== -1) return ou;
  for (let i = lower.length - 1; i >= 0; i--) {
    if ('iouü'.includes(lower[i])) return i;
  }
  // Syllabic nasals (嗯 "ng2", 呒 "m2") carry the mark on the nasal.
  return lower.search(/[mn]/);
}

/** "Zhong1 / zhong4" → "Zhōng / zhòng". Text without tone numbers is unchanged. */
export function toToneMarks(reading: string): string {
  return reading.replace(/([A-Za-zü:]+)([0-5])/gi, (whole, letters: string, tone: string) => {
    const syllable = letters.replace(/u:/g, 'ü').replace(/U:/g, 'Ü');
    const mark = TONE_MARKS[Number(tone)] ?? '';
    if (!mark) return syllable;
    const at = markedLetterIndex(syllable);
    if (at === -1) return whole;
    return (syllable.slice(0, at + 1) + mark + syllable.slice(at + 1)).normalize('NFC');
  });
}

/** Definitions quote readings in brackets ("CL:本[ben3]"): convert only those. */
export function definitionToToneMarks(definition: string): string {
  return definition.replace(/\[([^\]]+)\]/g, (_, reading: string) => `[${toToneMarks(reading)}]`);
}
