import { beforeEach, describe, expect, it } from 'vitest';
import { useContentAnalysisStore } from './useContentAnalysisStore';

const store = () => useContentAnalysisStore.getState();

describe('useContentAnalysisStore', () => {
    beforeEach(() => store().clearAll());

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
