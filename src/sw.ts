/// <reference lib="webworker" />
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching'
import { clientsClaim } from 'workbox-core'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { CacheFirst } from 'workbox-strategies'
import { ExpirationPlugin } from 'workbox-expiration'
import type { WorkboxPlugin } from 'workbox-core/types'
import { createCoverResponse } from '@data/sw-contract';
import { parseCoverPath } from '@data/covers';
import { servedFromDevice } from '@app/update/appShell';

declare const self: ServiceWorkerGlobalScope

cleanupOutdatedCaches()

/**
 * Capacitor-aware update flow.
 *
 * Inside a Capacitor WebView the androidScheme is 'https' on 'localhost'
 * (see capacitor.config.ts). There is no real server to trigger the SW
 * update lifecycle — `cap sync` replaces files on disk, but the old
 * precache keeps serving stale assets. Detect this environment and force
 * skipWaiting so the freshly-synced assets take effect on the next launch.
 *
 * On the web the prompt-style flow applies: a new SW WAITS
 * until the user accepts the in-app update toast (SWUpdatePrompt →
 * `updateServiceWorker()` → workbox-window posts SKIP_WAITING).
 *
 * `clientsClaim()` stays in both paths: on FIRST install the fresh SW
 * takes control of the already-open page without a reload (covers are
 * served through the fetch handler below, so an uncontrolled first session
 * would show no cover images — see useServiceWorkerGate's degraded notice).
 */
const isCapacitor = self.location.hostname === 'localhost'

if (isCapacitor) {
  // Native: always activate immediately so cap-sync'd assets are served.
  void self.skipWaiting()
} else {
  // Web: wait for the user to accept the update prompt.
  self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
      void self.skipWaiting()
    }
  })
}
clientsClaim()

/**
 * The app shell (js/css/html) is precached on the web, where it is what makes
 * the app start offline.
 *
 * In the native app the same files are already on the device, and the app
 * shell decides which copy is served: the APK's, or a web build downloaded
 * over the air (src/app/update). A precache would be a third copy that
 * answers first and does not know the other two changed, so the page that
 * runs after an update would be the previous build. There the files are left
 * to the app shell, and the precache an earlier service worker filled is
 * dropped.
 */
const appShell = self.__WB_MANIFEST

if (servedFromDevice(self.location)) {
  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches.keys().then((names) =>
        Promise.all(names.filter((name) => name.startsWith('workbox-precache')).map((name) => caches.delete(name))),
      ),
    )
  })
} else {
  precacheAndRoute(appShell)

  // Deep links are client-side routes: /read/<id>, /notes, /settings have no
  // file behind them, and the precache only answers "/" (its directory
  // index). Without this, reloading anywhere but the library while offline
  // went to the network and failed. Serve the precached shell for every
  // navigation, except the paths that are real server endpoints.
  // Only when the shell IS precached: the dev service worker has an empty
  // manifest, and createHandlerBoundToURL throws for a URL that is not in it
  // — which failed the whole worker's evaluation (and with it cover serving).
  const shellPrecached = appShell.some((entry) =>
    (typeof entry === 'string' ? entry : entry.url) === 'index.html',
  )
  if (shellPrecached) {
    registerRoute(
      new NavigationRoute(createHandlerBoundToURL('index.html'), {
        denylist: [/\/__\//, /\/__versicle__\//],
      }),
    )
  }
}

/**
 * Never let a CacheFirst route store the SPA app shell.
 *
 * A MISSING same-origin asset is answered with index.html at 200 OK by both
 * the Vite dev server and GitHub Pages' 404.html. Without this guard,
 * CacheFirst caches that HTML and then serves it FOREVER on every later
 * request — the exact trap that kept /dict/cedict.json returning
 * "<!doctype html>" to the DictionaryService even after `compile-dict` had
 * produced the real artifact (the import only recovers once the poisoned
 * cache entry is gone). Reject html/xml so only the genuine asset
 * (json / ttf / wasm / binary) is ever written to these caches.
 */
const denySpaShellCaching: WorkboxPlugin = {
  cacheWillUpdate: async ({ response }) => {
    if (response.status !== 200) return null
    const contentType = response.headers.get('content-type') ?? ''
    return /\b(?:html|xml)\b/i.test(contentType) ? null : response
  },
}

// ── Runtime caching ─────────────────────────────────────────────────────────
// The precache covers `**/*.{js,css,html}` only (vite.config.ts
// injectManifest); everything below is fetched on demand and far beyond the
// 4 MB precache budget. All routes are SAME-ORIGIN by construction (origin
// check in the matcher), so the strict CSP flip and the PiperRuntime's own
// HF voice-model cache (`piper-voices-v1`, PiperRuntime.ts) are untouched —
// Workbox must never double-cache the cross-origin voice downloads.
// Every cache name here is enumerated by prefix in @data/wipe.ts
// APP_CACHE_PREFIXES (the wipe owns CacheStorage cleanup).

// /dict/*: the compiled CC-CEDICT json (≈15 MB) is cached on first fetch —
// the DictionaryService import works offline after one online import.
registerRoute(
  ({ url }) => url.origin === self.location.origin && url.pathname.startsWith('/dict/'),
  new CacheFirst({
    cacheName: 'versicle-dict-assets',
    plugins: [new ExpirationPlugin({ maxEntries: 4 }), denySpaShellCaching],
  }),
)

// /fonts/*: the pinyin overlay TTFs (Versicle Sans Narrow, ~0.9 MB total).
// Matched by PATH PREFIX so any font file under /fonts/ caches transparently.
registerRoute(
  ({ url }) => url.origin === self.location.origin && url.pathname.startsWith('/fonts/'),
  new CacheFirst({
    cacheName: 'versicle-fonts-v1',
    plugins: [new ExpirationPlugin({ maxEntries: 12 }), denySpaShellCaching],
  }),
)

// /piper/*: the vendored Piper runtime pieces the precache skips — the
// onnxruntime .wasm builds (~10 MB each, globIgnores) and the phonemizer
// .data/.wasm blobs. After one online synthesis the runtime loads offline.
// The HF voice models are CROSS-origin (egress 'hf-piper-models') and never
// match.
registerRoute(
  ({ url }) => url.origin === self.location.origin && url.pathname.startsWith('/piper/'),
  new CacheFirst({
    cacheName: 'versicle-piper-runtime-v1',
    plugins: [new ExpirationPlugin({ maxEntries: 16 }), denySpaShellCaching],
  }),
)

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  if (url.origin === self.location.origin) {
    const bookId = parseCoverPath(url.pathname);
    if (bookId) {
      event.respondWith(createCoverResponse(bookId));
    }
  }
});
