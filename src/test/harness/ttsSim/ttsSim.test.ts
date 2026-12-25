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
