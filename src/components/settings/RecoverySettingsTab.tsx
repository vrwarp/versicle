import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../ui/Button';
import { FileSearch } from 'lucide-react';
import { CheckpointService } from '@domains/sync/checkpoints/CheckpointService';
import { CheckpointInspector, type DiffResult } from '@domains/sync/checkpoints/CheckpointInspector';
import { stopSyncConnections } from '@app/sync/createSync';
import { restoreWillUseNewCloudLibrary, runWithRestoreFork } from '@app/sync/restoreFork';
import { CheckpointDiffView, type RecoveryStatus } from './CheckpointDiffView';
import { backupService } from '@lib/BackupService';
import type { SyncCheckpointSummary } from '~types/sync';
import { DataRecoveryView } from './DataRecoveryView';
import { Modal, ModalContent, ModalHeader, ModalTitle } from '../ui/Modal';
import { formatBytes, formatDateTime } from '@kernel/locale/format';
import { cn } from '@lib/utils';

/** Readable names for the automatic triggers; other values show as stored. */
const TRIGGER_LABELS: Record<string, string> = {
    'pre-sync': 'before sync',
    'pre-migration': 'before workspace switch',
};
const triggerLabel = (trigger: string) =>
    trigger.startsWith('pre-crdt-migration') ? 'before upgrade' : TRIGGER_LABELS[trigger] ?? trigger;

export interface RecoverySettingsTabProps {
    checkpoints: SyncCheckpointSummary[];
    recoveryStatus: string | null;
    onCreateCheckpoint?: () => void | Promise<void>;
    /** The checkpoint list is still being read, or could not be read. */
    listState?: 'loading' | 'ready' | 'error';
}

