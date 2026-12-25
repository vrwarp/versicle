import { useState, useEffect, useRef, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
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
    onClone: (profile: DeviceProfile, name: string) => void;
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
    onClone: (profile: DeviceProfile, name: string) => void;
}

const DeviceItem = ({ device, isCurrent, onRename, onDelete, onClone }: DeviceItemProps) => {
    const [isEditing, setIsEditing] = useState(false);
    const [editName, setEditName] = useState(device.name);
    const renameButtonRef = useRef<HTMLButtonElement>(null);
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        // Update relative time every minute
        const timer = setInterval(() => setNow(Date.now()), 60000);
        return () => clearInterval(timer);
    }, []);

    const startEditing = () => {
        // The name may have changed (here or on another device) since the last edit.
        setEditName(device.name);
        setIsEditing(true);
    };

    const stopEditing = () => {
        // Commit first: the rename button only exists once editing has ended.
        flushSync(() => setIsEditing(false));
        renameButtonRef.current?.focus();
    };

    const handleSave = () => {
        const name = editName.trim();
        if (!name) return;
        if (name !== device.name) onRename(device.id, name);
        stopEditing();
    };

    const cancelOnEscape = (e: KeyboardEvent) => {
        if (e.key === 'Escape') stopEditing();
    };

    const getStatusColor = (lastActive: number) => {
        const diff = now - lastActive;
        if (diff < 10 * 60 * 1000) return 'bg-success'; // < 10 mins
        if (diff < 24 * 60 * 60 * 1000) return 'bg-warning'; // < 24 hours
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
            <div className="flex items-center gap-3 min-w-0">
                <div className="p-2 bg-muted rounded-full shrink-0">
                    <DeviceIcon platform={device.platform || ''} className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                        {isEditing ? (
                            // Settings reads this mark and stays open: Escape here only ends the rename.
                            <div className="flex items-center gap-1" data-escape-cancels-edit>
                                <Input
                                    value={editName}
                                    onChange={(e) => setEditName(e.target.value)}
                                    className="w-[150px] min-w-0 shrink"
                                    autoComplete="off"
                                    enterKeyHint="done"
                                    autoFocus
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                            // Saving moves focus to the rename button, which the same press would click.
                                            e.preventDefault();
                                            handleSave();
                                        }
                                        cancelOnEscape(e);
                                    }}
                                    aria-label="Device name"
                                />
                                <Button size="icon" variant="ghost" className="h-9 w-9 shrink-0" onClick={handleSave} onKeyDown={cancelOnEscape} disabled={!editName.trim()} aria-label="Save name">
                                    <Check className="h-4 w-4 text-success" />
                                </Button>
                                <Button size="icon" variant="ghost" className="h-9 w-9 shrink-0" onClick={stopEditing} onKeyDown={cancelOnEscape} aria-label="Cancel editing">
                                    <X className="h-4 w-4 text-destructive" />
                                </Button>
                            </div>
                        ) : (
                            <h4 className="font-medium flex items-center gap-2 min-w-0">
                                <span className="truncate" title={device.name}>{device.name}</span>
                                {isCurrent && <span className="shrink-0 text-xs bg-primary/10 text-foreground px-1.5 py-0.5 rounded-full">This Device</span>}
                                <Button
                                    ref={renameButtonRef}
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 shrink-0 [@media(hover:none)]:h-11 [@media(hover:none)]:w-11 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 transition-opacity"
                                    onClick={startEditing}
                                    aria-label={`Rename device ${device.name}`}
                                >
                                    <Edit2 className="h-3 w-3 text-muted-foreground" />
                                </Button>
                            </h4>
                        )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
                        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${getStatusColor(device.lastActive)}`} />
                        <span>{formatLastActive(device.lastActive)}</span>
                        <span>• {device.browser} on {device.platform}</span>
                    </div>
                </div>
            </div>

            {!isCurrent && (
                <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                    <Button variant="outline" size="sm" onClick={() => onClone(device.profile, device.name)} aria-label={`Clone Settings from ${device.name}`} title="Use this device's theme, font size and voice here">
                        <Copy className="h-4 w-4 mr-2" />
                        Clone Settings
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="text-destructive hover:text-destructive hover:bg-destructive/10"
                        onClick={() => onDelete(device.id)}
                        title="Remove device"
                        aria-label={`Remove device ${device.name}`}
                    >
                        <Trash2 className="h-4 w-4" />
                    </Button>
                </div>
            )}
        </div>
    );
};
