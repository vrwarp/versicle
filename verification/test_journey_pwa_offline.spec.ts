/**
 * PWA / offline journeys.
 *
 * "Really offline" needs more than context.setOffline: a service worker's own
 * fetches are not covered by it. These journeys therefore serve the build
 * through a tiny in-test proxy on 127.0.0.1 and SHUT IT DOWN to go offline.
 * A 127.0.0.1 origin is also a normal web origin to src/sw.ts (not the
 * Capacitor `localhost` one), so the prompt-style update flow applies.
 */
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from '@playwright/test';
import {
  test,
  expect,
  ensureLibraryWithBook,
  waitForReaderReady,
  waitForPersistedWrites,
  waitForCfiChange,
  currentCfi,
  openSettings,
  gotoSettingsTab,
  closeSettings,
  captureScreenshot,
} from './utils';

interface Origin {
  url: string;
  /** Publish a "new build": sw.js is served with different bytes from now on. */
  deploy(): void;
  stop(): Promise<void>;
}

async function startOrigin(upstream: string): Promise<Origin> {
  const target = new URL(upstream);
  let deployed = false;
  const server: Server = createServer((req, res) => {
    const forward = request(
      {
        hostname: target.hostname,
        port: target.port,
        path: req.url,
        method: req.method,
        headers: { host: target.host },
      },
      (answer) => {
        const isWorker = (req.url ?? '').split('?')[0] === '/sw.js';
        if (!isWorker) {
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
          return;
        }
        const chunks: Buffer[] = [];
        answer.on('data', (chunk: Buffer) => chunks.push(chunk));
        answer.on('end', () => {
          if (deployed) chunks.push(Buffer.from('\n// next build\n'));
          res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
          res.end(Buffer.concat(chunks));
        });
      },
    );
    forward.on('error', () => res.destroy());
    req.pipe(forward);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    deploy: () => {
      deployed = true;
    },
    stop: async () => {
      if (!server.listening) return;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** First visit: the app boots and the service worker (precache installed) takes control. */
async function installApp(page: Page, origin: Origin) {
  await page.goto(`${origin.url}/`);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 30000 });
  await expect(page.getByTestId('header-settings-button')).toBeVisible();
}

async function goOffline(context: BrowserContext, origin: Origin) {
  await origin.stop();
  // Playwright's WebKit refuses every request then, also the ones that the
  // service worker answers from its cache. The stopped server is the real test.
  if (context.browser()?.browserType().name() !== 'webkit') await context.setOffline(true);
}

test.describe('installed app', () => {
  let origin: Origin;

  test.beforeEach(async ({ baseURL }) => {
    origin = await startOrigin(baseURL!);
  });

  test.afterEach(async () => {
    await origin.stop();
  });

  test('starts offline on every route and reads an imported book', async ({ page, context }) => {
    await installApp(page, origin);
    await ensureLibraryWithBook(page);
    await waitForPersistedWrites(page);
    const card = page.locator('[data-testid^="book-card-"]').first();
    const bookId = (await card.getAttribute('data-testid'))!.replace('book-card-', '');

    await goOffline(context, origin);

    // Library: cold start from the precache, cover from the SW's IndexedDB route.
    await page.goto(`${origin.url}/`);
    await expect(page.getByTestId(`book-card-${bookId}`)).toBeVisible();
    const covers = await page.evaluate(async (id) => {
      const found = await fetch(`/__versicle__/covers/${id}`);
      const missing = await fetch('/__versicle__/covers/no-such-book');
      return { status: found.status, type: found.headers.get('content-type'), missing: missing.status };
    }, bookId);
    expect(covers.status).toBe(200);
    expect(covers.type).toMatch(/^image\//);
    expect(covers.missing).toBe(404);

    // Deep link straight into the reader, then turn a page.
    await page.goto(`${origin.url}/read/${bookId}`);
    await waitForReaderReady(page);
    const before = await currentCfi(page);
    await page.keyboard.press('ArrowRight');
    expect(await waitForCfiChange(page, before)).toBe(true);
    await captureScreenshot(page, 'pwa_offline_reader');

    // Lazy chunks that were never opened online.
    await page.goto(`${origin.url}/notes`);
    await expect(page.getByText('No annotations yet')).toBeVisible();

    await page.goto(`${origin.url}/settings/data`);
    await expect(page.getByTestId('settings-tab-data')).toHaveAttribute('aria-selected', 'true');
    for (const tab of ['general', 'tts', 'genai', 'sync', 'devices', 'dictionary', 'recovery', 'diagnostics']) {
      await gotoSettingsTab(page, tab);
      await expect(page.getByRole('status', { name: 'Loading settings panel' })).toHaveCount(0);
      await expect(page.getByRole('tabpanel')).not.toBeEmpty();
      await expect(page.getByText(/Something went wrong|could not be loaded/)).toHaveCount(0);
    }
    await closeSettings(page);
    await expect(page.getByTestId(`book-card-${bookId}`)).toBeVisible();
  });

  test('keeps the manifest, its icons and the dictionary file available offline', async ({ page, context }) => {
    await installApp(page, origin);
    // A missing asset is answered with the app shell (200 text/html); the SW
    // must not store that, or it would be served for that URL forever.
    await page.evaluate(async () => {
      await (await fetch('/dict/cedict.meta.json')).text();
      await (await fetch('/dict/not-built.json')).text();
    });
    await page.waitForFunction(async () => (await caches.match('/dict/cedict.meta.json')) !== undefined);

    await goOffline(context, origin);

    const offline = await page.evaluate(async () => {
      const manifest = (await (await fetch('/manifest.webmanifest')).json()) as {
        name: string;
        display: string;
        icons: { src: string }[];
      };
      const urls = [...manifest.icons.map((icon) => `/${icon.src}`), '/apple-touch-icon.png'];
      const icons = await Promise.all(
        urls.map(async (url) => (await fetch(url)).headers.get('content-type')),
      );
      return {
        name: manifest.name,
        display: manifest.display,
        icons,
        dictStatus: (await fetch('/dict/cedict.meta.json')).status,
        poisoned: (await caches.match('/dict/not-built.json')) !== undefined,
      };
    });
    expect(offline).toEqual({
      name: 'Versicle Reader',
      display: 'standalone',
      icons: ['image/png', 'image/png', 'image/png'],
      dictStatus: 200,
      poisoned: false,
    });
  });

  test('offers a new build and switches to it on Reload', async ({ page }) => {
    await installApp(page, origin);
    const toast = page.getByText('A new version of Versicle is ready.');
    await expect(toast).toHaveCount(0);

    origin.deploy();
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())!.update();
    });
    await expect(toast).toBeVisible();
    await captureScreenshot(page, 'pwa_offline_update_prompt');

    // The new worker waits for consent; accepting it reloads the page.
    await page.evaluate(() => document.body.setAttribute('data-before-update', ''));
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(page.locator('body[data-before-update]')).toHaveCount(0);
    await expect(page.getByTestId('header-settings-button')).toBeVisible();
    await page.waitForFunction(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return registration?.waiting === null && registration.active?.state === 'activated';
    });
    await expect(toast).toHaveCount(0);
  });
});

