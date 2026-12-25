import { describe, it, expect } from 'vitest';
import { getCachedSegmenter } from './segmenterCache';

describe('getCachedSegmenter', () => {
    it('returns the same instance for the same locale', () => {
        expect(getCachedSegmenter('zh-TW')).toBe(getCachedSegmenter('zh-TW'));
    });

    describe('regression: language tags Intl rejects still get a segmenter', () => {
        it.each(['zh_CN', 'zh_Hant_TW', ' zh-TW ', '中文', ''])('%j', (tag) => {
            const segmenter = getCachedSegmenter(tag);
            expect(segmenter).toBeDefined();
            expect(Array.from(segmenter!.segment('他说：“好。”我走了。'), s => s.segment)).toEqual(['他说：“好。”', '我走了。']);
        });

        it('resolves an underscore tag to its own language', () => {
            expect(getCachedSegmenter('zh_CN')!.resolvedOptions().locale).toMatch(/^zh/);
        });
    });
});
