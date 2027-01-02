import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';

const h = vi.hoisted(() => ({
  loaded: vi.fn(),
  install: vi.fn(),
  showDialog: vi.fn(),
  platform: {} as Record<string, boolean>,
}));

// A stand-in for the custom element: real browsers decide availability, which
// jsdom cannot, so each test states the browser it is in.
vi.mock('@khmyznikov/pwa-install', () => {
  h.loaded();
  if (!customElements.get('pwa-install')) {
    customElements.define(
      'pwa-install',
      class extends HTMLElement {
        isInstallAvailable = false;
        install = h.install;
        showDialog = h.showDialog;
        connectedCallback() {
          Object.assign(this, h.platform);
        }
      },
    );
  }
  return {};
});

interface FakeElement extends HTMLElement {
  isInstallAvailable: boolean;
  externalPromptEvent: Event | null;
  manifestUrl: string;
}

const element = () => document.querySelector<FakeElement>('pwa-install');
const emit = (name: string) => act(() => void element()!.dispatchEvent(new CustomEvent(name, { detail: {} })));

async function becomeAvailable() {
  await waitFor(() => expect(element()).not.toBeNull());
  element()!.isInstallAvailable = true;
  emit('pwa-install-available-event');
}

const Path = () => <output>{useLocation().pathname}</output>;

/** Fresh module state per test: the element is created once per page. */
async function setup({ native = false, path = '/settings/general' } = {}) {
  vi.resetModules();
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(native);
  vi.doMock('@capacitor/core', () => ({ Capacitor }));
  const prompt = await import('./installPrompt');
  const { InstallAppCard } = await import('./InstallAppCard');
  const { useToastStore } = await import('@store/useToastStore');
  prompt.startInstallPromptCapture();
  const show = () =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <InstallAppCard />
        <Path />
      </MemoryRouter>,
    );
  return { show, useToastStore };
}

const installButton = () => screen.queryByRole('button', { name: 'Install' });

describe('InstallAppCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.platform = {};
    element()?.remove();
    document.head.innerHTML = '<link rel="manifest" href="/manifest.webmanifest">';
  });

  it('offers nothing in the native app, and leaves the install prompt alone', async () => {
    const { show } = await setup({ native: true });
    const event = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(event);
    show();
    await act(async () => {});
    expect(event.defaultPrevented).toBe(false);
    expect(h.loaded).not.toHaveBeenCalled();
    expect(element()).toBeNull();
    expect(installButton()).toBeNull();
  });

  it('offers nothing until the browser can install the app', async () => {
    const { show } = await setup();
    show();
    await waitFor(() => expect(element()).not.toBeNull());
    expect(installButton()).toBeNull();
    await becomeAvailable();
    expect(installButton()).toBeInTheDocument();
  });

  it('opens the browser prompt that arrived before Settings did', async () => {
    const { show } = await setup();
    const event = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);

    show();
    await becomeAvailable();
    expect(element()!.externalPromptEvent).toBe(event);
    expect(element()!.manifestUrl).toBe(new URL('/manifest.webmanifest', document.baseURI).href);
    expect(screen.queryByText(/separate library/)).toBeNull();

    fireEvent.click(installButton()!);
    expect(h.install).toHaveBeenCalledOnce();
    expect(h.showDialog).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('/settings/general');
  });

  it('on Apple, warns of the empty library and shows the steps over the open book', async () => {
    h.platform = { isAppleMobilePlatform: true };
    const { show } = await setup({ path: '/read/book-1/settings/general' });
    show();
    await becomeAvailable();
    expect(screen.getByText(/separate library/)).toBeInTheDocument();
    expect(element()!.inert).toBe(true);

    fireEvent.click(installButton()!);
    expect(h.showDialog).toHaveBeenCalledOnce();
    expect(h.install).not.toHaveBeenCalled();
    expect(element()!.inert).toBe(false);
    expect(screen.getByRole('status').textContent).toBe('/read/book-1');

    emit('pwa-user-choice-result-event');
    expect(element()!.inert).toBe(true);
  });

  it('shows the steps in an Android browser without an install prompt', async () => {
    h.platform = { isAndroidFallback: true };
    const { show } = await setup();
    show();
    await becomeAvailable();
    fireEvent.click(installButton()!);
    expect(h.showDialog).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toBe('/');
  });

  it('withdraws the offer once the app is installed', async () => {
    const { show } = await setup();
    show();
    await becomeAvailable();
    element()!.isInstallAvailable = false;
    emit('pwa-install-success-event');
    expect(installButton()).toBeNull();
  });

  it('says so when the install fails', async () => {
    const { show, useToastStore } = await setup();
    show();
    await becomeAvailable();
    emit('pwa-install-fail-event');
    expect(useToastStore.getState().toasts.map((t) => t.key)).toContain('app.install.failed');
  });

  it('keeps one element across visits to Settings', async () => {
    const { show } = await setup();
    show().unmount();
    show();
    await becomeAvailable();
    expect(document.querySelectorAll('pwa-install')).toHaveLength(1);
  });
});
