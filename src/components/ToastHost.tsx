import React from 'react';
import { useToastStore } from '@store/useToastStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { cn } from '@lib/utils';
import { takePostReloadNotice } from '@lib/postReloadNotice';
import { Toast } from './ui/Toast';

/**
 * The toast stack host.
 *
 * Mounted in App.tsx ABOVE the router gate, beside every boot-state
 * branch: a toast fired before boot reaches 'ready' stays in the queue
 * store and renders here the moment the host mounts instead of being
 * dropped.
 *
 * The live regions are PERSISTENT (always in the DOM, even
 * with zero toasts) and content is injected into them — regions created
 * together with their content are unreliable across screen readers.
 * Errors land in an assertive `role="alert"` region; info/success in a
 * polite `role="status"` region. The Toast component itself carries no
 * live-region semantics.
 *
 * Lives in components/ (not ui/): it subscribes to the toast store, and
 * `ui/` is kernel-only (the `ui-imports-kernel-only` depcruise rule).
 */
export const ToastHost: React.FC = () => {
  const toasts = useToastStore((state) => state.toasts);
  const dismissToast = useToastStore((state) => state.dismissToast);
  const pillVisible = useReaderUIStore((state) => state.pillVisible);
  // While the audio pill offers "Re-center" (AudioPill: a chip above the pill),
  // toasts stack above that too, or they would cover the way back.
  const audioLive = useTTSPlaybackStore((state) => state.status !== 'stopped');
  const recenterVisible = useReaderUIStore((state) => state.pillVisible && !state.followingAudio) && audioLive;

  // A message left by something that had to reload the page to recover
  // (see postReloadNotice): shown once, and kept up long enough to read.
  React.useEffect(() => {
    const notice = takePostReloadNotice();
    if (notice) useToastStore.getState().showToast(notice, 'error', 20000);
  }, []);

  const errors = toasts.filter((t) => t.type === 'error');
  const others = toasts.filter((t) => t.type !== 'error');

  return (
    <div
      data-testid="toast-host"
      // A toast floats above dialogs but is outside their DOM, so Radix reads a
      // press on it as "outside" and closes the dialog. Stop the native event
      // here, before it reaches the dialog's document listener.
      onPointerDown={(e) => e.stopPropagation()}
      className={cn(
        'fixed left-1/2 -translate-x-1/2 z-[100] flex flex-col items-center pointer-events-none transition-[bottom] duration-200',
        recenterVisible
          ? 'bottom-[calc(9.25rem+var(--safe-area-inset-bottom))]'
          : pillVisible
            ? 'bottom-[calc(7.25rem+var(--safe-area-inset-bottom))]'
            : 'bottom-[calc(1.5rem+var(--safe-area-inset-bottom))]',
      )}
    >
      {/* Never hide an empty region: screen readers can miss text put into one
          that was not rendered. */}
      <div role="status" aria-live="polite" className="flex flex-col items-center gap-2">
        {others.map((toast) => (
          <Toast
            key={toast.id}
            message={toast.message}
            type={toast.type}
            duration={toast.duration}
            action={toast.action}
            onClose={() => dismissToast(toast.id)}
          />
        ))}
      </div>
      <div role="alert" aria-live="assertive" className="flex flex-col items-center gap-2 not-empty:mt-2">
        {errors.map((toast) => (
          <Toast
            key={toast.id}
            message={toast.message}
            type={toast.type}
            duration={toast.duration}
            action={toast.action}
            onClose={() => dismissToast(toast.id)}
          />
        ))}
      </div>
    </div>
  );
};
