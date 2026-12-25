/**
 * DragnetGesture unit suite: a real QueueModel and the engine fakes, no
 * module mocks. Parity P19/P20 pin the gesture end-to-end.
 */
import { describe, it, expect } from 'vitest';
import { DragnetGesture } from './DragnetGesture';
import { FakeEngineContext } from './FakeEngineContext';
import { FakePlaybackBackend } from './FakePlaybackBackend';
import { QueueModel } from '../QueueModel';
import type { TTSQueueItem } from '~types/tts';

const PREROLL: TTSQueueItem = { text: 'Chapter one.', cfi: null, isPreroll: true };
const FIRST: TTSQueueItem = { text: 'First sentence.', cfi: 'epubcfi(/6/4!/4/2/1:0)', sourceIndices: [0] };
const NOTE: TTSQueueItem = { text: 'Skipped footnote.', cfi: 'epubcfi(/6/4!/4/4/1:0)', sourceIndices: [1], isSkipped: true };
const SECOND: TTSQueueItem = { text: 'Second sentence.', cfi: 'epubcfi(/6/4!/4/6/1:0)', sourceIndices: [2] };

function makeGesture(items: TTSQueueItem[], index: number) {
    const ctx = new FakeEngineContext();
    const queue = new QueueModel();
    queue.setQueue(items, index, 0);
    const backend = new FakePlaybackBackend({ onStart: () => {}, onEnd: () => {}, onError: () => {}, onTimeUpdate: () => {}, onDownloadProgress: () => {} });
    const gesture = new DragnetGesture({
        queue,
        annotations: ctx.annotations,
        backend: () => backend,
        getBookId: () => 'book-1',
    });
    return { ctx, gesture };
}

describe('DragnetGesture', () => {
    describe('regression: capture includes sentences the listener never heard', () => {
        it('captures the first sentence after the title announcement', async () => {
            const { ctx, gesture } = makeGesture([PREROLL, FIRST], 1);
            await gesture.captureNow();

            expect(ctx.addedAnnotations).toHaveLength(1);
            expect(ctx.addedAnnotations[0]).toMatchObject({ text: FIRST.text, cfiRange: FIRST.cfi });
        });

        it('pairs the current sentence with the previous SPOKEN one', async () => {
            const { ctx, gesture } = makeGesture([FIRST, NOTE, SECOND], 2);
            await gesture.captureNow();

            expect(ctx.addedAnnotations[0]?.text).toBe('First sentence. Second sentence.');
        });
    });
});
