import { describe, it, expect } from 'vitest';
import { emptySectionMessage } from './emptySectionMessages';

describe('emptySectionMessage', () => {
    it('defaults to English when the language is missing or empty', () => {
        expect(emptySectionMessage(undefined)).toBe('There is no text to read here.');
        expect(emptySectionMessage('')).toBe('There is no text to read here.');
    });

    it('resolves on the primary subtag, case-insensitively, for - and _ separators', () => {
        const zh = emptySectionMessage('zh');
        expect(zh).not.toBe(emptySectionMessage('en'));
        expect(emptySectionMessage('zh-TW')).toBe(zh);
        expect(emptySectionMessage('ZH_hant')).toBe(zh);
        expect(emptySectionMessage('en-GB')).toBe(emptySectionMessage('en'));
    });

    it('falls back to English for languages without a catalog entry', () => {
        expect(emptySectionMessage('fr')).toBe(emptySectionMessage('en'));
    });

    describe('regression: the Chinese message is in the script of the book', () => {
        it('reads the script from the section title, then from the tag', () => {
            expect(emptySectionMessage('zh', '第三章　风云')).toBe('此章节没有可朗读的内容。');
            expect(emptySectionMessage('zh', '第三章　風雲')).toBe('此章節沒有可朗讀的內容。');
            expect(emptySectionMessage('zh-CN', '第三章')).toBe('此章节没有可朗读的内容。');
            expect(emptySectionMessage('zh-Hant-CN', '第三章')).toBe('此章節沒有可朗讀的內容。');
        });

        it('does not speak English for Chinese declared as zho or cmn', () => {
            expect(emptySectionMessage('zho')).toBe(emptySectionMessage('zh'));
            expect(emptySectionMessage('cmn-Hans')).toBe(emptySectionMessage('zh-Hans'));
        });
    });
});
