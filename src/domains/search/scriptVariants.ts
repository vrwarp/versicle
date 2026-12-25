/**
 * Simplified/Traditional variants for a search query.
 *
 * The index holds the script the book was written in, while the reader may be
 * shown — and therefore type — the other one (Force Traditional Characters),
 * and Hong Kong, Taiwan and older print each prefer a different form of the
 * same character. A query character is expanded to every form it may be stored
 * as; the TEXT is never converted, so match offsets stay those of the original.
 *
 * The expansion is directional where Simplified merged two words: 发 finds
 * 發 and 髮, but 髮 finds only 髮 and 发.
 */
import { canonicalizeChar, getTrad2SimpTable } from '@domains/chinese/vocabulary/canonicalize';

/**
 * Traditional→Simplified pairs the vocabulary table lacks or maps to another
 * Traditional form (it inverts the DISPLAY mapping, which has one Traditional
 * form per Simplified character). That table keys synced data and cannot be
 * extended for search's sake.
 */
const EXTRA_TRAD_SIMP =
  '儘尽 劃划 敍叙 枱台 瀋沈 瀰弥 穭穞 粧妆 糭粽 綵彩 緼缊 縕缊 繮缰 缽钵 衞卫 衹只 裏里 裡里 ' +
  '襬摆 輼辒 轀辒 針针 鉅巨 鉢钵 鍼针 鏇旋 靦腼 韁缰 顎颚 鮎鲇 鯰鲶 麪面 麴曲 麵面';

/** Traditional forms of ONE word that differ only by region or typeface. */
const REGIONAL_FORMS =
  '僞偽 啓啟 嫺嫻 嬀媯 潙溈 爲為 衆眾 敘敍 柺枴 檯枱 溼濕 菸煙 蘊藴 衛衞 說説 醞醖 鉤鈎 銳鋭 ' +
  '閱閲 鰮鰛 裏裡 麪麵 綫線 妝粧 針鍼 缽鉢 臺台 韁繮 糉糭';

let index: Map<string, Set<string>> | null = null;

function variantIndex(): Map<string, Set<string>> {
  if (index) return index;
  const built = new Map<string, Set<string>>();
  const link = (a: string, b: string): void => {
    for (const [from, to] of [[a, b], [b, a]]) {
      const forms = built.get(from);
      if (forms) forms.add(to);
      else built.set(from, new Set([to]));
    }
  };
  for (const trad of Object.keys(getTrad2SimpTable())) link(trad, canonicalizeChar(trad));
  for (const pair of `${EXTRA_TRAD_SIMP} ${REGIONAL_FORMS}`.split(' ')) {
    const [a, b] = Array.from(pair);
    link(a, b);
  }
  index = built;
  return built;
}

/**
 * The other forms each character of `query` may be stored as, keyed by that
 * character. Undefined when no character has any (every Latin-script query).
 */
export function scriptVariantsOf(query: string): Record<string, string> | undefined {
  let variants: Record<string, string> | undefined;
  for (const char of query) {
    if (char < '\u2e80') continue;
    // A radical or compatibility code point has the variants of its character.
    const forms = variantIndex().get(char.normalize('NFKC'));
    if (forms) (variants ??= {})[char] = Array.from(forms).join('');
  }
  return variants;
}
