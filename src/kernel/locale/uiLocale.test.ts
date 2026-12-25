import { describe, it, expect, afterEach, vi } from 'vitest';
import { applyDocumentLanguage, getUILocale, resetUILocaleCacheForTests } from './uiLocale';

describe('regression: <html lang> labelling the English chrome as Chinese', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetUILocaleCacheForTests();
  });

  const bootWith = (language: string) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    resetUILocaleCacheForTests();
    const doc = document.implementation.createHTMLDocument();
    applyDocumentLanguage(doc);
    return doc.documentElement.lang;
  };

  it.each(['zh-CN', 'zh-TW', 'zh-Hant-HK'])('stays "en" for a %s browser', (language) => {
    expect(bootWith(language)).toBe('en');
    // Formatting and collation still follow the reader's locale.
    expect(getUILocale()).toBe(language);
  });

  it('keeps an English regional tag', () => {
    expect(bootWith('en-GB')).toBe('en-GB');
  });
});
