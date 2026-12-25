import React, { useEffect, useRef, useState } from 'react';
import { cn } from '@lib/utils';
import { CheckCircle, AlertCircle, Info, X } from 'lucide-react';
import { Button } from './Button';

/** Visual variant — structurally identical to the store's ToastType. */
type ToastVariant = 'info' | 'error' | 'success';

export interface ToastProps {
  message: string;
  type?: ToastVariant;
  /** Auto-dismiss after this many ms; <= 0 or Infinity = persistent. */
  duration?: number;
  /**
   * Optional action button (e.g. the SW update prompt's "Reload").
   * The toast closes itself after the action runs.
   */
  action?: { label: string; onAction: () => void };
  onClose: () => void;
}

/**
 * One toast in the stack — pure presentation, no store
 * import (`ui/` is kernel-only; the queue subscription lives in
 * src/components/ToastHost.tsx).
 *
 * Owns its dismiss timer: pauses on hover AND on focus-within (a11y —
 * keyboard users get the same read-time grace as mouse users), restarts
 * in full on resume. The surrounding live region is persistent and owned
 * by ToastHost; this node is plain content injected into it.
 */
export const Toast: React.FC<ToastProps> = ({
  message,
  type = 'info',
  duration = 3000,
  action,
  onClose,
}) => {
  // Tracked apart: the pointer leaving must not resume a toast that still holds
  // keyboard focus, and vice versa.
  const [isHovered, setIsHovered] = useState(false);
  const [hasFocus, setHasFocus] = useState(false);
  const isPaused = isHovered || hasFocus;

  // Hosts pass a fresh inline `onClose` on every render; keep the latest in a
  // ref so a re-render (e.g. another toast arriving) does not restart this
  // toast's dismiss timer.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (duration > 0 && Number.isFinite(duration) && !isPaused) {
      const timer = setTimeout(() => onCloseRef.current(), duration);
      return () => clearTimeout(timer);
    }
  }, [duration, isPaused]);

  const getStyles = () => {
    switch (type) {
      case 'success':
        return 'bg-green-700 text-white border-green-800';
      case 'error':
        return 'bg-destructive text-destructive-foreground border-border';
      case 'info':
      default:
        return 'bg-blue-600 text-white border-blue-700';
    }
  };

  const getIcon = () => {
    switch (type) {
      case 'success': return <CheckCircle className="w-5 h-5" />;
      case 'error': return <AlertCircle className="w-5 h-5" />;
      case 'info': default: return <Info className="w-5 h-5" />;
    }
  };

  return (
    <div
      data-testid="toast"
      data-toast-type={type}
      className={cn(
        "px-4 py-3 rounded-lg shadow-lg text-sm font-medium border animate-in fade-in slide-in-from-bottom-5 flex items-center gap-3 w-[calc(100vw-2rem)] sm:w-auto sm:min-w-[300px] max-w-md pointer-events-auto",
        getStyles()
      )}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onFocus={() => setHasFocus(true)}
      onBlur={(e) => {
        // Resume only when focus leaves the toast entirely (focus-within).
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHasFocus(false);
        }
      }}
    >
      <div className="shrink-0">
        {getIcon()}
      </div>
      <div className="flex-1 min-w-0 mr-2 max-h-[40vh] overflow-y-auto break-words">
        {message}
      </div>
      {action && (
        <Button
          variant="ghost"
          size="sm"
          data-testid="toast-action"
          onClick={() => {
            action.onAction();
            onClose();
          }}
          className="shrink-0 font-semibold underline underline-offset-2 hover:bg-black/10 hover:text-inherit pointer-coarse:h-11 pointer-coarse:-my-2"
        >
          {action.label}
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon"
        onClick={onClose}
        className="h-6 w-6 shrink-0 rounded-full transition-colors hover:bg-black/10 hover:text-inherit pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:-my-2 pointer-coarse:-mr-3"
        aria-label="Dismiss notification"
      >
        <X className="w-4 h-4" />
      </Button>
    </div>
  );
};
