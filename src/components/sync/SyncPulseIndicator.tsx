import React, { useMemo } from 'react';
import { cn } from '@lib/utils';
import { useSyncStore } from '@store/useSyncStore';
import type { FirestoreSyncStatus } from '~types/sync';
import { formatDateTime } from '@kernel/locale/format';

/**
 * Sync Pulse Indicator
 * 
 * A visual indicator of sync activity for the library header.
 * Shows a pulsing dot when syncing, grey when idle, red on error.
 */
interface SyncPulseIndicatorProps {
    className?: string;
    showTooltip?: boolean;
}

const SyncIcon: React.FC<{ status: FirestoreSyncStatus }> = ({ status }) => {
    // Determine color based on status
    const colorClass = useMemo(() => {
        switch (status) {
            case 'connected': return 'bg-success';
            case 'connecting': return 'bg-primary';
            case 'error': return 'bg-destructive';
            case 'disconnected': default: return 'bg-muted-foreground/30';
        }
    }, [status]);

    return (
        <div className="relative flex h-3 w-3">
            {(status === 'connecting' || status === 'connected') && (
                <span className={cn(
                    "animate-ping-slow absolute inline-flex h-full w-full rounded-full opacity-75",
                    colorClass
                )}></span>
            )}
            <span className={cn(
                "relative inline-flex rounded-full h-3 w-3 transition-colors duration-300",
                colorClass
            )}></span>
        </div>
    );
};

export const SyncPulseIndicator: React.FC<SyncPulseIndicatorProps> = ({
    className
}) => {
    // firestoreStatus may be 'error' (see FirestoreSyncStatus)
    const status = useSyncStore((s) => s.firestoreStatus);
    // Only the connected tooltip shows the time, to the minute: subscribe to
    // that, so committed saves and unrelated store writes do not re-render.
    const syncedMinute = useSyncStore((s) =>
        s.firestoreStatus === 'connected' && s.lastSyncTime
            ? Math.floor(s.lastSyncTime / 60_000)
            : null
    );

    // Use derived state for visual feedback
    const isError = status === 'error';

    const titleText = useMemo(() => {
        if (isError) return `Sync Error`; // Detailed error not in store currently
        if (status === 'connected') {
            if (syncedMinute === null) return 'Synced';
            return `Synced (Last: ${formatDateTime(syncedMinute * 60_000)})`;
        }
        if (status === 'connecting') return 'Syncing...';
        return 'Not Synced';
    }, [status, isError, syncedMinute]);

    return (
        <div
            className={cn("flex items-center gap-2", className)}
            title={titleText}
            data-testid="sync-pulse-indicator"
            role="status"
        >
            <SyncIcon status={status} />
            {/* The time changes with every save; leaving it out of the live
                region keeps screen readers from announcing each one. */}
            <span className="sr-only">{status === 'connected' ? 'Synced' : titleText}</span>
            {isError && (
                <span className="text-xs text-destructive hidden sm:inline-block" aria-hidden="true">Sync Error</span>
            )}
        </div>
    );
};
