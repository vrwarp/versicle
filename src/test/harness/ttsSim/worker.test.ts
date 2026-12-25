/**
 * The core listening scenarios with the engine behind the worker boundary, and
 * the ones only that boundary can get wrong.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SPEECH_ENGINES, makeSimBook, type SpeechEngineName, type TtsRig } from './index';
import { createWorkerRig } from './workerRig';

const engines = Object.keys(SPEECH_ENGINES) as SpeechEngineName[];
let rig: TtsRig;

afterEach(() => { rig?.dispose(); });

const chapter = (n: number, book = 'A') => Array.from({ length: 4 }, (_, i) => `Book ${book} chapter ${n} sentence ${i + 1}.`);

describe.each(engines)('listening through the worker on a %s speech engine', (speech) => {
    it('reads a whole book, every sentence once, in order', async () => {
        rig = await createWorkerRig({ speech, books: [makeSimBook('A')] });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual([...chapter(1), ...chapter(2), ...chapter(3)]);
        await rig.close();
    });

    it('pauses mid-sentence and picks the same sentence up again', async () => {
        rig = await createWorkerRig({ speech });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 2', () => rig.audible === chapter(1)[1]);
        await rig.advance(500);
        await rig.pause();
        await rig.advance(60_000);
        expect(rig.audible).toBeNull();
        await rig.play();
        await rig.until('chapter 2', () => rig.audible === chapter(2)[0]);
        expect(rig.heard).toEqual(chapter(1));
        await rig.close();
    });

    it('skips forward without losing or repeating a sentence', async () => {
        rig = await createWorkerRig({ speech });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.advance(700);
        await rig.seek(1); // next() does not cross the boundary; the app skips this way
        await rig.until('chapter 2', () => rig.audible === chapter(2)[0]);
        expect(rig.heard).toEqual(chapter(1).slice(1));
        await rig.close();
    });

    it('reads only the last of two books opened back to back', async () => {
        rig = await createWorkerRig({ speech });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 2', () => rig.audible === chapter(1)[1]);
        // One gesture, no time in between: the messages are all under way together.
        rig.engine.setBookId('B');
        rig.engine.setBookId('A');
        rig.engine.setBookId('B');
        void rig.engine.loadSection(1);
        await rig.until('book B chapter 3', () => rig.audible === chapter(3, 'B')[0]);
        expect(rig.heard).toEqual([chapter(1)[0], ...chapter(2, 'B')]);
        await rig.close();
    });

    it('stays silent when stop overtakes the start of a sentence', async () => {
        rig = await createWorkerRig({ speech });
        await rig.open('A');
        void rig.engine.loadSection(0);
        void rig.engine.stop();
        await rig.advance(5_000);
        expect(rig.audible).toBeNull();
        expect(rig.status).toBe('stopped');
        await rig.close();
    });

    it('ends up playing after pause and play in one breath', async () => {
        rig = await createWorkerRig({ speech });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 2', () => rig.audible === chapter(1)[1]);
        void rig.engine.pause();
        void rig.engine.play();
        await rig.until('chapter 2', () => rig.audible === chapter(2)[0]);
        expect(rig.heard).toEqual(chapter(1));
        await rig.close();
    });
});

describe.each(engines)('a slow worker boundary on a %s speech engine', (speech) => {
    it('reads on in order, every sentence once', async () => {
        rig = await createWorkerRig({ speech, hopMs: 15 });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('chapter 2', () => rig.audible === chapter(2)[0]);
        expect(rig.heard).toEqual(chapter(1));
        await rig.close();
    });

    it('skips one sentence, not two, when the skip crosses the end of the sentence', async () => {
        rig = await createWorkerRig({ speech, hopMs: 15 });
        await rig.open('A');
        await rig.loadChapter(0);
        const [first, second, third, fourth] = chapter(1);
        await rig.until('sentence 1', () => rig.audible === first);
        const startedAt = rig.speech.records.at(-1)?.startedAt ?? 0;
        // Six words of 300 ms: the skip is on its way when the end is reported.
        await rig.advance(startedAt + 6 * 300 - 10 - rig.clock.now);
        void rig.engine.seek(1);
        await rig.until('chapter 2', () => rig.audible === chapter(2)[0]);
        expect(rig.heard).toEqual([first, second, third, fourth]);
        await rig.close();
    });
});

describe('across the worker boundary', () => {
    it('carries out what was asked before the worker was ready, in order', async () => {
        rig = await createWorkerRig({
            bootMs: 2_000,
            beforeReady: (engine) => {
                engine.setBookId('A');
                void engine.loadSection(0, false);
                void engine.jumpTo(2);
                void engine.play();
            },
        });
        await rig.until('chapter 2', () => rig.audible === chapter(2)[0]);
        expect(rig.heard).toEqual(chapter(1).slice(2));
        await rig.close();
    });

    it('always hands subscribers a queue, though the worker sends it only when it changes', async () => {
        rig = await createWorkerRig();
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 3', () => rig.audible === chapter(1)[2]);
        expect(rig.snapshots.every((snapshot) => snapshot.queue !== undefined)).toBe(true);
        const queues = new Set(rig.snapshots.filter((s) => s.queue?.length).map((s) => s.queue));
        expect(queues.size).toBe(1);
        await rig.close();
    });

    it('stops telling a listener that unsubscribed, and only that one', async () => {
        rig = await createWorkerRig();
        let told = 0;
        const unsubscribe = rig.engine.subscribe(() => { told++; });
        await rig.open('A');
        await rig.loadChapter(0);
        unsubscribe();
        const before = told;
        await rig.until('sentence 2', () => rig.audible === chapter(1)[1]);
        expect(before).toBeGreaterThan(0);
        expect(told).toBe(before);
        await rig.close();
    });

    it('takes lock-screen buttons to the engine', async () => {
        rig = await createWorkerRig();
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 1', () => rig.audible === chapter(1)[0]);
        rig.media.press('next');
        await rig.until('sentence 2', () => rig.audible === chapter(1)[1]);
        rig.media.press('pause');
        await rig.advance(500);
        expect(rig.audible).toBeNull();
        expect(rig.media.playbackState).toBe('paused');
        await rig.close();
    });

    it('resumes in a new session where the last one stopped', async () => {
        rig = await createWorkerRig();
        await rig.open('A');
        await rig.loadChapter(1);
        await rig.until('sentence 3', () => rig.audible === chapter(2)[2]);
        await rig.pause();
        const { store } = rig.host;
        await rig.close();
        rig = await createWorkerRig({ store });
        await rig.open('A');
        await rig.play();
        await rig.until('chapter 3', () => rig.audible === chapter(3)[0]);
        expect(rig.heard).toEqual(chapter(2).slice(2));
        await rig.close();
    });

    it('does not blame the next sentence for an error that crossed a skip on the way', async () => {
        rig = await createWorkerRig({ hopMs: 15 });
        rig.speech.inject({ kind: 'die', code: 'synthesis-failed', afterWords: 3 });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 1', () => rig.audible === chapter(1)[0]);
        const startedAt = rig.speech.records.at(-1)?.startedAt ?? 0;
        // The skip is on its way when the device fails, so the news of the
        // failure reaches the engine once sentence 2 has been asked for.
        await rig.advance(startedAt + 3 * 300 - 10 - rig.clock.now);
        void rig.engine.seek(1);
        await rig.until('sentence 3', () => rig.audible === chapter(1)[2]);
        expect(rig.heard).toEqual([chapter(1)[1]]);
        expect(rig.errors).toEqual([]);
        await rig.close();
    });
});
