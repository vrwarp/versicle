import React from 'react';
import { Dialog } from '../ui/Dialog';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { useDeviceStore } from '@store/useDeviceStore';
import { getDeviceId } from '@lib/device-id';
import { Calendar } from 'lucide-react';
import { Button } from '../ui/Button';
import { cn } from '@lib/utils';

interface SyncStatusPanelProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    bookId: string;
    onJump: (cfi: string) => void;
}

import { DeviceIcon } from './DeviceIcon';
import { formatDateTime, formatPercent } from '@kernel/locale/format';

const THIS_DEVICE = 'This device';

type DeviceSessionListProps = Pick<SyncStatusPanelProps, 'onOpenChange' | 'bookId' | 'onJump'>;

/**
 * The dialog body. It owns the progress subscription because the dialog mounts
 * its children only while open: `state.progress[bookId]` is a fresh object on
 * every page turn and spoken sentence, and the reader keeps the panel mounted.
 */
const DeviceSessionList: React.FC<DeviceSessionListProps> = ({ onOpenChange, bookId, onJump }) => {
    const currentDeviceId = getDeviceId();
    const allProgress = useReadingStateStore(state => state.progress[bookId]);
    const devices = useDeviceStore(state => state.devices);

    const deviceSessions = React.useMemo(() => {
        if (!allProgress) return [];
        return Object.entries(allProgress)
            .map(([deviceId, progress]) => {
                const p = progress as { percentage?: number; lastRead?: number; currentCfi?: string };
                const device = devices[deviceId];
                return {
                    deviceId,
                    name: device?.name || (deviceId === currentDeviceId ? THIS_DEVICE : 'Unknown device'),
                    platform: device?.platform || 'desktop',
                    percentage: p.percentage || 0,
                    cfi: p.currentCfi || '',
                    lastRead: p.lastRead || 0,
                    isCurrent: deviceId === currentDeviceId
                };
            })
            .sort((a, b) => b.lastRead - a.lastRead);
    }, [allProgress, currentDeviceId, devices]);

    return (
        <div className="space-y-4">
            {deviceSessions.length > 0 && (
                <ul className="flex flex-col gap-3">
                    {deviceSessions.map((session) => (
                        <li
                            key={session.deviceId}
                            className={cn(
                                "flex items-center justify-between gap-3 p-3 rounded-lg border",
                                session.isCurrent ? "bg-muted/50 border-primary/20" : "bg-card"
                            )}
                        >
                            <div className="flex items-center gap-3 min-w-0">
                                <div className={cn("p-2 rounded-full shrink-0", session.isCurrent ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground")}>
                                    <DeviceIcon platform={session.platform} className="w-4 h-4" />
                                </div>
                                <div className="flex flex-col min-w-0">
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                        <span className="font-medium text-sm min-w-0 break-words">{session.name}</span>
                                        {session.isCurrent && session.name !== THIS_DEVICE && (
                                            <span className="text-xs bg-primary/10 text-primary px-1.5 py-0.5 rounded-full font-medium shrink-0">{THIS_DEVICE}</span>
                                        )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground mt-0.5">
                                        <span>{formatPercent(session.percentage)} read</span>
                                        {session.lastRead > 0 && (
                                            <span className="flex items-center gap-1">
                                                <Calendar className="w-3 h-3 shrink-0" aria-hidden="true" />
                                                {formatDateTime(session.lastRead)}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            </div>
                            {!session.isCurrent && session.cfi && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="shrink-0 pointer-coarse:h-11"
                                    aria-label={`Jump to ${formatPercent(session.percentage)}, where ${session.name} is`}
                                    onClick={() => {
                                        onJump(session.cfi);
                                        onOpenChange(false);
                                    }}
                                >
                                    Jump
                                </Button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {!deviceSessions.some((session) => !session.isCurrent) && (
                <p className="text-center text-sm text-muted-foreground">
                    No other device has a reading position for this book yet. When one syncs, you can jump to it from here.
                </p>
            )}
        </div>
    );
};

export const SyncStatusPanel: React.FC<SyncStatusPanelProps> = ({ open, onOpenChange, bookId, onJump }) => (
    <Dialog
        isOpen={open}
        onClose={() => onOpenChange(false)}
        title="Sync Status"
        description="Reading progress across your devices."
    >
        <DeviceSessionList onOpenChange={onOpenChange} bookId={bookId} onJump={onJump} />
    </Dialog>
);
