import React from 'react';
import { useToastStore } from '@store/useToastStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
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
        'fixed left-1/2 -translate-x-1/2 z-[100] flex flex-col items-center gap-2 pointer-events-none transition-[bottom] duration-200',
        pillVisible
          ? 'bottom-[calc(7.25rem+var(--safe-area-inset-bottom))]'
          : 'bottom-[calc(1.5rem+var(--safe-area-inset-bottom))]',
      )}
    >
      <div role="status" aria-live="polite" className="flex flex-col items-center gap-2 empty:hidden">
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
      <div role="alert" aria-live="assertive" className="flex flex-col items-center gap-2 empty:hidden">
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