test.describe('failed lazy chunks without a service worker', () => {
  test.use({ serviceWorkers: 'block' });

  test('offline, a chunk that cannot load leaves the app on screen and recoverable', async ({ page, context }) => {
    await page.goto('/');
    await expect(page.getByTestId('header-settings-button')).toBeVisible();
    await context.setOffline(true);

    // Reloading here would swap the app for the browser's "no internet" page.
    await page.getByTestId('header-settings-button').click();
    await expect(page.getByText('This page could not be loaded')).toBeVisible();

    await context.setOffline(false);
    await page.getByRole('button', { name: 'Reload Page' }).click();
    await expect(page.getByRole('tablist', { name: 'Settings sections' })).toBeVisible();
  });

  test('a settings panel chunk that fails once heals by itself', async ({ page }) => {
    let failures = 0;
    await page.route('**/assets/TTSPanel-*.js', async (route) => {
      if (failures++ === 0) await route.abort();
      else await route.continue();
    });
    await page.goto('/');
    await openSettings(page);

    await page.getByTestId('settings-tab-tts').click();

    await expect.poll(() => failures).toBeGreaterThan(1);
    await expect(page.getByTestId('settings-tab-tts')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel')).toContainText('Provider Configuration');
    await expect(page.getByText(/Something went wrong|could not be loaded/)).toHaveCount(0);
  });
});
