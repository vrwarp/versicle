import React, { memo, useEffect, useMemo, useRef } from 'react';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useAudioCommands } from '@app/tts/useAudioCommands';
import { TTSQueueItem } from './TTSQueueItem';
import { useTraditionalDisplay } from './useTraditionalDisplay';
import { useShallow } from 'zustand/react/shallow';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useBookStore } from '@store/useBookStore';
import type { TTSQueueItem as TTSQueueItemType } from '~types/tts';
import { useReducedMotion } from '@hooks/useReducedMotion';

/** Rows per memoized chunk of the queue. */
const CHUNK_SIZE = 50;

interface TTSQueueChunkProps {
    items: readonly TTSQueueItemType[];
    /** Queue index of the first item. */
    start: number;
    /** The active queue index when it falls in this chunk, else -1. */
    activeIndex: number;
    onJump: (index: number) => void;
    contentLang?: string;
    /** Display-only script conversion of the sentence text. */
    toDisplay?: ((text: string) => string) | null;
    activeRef: React.RefObject<HTMLButtonElement | null>;
}

/**
 * A run of rows. A chapter queue holds thousands of sentences, and the active
 * index moves on every one of them: only the chunks it leaves and enters see a
 * prop change, so the rest are not reconciled. Renders a fragment, so the rows
 * stay direct children of the list.
 */
const TTSQueueChunk = memo(({ items, start, activeIndex, onJump, contentLang, toDisplay, activeRef }: TTSQueueChunkProps) => (
    <>
        {items.map((item, offset) => {
            const index = start + offset;
            const isActive = index === activeIndex;
            return (
                <TTSQueueItem
                    key={index}
                    item={item}
                    index={index}
                    isActive={isActive}
                    onJump={onJump}
                    contentLang={contentLang}
                    toDisplay={toDisplay}
                    ref={isActive ? activeRef : null}
                />
            );
        })}
    </>
));
TTSQueueChunk.displayName = 'TTSQueueChunk';

/**
 * Displays the current TTS playback queue.
 * Automatically scrolls to the active sentence being spoken.
 *
 * @returns A React component rendering the queue list.
 */
export const TTSQueue: React.FC = () => {
    const { queue, currentIndex } = useTTSPlaybackStore(useShallow(state => ({
        queue: state.queue,
        currentIndex: state.currentIndex
    })));
    // Content-language attribution for sentence text (i18n ADR §3). Selects the
    // string alone: the full useBook join also changes on every progress write.
    const currentBookId = useReaderUIStore(state => state.currentBookId);
    const contentLang = useBookStore(state => currentBookId ? state.books?.[currentBookId]?.language : undefined);
    const toDisplay = useTraditionalDisplay(contentLang);
    // Converted text needs a Traditional `lang` for matching glyph forms.
    const displayLang = toDisplay && !/^zh[-_](tw|hk|mo|hant)/i.test(contentLang ?? '')
        ? 'zh-Hant'
        : contentLang;
    // Engine commands come from the TtsController facade (stable identity).
    const { jumpTo } = useAudioCommands();
    // Reduced motion: the follow-scroll is JS-driven motion —
    // CSS cannot reach scrollIntoView's behavior option.
    const reducedMotion = useReducedMotion();
    const activeRef = useRef<HTMLButtonElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const prevIndexRef = useRef<number | null>(null);

    // Identifies the chapter behind the queue. Marking sentences as skipped
    // replaces the queue array without changing what is being read, so the array
    // itself would count as a new chapter and pull a scrolled-away reader back.
    const queueKey = useMemo(() => (queue.length > 0 ? `${queue[0].cfi}|${queue[0].text}` : ''), [queue]);

    const chunks = useMemo(() => {
        const result: (readonly TTSQueueItemType[])[] = [];
        for (let start = 0; start < queue.length; start += CHUNK_SIZE) {
            result.push(queue.slice(start, start + CHUNK_SIZE));
        }
        return result;
    }, [queue]);

    // Reset previous index when queue changes (e.g. new chapter)
    useEffect(() => {
        prevIndexRef.current = null;
    }, [queueKey]);

    useEffect(() => {
        const container = containerRef.current;
        const currentEl = activeRef.current;

        if (!container || !currentEl) {
            // Even if refs are missing, we should update prevIndex if possible,
            // but without refs we can't do much.
            if (currentEl) prevIndexRef.current = currentIndex;
            return;
        }

        const lastIndex = prevIndexRef.current;
        let shouldScroll = false;

        // Check if element is visible in container
        const isElementInView = (el: HTMLElement) => {
            const elRect = el.getBoundingClientRect();
            const containerRect = container.getBoundingClientRect();

            // Check intersection
            return (
                elRect.bottom > containerRect.top &&
                elRect.top < containerRect.bottom
            );
        };

        // Always scroll if:
        // 1. First run after mount or queue change (lastIndex === null)
        // 2. We are at the start of the queue (currentIndex === 0) - handles chapter resets
        if (lastIndex === null || currentIndex === 0) {
            shouldScroll = true;
        } else {
            // Check visibility
            const currentVisible = isElementInView(currentEl);

            // Check previous element visibility
            let prevVisible = false;
            // We use the lastIndex to find the previous element
            // This works even if we jumped (e.g. 5 -> 10), checking if 5 was visible.
            const prevEl = container.children[lastIndex] as HTMLElement | undefined;
            if (prevEl) {
                prevVisible = isElementInView(prevEl);
            }

            // Scroll if we are already following (current visible)
            // or if we were following the previous item (prev visible)
            if (currentVisible || prevVisible) {
                shouldScroll = true;
            }
        }

        if (shouldScroll) {
            currentEl.scrollIntoView({
                // Opening the list or changing chapter lands on the sentence at
                // once; only following along sentence by sentence glides.
                behavior: reducedMotion || lastIndex === null ? 'auto' : 'smooth',
                block: 'center',
            });
        }

        prevIndexRef.current = currentIndex;

        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentIndex, queueKey]); // Scroll when the sentence or chapter changes (reducedMotion read live)

    if (queue.length === 0) {
        return (
            <div data-testid="tts-queue" className="p-6 text-center text-muted-foreground text-sm space-y-1">
                <p className="font-medium text-foreground">No text available.</p>
                <p>This page may be a cover or a picture. Turn to a page with text to listen.</p>
            </div>
        );
    }

    return (
        <div data-testid="tts-queue" className="flex flex-col h-full p-4 gap-1">
            <h4 data-testid="tts-queue-header" className="text-xs font-bold text-muted-foreground mb-2 uppercase tracking-wide">Queue</h4>
            <div
                data-testid="tts-queue-list"
                ref={containerRef}
                className="flex flex-col gap-1 flex-1 min-h-0 overflow-y-auto pr-1 scrollbar-thin scrollbar-thumb-muted"
            >
                {chunks.map((items, chunk) => {
                    const start = chunk * CHUNK_SIZE;
                    const holdsActive = currentIndex >= start && currentIndex < start + items.length;
                    return (
                        <TTSQueueChunk
                            key={start}
                            items={items}
                            start={start}
                            activeIndex={holdsActive ? currentIndex : -1}
                            onJump={jumpTo}
                            contentLang={displayLang}
                            toDisplay={toDisplay}
                            activeRef={activeRef}
                        />
                    );
                })}
            </div>
        </div>
    );
};
