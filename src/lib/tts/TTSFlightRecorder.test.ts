import { describe, it, expect, vi } from 'vitest';
import { flightRecorder } from './TTSFlightRecorder';
import { exportGzipped } from '../exportGzipped';

vi.mock('../exportGzipped', () => ({ exportGzipped: vi.fn() }));

describe('TTSFlightRecorder', () => {
    describe('regression: anomaly export filename', () => {
        it('has no characters that are illegal in a filename', async () => {
            vi.spyOn(flightRecorder, 'getSnapshot').mockResolvedValue({
                id: 'snap-1',
                createdAt: 1700000000000,
                trigger: 'anomaly:chapter_advance',
                note: '',
                context: { bookId: null, sectionIndex: -1, currentIndex: -1, queueLength: 0, status: 'unknown' },
                eventCount: 0,
                timeRange: { first: 0, last: 0 },
                eventsJSON: '[]',
                sizeBytes: 4,
            });

            await flightRecorder.shareSnapshot('snap-1');

            expect(vi.mocked(exportGzipped).mock.calls[0][0].filename)
                .toBe('flight_anomaly-chapter_advance_2023-11-14T22-13.json');
        });
    });
});
