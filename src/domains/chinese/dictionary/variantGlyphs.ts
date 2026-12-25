/**
 * HK / older Traditional glyphs and the form CC-CEDICT writes its Traditional
 * headwords with. Same character, different glyph: no meaning is merged.
 */
const PAIRS =
  '説說爲為衆眾羣群峯峰麪麵啓啟裏裡喫吃牀床綫線鈎鉤衞衛僞偽兑兌税稅脱脫悦悅閲閱鋭銳内內温溫' +
  '麽麼着著滙匯汚污敎教淸清靑青户戶産產値值卽即旣既査查眞真鎭鎮顔顏';

const TABLE = new Map<string, string>();
const glyphs = Array.from(PAIRS);
for (let i = 0; i < glyphs.length; i += 2) TABLE.set(glyphs[i], glyphs[i + 1]);

export function toStandardGlyphs(word: string): string {
  return Array.from(word, (char) => TABLE.get(char) ?? char).join('');
}
