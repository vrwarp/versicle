import React, { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useBookProgress } from '@store/useReadingStateStore';
import { parseCfiRange } from '@kernel/cfi';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';
import { BookOpen, Headphones, ScrollText } from 'lucide-react';
import type { ReadingEventType, ReadingSession } from '~types/user-data';
import { formatDate, formatTime } from '@kernel/locale/format';

interface Props {
    bookId: string;
    engine: ReaderEngine | null;
    onNavigate: (cfi: string, endCfi?: string) => void;
    onClose?: () => void;
    trigger?: number;
}

interface HistoryItem {
    label: string;
    subLabel: string;
    targetCfi: string;
    endCfi: string;
    type: ReadingEventType;
    sessionCount: number;
}

/**
 * Pick the dominant type from a list of session types.
 * Priority: tts > scroll > page
 */
function dominantType(types: ReadingEventType[]): ReadingEventType {
    if (types.includes('tts')) return 'tts';
    if (types.includes('scroll')) return 'scroll';
    return 'page';
}

/** What a session adds to its place in the book. Ranges alone (old data) have neither. */
type RecordedPlace = Pick<ReadingSession, 'cfiRange'> & Partial<ReadingSession>;

/**
 * Where an entry goes back to. A session keeps one range per stretch of text,
 * in book order, and every page that ends between two paragraphs starts a new
 * stretch, so the last one is where the reader left off. (`cfiRange` is only
 * the first: following it went back to the first page of the visit.)
 */
function lastStretch(place: RecordedPlace): string {
    return place.cfiRanges?.[place.cfiRanges.length - 1] ?? place.cfiRange;
}

export const ReadingHistoryPanel: React.FC<Props> = ({ bookId, engine, onNavigate }) => {
    // Reactive progress from Yjs store
    const progress = useBookProgress(bookId);
    const readingSessions = useMemo(() => progress?.readingSessions || [], [progress]);
    const completedRanges = useMemo(() => progress?.completedRanges || [], [progress]);

    // A new book is indexed in the background after it opens. Until that is
    // done no position has a percentage: the entries show none (not "0%"),
    // and get it when the index lands.
    const subscribeToIndex = useCallback(
        (onChange: () => void) =>
            engine?.subscribe((event) => {
                if (event.type === 'locationsReady') onChange();
            }) ?? (() => {}),
        [engine],
    );
    const isIndexed = useSyncExternalStore(subscribeToIndex, () => (engine?.locations.length() ?? 0) > 0);

    const items = useMemo(() => {
        const toItem = (place: RecordedPlace): HistoryItem => {
            const cfi = lastStretch(place);
            const parsed = parseCfiRange(cfi);
            const percentage =
                engine && isIndexed && parsed ? engine.locations.percentageFromCfi(parsed.fullStart) : null;

            // Always prefer the resolved label, to ensure consistency for merging;
            // the session's own is the fallback if that fails or there is no engine.
            let label = place.label?.trim() || 'Reading Segment';
            if (engine) {
                const resolved = engine.getNavLabel(cfi);
                if (resolved) {
                    label = resolved;
                } else if (!place.label?.trim() || label === 'Chapter') {
                    label = percentage === null ? 'Reading Segment' : `Segment at ${(percentage * 100).toFixed(1)}%`;
                }
            }

            const details: string[] = [];
            if (place.startTime) {
                const date = new Date(place.startTime);
                if (!isNaN(date.getTime())) details.push(`${formatDate(date)} ${formatTime(date)}`);
            }
            if (percentage !== null) details.push(`${(percentage * 100).toFixed(0)}%`);

            return {
                label,
                subLabel: details.join(' • '),
                targetCfi: cfi,
                endCfi: parsed?.fullEnd ?? cfi,
                type: place.type ?? 'page',
                sessionCount: 1
            };
        };

        // Legacy fallback: ranges only (no session metadata); grouped by label below
        const places: RecordedPlace[] =
            readingSessions.length > 0 ? readingSessions : completedRanges.map((cfiRange) => ({ cfiRange }));

        // Group consecutive sessions by section (same label = same section), newest first
        const grouped: HistoryItem[] = [];
        for (let i = places.length - 1; i >= 0; i--) {
            const item = toItem(places[i]);
            const last = grouped.length > 0 ? grouped[grouped.length - 1] : null;

            if (last && last.label === item.label) {
                // Merge: the entry keeps the time and the place of its newest session
                last.sessionCount += 1;
                last.type = dominantType([last.type, item.type]);
            } else {
                grouped.push(item);
            }
        }

        return grouped;
    }, [readingSessions, completedRanges, engine, isIndexed]);


    if (items.length === 0) {
        return <div className="p-4 text-sm text-muted-foreground text-center">No reading history recorded yet.</div>;
    }

    return (
        <div className="flex-1 overflow-y-auto flex flex-col">
            <div className="p-4 border-b border-border">
                <h2 className="text-lg font-bold text-foreground">Reading History</h2>
                <p className="text-xs text-muted-foreground mt-1">
                    Showing {items.length} read {items.length === 1 ? 'segment' : 'segments'}.
                </p>
            </div>
            <ul className="divide-y divide-border" data-testid="history-list">
                {items.map((item, idx) => (
                    <li
                        key={idx}
                        className="p-3 hover:bg-muted cursor-pointer transition-colors"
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
                        aria-label={`Jump to ${item.label}`}
                        data-testid={`history-item-${idx}`}
                    >
                        <div className="flex items-start gap-3">
                            <div className="mt-0.5 shrink-0" data-testid={`history-icon-${item.type}`}>
                                {item.type === 'tts' && <Headphones className="w-4 h-4 text-blue-500" />}
                                {item.type === 'page' && <BookOpen className="w-4 h-4 text-green-500" />}
                                {item.type === 'scroll' && <ScrollText className="w-4 h-4 text-orange-500" />}
                            </div>
                            <div className="flex-1 min-w-0">
                                <span className="text-sm font-medium text-foreground block truncate" data-testid="history-label">{item.label}</span>
                                <p className="text-xs text-muted-foreground truncate mt-0.5 opacity-70" data-testid="history-sublabel">
                                    {item.subLabel}
                                </p>
                            </div>
                        </div>
                    </li>
                ))}
            </ul>
        </div>
    );
};
