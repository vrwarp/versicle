import type { Locator, Page } from '@playwright/test';
import {
  test,
  expect,
  resetApp,
  ensureLibraryWithBook,
  openSettings,
  gotoSettingsTab,
  closeSettings,
  acceptConfirm,
  captureScreenshot,
  waitForReaderReady,
  waitForSectionChange,
  navigateToChapter,
  currentCfi,
  currentSectionHref,
} from './utils';

/**
 * What the app says about cloud sync, and whether it is true: the Firebase
 * setup form, the library's sync pulse, the connection card in Settings, the
 * workspace list, and the reader's other-device alert and Sync Status panel.
 * The cloud itself is the localStorage-backed mock (src/test-flags.ts).
 */

const DIRECTORY_KEY = '__VERSICLE_WORKSPACES__';
const CLOUD_KEY = 'versicle_mock_firestore_snapshot';

interface CloudWindow {
  /** The page-side mock flags (typed for the app in src/test-flags.ts). */
  __VERSICLE_MOCK_FIRESTORE__?: boolean;
  __VERSICLE_FIRESTORE_DEBOUNCE_MS__?: number;
  __VERSICLE_MOCK_SYNC_DELAY__?: number;
  /** Set by the journeys below: the mock cloud refuses every save while true. */
  __failCloudSaves?: boolean;
}

interface RemotePosition {
  bookId: string;
  currentCfi: string;
  percentage: number;
  lastRead: number;
  completedRanges: string[];
}

interface ProgressStore {
  getState(): { progress: Record<string, Record<string, RemotePosition>> };
  setState(state: { progress: Record<string, Record<string, RemotePosition>> }): void;
}

/** Boot on the mock cloud, signed in, with a fast save debounce. */
async function bootOnMockCloud(page: Page, seed: { workspaces?: Array<{ id: string; name: string }> } = {}) {
  await page.addInitScript(
    ({ workspaces, directoryKey, cloudKey }) => {
      const cloud = window as unknown as CloudWindow;
      cloud.__VERSICLE_MOCK_FIRESTORE__ = true;
      cloud.__VERSICLE_FIRESTORE_DEBOUNCE_MS__ = 20;
      cloud.__VERSICLE_MOCK_SYNC_DELAY__ = 10;
      if (workspaces && localStorage.getItem(directoryKey) === null) {
        localStorage.setItem(
          directoryKey,
          JSON.stringify(
            workspaces.map((ws) => ({ workspaceId: ws.id, name: ws.name, createdAt: Date.now(), schemaVersion: 5 })),
          ),
        );
      }
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
        if (key === cloudKey && cloud.__failCloudSaves) {
          throw new Error('mock cloud: save refused');
        }
        setItem.call(this, key, value);
      };
    },
    { workspaces: seed.workspaces, directoryKey: DIRECTORY_KEY, cloudKey: CLOUD_KEY },
  );
}

const setCloudFailing = (page: Page, failing: boolean) =>
  page.evaluate((value) => {
    (window as unknown as CloudWindow).__failCloudSaves = value;
  }, failing);

/** Put another device's position into the synced store, as a merge from the cloud does. */
const readOnAnotherDevice = (
  page: Page,
  positions: Array<{ bookId: string; cfi: string; percentage: number }>,
  deviceId = 'device-kitchen',
) =>
  page.evaluate(
    ({ list, device }) => {
      const store = window.useReadingStateStore as unknown as ProgressStore;
      const progress = { ...store.getState().progress };
      for (const { bookId, cfi, percentage } of list) {
        progress[bookId] = {
          ...progress[bookId],
          [device]: { bookId, currentCfi: cfi, percentage, lastRead: Date.now() + 60_000, completedRanges: [] },
        };
      }
      store.setState({ progress });
    },
    { list: positions, device: deviceId },
  );

const storedFirebaseConfig = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('sync-storage') ?? '{}').state?.firebaseConfig ?? null);

/** Rename this device in the Sync tab: a plain, user-made synced edit. */
async function renameDevice(page: Page, name: string) {
  await page.locator('#device-name-input').fill(name);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeHidden();
}

async function openSyncTab(page: Page) {
  await openSettings(page);
  await gotoSettingsTab(page, 'sync');
}

const pulseOf = (page: Page): Locator => page.getByTestId('sync-pulse-indicator');

