import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    waitForServiceWorkerController,
    signalServiceWorkerRegistrationFailed,
    resetServiceWorkerRegistrationSignalForTests,
    updateServiceWorkerNow,
} from './serviceWorkerUtils';

describe('waitForServiceWorkerController', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        resetServiceWorkerRegistrationSignalForTests();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        resetServiceWorkerRegistrationSignalForTests();
    });

    it('resolves immediately if controller is already present', async () => {
        Object.defineProperty(window.navigator, 'serviceWorker', {
            value: {
                ready: Promise.resolve(),
                controller: {}, // Present
            },
            configurable: true,
            writable: true,
        });

        const promise = waitForServiceWorkerController(window.navigator);
        await expect(promise).resolves.toBeUndefined();
    });

    it('waits for ready then polls for controller', async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let controllerValue: any = null;
        const readyPromise = Promise.resolve();

        Object.defineProperty(window.navigator, 'serviceWorker', {
            value: {
                ready: readyPromise,
                get controller() { return controllerValue; },
            },
            configurable: true,
            writable: true,
        });

        const promise = waitForServiceWorkerController(window.navigator);

        // Should not resolve yet
        // Advance time a bit
        await vi.advanceTimersByTimeAsync(100);

        // Make controller appear
        controllerValue = {};

        // Advance time to catch next poll
        await vi.advanceTimersByTimeAsync(100);

        await expect(promise).resolves.toBeUndefined();
    });

    it('resolves gracefully after max attempts (does not hang or throw)', async () => {
        Object.defineProperty(window.navigator, 'serviceWorker', {
            value: {
                ready: Promise.resolve(),
                get controller() { return null; }, // Never appears
            },
            configurable: true,
            writable: true,
        });

        const promise = waitForServiceWorkerController(window.navigator);

        // Exponential backoff over 8 attempts (~1275ms). Advance enough to exhaust them.
        await vi.advanceTimersByTimeAsync(2000);

        // The function gives up gracefully (resolves) rather than throwing, so callers
        // can proceed even when the SW never takes control (e.g. WebKit / Playwright with
        // serviceWorkers:'block'). See waitForServiceWorkerController.
        await expect(promise).resolves.toBeUndefined();
    });

    it('does nothing if serviceWorker is not supported', async () => {
        // Mock navigator with NO serviceWorker property
        // Note: JSDOM might have it, so we pass a custom object or partial navigator
        const mockNavigator = {} as Navigator;

        await expect(waitForServiceWorkerController(mockNavigator)).resolves.toBeUndefined();
    });

    it('resolves immediately when registration failure is signaled mid-wait (ready never settles)', async () => {
        Object.defineProperty(window.navigator, 'serviceWorker', {
            value: {
                ready: new Promise(() => {}), // failed registration: never settles
                controller: null,
            },
            configurable: true,
            writable: true,
        });

        const resolved = vi.fn();
        const promise = waitForServiceWorkerController(window.navigator).then(resolved);

        // Still waiting (without the failure signal this would wait the full 3s timeout).
        await vi.advanceTimersByTimeAsync(50);
        expect(resolved).not.toHaveBeenCalled();

        signalServiceWorkerRegistrationFailed();
        await vi.advanceTimersByTimeAsync(0);

        await expect(promise).resolves.toBeUndefined();
        expect(resolved).toHaveBeenCalled();
    });

    it('resolves immediately when registration already failed before the wait started', async () => {
        Object.defineProperty(window.navigator, 'serviceWorker', {
            value: {
                ready: new Promise(() => {}),
                controller: null,
            },
            configurable: true,
            writable: true,
        });

        signalServiceWorkerRegistrationFailed();

        await expect(waitForServiceWorkerController(window.navigator)).resolves.toBeUndefined();
    });
});

describe('regression: the Update Required lock can actually update (updateServiceWorkerNow)', () => {
  const makeNavigator = (registration: unknown) => {
    const listeners: Record<string, () => void> = {};
    return {
      nav: {
        serviceWorker: {
          getRegistration: async () => registration,
          addEventListener: (type: string, cb: () => void) => {
            listeners[type] = cb;
          },
        },
      } as unknown as Navigator,
      fire: (type: string) => listeners[type]?.(),
    };
  };

  it('tells a WAITING worker to take over and reloads once it controls the page', async () => {
    const waiting = { postMessage: vi.fn() };
    const registration = { update: vi.fn().mockResolvedValue(undefined), waiting, installing: null };
    const { nav, fire } = makeNavigator(registration);
    const reload = vi.fn();

    await expect(updateServiceWorkerNow(nav, reload)).resolves.toBe('reloading');

    expect(registration.update).toHaveBeenCalled();
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled(); // not before the new worker is in control
    fire('controllerchange');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits for a worker that is still installing', async () => {
    let onState: () => void = () => undefined;
    const installing = {
      state: 'installing',
      postMessage: vi.fn(),
      addEventListener: (_type: string, cb: () => void) => {
        onState = cb;
      },
    };
    const registration = { update: vi.fn().mockResolvedValue(undefined), waiting: null, installing };
    const { nav } = makeNavigator(registration);

    const outcome = updateServiceWorkerNow(nav, vi.fn());
    await Promise.resolve();
    await Promise.resolve();
    installing.state = 'installed';
    onState();

    await expect(outcome).resolves.toBe('reloading');
    expect(installing.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it("reports 'none' when the server has nothing newer, even if the check itself fails", async () => {
    const registration = { update: vi.fn().mockRejectedValue(new Error('offline')), waiting: null, installing: null };
    const { nav } = makeNavigator(registration);
    await expect(updateServiceWorkerNow(nav, vi.fn())).resolves.toBe('none');
  });

  it("reports 'unavailable' with no registration", async () => {
    const { nav } = makeNavigator(undefined);
    await expect(updateServiceWorkerNow(nav, vi.fn())).resolves.toBe('unavailable');
  });
});

describe('regression: boot gate does not sit out the backoff after the worker claims the page', () => {
    afterEach(() => {
        vi.useRealTimers();
        resetServiceWorkerRegistrationSignalForTests();
    });

    it('resolves on controllerchange without waiting for the next poll', async () => {
        vi.useFakeTimers();
        resetServiceWorkerRegistrationSignalForTests();
        const container = Object.assign(new EventTarget(), {
            ready: Promise.resolve(),
            controller: null as object | null,
        });
        const resolved = vi.fn();
        const promise = waitForServiceWorkerController({ serviceWorker: container } as unknown as Navigator)
            .then(resolved);

        // Polls fall at 315ms and 635ms; the worker claims in between.
        await vi.advanceTimersByTimeAsync(330);
        expect(resolved).not.toHaveBeenCalled();
        container.controller = {};
        container.dispatchEvent(new Event('controllerchange'));
        await vi.advanceTimersByTimeAsync(0);

        expect(resolved).toHaveBeenCalled();
        await promise;
        expect(vi.getTimerCount()).toBe(0);
    });
});
