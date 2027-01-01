/**
 * DragnetGesture — the pause→play "Dragnet" audio-bookmark capture.
 *
 * Owns the pause-gesture timestamp and the capture itself (run INSIDE the
 * sequenced play task), plus the invalidation policy:
 *
 *  - SECTION-CHANGE invalidation is INTERNAL: the controller feeds every
 *    QueueModel section index through {@link noteSectionIndex}, and a change
 *    disarms the gesture, so no UI caller has to clear it. Known tradeoff:
 *    invalidation fires when the engine's own section actually changes, not on
 *    navigation INTENT (e.g. a TOC tap), which can precede WebKit's slow
 *    relocation.
 *  - Explicit navigation (setBookId, seekTo, loadSection) disarms via
 *    {@link clear}.
 *
 * Parity scenarios P19/P20 pin the behavior.
 */
import type { TTSQueueItem } from '~types/tts';
import type { QueueModel } from '../QueueModel';
import type { AnnotationPort } from './EngineContext';
import type { PlaybackBackend } from './PlaybackBackend';
import { mergeCfiSlow } from '@kernel/cfi';
import { flightRecorder } from '../TTSFlightRecorder';
import { createLogger } from '../../logger';

const logger = createLogger('DragnetGesture');

/** A pause older than this is a stop, not a resume gesture. */
const CAPTURE_WINDOW_MS = 5000;

// Chinese runs sentences together: no space after its punctuation, nor between
// two Han characters (closing and opening quotes aside). Its ellipsis (……) and
// dash (——) are General Punctuation, shared with Latin text: they only close up
// when Han stands on both sides of them.
const ENDS_IN_CJK_PUNCTUATION = /[\u3001-\u303f\uff01-\uff60]["'”’]*$/u;
const ENDS_IN_HAN = /\p{Script=Han}[\u2026\u2014]*["'”’]*$/u;
const STARTS_IN_CJK = /^["'“‘]*[\p{Script=Han}\u3001-\u303f\uff01-\uff60]/u;

function joinSentences(texts: string[]): string {
    return texts.reduce((joined, text) => {
        const closeUp = ENDS_IN_CJK_PUNCTUATION.test(joined)
            || (ENDS_IN_HAN.test(joined) && STARTS_IN_CJK.test(text));
        return joined + (closeUp ? '' : ' ') + text;
    });
}

export interface DragnetDeps {
    queue: QueueModel;
    annotations: AnnotationPort;
    backend: () => PlaybackBackend;
    getBookId: () => string | null;
}

export class DragnetGesture {
    private lastUserPauseTimestamp: number | null = null;
    private lastSectionIndex: number | null = null;
    /** Where the last tap or scrub landed: the row above it was not heard. */
    private leapLanding: number | null = null;

    constructor(private readonly deps: DragnetDeps) {}

    /** Arm the gesture — called synchronously when the user pauses. */
    armPause(): void {
        this.lastUserPauseTimestamp = Date.now();
    }

    /** Disarm a pending gesture (navigation, book switch, …). */
    clear(reason: string): void {
        if (this.lastUserPauseTimestamp !== null) {
            flightRecorder.record('APS', 'clearPauseGesture', { reason });
            this.lastUserPauseTimestamp = null;
        }
    }

    /** The listener tapped or scrubbed from one queue row to another. */
    noteLeap(from: number, to: number): void {
        if (to !== from) this.leapLanding = to - from === 1 ? null : to;
    }

    /** A new queue was loaded: its rows are not the ones leapt between. */
    forgetLeap(): void {
        this.leapLanding = null;
    }

    /**
     * Feed the engine's current section index (from the QueueModel
     * subscription). A CHANGE between a pause and the next play is deliberate
     * navigation, not a resume gesture — disarm.
     */
    noteSectionIndex(sectionIndex: number): void {
        if (this.lastSectionIndex !== null && sectionIndex !== this.lastSectionIndex) {
            this.clear('section-change');
            this.forgetLeap();
        }
        this.lastSectionIndex = sectionIndex;
    }

    /**
     * Run the pause→play gesture check INSIDE the sequenced play task: if a
     * pause is armed and younger than the capture window, capture ONE
     * audio-bookmark spanning the previous + current sentence. Always
     * disarms.
     */
    async maybeCapture(): Promise<void> {
        const armedAt = this.lastUserPauseTimestamp;
        this.lastUserPauseTimestamp = null;
        const now = Date.now();
        logger.debug(`Play gesture check. lastUserPauseTimestamp: ${armedAt}, diff: ${armedAt ? now - armedAt : 'N/A'}`);
        if (!armedAt || now - armedAt > CAPTURE_WINDOW_MS) return;

        logger.debug('Triggering Dragnet Capture');
        await this.capture();
    }

    /**
     * Capture an audio-bookmark at the current location ON DEMAND, independent
     * of the pause→play gesture — driven by the OS media-notification
     * "Bookmark" custom action (capacitor-media-session 4.1.0). Disarms any
     * pending pause gesture first so the next resume does not double-capture.
     */
    async captureNow(): Promise<void> {
        this.lastUserPauseTimestamp = null;
        logger.debug('Explicit bookmark capture (custom action)');
        await this.capture();
    }

    private async capture(): Promise<void> {
        const queue = this.deps.queue.queue;
        const currentIndex = this.deps.queue.currentIndex;
        const bookId = this.deps.getBookId();

        logger.debug(`executeDragnetCapture. currentIndex: ${currentIndex}, queueLength: ${queue.length}, currentBookId: ${bookId}`);

        // The queue holds one section, so this never crosses a chapter. The
        // companion is the sentence HEARD before this one: skipped rows were
        // never spoken, and announcements have no location in the book.
        const previous = currentIndex === this.leapLanding
            ? undefined
            : queue.slice(0, currentIndex).reverse().find((item) => item.cfi && !item.isSkipped);
        const targetItems = [previous, queue[currentIndex]].filter((item): item is TTSQueueItem => !!item?.cfi);

        logger.debug(`targetItems count: ${targetItems.length}`);

        if (targetItems.length === 0 || !bookId) {
            logger.warn('Dragnet Capture failed: no target items or no bookId');
            this.deps.backend().playEarcon('bookmark_failed');
            return;
        }

        // 1. Concatenate Text
        const mergedText = joinSentences(targetItems.map((item: TTSQueueItem) => item.text));

        // 2. Generate Spanning CFI
        let mergedCfi = targetItems[0].cfi;
        if (targetItems.length > 1 && targetItems[0].cfi && targetItems[1].cfi) {
            mergedCfi = mergeCfiSlow(targetItems[0].cfi, targetItems[1].cfi);
        }

        if (!mergedCfi) {
            this.deps.backend().playEarcon('bookmark_failed');
            return;
        }

        // 3. Audio Feedback (Earcon)
        this.deps.backend().playEarcon('bookmark_captured');

        // 4. Dispatch to Yjs Store
        this.deps.annotations.add({
            bookId,
            cfiRange: mergedCfi,
            type: 'audio-bookmark',
            text: mergedText,
            color: '#ff9800' // Default color, won't be strictly used due to custom CSS
        });
    }
}
