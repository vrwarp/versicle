import { describe, it, expect, vi } from 'vitest';
import { AbbreviationMerger } from './abbreviationMerge';

describe('AbbreviationMerger', () => {
    it('returns the same array for the same inputs', async () => {
        const merger = new AbbreviationMerger(async () => ({ abbreviations: ['Gen.'], rules: [] }));
        const custom = ['Mr.'];
        const merged = await merger.merge(custom, true);
        expect(merged).toEqual(['Mr.', 'Gen.']);
        expect(await merger.merge(custom, true)).toBe(merged);
    });

    describe('regression: a Bible list that cannot be loaded does not block the chapter', () => {
        it('falls back to the custom list and asks again next time', async () => {
            const load = vi.fn()
                .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
                .mockResolvedValue({ abbreviations: ['Gen.'], rules: [] });
            const merger = new AbbreviationMerger(load);
            const custom = ['Mr.'];
            expect(await merger.merge(custom, true)).toBe(custom);
            expect(await merger.merge(custom, true)).toEqual(['Mr.', 'Gen.']);
        });
    });
});