test.describe('Firebase setup', () => {
  test('a console snippet fills the whole configuration, ignoring commented-out values', async ({ page }) => {
    await resetApp(page);
    await openSyncTab(page);

    await page.getByTestId('firebase-config-paste').fill(`
// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
/* The old project:
   apiKey: "AIzaOLD-BLOCK", */
const firebaseConfig = {
  // apiKey: "AIzaOLD-LINE",
  'apiKey': 'AIzaLIVE-key_123',
  authDomain: \`reader-sync.firebaseapp.com\`,
  "projectId": "reader-sync", // the new one
  storageBucket: 'reader-sync.firebasestorage.app',
  messagingSenderId: “1234567890”,
  appId: '1:1234567890:web:abc123',
  measurementId: "G-ABC123",
};
const app = initializeApp(firebaseConfig);
`);

    // Complete: the form gives way to sign-in, with every value stored.
    await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
    const expected = {
      apiKey: 'AIzaLIVE-key_123',
      authDomain: 'reader-sync.firebaseapp.com',
      projectId: 'reader-sync',
      storageBucket: 'reader-sync.firebasestorage.app',
      messagingSenderId: '1234567890',
      appId: '1:1234567890:web:abc123',
      measurementId: 'G-ABC123',
    };
    expect(await storedFirebaseConfig(page)).toEqual(expected);

    // It survives a reload, and clearing it (after a confirm) brings the form back empty.
    await page.reload();
    await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear Configuration' }).click();
    await acceptConfirm(page);
    await expect(page.getByTestId('firebase-config-paste')).toHaveValue('');
    await expect(page.locator('#firebase-api-key')).toHaveValue('');
    await expect(page.locator('#firebase-app-id')).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
    expect(await storedFirebaseConfig(page)).toMatchObject({ apiKey: '', authDomain: '', projectId: '', appId: '' });
  });

  test('a bad paste is explained, and the rest can be typed in by hand', async ({ page }) => {
    await resetApp(page);
    await openSyncTab(page);
    const paste = page.getByTestId('firebase-config-paste');
    const feedback = page.getByTestId('firebase-config-paste-feedback');
    const proceed = page.getByRole('button', { name: 'Continue', exact: true });
    await expect(proceed).toBeDisabled();

    await paste.fill('npm install firebase');
    await expect(feedback).toContainText('No Firebase settings found');
    expect((await storedFirebaseConfig(page))?.apiKey ?? '').toBe('');

    await paste.fill('{ apiKey: "AIzaHALF", projectId: "half-project" }');
    await expect(feedback).toHaveCount(0);
    await expect(page.getByTestId('firebase-config-missing')).toHaveText('Still needed: Auth Domain, App ID');
    await expect(page.locator('#firebase-project-id')).toHaveValue('half-project');
    await captureScreenshot(page, 'sync_status_partial_paste');

    // Typed key by key: the form must not leave on the first character of the
    // last missing value.
    await page.locator('#firebase-auth-domain').pressSequentially('half-project.firebaseapp.com');
    await expect(proceed).toBeDisabled();
    await expect(page.getByTestId('firebase-config-missing')).toHaveText('Still needed: App ID');
    await page.locator('#firebase-app-id').pressSequentially('1:42:web:beef');
    await expect(page.locator('#firebase-app-id')).toHaveValue('1:42:web:beef');
    await proceed.click();

    await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
    expect(await storedFirebaseConfig(page)).toMatchObject({
      apiKey: 'AIzaHALF',
      authDomain: 'half-project.firebaseapp.com',
      projectId: 'half-project',
      appId: '1:42:web:beef',
    });
  });
});

