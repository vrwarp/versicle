/**
 * The prompt-style SW update flow. Two layers pinned here:
 *
 *  1. SWUpdatePrompt behavior: `needRefresh` → ONE persistent keyed toast
 *     with a Reload action → `updateServiceWorker(true)`.
 *  2. The update-flow SOURCE CONTRACT: src/sw.ts must never regain an
 *     unconditional `self.skipWaiting()` (that would silently revert to
 *     the abrupt autoUpdate channel), must keep the SKIP_WAITING message
 *     handler the prompt depends on, and every runtime cacheName must be
 *     enumerated (by prefix) in @data/wipe.ts. vite.config.ts must keep
 *     `registerType: 'prompt'`.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SWUpdatePrompt } from './SWUpdatePrompt';
import { ToastHost } from './ToastHost';
import { useToastStore } from '@store/useToastStore';
import { APP_CACHE_PREFIXES } from '@data/wipe';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// Controllable double for the virtual module (vitest resolves the specifier
// to src/test/harness/pwaRegisterStub.ts; the mock replaces the stub).
const h = vi.hoisted(() => ({
  needRefresh: false,
  setNeedRefresh: vi.fn(),
  updateServiceWorker: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({
    needRefresh: [h.needRefresh, h.setNeedRefresh],
    offlineReady: [false, vi.fn()],
    updateServiceWorker: h.updateServiceWorker,
  }),
}));

describe('SWUpdatePrompt (prompt-style update flow)', () => {
  beforeEach(() => {
    h.needRefresh = false;
    h.updateServiceWorker.mockClear();
    useToastStore.getState().hideToast();
  });

  it('shows no toast while no update is waiting', () => {
    render(<SWUpdatePrompt />);
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it('needRefresh → ONE persistent keyed toast with a Reload action', () => {
    h.needRefresh = true;
    render(
      <>
        <SWUpdatePrompt />
        <ToastHost />
      </>,
    );

    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].key).toBe('app.updateReady');
    expect(toasts[0].duration).toBe(Infinity); // persistent — never auto-dismisses
    expect(screen.getByText('A new version of Versicle is ready.')).toBeInTheDocument();
    expect(screen.getByTestId('toast-action')).toHaveTextContent('Reload');
  });

  it('Reload action activates the waiting SW (updateServiceWorker(true)) and dismisses', async () => {
    h.needRefresh = true;
    render(
      <>
        <SWUpdatePrompt />
        <ToastHost />
      </>,
    );

    fireEvent.click(screen.getByTestId('toast-action'));

    expect(h.updateServiceWorker).toHaveBeenCalledTimes(1);
    expect(h.updateServiceWorker).toHaveBeenCalledWith(true);
    await waitFor(() => {
      expect(useToastStore.getState().toasts).toHaveLength(0);
    });
  });

  it('re-renders dedupe instead of stacking duplicate prompts', () => {
    h.needRefresh = true;
    const { rerender } = render(<SWUpdatePrompt key="a" />);
    rerender(<SWUpdatePrompt key="b" />); // remount re-fires the effect
    expect(useToastStore.getState().toasts).toHaveLength(1);
  });
});

describe('regression: sw.ts update-flow source contract (prep risk #1)', () => {
  const swSource = readFileSync(join(repoRoot, 'src', 'sw.ts'), 'utf8');
  const viteConfig = readFileSync(join(repoRoot, 'vite.config.ts'), 'utf8');

  it('skipWaiting is gated: Capacitor path + web prompt path, no ungated calls', () => {
    // Two occurrences in CODE (comments stripped):
    //  1. Capacitor branch — unconditional but gated by `isCapacitor`
    //  2. Web branch — inside the SKIP_WAITING message listener
    const codeOnly = swSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    const occurrences = codeOnly.match(/self\.skipWaiting\(\)/g) ?? [];
    expect(occurrences).toHaveLength(2);

    // Capacitor gate exists
    expect(codeOnly).toContain("self.location.hostname === 'localhost'");
    expect(codeOnly).toContain('isCapacitor');

    // Web prompt gate still works — SKIP_WAITING listener is in the else branch
    const listenerStart = codeOnly.indexOf("self.addEventListener('message'");
    expect(listenerStart).toBeGreaterThanOrEqual(0);
    const listenerBlock = codeOnly.slice(listenerStart, codeOnly.indexOf('clientsClaim()'));
    expect(listenerBlock).toContain("event.data.type === 'SKIP_WAITING'");
    expect(listenerBlock).toContain('self.skipWaiting()');
  });

  it('keeps clientsClaim (first-install control) and cleanupOutdatedCaches', () => {
    expect(swSource).toContain('clientsClaim()');
    expect(swSource).toContain('cleanupOutdatedCaches()');
  });

  it('precaches the app shell on the web only: the native app serves it from the device', () => {
    // In the native app a precache would answer before the app shell and keep
    // serving the previous build after an over-the-air update (src/app/update).
    const codeOnly = swSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    // vite-plugin-pwa injects the manifest at exactly one reference.
    expect(codeOnly.match(/self\.__WB_MANIFEST/g)).toHaveLength(1);
    expect(codeOnly.match(/precacheAndRoute\(/g)).toHaveLength(1);
    const gate = codeOnly.indexOf('if (servedFromDevice(self.location))');
    const precache = codeOnly.indexOf('precacheAndRoute(appShell)');
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(precache).toBeGreaterThan(codeOnly.indexOf('} else {', gate));
    // The precache an earlier worker filled is dropped there.
    expect(codeOnly.slice(gate, precache)).toContain("name.startsWith('workbox-precache')");
  });

  it('keeps the cover fetch handler (P3 sw-contract)', () => {
    expect(swSource).toContain('parseCoverPath');
    expect(swSource).toContain('createCoverResponse');
  });

  it('vite.config.ts stays on registerType prompt', () => {
    expect(viteConfig).toContain("registerType: 'prompt'");
    expect(viteConfig).not.toContain("registerType: 'autoUpdate'");
  });

  it('every runtime cacheName in sw.ts is wipe-enumerated by prefix (@data/wipe)', () => {
    const names = [...swSource.matchAll(/cacheName:\s*'([^']+)'/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThanOrEqual(3); // dict, fonts, piper-runtime
    for (const name of names) {
      expect(
        APP_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix)),
        `runtime cache '${name}' missing from APP_CACHE_PREFIXES`,
      ).toBe(true);
    }
  });
});

describe('regression: Reload did nothing when the page was uncontrolled at registration', () => {
  it('reloads once the new worker takes control, whatever the plugin decides', async () => {
    const container = new EventTarget();
    const reload = vi.fn();
    vi.stubGlobal('navigator', { serviceWorker: container });
    vi.stubGlobal('location', { hostname: 'reader.example', port: '', reload });
    try {
      useToastStore.getState().hideToast();
      h.needRefresh = true;
      render(
        <>
          <SWUpdatePrompt />
          <ToastHost />
        </>,
      );
      fireEvent.click(await screen.findByTestId('toast-action'));
      expect(reload).not.toHaveBeenCalled();
      container.dispatchEvent(new Event('controllerchange'));
      container.dispatchEvent(new Event('controllerchange'));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('regression: a first visit was told that a new version is ready', () => {
  const promptFor = async (registration: { waiting: object | null; active: object | null }) => {
    const answer = Promise.resolve(registration);
    vi.stubGlobal('navigator', { serviceWorker: Object.assign(new EventTarget(), { getRegistration: () => answer }) });
    try {
      useToastStore.getState().hideToast();
      h.setNeedRefresh.mockClear();
      h.needRefresh = true;
      const { unmount } = render(<SWUpdatePrompt />);
      await answer;
      await new Promise((resolve) => setTimeout(resolve));
      const shown = useToastStore.getState().toasts.length;
      unmount();
      return shown;
    } finally {
      vi.unstubAllGlobals();
    }
  };

  it('stays quiet about the first worker, however long it takes to start', async () => {
    expect(await promptFor({ waiting: {}, active: null })).toBe(0);
    expect(await promptFor({ waiting: null, active: {} })).toBe(0);
    // Armed again, so that an update later in the session is announced.
    expect(h.setNeedRefresh).toHaveBeenCalledWith(false);
  });

  it('announces a build that waits behind the one in use', async () => {
    expect(await promptFor({ waiting: {}, active: {} })).toBe(1);
  });
});
