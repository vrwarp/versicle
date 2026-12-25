import { Profiler } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithStores } from '@test/harness';
import { useDeviceStore } from '@store/useDeviceStore';
import { useSyncStore } from '@store/useSyncStore';
import { useToastStore } from '@store/useToastStore';
import SyncPanel from './SyncPanel';

const signOut = vi.fn();

vi.mock('@hooks/useFirestoreSync', async (importActual) => {
  const actual = await importActual<typeof import('@hooks/useFirestoreSync')>();
  return { useFirestoreSync: () => ({ ...actual.useFirestoreSync(), signOut }) };
});

// The presentational tab has its own suite; here it only exposes the handler.
vi.mock('@components/settings', () => ({
  SyncSettingsTab: ({ onFirebaseSignOut }: { onFirebaseSignOut: () => void }) => (
    <button onClick={onFirebaseSignOut}>sign-out</button>
  ),
}));

describe('SyncPanel', () => {
  describe('regression: a failed sign-out said nothing', () => {
    it('reports the failure', async () => {
      signOut.mockRejectedValue(new Error('network down'));
      render(<SyncPanel />);
      fireEvent.click(screen.getByText('sign-out'));
      await waitFor(() =>
        expect(useToastStore.getState().toasts.at(-1)).toMatchObject({
          type: 'error',
          message: 'Could not sign out. Please try again.',
        }),
      );
    });
  });
});

describe('regression: store writes SyncPanel does not render do not re-render it', () => {
  it('ignores flush timestamps and sibling device heartbeats', () => {
    let renders = 0;
    renderWithStores(
      <Profiler id="sync-panel" onRender={() => { renders++; }}>
        <SyncPanel />
      </Profiler>,
    );
    renders = 0;

    act(() => {
      useSyncStore.setState({ lastSyncTime: 12345 });
    });
    act(() => {
      useDeviceStore.setState({ devices: { ...useDeviceStore.getState().devices } });
    });

    expect(renders).toBe(0);
  });
});
