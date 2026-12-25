import React, { useMemo } from 'react';
import { useBookProgress } from '@store/useReadingStateStore';
import { parseCfiRange } from '@kernel/cfi';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { BookOpen, Headphones, ScrollText } from 'lucide-react';
import type { ReadingEventType, ReadingSession } from '~types/user-data';
import { formatDate, formatPercent, formatTime } from '@kernel/locale/format';

interface Props {
    bookId: string;
    engine: ReaderEngine | null;
    onNavigate: (cfi: string, endCfi?: string) => void;
    onClose?: () => void;
    trigger?: number;
}

interface HistoryItem {
    range: string;
    label: string;
    subLabel: string;
    timestamp: number;
    targetCfi: string;
    endCfi: string;
    type: ReadingEventType;
    sessionCount: number;
}

/** What each icon stands for: the tooltip, and part of the spoken name. */
const TYPE_NAMES: Record<ReadingEventType, string> = {
    tts: 'Listened',
    page: 'Read',
    scroll: 'Read by scrolling',
};

/**
 * Pick the dominant type from a list of session types.
 * Priority: tts > scroll > page
 */
function dominantType(types: ReadingEventType[]): ReadingEventType {
    if (types.includes('tts')) return 'tts';
    if (types.includes('scroll')) return 'scroll';
    return 'page';
}

