import React from 'react';
import { Button } from '../ui/Button';
import { Loader2 } from 'lucide-react';
import { MigrationStateService } from '@domains/sync/workspaces/MigrationStateService';
import { clearStagedState } from '@domains/sync/workspaces/stagedSwap';
import { CheckpointService } from '@domains/sync/checkpoints/CheckpointService';
import { getSyncOrchestratorAsync } from '@app/sync/createSync';
import { createLogger } from '@lib/logger';

const logger = createLogger('WorkspaceMigrationConfirm');

interface WorkspaceMigrationConfirmModalProps {
    targetWorkspaceId: string;
    backupCheckpointId: number;
    onResolved: () => void;
}

/**
 * Modal overlay shown after reload during workspace switch.
 * Asks the user to finalize or rollback the workspace connection.
 */
export const WorkspaceMigrationConfirmModal: React.FC<WorkspaceMigrationConfirmModalProps> = ({
    targetWorkspaceId,
    backupCheckpointId,
    onResolved,
}) => {
    const [pendingAction, setPendingAction] = React.useState<'confirm' | 'rollback' | null>(null);
    const isBusy = pendingAction !== null;
    const titleId = React.useId();
    const descriptionId = React.useId();
    const dialogRef = React.useRef<HTMLDivElement>(null);

    // Start at the question, not on a button: both answers reload the app, so
    // a stray Enter must not pick one.
    React.useEffect(() => dialogRef.current?.focus(), []);

    // The library stays visible behind, so Tab wraps between the two answers.
    const wrapTab = (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== 'Tab') return;
        const first = event.currentTarget.parentElement?.firstElementChild as HTMLElement;
        const last = event.currentTarget.parentElement?.lastElementChild as HTMLElement;
        if (event.currentTarget !== (event.shiftKey ? first : last)) return;
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
    };

    const handleConfirm = async () => {
        setPendingAction('confirm');
        try {
            // Clear migration state
            MigrationStateService.clear();

            // Delete the backup checkpoint
            try {
                await CheckpointService.deleteCheckpoint(backupCheckpointId);
                logger.info(`Deleted migration backup checkpoint #${backupCheckpointId}`);
            } catch (e) {
                logger.warn('Failed to delete backup checkpoint:', e);
            }

            // Drop the staging database — the switch is finalized, so the
            // crash-resume buffer is no longer needed. Best-effort: the next
            // stage write clears junk anyway.
            try {
                await clearStagedState();
            } catch (e) {
                logger.warn('Failed to clear staged switch state:', e);
            }

            // Start sync with the new workspace
            void getSyncOrchestratorAsync().then(orchestrator => orchestrator.start());

            onResolved();
        } catch (e) {
            logger.error('Failed to finalize workspace switch:', e);
            setPendingAction(null);
        }
    };

    const handleReject = () => {
        setPendingAction('rollback');
        MigrationStateService.setRestoringBackup();
        window.location.reload();
    };

    return (
        <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center pb-4 sm:pb-0 bg-black/40">
            <div
                ref={dialogRef}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                aria-describedby={descriptionId}
                className="bg-background border border-border rounded-xl p-6 max-w-md w-full mx-4 shadow-xl space-y-4 outline-none"
            >
                <h2 id={titleId} className="text-lg font-semibold">Finalize Workspace Switch?</h2>
                <p id={descriptionId} className="text-sm text-muted-foreground">
                    You've switched to workspace <strong className="text-foreground break-words">{targetWorkspaceId}</strong>.
                    Review the data below. If everything looks correct, finalize the connection.
                </p>
                <p className="text-xs text-muted-foreground">
                    If something looks wrong, you can roll back to your previous workspace data.
                </p>

                <div className="flex gap-3 pt-2">
                    <Button
                        onClick={handleConfirm}
                        onKeyDown={wrapTab}
                        disabled={isBusy}
                        variant="default"
                        className="flex-1"
                    >
                        {pendingAction === 'confirm' && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                        {pendingAction === 'confirm' ? 'Finalizing...' : 'Yes, Finalize'}
                    </Button>
                    <Button
                        onClick={handleReject}
                        onKeyDown={wrapTab}
                        disabled={isBusy}
                        variant="outline"
                        className="flex-1"
                    >
                        {pendingAction === 'rollback' && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                        {pendingAction === 'rollback' ? 'Rolling back...' : 'Roll Back'}
                    </Button>
                </div>
            </div>
        </div>
    );
};
