import React, { useMemo } from 'react';
import { Monitor } from 'lucide-react';

import { useDeviceStore } from '@store/useDeviceStore';
import { getDeviceId } from '@lib/device-id';
import { DeviceIcon } from '../devices/DeviceIcon';
import { formatRelativeTime } from '@kernel/locale/format';
import {
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuItem
} from '../ui/DropdownMenu';

interface RemoteSessionsSubMenuProps {
  bookId: string;
  /** Per-device progress map (UserProgress-shaped: currentCfi optional). */
  allProgress?: Record<string, { percentage: number; currentCfi?: string; lastRead: number }>;
  onResumeClick: (deviceId: string, cfi: string) => void;
}

/**
 * A submenu that lists other devices with reading progress for this book.
 * Separated from BookCard to isolate useDeviceStore updates.
 */
export const RemoteSessionsSubMenu: React.FC<RemoteSessionsSubMenuProps> = React.memo(({ allProgress, onResumeClick }) => {
  const currentDeviceId = getDeviceId();


  // Isolate expensive store updates to this component only
  const devices = useDeviceStore((state) => state.devices);

  // Every other device that has a place to resume from, latest first. One that
  // only opened the book has none yet, so choosing it could lead nowhere.
  const remoteSessions = useMemo(() => {
    if (!allProgress) return [];
    return Object.entries(allProgress)
      .filter(([deviceId, progress]) => deviceId !== currentDeviceId && !!progress.currentCfi)
      .map(([deviceId, progress]) => {
        const p = progress as { percentage?: number; lastRead?: number; currentCfi?: string };
        const device = devices[deviceId];
        return {
          deviceId,
          name: device?.name || 'Unnamed device',
          platform: device?.platform || 'desktop',
          percentage: p.percentage || 0,
          cfi: p.currentCfi || '',
          lastRead: p.lastRead || 0
        };
      })
      .sort((a, b) => b.lastRead - a.lastRead);
  }, [allProgress, currentDeviceId, devices]);

  if (remoteSessions.length === 0) return null;

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Monitor className="mr-2 h-4 w-4" />
        <span>Resume from...</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-48 max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto">
        {remoteSessions.map((session) => (
          <DropdownMenuItem
            key={session.deviceId}
            onClick={() => onResumeClick(session.deviceId, session.cfi)}
          >
            <DeviceIcon platform={session.platform} className="mr-2 h-4 w-4 shrink-0 opacity-70" />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="break-words">{session.name}</span>
              <span className="text-xs text-muted-foreground">
                {Math.round(session.percentage * 100)}%{session.lastRead > 0 && ` • ${formatRelativeTime(session.lastRead)}`}
              </span>
            </div>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
});