export const ReadingHistoryPanel: React.FC<Props> = ({ bookId, engine, onNavigate }) => {
    // Reactive progress from Yjs store
    const progress = useBookProgress(bookId);
    const readingSessions = useMemo(() => progress?.readingSessions || [], [progress]);
    const completedRanges = useMemo(() => progress?.completedRanges || [], [progress]);

    // Positions are computed in the background after a book opens. Until then
    // there is no percentage to show; the count is a dependency so the list
    // picks the percentages up once they exist.
    const locationCount = engine?.locations.length() ?? 0;

    const items = useMemo(() => {
        const processSession = (session: ReadingSession): HistoryItem => {
            const cfi = session.cfiRange;
            let label = session.label || 'Reading segment';
            let percentage: number | null = null;
            const targetCfi = cfi;

            const parsed = parseCfiRange(cfi);
            const endCfi = parsed?.fullEnd ?? cfi;

            if (engine) {
                // An entry saved as a single position has no range to parse.
                const start = parsed?.fullStart ?? (cfi.startsWith('epubcfi(') ? cfi : null);
                if (start && locationCount > 0) {
                    percentage = engine.locations.percentageFromCfi(start);
                }

                // Always prefer resolved label if available to ensure consistency for merging
                // Use session.label as fallback if resolution fails or engine not available
                const resolved = engine.getNavLabel(cfi);
                if (resolved) {
                    label = resolved;
                } else if (session.label && session.label.trim() !== 'Chapter' && session.label.trim() !== '') {
                    label = session.label.trim();
                } else {
                    label = percentage === null ? 'Reading segment' : `Segment at ${formatPercent(percentage)}`;
                }
            }

            const details: string[] = [];
            if (session.startTime) {
                const date = new Date(session.startTime);
                if (!isNaN(date.getTime())) {
                    details.push(formatDate(date), formatTime(date));
                }
            }
            if (percentage !== null) details.push(formatPercent(percentage));
            const subLabel = details.join(' • ');

            return {
                range: cfi,
                label,
                subLabel,
                timestamp: session.startTime,
                targetCfi,
                endCfi,
                type: session.type,
                sessionCount: 1
            };
        };

        // Legacy fallback: if no sessions recorded yet, use completedRanges
        const processLegacyRange = (range: string): HistoryItem => {
            let label = 'Reading segment';
            let percentage: number | null = null;
            const targetCfi = range;

            const parsed = parseCfiRange(range);
            const endCfi = parsed?.fullEnd ?? range;

            if (engine) {
                if (parsed && locationCount > 0) {
                    percentage = engine.locations.percentageFromCfi(parsed.fullStart);
                }

                const resolved = engine.getNavLabel(range);
                if (resolved) {
                    label = resolved;
                } else {
                    label = percentage === null ? 'Reading segment' : `Segment at ${formatPercent(percentage)}`;
                }
            }

            const subLabel = percentage === null ? '' : formatPercent(percentage);

            return {
                range,
                label,
                subLabel,
                timestamp: 0,
                targetCfi,
                endCfi,
                type: 'page',
                sessionCount: 1
            };
        };

        // Build raw items
        let rawItems: HistoryItem[];

        if (readingSessions.length > 0) {
            rawItems = readingSessions.map(processSession);
        } else if (completedRanges.length > 0) {
            // Legacy fallback: ranges only (no session metadata); grouped by label below
            rawItems = completedRanges.map(processLegacyRange);
        } else {
            return [];
        }

        // Group consecutive sessions by section (same label = same section)
        const grouped: HistoryItem[] = [];
        for (let i = rawItems.length - 1; i >= 0; i--) {
            const item = rawItems[i];
            const last = grouped.length > 0 ? grouped[grouped.length - 1] : null;

            if (last && last.label === item.label) {
                // Merge: keep the most recent timestamp (last is newer since we iterate in reverse)
                last.sessionCount += 1;
                last.type = dominantType([last.type, item.type]);
                // Extend the target to the earliest range in the group
                last.range = item.range;
            } else {
                grouped.push({ ...item });
            }
        }

        return grouped;
    }, [readingSessions, completedRanges, engine, locationCount]);


    if (items.length === 0) {
        return (
            <div className="p-4 text-sm text-muted-foreground text-center">
                <p>No reading history recorded yet.</p>
                <p className="mt-1 text-xs">Places where you read or listen for a few seconds appear here, so you can return to them.</p>
            </div>
        );
    }

    return (
        <div className="flex-1 overflow-y-auto flex flex-col">
            <div className="p-4 border-b border-border">
                <h2 className="text-lg font-bold text-foreground">Reading History</h2>
                <p className="text-xs text-muted-foreground mt-1">
                    {items.length} {items.length === 1 ? 'entry' : 'entries'}, newest first
                </p>
            </div>
            <ul className="divide-y divide-border" data-testid="history-list">
                {items.map((item, idx) => (
                    <li key={idx}>
                        <div
                            className="p-3 hover:bg-muted cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            onClick={() => onNavigate(item.targetCfi, item.endCfi)}
                            onKeyDown={(e) => {
                                // role="button" promises keyboard activation (Enter / Space).
                                if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    onNavigate(item.targetCfi, item.endCfi);
                                }
                            }}
                            tabIndex={0}
                            role="button"
                            aria-label={[`Jump to ${item.label}`, TYPE_NAMES[item.type], item.subLabel].filter(Boolean).join(', ')}
                            data-testid={`history-item-${idx}`}
                        >
                            <div className="flex items-start gap-3">
                                <div className="mt-0.5 shrink-0" title={TYPE_NAMES[item.type]} data-testid={`history-icon-${item.type}`}>
                                    {item.type === 'tts' && <Headphones className="w-4 h-4 text-blue-500" />}
                                    {item.type === 'page' && <BookOpen className="w-4 h-4 text-green-500" />}
                                    {item.type === 'scroll' && <ScrollText className="w-4 h-4 text-orange-500" />}
                                </div>
                                <div className="flex-1 min-w-0">
                                    <span className="text-sm font-medium text-foreground line-clamp-2 break-words" title={item.label} data-testid="history-label">{item.label}</span>
                                    <p className="text-xs text-muted-foreground mt-0.5" data-testid="history-sublabel">
                                        {item.subLabel}
                                    </p>
                                </div>
                            </div>
                        </div>
                    </li>
                ))}
            </ul>
        </div>
    );
};
