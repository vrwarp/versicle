/**
 * Breathing room between the books of a background library pass.
 *
 * Resolves in the next idle period, so work that loads megabytes per book
 * waits behind input, scrolling and rendering. The bound keeps a pass moving
 * where idle periods are rare: a hidden page gets one only every few seconds.
 */
const MAX_WAIT_MS = 1000;

export function idlePause(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: MAX_WAIT_MS });
    else setTimeout(resolve, 0);
  });
}
