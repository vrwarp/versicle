import React from 'react';
import { Button } from '../ui/Button';
import { Loader2 } from 'lucide-react';
import { MigrationStateService } from '@domains/sync/workspaces/MigrationStateService';
import { createLogger } from '@lib/logger';

const logger = createLogger('CriticalMigrationFailure');

interface CriticalMigrationFailureViewProps {
    backupId?: number;
    /** What was happening: joining another workspace, or upgrading the library at start. */
    cause?: 'workspace-switch' | 'upgrade';
    /** Further ways out, shown under the restore action. */
    children?: React.ReactNode;
}

/**
 * Rendered by ErrorBoundary when a crash occurs during AWAITING_CONFIRMATION,
 * indicating the downloaded remote state is incompatible with the current UI,
 * and by App.tsx when the boot-time CRDT migration throws a MigrationError.
 */
export const CriticalMigrationFailureView: React.FC<CriticalMigrationFailureViewProps> = ({ backupId, cause = 'workspace-switch', children }) => {
    const hasBackup = backupId != null;
    const isUpgrade = cause === 'upgrade';
    const [isRollingBack, setIsRollingBack] = React.useState(false);
    const [rollbackFailed, setRollbackFailed] = React.useState(false);

    const handleRollback = async () => {
        setIsRollingBack(true);
        setRollbackFailed(false);
        try {
            if (hasBackup) {
                MigrationStateService.setState({
                    status: 'RESTORING_BACKUP',
                    backupCheckpointId: backupId,
                });
                window.location.reload();
            } else {
                // No backup ID — just clear state and reload
                logger.error('No backup ID available for rollback');
                MigrationStateService.clear();
                window.location.reload();
            }
        } catch (e) {
            logger.error('Rollback failed:', e);
            setIsRollingBack(false);
            setRollbackFailed(true);
        }
    };

    return (
        <div className="flex flex-col items-center justify-center min-h-screen p-4 bg-background text-foreground text-center">
            <div className="max-w-md space-y-6">
                <div role="alert" className="p-4 bg-destructive/10 border border-destructive/30 rounded-lg">
                    <h2 className="text-xl font-bold text-destructive mb-2">
                        {isUpgrade ? 'Library Upgrade Failed' : 'Workspace Switch Failed'}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                        {isUpgrade
                            ? 'Your library could not be converted for this version of Versicle.'
                            : 'The remote workspace data is incompatible with this version of the app and caused a crash.'}
                        {hasBackup ? ' Your previous data is safely backed up.' : ' No backup of the earlier data was found.'}
                    </p>
                </div>

                <Button
                    onClick={handleRollback}
                    disabled={isRollingBack}
                    variant="default"
                    className="w-full"
                >
                    {isRollingBack && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                    {!hasBackup ? 'Reload' : isRollingBack ? 'Rolling back...' : 'Restore Previous Data'}
                </Button>

                {rollbackFailed && (
                    <p role="alert" className="text-sm text-destructive">
                        The restore could not be started. Close other Versicle tabs, free some storage space, then try again.
                    </p>
                )}

                {hasBackup && (
                    <p className="text-xs text-muted-foreground">
                        This will restore your data to the state before the {isUpgrade ? 'upgrade' : 'workspace switch'}.
                    </p>
                )}
                {children}
            </div>
        </div>
    );
};
