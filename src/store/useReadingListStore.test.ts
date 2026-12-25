import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadingListEntry } from '~types/user-data';
import { useReadingListStore } from './useReadingListStore';

const entry = (filename: string): ReadingListEntry => ({
    filename,
    title: filename,
    author: 'Author',
    percentage: 0,
    lastUpdated: 1,
    status: 'to-read',
});

describe('useReadingListStore', () => {
    beforeEach(() => {
        useReadingListStore.setState({
            entries: { 'a.epub': entry('a.epub'), 'b.epub': entry('b.epub'), 'c.epub': entry('c.epub') },
        });
    });

    describe('removeEntries', () => {
        it('removes every named entry in one notification', () => {
            const kept = useReadingListStore.getState().entries['b.epub'];
            const listener = vi.fn();
            const unsubscribe = useReadingListStore.subscribe(listener);
            useReadingListStore.getState().removeEntries(new Set(['a.epub', 'c.epub', 'gone.epub']));
            unsubscribe();

            expect(listener).toHaveBeenCalledTimes(1);
            expect(useReadingListStore.getState().entries).toEqual({ 'b.epub': kept });
        });

        it('leaves the state alone when nothing matches', () => {
            const before = useReadingListStore.getState().entries;
            useReadingListStore.getState().removeEntries(['gone.epub']);
            expect(useReadingListStore.getState().entries).toBe(before);
        });
    });
});
