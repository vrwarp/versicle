/** TTSFlightRecorder unit suite — the premature-chapter-advance heuristic. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flightRecorder } from './TTSFlightRecorder';
import { exportGzipped } from '../exportGzipped';

vi.mock('../exportGzipped', () => ({ exportGzipped: vi.fn() }));

describe('TTSFlightRecorder', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        flightRecorder.clear();
    });

    it('snapshots a chapter advance far from the end of the queue', () => {
        const snapshot = vi.spyOn(flightRecorder, 'snapshot').mockResolvedValue(null);
        flightRecorder.record('APS', 'playNext', { index: 10, queueLen: 100, hasNext: false });
        expect(snapshot).toHaveBeenCalledTimes(1);
    });

    describe('regression: short chapters do not trigger anomaly snapshots', () => {
        it('takes no snapshot when the last item of a short queue finishes', () => {
            const snapshot = vi.spyOn(flightRecorder, 'snapshot').mockResolvedValue(null);
            for (const queueLen of [1, 2, 3, 4]) {
                flightRecorder.record('APS', 'playNext', { index: queueLen - 1, queueLen, hasNext: false });
            }
            expect(snapshot).not.toHaveBeenCalled();
        });
    });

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
