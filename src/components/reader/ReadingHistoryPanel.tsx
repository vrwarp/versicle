import React, { useCallback, useMemo, useSyncExternalStore } from 'react';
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
}

interface HistoryItem {
    label: string;
    subLabel: string;
    targetCfi: string;
    endCfi: string;
    type: ReadingEventType;
}

/** What each icon stands for: the tooltip, and part of the spoken name. */
const TYPE_NAMES: Record<ReadingEventType, string> = {
    tts: 'Listened',
    page: 'Read',
    scroll: 'Read by scrolling',
};

/** One recorded session, or one legacy completed range. */
interface HistorySource {
    cfi: string;
    startTime: number;
    type: ReadingEventType;
    label?: string;
}

/**
 * Where an entry goes back to. A session keeps one range per stretch of text,
 * in book order, and every page that ends between two paragraphs starts a new
 * stretch, so the last one is where the reader left off. (`cfiRange` is only
 * the first: following it went back to the first page of the visit.)
 */
function lastStretch(session: ReadingSession): string {
    return session.cfiRanges?.[session.cfiRanges.length - 1] ?? session.cfiRange;
}

const NO_SESSIONS: ReadingSession[] = [];
const NO_RANGES: string[] = [];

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
    const readingSessions = progress?.readingSessions ?? NO_SESSIONS;
    // Legacy fallback, read only when no session is recorded: completedRanges
    // changes on every page turn, and must not rebuild a session-based list.
    const legacyRanges = readingSessions.length > 0 ? NO_RANGES : progress?.completedRanges ?? NO_RANGES;

    // Positions are computed in the background after a book opens. Until then
    // there is no percentage to show; the subscription lets an open list pick
    // the percentages up once they exist.
    const subscribeToLocations = useCallback(
        (onChange: () => void) =>
            engine?.subscribe((event) => {
                if (event.type === 'locationsReady') onChange();
            }) ?? (() => {}),
        [engine],
    );
    const locationCount = useSyncExternalStore(subscribeToLocations, () => engine?.locations.length() ?? 0);

    const items = useMemo(() => {
        const sources: HistorySource[] = readingSessions.length > 0
            ? readingSessions.map(s => ({ cfi: lastStretch(s), startTime: s.startTime, type: s.type, label: s.label }))
            : legacyRanges.map(range => ({ cfi: range, startTime: 0, type: 'page' }));

        // Locating a CFI walks the location registry, so it runs only for an
        // entry that shows its percentage: a group's newest one, or one whose
        // label falls back to it.
        const percentageOf = (cfi: string): number | null => {
            if (!engine || locationCount === 0) return null;
            // An entry saved as a single position has no range to parse.
            const start = parseCfiRange(cfi)?.fullStart ?? (cfi.startsWith('epubcfi(') ? cfi : null);
            return start ? engine.locations.percentageFromCfi(start) : null;
        };

        const labelOf = (source: HistorySource): string => {
            if (!engine) return source.label || 'Reading segment';
            // Always prefer the resolved label, for consistent merging; the
            // recorded one is the fallback when resolution fails.
            const resolved = engine.getNavLabel(source.cfi);
            if (resolved) return resolved;
            const recorded = source.label?.trim();
            if (recorded && recorded !== 'Chapter') return recorded;
            const percentage = percentageOf(source.cfi);
            return percentage === null ? 'Reading segment' : `Segment at ${formatPercent(percentage)}`;
        };

        // Newest first; consecutive entries with the same label (= same
        // section) form one group, shown as its newest entry.
        const grouped: HistoryItem[] = [];
        for (let i = sources.length - 1; i >= 0; i--) {
            const source = sources[i];
            const label = labelOf(source);
            const last = grouped[grouped.length - 1];
            if (last && last.label === label) {
                last.type = dominantType([last.type, source.type]);
                continue;
            }

            const details: string[] = [];
            if (source.startTime) {
                const date = new Date(source.startTime);
                if (!isNaN(date.getTime())) {
                    details.push(formatDate(date), formatTime(date));
                }
            }
            const percentage = percentageOf(source.cfi);
            if (percentage !== null) details.push(formatPercent(percentage));

            grouped.push({
                label,
                subLabel: details.join(' • '),
                targetCfi: source.cfi,
                endCfi: parseCfiRange(source.cfi)?.fullEnd ?? source.cfi,
                type: source.type,
            });
        }

        return grouped;
    }, [readingSessions, legacyRanges, engine, locationCount]);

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
