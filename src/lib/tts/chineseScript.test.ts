import { describe, it, expect } from 'vitest';
import { chineseScriptOf } from './chineseScript';

describe('chineseScriptOf', () => {
    it('goes by the text, even against the tag', () => {
        expect(chineseScriptOf('zh', ['他们说这里没有人。'])).toBe('simplified');
        expect(chineseScriptOf('zh', ['他們說這裡沒有人。'])).toBe('traditional');
        expect(chineseScriptOf('zh-TW', ['他们说这里没有人。'])).toBe('simplified');
    });

    it('is not swayed by one quoted character of the other script', () => {
        expect(chineseScriptOf('zh', ['“龍”是“龙”的繁体，这个字笔画很多。'])).toBe('simplified');
    });

    it('takes characters shared by both scripts as no evidence', () => {
        expect(chineseScriptOf('zh-CN', ['皇后在茶几上放了一杯水'])).toBe('simplified');
        expect(chineseScriptOf('zh-HK', ['皇后在茶几上放了一杯水'])).toBe('traditional');
    });

    it('is null for a book in another language', () => {
        expect(chineseScriptOf('ja', ['時間'])).toBeNull();
        expect(chineseScriptOf(undefined)).toBeNull();
    });
});

describe('regression: 秘 is written in Taiwan too', () => {
    it('does not take a Taiwanese 秘密 for Simplified text', () => {
        expect(chineseScriptOf('zh-TW', ['秘密。'])).toBe('traditional');
    });
});
