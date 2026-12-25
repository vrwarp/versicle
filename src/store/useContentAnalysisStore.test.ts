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

    describe('regression: saved tables are not a finished reference detection', () => {
        const tables = [{ rootCfi: 'epubcfi(/6/4!/4/2)', text: 'Spoken table.' }];

        it('leaves a section without detection unmarked, so detection still runs', () => {
            store().saveTableAdaptations('b1', 's1', tables);

            expect(store().getAnalysis('b1', 's1')?.tableAdaptations).toEqual(tables);
            expect(store().getAnalysis('b1', 's1')?.status).toBeUndefined();
        });

        it('keeps the state of a detection that is running, failed or done', () => {
            store().markAnalysisLoading('b1', 's1');
            store().saveTableAdaptations('b1', 's1', tables);
            expect(store().getAnalysis('b1', 's1')?.status).toBe('loading');

            store().markAnalysisError('b1', 's1', 'quota');
            store().saveTableAdaptations('b1', 's1', tables);
            expect(store().getAnalysis('b1', 's1')).toMatchObject({ status: 'error', lastError: 'quota' });

            store().saveReferenceStartCfi('b1', 's1', undefined);
            store().saveTableAdaptations('b1', 's1', tables);
            expect(store().getAnalysis('b1', 's1')?.status).toBe('success');
        });
    });
});
