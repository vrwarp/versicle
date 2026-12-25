import { render, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import * as Y from 'yjs';
import { CheckpointService } from '@domains/sync/checkpoints/CheckpointService';
import { backupService } from '@lib/BackupService';
import { RecoverySettingsTab, type RecoverySettingsTabProps } from './RecoverySettingsTab';

describe('RecoverySettingsTab', () => {
    const defaultProps: RecoverySettingsTabProps = {
        checkpoints: [],
        recoveryStatus: null,
        onCreateCheckpoint: vi.fn()
    };

    it('renders disaster recovery header', () => {
        render(<RecoverySettingsTab {...defaultProps} />);

        expect(screen.getByText('Disaster Recovery')).toBeInTheDocument();
    });

    it('shows no checkpoints message when empty', () => {
        render(<RecoverySettingsTab {...defaultProps} />);

        expect(screen.getByText('No checkpoints available.')).toBeInTheDocument();
    });

    it('renders checkpoints when present', () => {
        const checkpoints = [
            { id: 1, timestamp: 1706900000000, trigger: 'manual', blob: new Uint8Array(), size: 10 },
            { id: 2, timestamp: 1706900100000, trigger: 'sync', blob: new Uint8Array(), size: 20 }
        ];
        render(<RecoverySettingsTab {...defaultProps} checkpoints={checkpoints} />);

        expect(screen.getByText('manual')).toBeInTheDocument();
        expect(screen.getByText('sync')).toBeInTheDocument();
        expect(screen.getAllByText('Inspect')).toHaveLength(2);
    });

    it('shows recovery status when present', () => {
        render(<RecoverySettingsTab {...defaultProps} recoveryStatus="Restoring..." />);

        expect(screen.getByText('Restoring...')).toBeInTheDocument();
    });

    it('calls onCreateCheckpoint when create button clicked', () => {
        const onCreateCheckpoint = vi.fn();
        render(
            <RecoverySettingsTab
                {...defaultProps}
                onCreateCheckpoint={onCreateCheckpoint}
            />
        );

        fireEvent.click(screen.getByText('Create Snapshot'));
        expect(onCreateCheckpoint).toHaveBeenCalled();
    });

    describe('regression: the restore preview says how a restore or backup went', () => {
        afterEach(() => vi.restoreAllMocks());

        const inspectSnapshot = () => {
            const saved = new Y.Doc();
            saved.getMap('library').set('books', new Y.Map([['b1', new Y.Map([['title', 'Emma']])]]));
            const blob = Y.encodeStateAsUpdate(saved);
            render(
                <RecoverySettingsTab
                    {...defaultProps}
                    checkpoints={[{ id: 1, timestamp: 1706900000000, trigger: 'manual', blob, size: 1 }]}
                />,
            );
            fireEvent.click(screen.getByText('Inspect'));
        };

        it('names the book a restore would bring back', () => {
            inspectSnapshot();

            fireEvent.click(screen.getByRole('button', { name: 'Expand library changes' }));

            expect(screen.getByText('Emma')).toBeInTheDocument();
        });

        it('reports a failed restore and lets the user try again', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            vi.spyOn(CheckpointService, 'restoreCheckpoint').mockRejectedValue(new Error('Checkpoint corrupted'));
            inspectSnapshot();

            fireEvent.click(screen.getByRole('button', { name: 'Confirm Restore' }));

            expect(await screen.findByRole('alert')).toHaveTextContent('Restore failed.');
            expect(screen.getByRole('button', { name: 'Confirm Restore' })).toBeEnabled();
        });

        it('reports how the backup of the current state ended', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            const backup = vi.spyOn(backupService, 'createLightBackup').mockRejectedValueOnce(new Error('disk full'));
            inspectSnapshot();

            fireEvent.click(screen.getByRole('button', { name: 'Backup Current State' }));
            expect(await screen.findByRole('alert')).toHaveTextContent('Backup failed.');

            backup.mockResolvedValueOnce(undefined);
            fireEvent.click(screen.getByRole('button', { name: 'Backup Current State' }));
            expect(await screen.findByText('Backup created.')).toBeInTheDocument();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });
    });
});
