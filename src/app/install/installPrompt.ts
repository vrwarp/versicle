/**
 * "Install Versicle" for the web build, on top of the `<pwa-install>` custom
 * element (@khmyznikov/pwa-install).
 *
 * The element knows which browsers can install a web app and how: Chromium has
 * a native prompt, while Safari and Firefox for Android only have a menu entry
 * that the reader must be told about. It never opens by itself here. Settings
 * asks whether installing is possible and opens it on request.
 *
 * None of this runs in the native app. Its WebView reports an Android browser
 * without an install prompt, which the element would answer with instructions
 * for adding the app to the home screen, where it already is. So both entry
 * points stop at {@link Capacitor.isNativePlatform}, before the element's
 * chunk is even requested.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { Capacitor } from '@capacitor/core';
import type { PWAInstallElement } from '@khmyznikov/pwa-install';
import { formatMessage } from '@kernel/locale/messages';
import { createLogger } from '@lib/logger';
import { useToastStore } from '@store/useToastStore';

const logger = createLogger('installPrompt');

let capturedPrompt: Event | null = null;
let element: PWAInstallElement | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

const capturePrompt = (event: Event) => {
  event.preventDefault();
  capturedPrompt = event;
};

/**
 * Keep Chromium's install prompt for later. The browser offers it once, soon
 * after the page loads, which is long before Settings is opened.
 */
export function startInstallPromptCapture(): void {
  if (Capacitor.isNativePlatform()) return;
  window.addEventListener('beforeinstallprompt', capturePrompt);
}

const notify = () => listeners.forEach((listener) => listener());

/** Takes the closed element out of the tab order and the accessibility tree. */
function setOpen(el: PWAInstallElement, open: boolean): void {
  // `inert`, not `hidden`: the Android sheet measures itself when it first
  // renders and would stay off screen if it had no layout then.
  el.inert = !open;
}

async function mountElement(): Promise<void> {
  // The element only accepts a manifest URL that matches the page's own link.
  const manifest = document.querySelector<HTMLLinkElement>('link[rel~="manifest"][href]');
  if (!manifest) return;
  await import('@khmyznikov/pwa-install');

  const el = document.createElement('pwa-install') as PWAInstallElement;
  el.manifestUrl = manifest.href;
  el.manualApple = true;
  el.manualChrome = true;
  // The reader has already pressed Install: go straight to the steps.
  el.manualHowTo = true;
  el.externalPromptEvent = capturedPrompt as PWAInstallElement['externalPromptEvent'];
  el.setAttribute('role', 'region');
  el.setAttribute('aria-label', formatMessage('app.install.title'));
  setOpen(el, false);

  el.addEventListener('pwa-install-available-event', notify);
  el.addEventListener('pwa-install-success-event', notify);
  el.addEventListener('pwa-user-choice-result-event', () => setOpen(el, false));
  el.addEventListener('pwa-install-fail-event', (event) => {
    logger.warn('Install failed:', (event as CustomEvent).detail);
    useToastStore.getState().showToast('app.install.failed', 'error');
  });

  // From here on the element listens for the browser's prompt itself.
  window.removeEventListener('beforeinstallprompt', capturePrompt);
  capturedPrompt = null;
  element = el;
  document.body.appendChild(el);
}

function ensureElement(): void {
  if (Capacitor.isNativePlatform()) return;
  loading ??= mountElement().catch((error: unknown) => {
    // Most likely offline before the chunk was cached. Settings simply does not
    // offer the install, and the next visit to it tries again.
    logger.warn('Install dialog unavailable:', error);
    loading = null;
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const isAvailable = () => element?.isInstallAvailable ?? false;

/** Whether this browser can install Versicle now. False until that is known. */
export function useInstallAvailable(): boolean {
  useEffect(ensureElement, []);
  return useSyncExternalStore(subscribe, isAvailable);
}

const isApple = () => !!element && (element.isAppleMobilePlatform || element.isAppleDesktopPlatform);

/**
 * Safari gives an installed web app storage of its own, so it starts with an
 * empty library. Other browsers share the library with the installed app.
 */
export function installStartsEmpty(): boolean {
  return isApple();
}

/** Whether installing means following steps, not answering a browser prompt. */
export function installNeedsInstructions(): boolean {
  return isApple() || !!element?.isAndroidFallback;
}

/** Call from a click: browsers only open their install prompt in response to one. */
export function openInstall(): void {
  if (!element) return;
  if (installNeedsInstructions()) {
    setOpen(element, true);
    element.showDialog();
  } else {
    void element.install();
  }
}
