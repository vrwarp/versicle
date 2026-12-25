/**
 * How long a text takes to say, measured in Latin letters.
 *
 * A Latin letter counts 1 and a Chinese character (or kana, hangul, or the
 * fullwidth punctuation it pauses at) counts 3: 900 letters and 300 Chinese
 * characters are both one minute at 1x. Counting per character rather than per
 * book keeps mixed text right whatever its language tag says.
 */
export const SPEECH_UNITS_PER_MINUTE = 900;

const UNITS_PER_WIDE_CHARACTER = 3;

/** U+3000 is left out: an ideographic space is only layout, and nothing is said for it. */
const WIDE_CHARACTER =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3001-\u303F\uFF01-\uFFEF]/gu;

/** The spoken length of `text`; equal to `text.length` when it has no wide characters. */
export function speechLength(text: string | undefined): number {
    if (!text) return 0;
    let length = text.length;
    // An astral Han character is two UTF-16 units but one syllable.
    for (const [character] of text.matchAll(WIDE_CHARACTER)) {
        length += UNITS_PER_WIDE_CHARACTER - character.length;
    }
    return length;
}
