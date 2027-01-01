import { describe, it, expect } from 'vitest';
import type { TTSVoice } from './types';
import { voiceSpeaksLanguage, voicesForLanguage } from './voiceLanguage';

const voice = (lang: string): TTSVoice => ({ id: lang, name: lang, lang, provider: 'local' });
const pick = (langs: string[], lang: string) => voicesForLanguage(langs.map(voice), lang).map((v) => v.lang);

describe('regression: Chinese voices under every tag engines report', () => {
  it.each(['zh-CN', 'zh_CN', 'cmn-CN', 'cmn-Hans-CN', 'zho-CHN', 'zh-Hant-TW', 'yue-HK'])('%s reads a zh book', (tag) => {
    expect(voiceSpeaksLanguage(voice(tag), 'zh')).toBe(true);
    expect(voiceSpeaksLanguage(voice(tag), 'en')).toBe(false);
  });

  it('ranks Mandarin before Cantonese, mainland first', () => {
    expect(pick(['zh-HK', 'yue-HK', 'en-US', 'zh-TW', 'zh-CN'], 'zh')).toEqual(['zh-CN', 'zh-TW', 'zh-HK', 'yue-HK']);
    expect(pick(['zho-HKG', 'zh-Hant-HK', 'cmn-Hant-TW'], 'zh')).toEqual(['cmn-Hant-TW', 'zho-HKG', 'zh-Hant-HK']);
  });

  it('keeps the provider order for other languages', () => {
    expect(pick(['en-GB', 'zh-CN', 'en-US'], 'en')).toEqual(['en-GB', 'en-US']);
  });
});

describe('regression: a language code that is a prefix of another language', () => {
  it('does not offer Filipino voices for a Finnish book', () => {
    expect(voiceSpeaksLanguage(voice('fil-PH'), 'fi')).toBe(false);
    expect(pick(['fil-PH', 'fi-FI', 'fi', 'fi_FI'], 'fi')).toEqual(['fi-FI', 'fi', 'fi_FI']);
  });

  it('still matches three-letter tags of the same language', () => {
    expect(voiceSpeaksLanguage(voice('eng-USA'), 'en')).toBe(true);
    expect(voiceSpeaksLanguage(voice('deu-DEU'), 'de')).toBe(true);
    expect(voiceSpeaksLanguage(voice('en-US'), 'en-US')).toBe(true);
    expect(voiceSpeaksLanguage(voice('en-GB'), 'en-US')).toBe(false);
  });
});
