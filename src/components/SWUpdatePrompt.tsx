import { useEffect, type FC } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { useToastStore } from '@store/useToastStore';
import { createLogger } from '@lib/logger';
import { signalServiceWorkerRegistrationFailed } from '@lib/serviceWorkerUtils';
import { servedFromDevice } from '@app/update/appShell';

const logger = createLogger('SWUpdatePrompt');

/**
 * Whether a new build really waits behind the one in use. workbox-window takes
 * any worker that stays installed for 200ms to be one, and on a slow device the
 * very first worker does: a new visitor was told of an update.
 */
async function updateIsWaiting(): Promise<boolean> {
  const registration = await navigator.serviceWorker.getRegistration();
  return !!registration?.waiting && !!registration.active;
}

/**
 * The prompt-style service-worker update flow. Every fix ships through this
 * channel, so it must keep working.
 *
 * `registerType: 'prompt'` (vite.config.ts) makes a freshly-installed SW
 * WAIT instead of skipWaiting-ing over the running one mid-session. This
 * component owns the user-facing half:
 *
 *  - `useRegisterSW` registers the SW and flips `needRefresh` when a new
 *    build sits in `waiting`;
 *  - we surface ONE persistent keyed toast ("A new version … — Reload");
 *  - the Reload action calls `updateServiceWorker()`, which posts
 *    SKIP_WAITING to the waiting worker (handled in src/sw.ts) and reloads
 *    the page once it takes control.
 *
 * **localhost path**: on `localhost` the SW calls `skipWaiting()`
 * unconditionally (see src/sw.ts). Since the SW skips waiting immediately,
 * workbox-window's prompt flow never fires `needRefresh` (the `waiting`
 * event is suppressed when the SW activates within 200ms). Instead, we
 * listen for `controllerchange` directly and reload — giving the fresh build.
 *
 * That reload is for a page served from the worker's precache (a dev or E2E
 * server). The native app at `https://localhost` reads its files from the
 * device instead, with no precache in between, so there the page is never
 * stale and is left alone. A native app still running a build from before
 * that change reloads by the old rule, once, which is what moves it over.
 *
 * Mounted in App.tsx ABOVE the router gate, beside ToastHost: even a
 * boot-blocked client can accept the update — the recovery path for a bad
 * deploy is exactly this prompt.
 */
export const SWUpdatePrompt: FC = () => {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisterError(error: unknown) {
      // Registration failure degrades to a no-SW session; the boot gate's
      // degraded notice (useServiceWorkerGate) owns the user-facing signal.
      // Release the boot gate NOW: `serviceWorker.ready` never settles after
      // a failed registration, so without this the gate always burns its
      // full 3s timeout (a 3s blank screen on every boot for affected users).
      logger.warn('Service worker registration failed:', error);
      signalServiceWorkerRegistrationFailed();
    },
  });

  // ── Capacitor auto-reload ──────────────────────────────────────────────
  // On Capacitor the SW calls skipWaiting() unconditionally, so the prompt
  // flow is bypassed. Instead, detect the new controller and reload once.
  useEffect(() => {
    if (location.hostname !== 'localhost') return;       // web — use prompt
    // The native app no longer runs from the worker's precache (sw.ts): the
    // page is read from the device, so it is already the current build and a
    // new worker taking control changes nothing it runs. Reloading here would
    // restart the app a second or two into every launch that follows an
    // update. (A localhost dev or E2E server still precaches, and reloads.)
    if (servedFromDevice(location)) return;
    if (!('serviceWorker' in navigator)) return;

    // Only reload when a DIFFERENT controller replaces the current one
    // (i.e. an update, not the first install where controller was null).
    const hadController = !!navigator.serviceWorker.controller;
    const onControllerChange = () => {
      if (hadController) {
        logger.info('Capacitor: new service worker took control — reloading.');
        window.location.reload();
      }
    };
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
    };
  }, []);

  // ── Web prompt flow ────────────────────────────────────────────────────
  useEffect(() => {
    if (!needRefresh) return;
    let cancelled = false;
    // Persistent (duration ∞) keyed toast; dedupe-by-message in the queue
    // store makes repeated flips idempotent.
    const prompt = () => useToastStore.getState().showToast('app.updateReady', 'info', Infinity, {
      label: 'common.reload',
      onAction: () => {
        // The plugin reloads only if a worker already controlled the page when
        // it registered, so in the first-visit (or hard-reloaded) session the
        // new build took over and nothing happened. Reload on the handover.
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), {
            once: true,
          });
        }
        void updateServiceWorker(true);
      },
    });
    if (!('serviceWorker' in navigator)) prompt();
    else {
      // Without an answer, better one prompt too many than a missed update.
      void updateIsWaiting().catch(() => true).then((waiting) => {
        if (cancelled) return;
        if (waiting) prompt();
        else setNeedRefresh(false); // or a real update later in this session goes unnoticed
      });
    }
    return () => {
      cancelled = true;
    };
  }, [needRefresh, setNeedRefresh, updateServiceWorker]);

  return null;
};

