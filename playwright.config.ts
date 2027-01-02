import { defineConfig, devices, type Project } from '@playwright/test';

type Device = 'desktop' | 'tablet' | 'mobile';

/** The same three screens for every engine, so that a layout is tested on all of them. */
const SCREENS: Record<Device, NonNullable<Project['use']>> = {
  desktop: { viewport: { width: 1280, height: 720 } },
  tablet: { viewport: { width: 820, height: 1180 }, hasTouch: true },
  mobile: { viewport: { width: 375, height: 667 }, hasTouch: true },
};

const onEachDevice = (prefix: string, uses: Record<Device, NonNullable<Project['use']>>): Project[] =>
  (Object.keys(SCREENS) as Device[]).map((device) => ({
    name: `${prefix}${device}`,
    use: { ...uses[device], ...SCREENS[device] },
  }));

const firefoxForAndroid = (kind: 'Tablet' | 'Mobile') =>
  devices['Desktop Firefox'].userAgent.replace(/\([^)]*rv:/, `(Android 15; ${kind}; rv:`);

export default defineConfig({
  testDir: './verification',
  /* Maximum time one test can run for.
   * 90s: the multi-device sync journeys (two browser contexts, mock
   * Firestore, staged workspace switch with its own 60s in-test waits) legitimately
   * run >30s under full-suite parallel load. A real hang still fails — just later. */
  timeout: 90000,
  expect: {
    timeout: 10000,
  },
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* Parallel on CI too (run_verification.sh sets CI=1, so this covers every
   * Docker run). Tests share nothing: each gets a fresh browser context — the
   * multi-device sync journeys carry state between their own contexts — and
   * the preview server only serves static files. 3 workers suits the
   * 4-vCPU ubuntu-latest runners. --workers overrides; WebKit caps itself
   * per project below. */
  workers: process.env.CI ? 3 : undefined,
  /* Reporter to use. See https://playwright.dev/docs/reporters */
  reporter: 'dot',
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`.
     * Default: https (local dev server via `npm run dev`).
     * Docker: run_verification.sh passes BASE_URL=http://localhost:5173 explicitly. */
    baseURL: process.env.BASE_URL ?? 'https://localhost:5173',
    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
    /* Browser launch options */
    launchOptions: {
      args: [
        '--disable-web-security',
        '--disable-features=IsolateOrigins,site-per-process',
        '--ignore-certificate-errors',
      ],
    },
  },

  /* Three engines, each on a desktop, a tablet and a phone. */
  projects: [
    ...onEachDevice('', {
      desktop: devices['Desktop Chrome'],
      tablet: { ...devices['Galaxy Tab S4'], isMobile: true },
      mobile: { ...devices['Pixel 5'], isMobile: true },
    }),
    ...onEachDevice('webkit-', {
      desktop: { ...devices['Desktop Safari'], launchOptions: {} },
      tablet: { ...devices['iPad (gen 7)'], launchOptions: {} },
      mobile: { ...devices['iPhone 12'], launchOptions: {} },
    }).map((project) => ({
      ...project,
      // Parallel WebKit instances contend heavily for CPU/IO in the container,
      // which makes the timing-sensitive TTS journeys flaky: WebKit runs one
      // test at a time even when the run's other projects go parallel.
      workers: 1,
      // Slowest WebKit test under full parallel load is ~58s (the multi-device
      // seamless-handoff journey); 120s leaves ~2x headroom.
      timeout: 120000,
      // WebKit reuses one long-lived browser instance per worker across the whole
      // run; that instance degrades over its ~25-test lifetime (memory/disk/IO),
      // which makes render-sensitive panels (e.g. the audio deck settings tab)
      // occasionally fail to paint within the wait. Extra retries absorb this
      // environmental flakiness — the tests themselves are deterministic in isolation.
      // A run that mixes projects shares the machine with the parallel Chromium workers, so
      // these retries also absorb the CPU/IO contention that intermittently lags a
      // reader/library load.
      retries: 3,
    })),
    // Playwright cannot emulate a mobile Firefox (`isMobile`): these have the
    // size, the touch events and the user agent of one.
    ...onEachDevice('firefox-', {
      desktop: { ...devices['Desktop Firefox'], launchOptions: {} },
      tablet: { ...devices['Desktop Firefox'], launchOptions: {}, userAgent: firefoxForAndroid('Tablet') },
      mobile: { ...devices['Desktop Firefox'], launchOptions: {}, userAgent: firefoxForAndroid('Mobile') },
    }),
  ],
});
