import React, { useState } from 'react';
import { Button } from '../ui/Button';
import { FileSearch } from 'lucide-react';
import { CheckpointService } from '@domains/sync/checkpoints/CheckpointService';
import { CheckpointInspector, type DiffResult } from '@domains/sync/checkpoints/CheckpointInspector';
import { stopSyncConnections } from '@app/sync/createSync';
import { restoreWillUseNewCloudLibrary, runWithRestoreFork } from '@app/sync/restoreFork';
import { CheckpointDiffView } from './CheckpointDiffView';
import { backupService } from '@lib/BackupService';
import type { SyncCheckpointSummary } from '~types/sync';
import { DataRecoveryView } from './DataRecoveryView';
import { Modal, ModalContent, ModalHeader, ModalTitle } from '../ui/Modal';
import { formatDateTime } from '@kernel/locale/format';
import { cn } from '@lib/utils';

/** What the last action is doing or how it ended. */
interface RecoveryStatus {
    text: string;
    kind: 'busy' | 'done' | 'failed';
}

const StatusLine: React.FC<{ status: RecoveryStatus }> = ({ status }) => (
    <div
        role={status.kind === 'failed' ? 'alert' : 'status'}
        className={cn(
            'mb-4 p-2 text-sm rounded',
            status.kind === 'failed' ? 'bg-destructive/10 text-destructive' : 'bg-muted',
            status.kind === 'busy' && 'animate-pulse',
        )}
    >
        {status.text}
    </div>
);

export interface RecoverySettingsTabProps {
    checkpoints: SyncCheckpointSummary[];
    recoveryStatus: string | null;
    onCreateCheckpoint?: () => void;
}

