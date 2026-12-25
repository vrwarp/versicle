/**
 * The simulator's own suite: the core listening scenarios, each run against
 * every speech-engine behaviour the simulator knows.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SPEECH_ENGINES, TtsRig, makeSimBook, type SpeechEngineName } from './index';

const engines = Object.keys(SPEECH_ENGINES) as SpeechEngineName[];
let rig: TtsRig;

afterEach(() => { rig?.dispose(); });

const chapter = (n: number, sentences = 4) => Array.from({ length: sentences }, (_, i) => `Book A chapter ${n} sentence ${i + 1}.`);

describe.each(engines)('listening on a %s speech engine', (speech) => {
    it('reads a whole book, every sentence once, in order', async () => {
        rig = await TtsRig.create({ speech, books: [makeSimBook('A', { sections: 3, sentences: 4 })] });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual([...chapter(1), ...chapter(2), ...chapter(3)]);
        await rig.close();
    });

    it('pauses mid-sentence and picks the same sentence up again', async () => {
        rig = await TtsRig.create({ speech });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 2', () => rig.audible === 'Book A chapter 1 sentence 2.');
        await rig.advance(500);
        await rig.pause();
        await rig.advance(60_000);
        expect(rig.audible).toBeNull();
        await rig.play();
        await rig.until('chapter 2', () => rig.audible === 'Book A chapter 2 sentence 1.');
        expect(rig.heard).toEqual(chapter(1));
        await rig.close();
    });

    it.each<[string, (rig: TtsRig) => Promise<void>]>([
        ['at once', async () => {}],
        ['after a pause', (rig) => rig.pause()],
        ['after a stop', (rig) => rig.stop()],
        ['after a voice preview', async (rig) => {
            await rig.preview('Hello.');
            await rig.until('the preview to end', () => rig.status === 'completed');
        }],
    ])('reads the last chapter again when Play is pressed %s at the end of the book', async (_, first) => {
        rig = await TtsRig.create({ speech });
        await rig.open('A');
        await rig.loadChapter(2);
        await rig.until('the end', () => rig.status === 'completed');
        await first(rig);
        const before = rig.begun.length;
        await rig.play();
        await rig.until('the end again', () => rig.status === 'completed');
        expect(rig.begun.slice(before)).toEqual([1, 2, 3, 4].map((n) => `Book A chapter 3 sentence ${n}.`));
        await rig.close();
    });

    it('plays from the sentence picked after the end, and stays stopped when paused', async () => {
        rig = await TtsRig.create({ speech });
        await rig.open('A');
        await rig.loadChapter(2);
        await rig.until('the end', () => rig.status === 'completed');
        await rig.prev();
        await rig.until('sentence 3', () => rig.audible === 'Book A chapter 3 sentence 3.');
        await rig.stop();
        await rig.pause();
        expect(rig.status).toBe('stopped');
        await rig.play();
        await rig.until('sentence 3 again', () => rig.audible === 'Book A chapter 3 sentence 3.');
        await rig.close();
    });

    it('skips forward without losing or repeating a sentence', async () => {
        rig = await TtsRig.create({ speech });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.advance(700);
        await rig.next();
        await rig.until('chapter 2', () => rig.audible === 'Book A chapter 2 sentence 1.');
        expect(rig.heard).toEqual(chapter(1).slice(1));
        await rig.close();
    });
});