test.describe('Sync state', () => {
  test('the pulse and the Sync tab report a failed save, and clear it once a save goes through', async ({ page }) => {
    await bootOnMockCloud(page);
    await resetApp(page);
    await expect(pulseOf(page)).toHaveAttribute('title', /^Synced/);

    await openSyncTab(page);
    const card = page.getByTestId('sync-connection-card');
    await expect(card).toContainText('✓ Connected');

    await setCloudFailing(page, true);
    await renameDevice(page, 'Kitchen Tablet');
    await expect(pulseOf(page)).toHaveAttribute('title', 'Sync Error');
    await expect(card).toContainText('Sync error');
    await expect(card).not.toContainText('Connect');
    await expect(page.getByText('Sync save failed: Max retries exceeded. Check connection.').first()).toBeVisible();
    await captureScreenshot(page, 'sync_status_error');

    // The next save goes through and carries the refused edit with it.
    await setCloudFailing(page, false);
    await renameDevice(page, 'Kitchen Tablet 2');
    await expect(card).toContainText('✓ Connected');
    await expect(pulseOf(page)).toHaveAttribute('title', /^Synced/);
  });

  test('offline is reported as offline, and back online as connected', async ({ page, context }) => {
    await bootOnMockCloud(page);
    await resetApp(page);
    await expect(pulseOf(page)).toHaveAttribute('title', /^Synced/);
    await openSyncTab(page);
    const card = page.getByTestId('sync-connection-card');
    await expect(card).toContainText('✓ Connected');

    await context.setOffline(true);
    await expect(card).toContainText('Offline');
    await expect(card).not.toContainText('Connected');
    await expect(page.getByTestId('sync-connection-detail')).toContainText('saved on this device');
    await expect(pulseOf(page)).toHaveAttribute('title', /^Offline/);

    await context.setOffline(false);
    await expect(card).toContainText('✓ Connected');
    await expect(pulseOf(page)).toHaveAttribute('title', /^Synced/);
  });

  test('without sync the pulse says so, offline or not', async ({ page, context }) => {
    await resetApp(page);
    await expect(pulseOf(page)).toHaveAttribute('title', 'Not Synced');
    await context.setOffline(true);
    // Read after the app has seen the event (its listener was registered first).
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(pulseOf(page)).toHaveAttribute('title', 'Not Synced');
  });

  test('signing out stops sync, and signing in again resumes the same library', async ({ page }) => {
    await bootOnMockCloud(page);
    await resetApp(page);
    await openSyncTab(page);
    await expect(page.getByText('Active: My Library')).toBeVisible();

    await page.getByRole('button', { name: 'Sign Out' }).click();
    const signIn = page.getByRole('button', { name: 'Sign in with Google' });
    await expect(signIn).toBeVisible();
    await expect(pulseOf(page)).toHaveAttribute('title', 'Not Synced');

    await signIn.click();
    await expect(page.getByTestId('sync-connection-card')).toContainText('✓ Connected');
    await expect(page.getByText('Active: My Library')).toBeVisible();
    await expect(page.getByText('● Active')).toHaveCount(1);
  });
});

test.describe('Workspaces', () => {
  test('a device with no library chosen is told it is not syncing', async ({ page }) => {
    await bootOnMockCloud(page, { workspaces: [{ id: 'ws_family', name: 'Family Library' }] });
    await resetApp(page);
    await openSyncTab(page);

    await expect(page.getByTestId('sync-halt-warning')).toBeVisible();
    const card = page.getByTestId('sync-connection-card');
    await expect(card).toContainText('Not syncing yet');
    await expect(card).not.toContainText('Connecting');
    await expect(page.getByTestId('sync-connection-detail')).toHaveText('Choose a workspace below to start syncing.');
    await expect(page.getByRole('button', { name: 'Switch to workspace Family Library' })).toBeEnabled();
  });

  test('a list that cannot be read is an error with a retry, not an empty account', async ({ page }) => {
    await bootOnMockCloud(page);
    await resetApp(page);
    await expect(pulseOf(page)).toHaveAttribute('title', /^Synced/);

    const directory = await page.evaluate((key) => {
      const saved = localStorage.getItem(key) ?? '';
      localStorage.setItem(key, '{unreadable');
      return saved;
    }, DIRECTORY_KEY);
    expect(directory).toContain('My Library');

    await openSyncTab(page);
    const failure = page.getByTestId('workspace-list-error');
    await expect(failure).toContainText("Could not load your workspaces");
    await expect(page.getByText('No workspaces yet')).toHaveCount(0);

    await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: DIRECTORY_KEY, value: directory });
    await failure.getByRole('button', { name: 'Try again' }).click();
    await expect(failure).toHaveCount(0);
    await expect(page.getByText('Active: My Library')).toBeVisible();
  });

  test('Enter pressed twice makes one workspace, and deleting the other keeps the active one', async ({ page }) => {
    await bootOnMockCloud(page);
    await resetApp(page);
    await openSyncTab(page);
    await expect(page.getByText('Active: My Library')).toBeVisible();

    const name = page.getByRole('textbox', { name: 'New workspace name' });
    await name.fill('Book Club');
    // Two key presses before the first request has answered.
    await name.evaluate((input) => {
      for (let i = 0; i < 2; i++) {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      }
    });
    await expect(name).toHaveValue('');
    await expect(page.getByText('Active: Book Club')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Delete workspace/ })).toHaveCount(1);
    const names = await page.evaluate(
      (key) => (JSON.parse(localStorage.getItem(key) ?? '[]') as Array<{ name: string }>).map((ws) => ws.name),
      DIRECTORY_KEY,
    );
    expect(names).toEqual(['My Library', 'Book Club']);

    await page.getByRole('button', { name: 'Delete workspace My Library' }).click();
    await acceptConfirm(page);
    await expect(page.getByText('Workspace "My Library" deleted.')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Delete workspace/ })).toHaveCount(0);
    await expect(page.getByText('Active: Book Club')).toBeVisible();
    await expect(page.getByTestId('sync-connection-card')).toContainText('✓ Connected');
  });
});

