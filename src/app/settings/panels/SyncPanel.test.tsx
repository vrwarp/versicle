import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useToastStore } from '@store/useToastStore';
import SyncPanel from './SyncPanel';

const signOut = vi.fn();

vi.mock('@hooks/useFirestoreSync', () => ({
  useFirestoreSync: () => ({ signIn: vi.fn(), signOut, isConfigured: true }),
}));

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
          message: 'Sign out failed: network down',
        }),
      );
    });
  });
});
