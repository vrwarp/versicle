import { useMemo } from 'react';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useTTSSettingsStore, selectActiveRate } from '@store/useTTSSettingsStore';
import { SPEECH_UNITS_PER_MINUTE, speechLength } from '@lib/tts/speechLength';

export function useSectionDuration() {
  const queue = useTTSPlaybackStore(state => state.queue);
  const index = useTTSPlaybackStore(state => state.currentIndex);
  const rate = useTTSSettingsStore(selectActiveRate);

  // Memoize cumulative lengths to avoid O(N) iteration on every render/sentence change.
  // This array stores the cumulative spoken length up to each index.
  // prefixSums[i] = total spoken length of queue[0...i-1]. It is measured from the
  // text, not the book's language tag: Chinese books quote Latin text, and many are
  // tagged 'en' by the tool that made them.
  // Items content skipping has masked are never spoken, so they take no time
  // (the engine's own QueueModel counts them the same way).
  const prefixSums = useMemo(() => {
    if (!queue || queue.length === 0) return [0];
    const sums = new Array(queue.length + 1).fill(0);
    for (let i = 0; i < queue.length; i++) {
        sums[i + 1] = sums[i] + (queue[i].isSkipped ? 0 : speechLength(queue[i].text));
    }
    return sums;
  }, [queue]);

  if (!queue || queue.length === 0) {
    return { timeRemaining: 0, progress: 0 };
  }

  // Ensure index is within bounds
  const validIndex = Math.max(0, Math.min(index, queue.length));

  const totalLength = prefixSums[queue.length];
  const consumedLength = prefixSums[validIndex];
  const remainingLength = totalLength - consumedLength;

  // Progress based on sentence count
  const progress = (validIndex / (queue.length || 1)) * 100;

  const minutesRemaining = remainingLength / (SPEECH_UNITS_PER_MINUTE * (rate || 1));

  return {
    timeRemaining: minutesRemaining,
    progress
  };
}