export const RecoverySettingsTab: React.FC<RecoverySettingsTabProps> = ({
    checkpoints,
    recoveryStatus: initialStatus,
    onCreateCheckpoint,
    listState = 'ready'
}) => {
    const [isCreating, setIsCreating] = useState(false);
    // The inspector replaces the list, so remember which Inspect button to
    // hand focus back to when it closes.
    const [returnFocusId, setReturnFocusId] = useState<number | null>(null);
    const returnFocusRef = useRef<HTMLButtonElement>(null);
    const [inspectingCheckpoint, setInspectingCheckpoint] = useState<SyncCheckpointSummary | null>(null);
    const [diffData, setDiffData] = useState<Record<string, DiffResult> | null>(null);
    const [isRestoring, setIsRestoring] = useState(false);
    const [status, setStatus] = useState<RecoveryStatus | null>(initialStatus ? { text: initialStatus } : null);
    const [isRawRecoveryOpen, setIsRawRecoveryOpen] = useState(false);
    const [usesNewCloudLibrary, setUsesNewCloudLibrary] = useState(false);

    useEffect(() => {
        if (!inspectingCheckpoint && returnFocusId !== null) returnFocusRef.current?.focus();
    }, [inspectingCheckpoint, returnFocusId]);

    const handleCreate = async () => {
        setIsCreating(true);
        try {
            await onCreateCheckpoint?.();
        } finally {
            setIsCreating(false);
        }
    };

    // The rows stay clickable while a checkpoint is being read, and the preview
    // does not name its checkpoint: a slower, earlier read must not replace the
    // one chosen last, or Confirm Restore would restore the wrong checkpoint.
    const inspectRequestRef = useRef(0);

    const handleInspect = async (checkpoint: SyncCheckpointSummary) => {
        const request = ++inspectRequestRef.current;
        setStatus({ text: 'Analyzing checkpoint...' });
        try {
            // The list carries no document copies: read the one being inspected.
            const stored = await CheckpointService.getCheckpoint(checkpoint.id);
            if (request !== inspectRequestRef.current) return;
            if (!stored) throw new Error(`Checkpoint ${checkpoint.id} no longer exists`);
            const diff = CheckpointInspector.diffCheckpoint(stored.blob);
            setDiffData(diff);
            setInspectingCheckpoint(checkpoint);
            setReturnFocusId(checkpoint.id);
            // Worded into the confirmation; a failure to read sync state only
            // costs the extra sentence (the restore itself re-checks).
            restoreWillUseNewCloudLibrary().then(setUsesNewCloudLibrary, () => setUsesNewCloudLibrary(false));
            setStatus(null);
        } catch (error) {
            console.error(error);
            if (request !== inspectRequestRef.current) return;
            setStatus({ text: 'Failed to inspect checkpoint. It may be damaged; try another one.', failed: true });
        }
    };

    const handleConfirmRestore = async () => {
        if (!inspectingCheckpoint) return;

        setIsRestoring(true);
        setStatus({ text: 'Restoring...' });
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
            setStatus({ text: 'Restore complete. Reloading...' });
            setTimeout(() => {
                window.location.reload();
            }, 1000);
        } catch (error) {
            console.error(error);
            setStatus({ text: 'Restore failed. Try again, or choose another checkpoint.', failed: true });
            setIsRestoring(false);
        }
    };

    const handleCancelInspect = () => {
        setInspectingCheckpoint(null);
        setDiffData(null);
        setStatus(null);
    };

    const handleBackup = async () => {
        try {
            setStatus({ text: 'Creating backup...' });
            await backupService.createLightBackup();
            setStatus({ text: 'Backup created.' });
        } catch (error) {
            console.error('Backup failed:', error);
            setStatus({ text: 'Backup failed. Try again before restoring.', failed: true });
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
                status={status}
            />
        );
    }

    return (
        <div className="space-y-6">
            <div>
                <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-medium">Disaster Recovery</h3>
                    {onCreateCheckpoint && (
                        <Button size="sm" onClick={handleCreate} disabled={isCreating}>
                            {isCreating ? 'Creating…' : 'Create Snapshot'}
                        </Button>
                    )}
                </div>
                <p className="text-sm text-muted-foreground mb-4">
                    Restore your library state from local checkpoints. Checkpoints are created automatically before sync.
                </p>
                {status && (
                    <div
                        role={status.failed ? 'alert' : 'status'}
                        className={cn('mb-4 p-2 text-sm rounded', status.failed ? 'bg-destructive/10 text-destructive' : 'bg-muted')}
                    >
                        {status.text}
                    </div>
                )}
                <div className="space-y-2">
                    {listState === 'loading' ? (
                        <p role="status" className="text-sm text-muted-foreground">Loading checkpoints…</p>
                    ) : listState === 'error' ? (
                        <p role="alert" className="text-sm text-destructive">
                            Could not load checkpoints. Reopen this tab to try again.
                        </p>
                    ) : checkpoints.length === 0 ? (
                        <p className="text-sm text-muted-foreground">No checkpoints available.</p>
                    ) : (
                        checkpoints.map((cp) => (
                            <div key={cp.id} className="flex items-center justify-between p-3 border rounded-md">
                                <div className="flex flex-col">
                                    <span id={`checkpoint-${cp.id}`} className="font-medium text-sm">
                                        {formatDateTime(cp.timestamp)}
                                    </span>
                                    <div className="flex gap-2 text-xs text-muted-foreground mt-1">
                                        <span className="first-letter:uppercase inline-block bg-secondary px-1.5 py-0.5 rounded text-secondary-foreground">
                                            {triggerLabel(cp.trigger)}
                                        </span>
                                        <span className="py-0.5">{formatBytes(cp.size * 1024)}</span>
                                    </div>
                                </div>
                                <div className="flex gap-2">
                                    <Button
                                        ref={cp.id === returnFocusId ? returnFocusRef : undefined}
                                        size="sm"
                                        variant="outline"
                                        aria-describedby={`checkpoint-${cp.id}`}
                                        onClick={() => handleInspect(cp)}
                                    >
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
                        <DataRecoveryView hideTitle />
                    </div>
                </ModalContent>
            </Modal>
        </div>
    );
};
