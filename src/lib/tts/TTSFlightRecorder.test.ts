/** TTSFlightRecorder unit suite — the premature-chapter-advance heuristic. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flightRecorder } from './TTSFlightRecorder';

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
});
