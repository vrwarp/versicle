import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MigrationStateService } from '@domains/sync/workspaces/MigrationStateService';
import { CriticalMigrationFailureView } from './CriticalMigrationFailureView';

describe('CriticalMigrationFailureView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('regression: the screen describes the failure that happened', () => {
    it('does not blame a workspace switch for a failed upgrade at start', () => {
      render(<CriticalMigrationFailureView backupId={1} cause="upgrade" />);
      expect(screen.getByRole('alert')).toHaveTextContent('Library Upgrade Failed');
      expect(screen.queryByText(/workspace/i)).toBeNull();
    });

    it('does not promise a backup when there is none', () => {
      render(<CriticalMigrationFailureView />);
      expect(screen.getByRole('alert')).not.toHaveTextContent('safely backed up');
      expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
      expect(screen.queryByText(/will restore/i)).toBeNull();
    });

    it('says so when the restore cannot be started', () => {
      vi.spyOn(MigrationStateService, 'setState').mockImplementation(() => {
        throw new Error('quota');
      });
      render(<CriticalMigrationFailureView backupId={1} />);
      fireEvent.click(screen.getByRole('button', { name: 'Restore Previous Data' }));
      expect(screen.getByText(/could not be started/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Restore Previous Data' })).toBeEnabled();
    });
  });
});
