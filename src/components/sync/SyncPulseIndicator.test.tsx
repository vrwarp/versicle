import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { SyncPulseIndicator } from './SyncPulseIndicator';
import { useSyncStore } from '@store/useSyncStore';
import { describe, it, expect, vi } from 'vitest';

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

  it('regression: keeps the changing sync time out of the announced text', () => {
    vi.mocked(useSyncStore).mockReturnValue({
      ...defaultMockState,
      firestoreStatus: 'connected',
      lastSyncTime: new Date('2023-01-01T12:00:00').getTime(),
    });

    render(<SyncPulseIndicator />);

    const indicator = screen.getByRole('status');
    expect(indicator).toHaveTextContent(/^Synced$/);
    // An old sync names its day, not just a time that reads as today.
    expect(indicator.title).toContain('1/1/23');
  });
});
