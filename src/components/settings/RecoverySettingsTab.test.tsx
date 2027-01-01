import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import * as Y from 'yjs';
import { CheckpointInspector } from '@domains/sync/checkpoints/CheckpointInspector';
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
            { id: 1, timestamp: 1706900000000, trigger: 'manual', size: 10 },
            { id: 2, timestamp: 1706900100000, trigger: 'sync', size: 20 }
        ];
        render(<RecoverySettingsTab {...defaultProps} checkpoints={checkpoints} />);

        expect(screen.getByText('manual')).toBeInTheDocument();
        expect(screen.getByText('sync')).toBeInTheDocument();
        expect(screen.getAllByText('Inspect')).toHaveLength(2);
    });

    describe('regression: only the inspected checkpoint has its document read', () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        const checkpoints = [
            { id: 1, timestamp: 1706900000000, trigger: 'manual', size: 10 },
            { id: 2, timestamp: 1706900100000, trigger: 'sync', size: 20 }
        ];

        it('diffs the stored copy of the chosen entry', async () => {
            const blob = new Uint8Array([1, 2]);
            const getCheckpoint = vi.spyOn(CheckpointService, 'getCheckpoint').mockResolvedValue({ ...checkpoints[1], blob });
            const diff = vi.spyOn(CheckpointInspector, 'diffCheckpoint').mockReturnValue({});
            render(<RecoverySettingsTab {...defaultProps} checkpoints={checkpoints} />);
            expect(getCheckpoint).not.toHaveBeenCalled();

            fireEvent.click(screen.getAllByText('Inspect')[1]);

            await waitFor(() => expect(diff).toHaveBeenCalledWith(blob));
            expect(getCheckpoint.mock.calls).toEqual([[2]]);
        });

        it('reports a checkpoint that was pruned since the list was read', async () => {
            vi.spyOn(CheckpointService, 'getCheckpoint').mockResolvedValue(undefined);
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            render(<RecoverySettingsTab {...defaultProps} checkpoints={checkpoints} />);

            fireEvent.click(screen.getAllByText('Inspect')[0]);

            expect(await screen.findByText(/^Failed to inspect checkpoint\./)).toBeInTheDocument();
        });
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

        const inspectSnapshot = async () => {
            const saved = new Y.Doc();
            saved.getMap('library').set('books', new Y.Map([['b1', new Y.Map([['title', 'Emma']])]]));
            const checkpoint = { id: 1, timestamp: 1706900000000, trigger: 'manual', size: 1 };
            vi.spyOn(CheckpointService, 'getCheckpoint').mockResolvedValue({
                ...checkpoint,
                blob: Y.encodeStateAsUpdate(saved),
            });
            render(
                <RecoverySettingsTab
                    {...defaultProps}
                    checkpoints={[checkpoint]}
                />,
            );
            fireEvent.click(screen.getByText('Inspect'));
            await screen.findByRole('button', { name: 'Confirm Restore' });
        };

        it('names the book a restore would bring back', async () => {
            await inspectSnapshot();

            fireEvent.click(screen.getByRole('button', { name: /^Library:/ }));

            expect(screen.getByText('Emma')).toBeInTheDocument();
        });

        it('reports a failed restore and lets the user try again', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            vi.spyOn(CheckpointService, 'restoreCheckpoint').mockRejectedValue(new Error('Checkpoint corrupted'));
            await inspectSnapshot();

            fireEvent.click(screen.getByRole('button', { name: 'Confirm Restore' }));

            expect(await screen.findByRole('alert')).toHaveTextContent('Restore failed.');
            expect(screen.getByRole('button', { name: 'Confirm Restore' })).toBeEnabled();
        });

        it('reports how the backup of the current state ended', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            const backup = vi.spyOn(backupService, 'createLightBackup').mockRejectedValueOnce(new Error('disk full'));
            await inspectSnapshot();

            fireEvent.click(screen.getByRole('button', { name: 'Backup Current State' }));
            expect(await screen.findByRole('alert')).toHaveTextContent('Backup failed.');

            backup.mockResolvedValueOnce(undefined);
            fireEvent.click(screen.getByRole('button', { name: 'Backup Current State' }));
            expect(await screen.findByText('Backup created.')).toBeInTheDocument();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });
    });

    describe('regression: overlapping inspections keep the checkpoint chosen last', () => {
        afterEach(() => vi.restoreAllMocks());

        it('restores the last chosen checkpoint when an earlier read ends later', async () => {
            const checkpoints = [
                { id: 1, timestamp: 1706900000000, trigger: 'manual', size: 10 },
                { id: 2, timestamp: 1706900100000, trigger: 'sync', size: 20 }
            ];
            const blob = Y.encodeStateAsUpdate(new Y.Doc());
            const reads = new Map<number, (stored: (typeof checkpoints)[number] & { blob: Uint8Array }) => void>();
            vi.spyOn(CheckpointService, 'getCheckpoint').mockImplementation(
                (id) => new Promise((resolve) => reads.set(id, resolve)),
            );
            const restore = vi.spyOn(CheckpointService, 'restoreCheckpoint').mockRejectedValue(new Error('stop here'));
            vi.spyOn(console, 'error').mockImplementation(() => {});
            render(<RecoverySettingsTab {...defaultProps} checkpoints={checkpoints} />);

            fireEvent.click(screen.getAllByText('Inspect')[0]);
            fireEvent.click(screen.getAllByText('Inspect')[1]);
            reads.get(2)!({ ...checkpoints[1], blob });
            await screen.findByRole('button', { name: 'Confirm Restore' });
            // The first, slower read lands after the preview is already open.
            await act(async () => {
                reads.get(1)!({ ...checkpoints[0], blob });
            });

            fireEvent.click(screen.getByRole('button', { name: 'Confirm Restore' }));

            await waitFor(() => expect(restore).toHaveBeenCalled());
            expect(restore.mock.calls[0][0]).toBe(2);
        });
    });

    describe('regression: list states and double creation', () => {
        it('does not report an empty list while loading or after a failure', () => {
            const { rerender } = render(<RecoverySettingsTab {...defaultProps} listState="loading" />);
            expect(screen.getByText('Loading checkpoints…')).toBeInTheDocument();
            expect(screen.queryByText('No checkpoints available.')).toBeNull();

            rerender(<RecoverySettingsTab {...defaultProps} listState="error" />);
            expect(screen.getByRole('alert')).toHaveTextContent('Could not load checkpoints');
            expect(screen.queryByText('No checkpoints available.')).toBeNull();
        });

        it('disables the create button while a snapshot is being made', () => {
            const onCreateCheckpoint = vi.fn(() => new Promise<void>(() => {}));
            render(<RecoverySettingsTab {...defaultProps} onCreateCheckpoint={onCreateCheckpoint} />);
            fireEvent.click(screen.getByText('Create Snapshot'));
            expect(screen.getByRole('button', { name: 'Creating…' })).toBeDisabled();
        });
    });
});
