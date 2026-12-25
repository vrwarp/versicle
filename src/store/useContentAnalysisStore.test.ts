import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useContentAnalysisStore } from './useContentAnalysisStore';

describe('useContentAnalysisStore', () => {
    const store = () => useContentAnalysisStore.getState();

    beforeEach(() => {
        store().clearAll();
    });

    it('deleteBookAnalysis removes only the sections of that book', () => {
        store().saveSectionTitle('b1', 's1', 'One');
        store().saveSectionTitle('b1', 's2', 'Two');
        store().saveSectionTitle('b10', 's1', 'Other');

        store().deleteBookAnalysis('b1');

        expect(Object.keys(store().sections)).toEqual(['b10/s1']);
    });

    describe('regression: deleting a book that was never analyzed writes nothing', () => {
        it('keeps the sections map and notifies nobody', () => {
            store().saveSectionTitle('b1', 's1', 'One');
            const before = store().sections;
            const listener = vi.fn();
            const unsubscribe = useContentAnalysisStore.subscribe(listener);

            store().deleteBookAnalysis('never-analyzed');

            expect(listener).not.toHaveBeenCalled();
            expect(store().sections).toBe(before);
            unsubscribe();
        });
    });
});
