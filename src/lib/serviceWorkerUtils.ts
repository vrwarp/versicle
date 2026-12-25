/** How long the boot gate waits for `serviceWorker.ready` before giving up. */
const READY_TIMEOUT_MS = 3000;

/**
 * Registration-failure signal for the boot gate. `navigator.serviceWorker.ready`
 * NEVER settles when registration fails (it waits for an active registration
 * that will never exist), so without this signal a failed registration costs
 * every boot the full timeout below — a 3s blank screen for exactly the users
 * whose service worker is broken. The registration owner (SWUpdatePrompt's
 * `onRegisterError`) reports failure here; the gate resolves immediately.
 */
let registrationFailed = false;
let notifyRegistrationFailed: () => void = () => {};
let registrationFailedPromise = createRegistrationFailedPromise();

function createRegistrationFailedPromise(): Promise<'failed'> {
    return new Promise<'failed'>((resolve) => {
        notifyRegistrationFailed = () => {
            registrationFailed = true;
            resolve('failed');
        };
    });
}

export function signalServiceWorkerRegistrationFailed(): void {
    notifyRegistrationFailed();
}

/** Test-only: re-arm the module-level registration-failure signal. */
export function resetServiceWorkerRegistrationSignalForTests(): void {
    registrationFailed = false;
    registrationFailedPromise = createRegistrationFailedPromise();
}

export async function waitForServiceWorkerController(
    navigatorArg: Navigator = navigator,
    maxAttempts = 8,
    initialDelay = 5
): Promise<void> {
    if (!('serviceWorker' in navigatorArg)) {
        return;
    }
    if (registrationFailed) {
        return;
    }

    // Race against a timeout so the app doesn't hang if the SW is blocked
    // (e.g., in WebKit/Playwright test environments with serviceWorkers:'block'),
    // and against the registration-failure signal so a failed registration
    // releases the boot gate immediately instead of after the full timeout.
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
        timeoutId = setTimeout(() => resolve('timeout'), READY_TIMEOUT_MS);
    });
    let result: 'ready' | 'failed' | 'timeout';
    try {
        result = await Promise.race([
            navigatorArg.serviceWorker.ready.then(() => 'ready' as const),
            registrationFailedPromise,
            timeout,
        ]);
    } finally {
        // Don't leave the 3s timer pending once the race is decided.
        clearTimeout(timeoutId);
    }
    if (result !== 'ready') {
        return;
    }

    let attempt = 0;
    let delay = initialDelay;

    // `controllerchange` ends the current wait: the backoff alone notices a
    // worker that claims the page only at the next poll, up to 640ms late.
    let wake: () => void = () => {};
    const onControllerChange = () => wake();
    navigatorArg.serviceWorker.addEventListener?.('controllerchange', onControllerChange);
    try {
        while (!navigatorArg.serviceWorker.controller) {
            if (attempt >= maxAttempts) {
                return;
            }
            let pollId: ReturnType<typeof setTimeout> | undefined;
            await new Promise<void>((resolve) => {
                wake = resolve;
                pollId = setTimeout(resolve, delay);
            });
            clearTimeout(pollId);
            delay *= 2;
            attempt++;
        }
    } finally {
        navigatorArg.serviceWorker.removeEventListener?.('controllerchange', onControllerChange);
    }
}

/** What {@link updateServiceWorkerNow} did. */
export type ServiceWorkerUpdateOutcome = 'reloading' | 'none' | 'unavailable';

/**
 * Fetch the newest build's service worker and switch to it NOW.
 *
 * A plain reload cannot do this: the page comes back from the worker that is
 * already in control, and a newer worker that has installed keeps WAITING
 * (`registerType: 'prompt'`) until it is told to take over. This checks for
 * an update, waits for it to install, tells it to skip waiting (handled in
 * src/sw.ts) and reloads once it controls the page.
 *
 * Used by the "Update Required" lock, which covers the normal update prompt.
 *
 * @returns 'reloading' when a newer worker is taking over; 'none' when the
 *   server has nothing newer (or it did not install in time); 'unavailable'
 *   when there is no service worker to update.
 */
export async function updateServiceWorkerNow(
    navigatorArg: Navigator = navigator,
    reload: () => void = () => window.location.reload(),
    installTimeoutMs = 30_000,
): Promise<ServiceWorkerUpdateOutcome> {
    if (!('serviceWorker' in navigatorArg)) return 'unavailable';
    const registration = await navigatorArg.serviceWorker.getRegistration();
    if (!registration) return 'unavailable';

    try {
        await registration.update();
    } catch {
        // Offline or the server refused: fall through to whatever is already waiting.
    }

    const waiting = registration.waiting ?? (await waitForInstalledWorker(registration, installTimeoutMs));
    if (!waiting) return 'none';

    navigatorArg.serviceWorker.addEventListener('controllerchange', () => reload(), { once: true });
    waiting.postMessage({ type: 'SKIP_WAITING' });
    return 'reloading';
}

/** The worker currently installing, once it has installed; null if there is none or it takes too long. */
function waitForInstalledWorker(
    registration: ServiceWorkerRegistration,
    timeoutMs: number,
): Promise<ServiceWorker | null> {
    const installing = registration.installing;
    if (!installing) return Promise.resolve(null);
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(registration.waiting ?? null), timeoutMs);
        installing.addEventListener('statechange', () => {
            if (installing.state === 'installed') {
                clearTimeout(timer);
                resolve(installing);
            } else if (installing.state === 'redundant') {
                clearTimeout(timer);
                resolve(null);
            }
        });
    });
}