test.describe('Other devices in the reader', () => {
  test('the Sync Status panel lists the other device and jumps to where it stopped', async ({ page }) => {
    await resetApp(page);
    await ensureLibraryWithBook(page);
    const card = page.locator('[data-testid^="book-card-"]').first();
    const bookId = ((await card.getAttribute('data-testid')) ?? '').replace('book-card-', '');
    await card.click();
    await waitForReaderReady(page);

    await navigateToChapter(page, 'toc-item-6');
    const farCfi = await currentCfi(page);
    const farHref = await currentSectionHref(page);
    expect(farCfi).toBeTruthy();
    await navigateToChapter(page, 'toc-item-2');
    const nearHref = await currentSectionHref(page);
    expect(nearHref).not.toBe(farHref);

    await readOnAnotherDevice(page, [{ bookId, cfi: farCfi!, percentage: 0.93 }]);
    // Announced once, and offered on the pill.
    await expect(page.getByText(/^Progress for "Alice.*" updated from another device$/)).toHaveCount(1);
    const alert = page.getByTestId('compass-pill-sync-alert');
    await expect(alert).toContainText('Jump to 93%');
    await captureScreenshot(page, 'sync_status_alert_pill');
    await alert.getByRole('button', { name: 'Dismiss update' }).click();
    await expect(alert).toHaveCount(0);

    // The panel still has it after the alert is dismissed.
    await page.getByTestId('reader-sync-status-button').click();
    const panel = page.getByRole('dialog', { name: 'Sync Status' });
    await expect(panel.getByText('This device', { exact: true })).toHaveCount(1);
    await expect(panel).toContainText('93%');
    await captureScreenshot(page, 'sync_status_reader_panel');
    await panel.getByRole('button', { name: /Jump/ }).click();
    await expect(panel).toHaveCount(0);
    await waitForSectionChange(page, nearHref);
    expect(await currentSectionHref(page)).toBe(farHref);
  });
});

test('the Drive preview cache reports what it holds, and clearing it frees it', async ({ page }) => {
  const files = ['a', 'b', 'c'].map((id) => ({
    id: `file-${id}`,
    name: `${id}.epub`,
    mimeType: 'application/epub+zip',
    size: '1000',
    modifiedTime: '2026-01-01T00:00:00.000Z',
    md5Checksum: `md5-${id}`,
  }));
  await page.addInitScript((index) => {
    if (localStorage.getItem('drive-config-storage')) return;
    localStorage.setItem('google-services-storage', JSON.stringify({ state: { connectedServices: ['drive'] }, version: 0 }));
    localStorage.setItem(
      'drive-config-storage',
      JSON.stringify({
        state: { linkedFolderId: 'folder-1', linkedFolderName: 'Books', index, trickleEnabled: false, lastScanTime: Date.now() },
        version: 0,
      }),
    );
  }, files);
  await resetApp(page);
  await openSyncTab(page);
  const stats = page.getByTestId('drive-preview-cache-stats');
  const clear = page.getByRole('button', { name: 'Clear Cache', exact: true });
  await expect(stats).toHaveText('Nothing cached yet.');
  await expect(clear).toBeDisabled();
  await closeSettings(page);

  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('EpubLibraryDB');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('cache_drive_previews', 'readwrite');
          const row = { fetchedAt: Date.now(), lastAccessedAt: Date.now() };
          const store = tx.objectStore('cache_drive_previews');
          store.put({ ...row, fileId: 'file-a', md5Checksum: 'md5-a', status: 'ok', title: 'A', cover: new ArrayBuffer(2048), coverType: 'image/png' });
          store.put({ ...row, fileId: 'file-b', md5Checksum: 'md5-b', status: 'unextractable' });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );

  await openSyncTab(page);
  await expect(stats).toHaveText(/^1 of 3 books cached • 2(\.0)? kB • 1 couldn't be read$/);
  await clear.click();
  await acceptConfirm(page);
  await expect(page.getByText(/^Cleared 2 previews \(2(\.0)? kB\)\.$/)).toBeVisible();
  await expect(stats).toHaveText('Nothing cached yet.');
  await expect(clear).toBeDisabled();
});
