/**
 * The reading progress handed to the TTS engine.
 *
 * `getProgress` answers "where is this book?" and, when this device has not
 * really started it (≤ 0.5%), falls back to the most recent OTHER device. That
 * is right for the page position — but the engine's only use of progress is
 * the audio position (`currentQueueIndex` / `currentSectionIndex`), which
 * indexes the queue saved ON THIS DEVICE. Another device's audio position
 * applied to this device's queue announced one chapter and read another.
 *
 * So the audio position always comes from this device's own entry.
 */
import { getDeviceId } from '@lib/device-id';
import { useReadingStateStore } from '@store/useReadingStateStore';
import type { Progress } from '@lib/tts/engine/EngineContext';

export function engineProgress(bookId: string): Progress {
    const state = useReadingStateStore.getState();
    const shown = state.getProgress(bookId);
    if (!shown || !state.progress) return shown;

    const own = state.progress[bookId]?.[getDeviceId()];
    if (own === shown) return shown;
    return {
        ...shown,
        currentQueueIndex: own?.currentQueueIndex,
        currentSectionIndex: own?.currentSectionIndex,
    };
}
