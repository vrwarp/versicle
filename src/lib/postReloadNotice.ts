/**
 * A message that has to outlive a page reload.
 *
 * Some failures can only be recovered by reloading (rolling a half-done
 * restore back to its checkpoint), and the reload wipes the screen that
 * would have said what happened — the app just came back looking as if
 * nothing had been attempted. The failing code leaves the message here and
 * the toast host shows it once the app is up again.
 *
 * sessionStorage: survives the reload, never leaks into another tab or a
 * later visit.
 */
const KEY = 'versicle-post-reload-notice';

export function setPostReloadNotice(message: string): void {
  try {
    sessionStorage.setItem(KEY, message);
  } catch {
    // Storage unavailable: the reload still recovers; only the explanation is lost.
  }
}

/** The pending message, if any — cleared by reading it. */
export function takePostReloadNotice(): string | null {
  try {
    const message = sessionStorage.getItem(KEY);
    if (message !== null) sessionStorage.removeItem(KEY);
    return message;
  } catch {
    return null;
  }
}
