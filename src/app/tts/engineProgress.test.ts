import { describe, it, expect, beforeEach } from 'vitest';
import { engineProgress } from './engineProgress';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { getDeviceId } from '@lib/device-id';

describe('engineProgress', () => {
    beforeEach(() => useReadingStateStore.getState().reset());

    describe('regression: the audio position never comes from another device', () => {
        it("keeps this device's queue and section index when the page position falls back to a device further on", () => {
            const here = getDeviceId();
            useReadingStateStore.setState({
                progress: {
                    book: {
                        // Barely started here (≤ 0.5%), so getProgress prefers the other device.
                        [here]: {
                            bookId: 'book', percentage: 0.004, lastRead: 1, completedRanges: [],
                            currentQueueIndex: 1, currentSectionIndex: 0,
                        },
                        other: {
                            bookId: 'book', percentage: 0.4, lastRead: 2, completedRanges: [],
                            currentQueueIndex: 250, currentSectionIndex: 3,
                        },
                    },
                },
            });

            const progress = engineProgress('book');

            expect(progress?.percentage).toBe(0.4); // the page position still follows the reader
            expect(progress?.currentQueueIndex).toBe(1);
            expect(progress?.currentSectionIndex).toBe(0);
        });

        it('reports no audio position when only another device has one', () => {
            useReadingStateStore.setState({
                progress: {
                    book: {
                        other: {
                            bookId: 'book', percentage: 0.4, lastRead: 2, completedRanges: [],
                            currentQueueIndex: 250, currentSectionIndex: 3,
                        },
                    },
                },
            });

            const progress = engineProgress('book');

            expect(progress?.currentQueueIndex).toBeUndefined();
            expect(progress?.currentSectionIndex).toBeUndefined();
        });
    });

    it('is null for a book with no progress at all', () => {
        expect(engineProgress('nothing')).toBeNull();
    });
});
