import { useState, useEffect } from 'react';
import { Edit2, Trash2, Copy, Check, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { DeviceIcon } from './DeviceIcon';
import type { DeviceInfo, DeviceProfile } from '~types/device';
import { cn } from '@lib/utils';
import { formatRelativeTime } from '@kernel/locale/format';

interface DeviceListProps {
    devices: DeviceInfo[];
    currentDeviceId: string;
    onRename: (id: string, name: string) => void;
    onDelete: (id: string) => void;
    onClone: (profile: DeviceProfile) => void;
}

export const DeviceList = ({ devices, currentDeviceId, onRename, onDelete, onClone }: DeviceListProps) => {
    // Sort: Current device first, then by lastActive desc
    const sortedDevices = [...devices].sort((a, b) => {
        if (a.id === currentDeviceId) return -1;
        if (b.id === currentDeviceId) return 1;
        return b.lastActive - a.lastActive;
    });

    return (
        <div className="space-y-4">
            {sortedDevices.map((device) => (
                <DeviceItem
                    key={device.id}
                    device={device}
                    isCurrent={device.id === currentDeviceId}
                    onRename={onRename}
                    onDelete={onDelete}
                    onClone={onClone}
                />
            ))}
        </div>
    );
};

interface DeviceItemProps {
    device: DeviceInfo;
    isCurrent: boolean;
    onRename: (id: string, name: string) => void;
    onDelete: (id: string) => void;
    onClone: (profile: DeviceProfile) => void;
}

const DeviceItem = ({ device, isCurrent, onRename, onDelete, onClone }: DeviceItemProps) => {
    const [isEditing, setIsEditing] = useState(false);
    const [editName, setEditName] = useState(device.name);
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        // Update relative time every minute
        const timer = setInterval(() => setNow(Date.now()), 60000);
        return () => clearInterval(timer);
    }, []);

    // Start from the CURRENT name: it may have changed since this row mounted
    // (a rename synced from elsewhere), and a cancelled draft must not return.
    const startEditing = () => {
        setEditName(device.name);
        setIsEditing(true);
    };

    const handleSave = () => {
        if (editName.trim()) {
            onRename(device.id, editName.trim());
        }
        setIsEditing(false);
    };

    const getStatusColor = (lastActive: number) => {
        const diff = now - lastActive;
        if (diff < 10 * 60 * 1000) return 'bg-green-500'; // < 10 mins
        if (diff < 24 * 60 * 60 * 1000) return 'bg-yellow-500'; // < 24 hours
        return 'bg-muted-foreground/30'; // Offline
    };

    // ONE locale-aware formatter renders the whole range (no mixing "5m ago"
    // with a system-locale date).
    // "Last seen" is never in the future: another device's clock may run ahead,
    // and this row's `now` can lag a heartbeat by up to a minute.
    const formatLastActive = (lastActive: number) => formatRelativeTime(Math.min(lastActive, now), now);

    return (
        <div className={cn(
            "group flex flex-col sm:flex-row sm:items-center justify-between p-4 rounded-lg border bg-card text-card-foreground shadow-sm gap-3",
            isCurrent && "border-primary/50 bg-primary/5 ring-1 ring-primary/20"
        )}>
            <div className="flex items-center gap-3 overflow-hidden">
                <div className="p-2 bg-muted rounded-full shrink-0">
                    <DeviceIcon platform={device.platform || ''} className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                        {isEditing ? (
                            <div className="flex items-center gap-1">
                                <Input
                                    value={editName}
                                    onChange={(e) => setEditName(e.target.value)}
                                    className="h-7 w-[150px]"
                                    autoFocus
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleSave();
                                        if (e.key === 'Escape') setIsEditing(false);
                                    }}
                                    data-escape-local
                                    aria-label="Device name"
                                />
                                <Button size="icon" variant="ghost" className="h-7 w-7" onClick={handleSave} aria-label="Save name">
                                    <Check className="h-4 w-4 text-green-500" />
                                </Button>
                                <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setIsEditing(false)} aria-label="Cancel editing">
                                    <X className="h-4 w-4 text-red-500" />
                                </Button>
                            </div>
                        ) : (
                            <h4 className="font-medium truncate flex items-center gap-2">
                                {device.name}
                                {isCurrent && <span className="text-xs bg-primary/10 text-foreground px-1.5 py-0.5 rounded-full">This Device</span>}
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 transition-opacity"
                                    onClick={startEditing}
                                    aria-label="Rename device"
                                >
                                    <Edit2 className="h-3 w-3 text-muted-foreground" />
                                </Button>
                            </h4>
                        )}
                    </div>
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <span className={`h-2 w-2 rounded-full ${getStatusColor(device.lastActive)}`} />
                        <span>{formatLastActive(device.lastActive)}</span>
                        <span className="hidden sm:inline">• {device.browser} on {device.platform}</span>
                    </div>
                </div>
            </div>

            <div className="flex items-center gap-2 self-end sm:self-auto">
                {!isCurrent && (
                    <>
                        <Button variant="outline" size="sm" onClick={() => onClone(device.profile)} title="Clone settings from this device">
                            <Copy className="h-4 w-4 mr-2" />
                            Clone Settings
                        </Button>
                        <Button
                            variant="ghost"
                            size="icon"
                            className="text-destructive hover:text-destructive hover:bg-destructive/10"
                            onClick={() => onDelete(device.id)}
                            title="Remove device"
                            aria-label="Remove device"
                        >
                            <Trash2 className="h-4 w-4" />
                        </Button>
                    </>
                )}
                {isCurrent && (
                    <Button variant="ghost" size="sm" disabled className="text-muted-foreground">
                        Active
                    </Button>
                )}
            </div>
        </div>
    );
};
