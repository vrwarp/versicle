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
}

interface HistoryItem {
    label: string;
    subLabel: string;
    targetCfi: string;
    endCfi: string;
    type: ReadingEventType;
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
    const readingSessions = progress?.readingSessions ?? NO_SESSIONS;
    // Legacy fallback, read only when no session is recorded: completedRanges
    // changes on every page turn, and must not rebuild a session-based list.
    const legacyRanges = readingSessions.length > 0 ? NO_RANGES : progress?.completedRanges ?? NO_RANGES;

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
        // Ranges alone (old data, no session metadata) are grouped by label like sessions.
        const places: readonly RecordedPlace[] =
            readingSessions.length > 0 ? readingSessions : legacyRanges.map((cfiRange) => ({ cfiRange }));

        // Locating a CFI walks the location registry, so it runs only for an
        // entry that shows its percentage: a group's newest one, or one whose
        // label falls back to it.
        const percentageOf = (cfi: string): number | null => {
            const parsed = engine && isIndexed ? parseCfiRange(cfi) : null;
            return engine && parsed ? engine.locations.percentageFromCfi(parsed.fullStart) : null;
        };

        const labelOf = (place: RecordedPlace, cfi: string): string => {
            const recorded = place.label?.trim();
            if (!engine) return recorded || 'Reading Segment';
            // Always prefer the resolved label, for consistent merging; the
            // recorded one is the fallback when resolution fails.
            const resolved = engine.getNavLabel(cfi);
            if (resolved) return resolved;
            if (recorded && recorded !== 'Chapter') return recorded;
            const percentage = percentageOf(cfi);
            return percentage === null ? 'Reading Segment' : `Segment at ${(percentage * 100).toFixed(1)}%`;
        };

        // Newest first; consecutive entries with the same label (= same
        // section) form one group, shown at the time and place of its newest.
        const grouped: HistoryItem[] = [];
        for (let i = places.length - 1; i >= 0; i--) {
            const place = places[i];
            const cfi = lastStretch(place);
            const type = place.type ?? 'page';
            const label = labelOf(place, cfi);
            const last = grouped[grouped.length - 1];
            if (last && last.label === label) {
                last.type = dominantType([last.type, type]);
                continue;
            }

            const details: string[] = [];
            if (place.startTime) {
                const date = new Date(place.startTime);
                if (!isNaN(date.getTime())) details.push(`${formatDate(date)} ${formatTime(date)}`);
            }
            const percentage = percentageOf(cfi);
            if (percentage !== null) details.push(`${(percentage * 100).toFixed(0)}%`);
            grouped.push({
                label,
                subLabel: details.join(' • '),
                targetCfi: cfi,
                endCfi: parseCfiRange(cfi)?.fullEnd ?? cfi,
                type,
            });
        }

        return grouped;
    }, [readingSessions, legacyRanges, engine, isIndexed]);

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
