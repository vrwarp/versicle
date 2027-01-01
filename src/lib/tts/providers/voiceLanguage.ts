/**
 * Which voices can read a book of a given language, and in what order of
 * preference. Engines tag the same Chinese voice differently — `zh-CN`, `zh_CN`,
 * `cmn-CN` (Google Cloud), `cmn-Hans-CN` / `zho-CHN` (Android) — while a
 * profile is always keyed by the two-letter code.
 */
import { normalizeLanguageCode } from '../../language-utils';
import type { TTSVoice } from './types';

/** Primary subtags that name Chinese or one of its spoken varieties. */
const CHINESE_SUBTAGS: ReadonlySet<string> = new Set(['zh', 'zho', 'chi', 'cmn', 'yue']);

const subtags = (tag: string): string[] => tag.trim().toLowerCase().split(/[-_]/);

/** Whether a voice can read text of the profile language `lang`. */
export function voiceSpeaksLanguage(voice: TTSVoice, lang: string): boolean {
  if (!voice.lang) return false;
  if (CHINESE_SUBTAGS.has(subtags(lang)[0])) return !!voice.readsChinese || CHINESE_SUBTAGS.has(subtags(voice.lang)[0]);
  // Whole subtags, not a bare prefix: `fil-PH` (Filipino) is not a `fi` voice.
  const tag = voice.lang.trim().toLowerCase();
  const wanted = lang.trim().toLowerCase();
  if (tag.startsWith(wanted) && (tag.length === wanted.length || /[-_]/.test(tag[wanted.length]))) return true;
  // Three-letter tags (`eng-USA`) name the same language as the profile's code.
  const [primary] = subtags(voice.lang);
  return primary.length === 3 && normalizeLanguageCode(primary) === wanted;
}

/**
 * Lower is better. `zh-HK`/`zh-MO` voices speak Cantonese, as `yue` ones do, so
 * they come after every Mandarin voice; `cmn` is Mandarin whatever its region.
 */
function chineseVoiceRank(tag: string): number {
  const [primary, ...rest] = subtags(tag);
  if (primary === 'yue' || rest.includes('yue')) return 2;
  if (primary !== 'cmn' && rest.some((s) => s === 'hk' || s === 'hkg' || s === 'mo' || s === 'mac')) return 2;
  return rest.some((s) => s === 'tw' || s === 'twn' || s === 'hant') ? 1 : 0;
}

/** The voices that read `lang`, best first; the provider's order breaks ties. */
export function voicesForLanguage(voices: readonly TTSVoice[], lang: string): TTSVoice[] {
  const matching = voices.filter((v) => voiceSpeaksLanguage(v, lang));
  if (!CHINESE_SUBTAGS.has(subtags(lang)[0])) return matching;
  return matching.sort((a, b) => chineseVoiceRank(a.lang) - chineseVoiceRank(b.lang));
}
