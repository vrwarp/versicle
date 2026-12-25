import { chineseScriptOf } from './chineseScript';

/**
 * Spoken filler for sections with no readable text — DETERMINISTIC and keyed
 * by the book's language (ADR docs/adr/0001-i18n-strategy.md). One fixed
 * message per language family keeps zh voices from speaking English and avoids
 * fragmenting the audio cache (cache keys are content-addressed), which
 * randomized strings would do. Chinese has one message
 * per script. Worker-importable: a plain module catalog, no
 * i18n runtime.
 */
const CATALOG: Record<string, string> = {
    en: 'There is no text to read here.',
};

const CHINESE = {
    simplified: '此章节没有可朗读的内容。',
    traditional: '此章節沒有可朗讀的內容。',
};

/**
 * The single deterministic filler message for a book language (BCP-47 tag or
 * bare code). `title` is the section's title, the only text an empty section
 * has to show which Chinese script its book is in.
 */
export function emptySectionMessage(language: string | undefined, title: string = ''): string {
    const script = chineseScriptOf(language, [title]);
    if (script) return CHINESE[script];
    const primary = (language || 'en').toLowerCase().split(/[-_]/)[0];
    return CATALOG[primary] ?? CATALOG.en;
}
