import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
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