export const RecoverySettingsTab: React.FC<RecoverySettingsTabProps> = ({
    checkpoints,
    recoveryStatus: initialStatus,
    onCreateCheckpoint
}) => {
    const [inspectingCheckpoint, setInspectingCheckpoint] = useState<SyncCheckpointSummary | null>(null);
    const [diffData, setDiffData] = useState<Record<string, DiffResult> | null>(null);
    const [isRestoring, setIsRestoring] = useState(false);
    const [status, setStatus] = useState<RecoveryStatus | null>(
        initialStatus ? { text: initialStatus, kind: 'busy' } : null,
    );
    const [isRawRecoveryOpen, setIsRawRecoveryOpen] = useState(false);
    const [usesNewCloudLibrary, setUsesNewCloudLibrary] = useState(false);

    const handleInspect = async (checkpoint: SyncCheckpointSummary) => {
        setStatus({ text: 'Analyzing checkpoint...', kind: 'busy' });
        try {
            // The list carries no document copies: read the one being inspected.
            const stored = await CheckpointService.getCheckpoint(checkpoint.id);
            if (!stored) throw new Error(`Checkpoint ${checkpoint.id} no longer exists`);
            const diff = CheckpointInspector.diffCheckpoint(stored.blob);
            setDiffData(diff);
            setInspectingCheckpoint(checkpoint);
            // Worded into the confirmation; a failure to read sync state only
            // costs the extra sentence (the restore itself re-checks).
            restoreWillUseNewCloudLibrary().then(setUsesNewCloudLibrary, () => setUsesNewCloudLibrary(false));
            setStatus(null);
        } catch (error) {
            console.error(error);
            setStatus({ text: 'Failed to inspect checkpoint.', kind: 'failed' });
        }
    };

    const handleConfirmRestore = async () => {
        if (!inspectingCheckpoint) return;

        setIsRestoring(true);
        setStatus({ text: 'Restoring...', kind: 'busy' });
        try {
            // pauseSync: injected handle that severs live cloud sync before the wipe.
            // With sync on, the restored library goes into a new cloud
            // library — the current one would undo the restore on next sync.
            const checkpointId = inspectingCheckpoint.id;
            await runWithRestoreFork(() =>
                CheckpointService.restoreCheckpoint(checkpointId, {
                    pauseSync: stopSyncConnections,
                }),
            );
            setStatus({ text: 'Restore complete. Reloading...', kind: 'busy' });
            setTimeout(() => {
                window.location.reload();
            }, 1000);
        } catch (error) {
            console.error(error);
            setStatus({ text: 'Restore failed.', kind: 'failed' });
            setIsRestoring(false);
        }
    };

    const handleCancelInspect = () => {
        setInspectingCheckpoint(null);
        setDiffData(null);
        setStatus(null);
    };

    const handleBackup = async () => {
        setStatus({ text: 'Creating backup...', kind: 'busy' });
        try {
            await backupService.createLightBackup();
            setStatus({ text: 'Backup created.', kind: 'done' });
        } catch (error) {
            console.error('Backup failed:', error);
            setStatus({ text: 'Backup failed.', kind: 'failed' });
        }
    };

    if (inspectingCheckpoint && diffData) {
        return (
            <CheckpointDiffView
                diffData={diffData}
                onConfirm={handleConfirmRestore}
                onCancel={handleCancelInspect}
                onBackup={handleBackup}
                isRestoring={isRestoring}
                usesNewCloudLibrary={usesNewCloudLibrary}
                status={status && <StatusLine status={status} />}
            />
        );
    }

    return (
        <div className="space-y-6">
            <div>
                <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-medium">Disaster Recovery</h3>
                    {onCreateCheckpoint && (
                        <Button size="sm" onClick={onCreateCheckpoint}>
                            Create Snapshot
                        </Button>
                    )}
                </div>
                <p className="text-sm text-muted-foreground mb-4">
                    Restore your library state from local checkpoints. Checkpoints are created automatically before sync.
                </p>
                {status && <StatusLine status={status} />}
                <div className="space-y-2">
                    {checkpoints.length === 0 ? (
                        <p className="text-sm text-muted-foreground">No checkpoints available.</p>
                    ) : (
                        checkpoints.map((cp) => (
                            <div key={cp.id} className="flex items-center justify-between p-3 border rounded-md">
                                <div className="flex flex-col">
                                    <span className="font-medium text-sm">
                                        {formatDateTime(cp.timestamp)}
                                    </span>
                                    <div className="flex gap-2 text-xs text-muted-foreground mt-1">
                                        <span className="capitalize bg-secondary px-1.5 py-0.5 rounded text-secondary-foreground">
                                            {cp.trigger}
                                        </span>
                                        <span className="py-0.5">{cp.size} KB</span>
                                    </div>
                                </div>
                                <div className="flex gap-2">
                                    <Button size="sm" variant="outline" onClick={() => handleInspect(cp)}>
                                        <FileSearch className="h-4 w-4 mr-2" />
                                        Inspect
                                    </Button>
                                </div>
                            </div>
                        ))
                    )}
                </div>
            </div>

            <div className="pt-8 border-t">
                <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-medium">Advanced Recovery</h3>
                </div>
                <p className="text-sm text-muted-foreground mb-4">
                    If the application state is completely unrecoverable, you can try to extract your raw synchronized data directly from the local database.
                </p>
                <div className="flex space-x-2">
                    <Button variant="outline" onClick={() => setIsRawRecoveryOpen(true)}>
                        Open Data Recovery Tool
                    </Button>
                </div>
            </div>

            <Modal open={isRawRecoveryOpen} onOpenChange={setIsRawRecoveryOpen}>
                <ModalContent className="max-w-4xl h-[90vh] sm:h-[800px] flex flex-col p-6 overflow-hidden gap-0 sm:rounded-lg">
                    <ModalHeader>
                        <ModalTitle>Raw Data Recovery</ModalTitle>
                    </ModalHeader>
                    <div className="flex-1 overflow-hidden pt-4">
                        <DataRecoveryView />
                    </div>
                </ModalContent>
            </Modal>
        </div>
    );
};
