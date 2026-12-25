import React, { useMemo } from 'react';
import { cn } from '@lib/utils';
import { useSyncStore } from '@store/useSyncStore';
import { useOnlineStatus } from '@hooks/useOnlineStatus';
import type { FirestoreSyncStatus } from '~types/sync';
import { formatDateTime, formatTime } from '@kernel/locale/format';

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

/** The time alone for a save made today; with the date for an older one. */
const formatLastSync = (at: number): string =>
    new Date(at).toDateString() === new Date().toDateString() ? formatTime(at) : formatDateTime(at);

const SyncIcon: React.FC<{ status: FirestoreSyncStatus | 'offline' }> = ({ status }) => {
    // Determine color based on status
    const colorClass = useMemo(() => {
        switch (status) {
            case 'connected': return 'bg-success';
            case 'connecting': return 'bg-primary';
            case 'error': return 'bg-destructive';
            case 'offline': return 'bg-warning';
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
    const firestoreStatus = useSyncStore((s) => s.firestoreStatus);
    // Only the connected tooltip shows the time, to the minute: subscribe to
    // that, so committed saves and unrelated store writes do not re-render.
    const syncedMinute = useSyncStore((s) =>
        s.firestoreStatus === 'connected' && s.lastSyncTime
            ? Math.floor(s.lastSyncTime / 60_000)
            : null
    );

    // The transport stays "connected" while the network is gone (it queues and
    // retries), so being offline is read from the browser. A device that does
    // not sync at all is simply not synced, online or not.
    const isOnline = useOnlineStatus();
    const status = !isOnline && firestoreStatus !== 'disconnected' ? 'offline' : firestoreStatus;

    // Use derived state for visual feedback
    const isError = status === 'error';

    const titleText = useMemo(() => {
        if (isError) return `Sync Error`; // Detailed error not in store currently
        if (status === 'offline') return 'Offline. Changes will sync when you are back online.';
        if (status === 'connected') {
            if (syncedMinute === null) return 'Synced';
            return `Synced (Last: ${formatLastSync(syncedMinute * 60_000)})`;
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
