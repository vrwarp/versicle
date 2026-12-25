import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Profiler } from 'react';
import { SyncPulseIndicator } from './SyncPulseIndicator';
import { useSyncStore } from '@store/useSyncStore';
import { beforeEach, describe, it, expect } from 'vitest';

beforeEach(() => {
  useSyncStore.setState({ firestoreStatus: 'disconnected', lastSyncTime: null, firebaseUserEmail: null });
});

describe('SyncPulseIndicator', () => {
  it('renders with correct status role and accessible text for connected state', () => {
    useSyncStore.setState({
      firestoreStatus: 'connected',
      lastSyncTime: new Date('2023-01-01T12:00:00').getTime(),
    });

    render(<SyncPulseIndicator />);

    const indicator = screen.getByRole('status');
    expect(indicator).toBeInTheDocument();
    expect(screen.getByText(/Synced/)).toBeInTheDocument();
  });

  it('renders with correct status role and accessible text for syncing state', () => {
    useSyncStore.setState({
      firestoreStatus: 'connecting',
    });

    render(<SyncPulseIndicator />);

    const indicator = screen.getByRole('status');
    expect(indicator).toBeInTheDocument();
    expect(screen.getByText('Syncing...')).toBeInTheDocument();
  });

  it('renders with correct status role and accessible text for error state', () => {
    useSyncStore.setState({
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
    useSyncStore.setState({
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

describe('regression: re-renders only when the indicator changes', () => {
  it('ignores unrelated writes and saves within the same minute', () => {
    const at = new Date('2023-01-01T12:00:05').getTime();
    useSyncStore.setState({ firestoreStatus: 'connected', lastSyncTime: at });
    let commits = 0;
    render(
      <Profiler id="pulse" onRender={() => commits++}>
        <SyncPulseIndicator />
      </Profiler>,
    );
    const mounted = commits;

    act(() => useSyncStore.setState({ firebaseUserEmail: 'a@example.com' }));
    act(() => useSyncStore.setState({ lastSyncTime: at + 5000 }));
    expect(commits).toBe(mounted);

    act(() => useSyncStore.setState({ lastSyncTime: at + 60_000 }));
    expect(commits).toBe(mounted + 1);
  });
});
