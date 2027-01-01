import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { initializeFirebase, resetFirebase } from './firebase-config';
import { wireSyncEvents } from '@app/sync/wireSyncEvents';
import { initializeApp, deleteApp } from 'firebase/app';
import { useSyncStore } from '@store/useSyncStore';
import { initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager } from 'firebase/firestore';

// Mock firebase
vi.mock('firebase/app', () => ({
  initializeApp: vi.fn(() => ({ name: '[DEFAULT]' })),
  deleteApp: vi.fn(() => Promise.resolve()),
}));

vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => ({})),
  GoogleAuthProvider: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => ({ type: 'simple' })),
  initializeFirestore: vi.fn(() => ({ type: 'persistent' })),
  persistentLocalCache: vi.fn(),
  persistentMultipleTabManager: vi.fn(),
}));

// Mock stores
const showToastMock = vi.fn();

vi.mock('@store/useToastStore', () => ({
  useToastStore: {
    getState: vi.fn(() => ({
      showToast: showToastMock,
    })),
  },
}));

vi.mock('@store/useSyncStore', () => ({
  useSyncStore: {
    getState: vi.fn(() => ({
      firebaseConfig: {
        apiKey: 'test-api-key',
        authDomain: 'test.firebaseapp.com',
        projectId: 'test-project',
        appId: 'test-app-id',
      },
    })),
  },
}));

describe('firebase-config initialization', () => {
  let unwireSyncEvents: () => void;

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    resetFirebase();
    vi.clearAllMocks();
    // The persistence-failure toast travels the SyncEvent bus (firebase-config
    // emits, wireSyncEvents presents) — wire the app-side subscriber so the
    // user-visible behavior stays pinned end-to-end.
    unwireSyncEvents = wireSyncEvents();
  });

  afterEach(() => {
    unwireSyncEvents();
    vi.restoreAllMocks();
  });

  it('should initialize with offline persistence by default', () => {
    initializeFirebase();

    expect(initializeFirestore).toHaveBeenCalled();
    expect(persistentLocalCache).toHaveBeenCalled();
    expect(persistentMultipleTabManager).toHaveBeenCalled();
    // getFirestore might be called if we used it inside the catch block, but here we expect success
    expect(getFirestore).not.toHaveBeenCalled();
  });

  it('should fallback to getFirestore and show toast if persistence fails', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Make initializeFirestore throw
    vi.mocked(initializeFirestore).mockImplementationOnce(() => {
      throw new Error('Persistence failed');
    });

    const result = initializeFirebase();

    // Should still succeed overall (return true) because of fallback
    expect(result).toBe(true);

    // Verify fallback
    expect(getFirestore).toHaveBeenCalled();

    // Verify toast
    expect(showToastMock).toHaveBeenCalledWith(
        expect.stringContaining('persistence'),
        'error'
    );
  });
});

describe('regression: a changed Firebase config reinitializes instead of hitting duplicate-app', () => {
  type Options = Record<string, string>;
  const configA = {
    apiKey: 'key-a',
    authDomain: 'a.firebaseapp.com',
    projectId: 'project-a',
    appId: 'app-a',
  };
  const configB = { ...configA, apiKey: 'key-b', projectId: 'project-b', appId: 'app-b' };
  const useConfig = (firebaseConfig: Options) =>
    vi.mocked(useSyncStore.getState).mockReturnValue({ firebaseConfig } as never);

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    resetFirebase();
    vi.clearAllMocks();

    // Model the SDK's registry: one default app, and a second initializeApp
    // with different options throws until the first app is deleted.
    let registered: { name: string; options: Options } | null = null;
    vi.mocked(initializeApp).mockImplementation(((options: Options) => {
      if (registered) {
        if (registered.options.projectId === options.projectId) return registered;
        throw new Error("Firebase App named '[DEFAULT]' already exists with different options or config (app/duplicate-app).");
      }
      registered = { name: '[DEFAULT]', options };
      return registered;
    }) as never);
    vi.mocked(deleteApp).mockImplementation(((target: unknown) => {
      if (target === registered) registered = null;
      return Promise.resolve();
    }) as never);
  });

  afterEach(() => {
    resetFirebase();
    vi.restoreAllMocks();
  });

  it('deletes the previous app so the new config can initialize', () => {
    useConfig(configA);
    expect(initializeFirebase()).toBe(true);

    useConfig(configB);
    expect(initializeFirebase()).toBe(true);

    expect(deleteApp).toHaveBeenCalledTimes(1);
    expect(initializeApp).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 'project-b' }));
  });
});
