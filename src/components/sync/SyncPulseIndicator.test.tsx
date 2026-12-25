import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { SyncPulseIndicator } from './SyncPulseIndicator';
import { useSyncStore } from '@store/useSyncStore';
import { formatDateTime, formatTime } from '@kernel/locale/format';
import { describe, it, expect, vi, afterEach } from 'vitest';

// Mock the store hook
vi.mock('@store/useSyncStore');

// Define the state type based on the hook
type SyncStoreState = ReturnType<typeof useSyncStore.getState>;

const defaultMockState: SyncStoreState = {
  firebaseConfig: {
    apiKey: '',
    authDomain: '',
    projectId: '',
    storageBucket: '',
    messagingSenderId: '',
    appId: ''
  },
  setFirebaseConfig: vi.fn(),
  firebaseEnabled: false,
  setFirebaseEnabled: vi.fn(),
  firestoreStatus: 'disconnected',
  setFirestoreStatus: vi.fn(),
  firebaseAuthStatus: 'loading',
  setFirebaseAuthStatus: vi.fn(),
  firebaseUserEmail: null,
  setFirebaseUserEmail: vi.fn(),
  lastSyncTime: null,
  setLastSyncTime: vi.fn(),
  activeWorkspaceId: null,
  setActiveWorkspaceId: vi.fn(),
  hasCompletedOnboarding: false,
  setHasCompletedOnboarding: vi.fn(),
};

describe('SyncPulseIndicator', () => {
  it('renders with correct status role and accessible text for connected state', () => {
    vi.mocked(useSyncStore).mockReturnValue({
      ...defaultMockState,
      firestoreStatus: 'connected',
      lastSyncTime: new Date('2023-01-01T12:00:00').getTime(),
    });

    render(<SyncPulseIndicator />);

    const indicator = screen.getByRole('status');
    expect(indicator).toBeInTheDocument();
    expect(screen.getByText(/Synced/)).toBeInTheDocument();
  });

  it('renders with correct status role and accessible text for syncing state', () => {
    vi.mocked(useSyncStore).mockReturnValue({
      ...defaultMockState,
      firestoreStatus: 'connecting',
    });

    render(<SyncPulseIndicator />);

    const indicator = screen.getByRole('status');
    expect(indicator).toBeInTheDocument();
    expect(screen.getByText('Syncing...')).toBeInTheDocument();
  });

  it('renders with correct status role and accessible text for error state', () => {
    vi.mocked(useSyncStore).mockReturnValue({
      ...defaultMockState,
      firestoreStatus: 'error',
    });

    render(<SyncPulseIndicator />);

    const indicator = screen.getByRole('status');
    expect(indicator).toBeInTheDocument();

    // We expect the sr-only text. The visible text is aria-hidden, so relying on selector to disambiguate if needed
    // or just verifying the accessible text presence.
    expect(screen.getByText('Sync Error', { selector: '.sr-only' })).toBeInTheDocument();
  });

  describe('regression: the status text is true while offline and for an old save', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('says offline, not synced, while the browser has no connection', () => {
      const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      vi.mocked(useSyncStore).mockReturnValue({ ...defaultMockState, firestoreStatus: 'connected', lastSyncTime: Date.now() });

      render(<SyncPulseIndicator />);
      expect(screen.getByRole('status')).toHaveAttribute('title', expect.stringMatching(/^Offline/));

      onLine.mockReturnValue(true);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
      expect(screen.getByRole('status')).toHaveAttribute('title', expect.stringMatching(/^Synced/));
    });

    it('a device that does not sync is not "offline"', () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      vi.mocked(useSyncStore).mockReturnValue({ ...defaultMockState, firestoreStatus: 'disconnected' });

      render(<SyncPulseIndicator />);
      expect(screen.getByRole('status')).toHaveAttribute('title', 'Not Synced');
    });

    it('dates a save from another day instead of showing only its clock time', () => {
      const now = Date.now();
      const older = now - 3 * 24 * 60 * 60 * 1000;
      vi.mocked(useSyncStore).mockReturnValue({ ...defaultMockState, firestoreStatus: 'connected', lastSyncTime: older });
      const { unmount } = render(<SyncPulseIndicator />);
      expect(screen.getByRole('status')).toHaveAttribute('title', `Synced (Last: ${formatDateTime(older)})`);
      unmount();

      vi.mocked(useSyncStore).mockReturnValue({ ...defaultMockState, firestoreStatus: 'connected', lastSyncTime: now });
      render(<SyncPulseIndicator />);
      expect(screen.getByRole('status')).toHaveAttribute('title', `Synced (Last: ${formatTime(now)})`);
    });
  });
});
