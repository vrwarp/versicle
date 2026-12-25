/**
 * Audio bookmarks (pause then play, or the lock-screen button): the note covers
 * the sentences the listener just heard.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TtsRig } from './index';

const line = (book: string, chapter: number, sentence: number) => `Book ${book} chapter ${chapter} sentence ${sentence}.`;

let live: TtsRig | null = null;
afterEach(() => { live?.dispose(); live = null; });

async function playing(): Promise<TtsRig> {
    const rig = (live = await TtsRig.create());
    await rig.open('A');
    await rig.loadChapter(0);
    return rig;
}

const reach = (rig: TtsRig, text: string) => rig.until(`to hear ${text}`, () => rig.audible === text);
const notes = (rig: TtsRig) => rig.host.ctx.addedAnnotations.map((note) => note.text);

async function pausePlay(rig: TtsRig): Promise<void> {
    await rig.pause();
    await rig.advance(1_000);
    await rig.play();
}

describe('TTS simulator: audio bookmarks', () => {
    it('covers only the first sentence at the start of a book', async () => {
        const rig = await playing();
        await reach(rig, line('A', 1, 1));
        await pausePlay(rig);
        expect(notes(rig)).toEqual([line('A', 1, 1)]);
        await rig.close();
    });

    it('takes nothing from the previous chapter just after a chapter change', async () => {
        const rig = await playing();
        await reach(rig, line('A', 2, 1));
        await pausePlay(rig);
        expect(notes(rig)).toEqual([line('A', 2, 1)]);
        await rig.close();
    });

    it('covers the previous and current sentence, again on a second gesture', async () => {
        const rig = await playing();
        await reach(rig, line('A', 1, 3));
        await pausePlay(rig);
        await rig.advance(100);
        await pausePlay(rig);
        const pair = `${line('A', 1, 2)} ${line('A', 1, 3)}`;
        expect(notes(rig)).toEqual([pair, pair]);
        await rig.close();
    });

    it('writes no note when the book was switched in between', async () => {
        const rig = await playing();
        await reach(rig, line('A', 1, 2));
        await rig.pause();
        await rig.open('B');
        await rig.loadChapter(0);
        expect(notes(rig)).toEqual([]);
        await rig.close();
    });

    it('the lock-screen button during a preview notes the book, not the sample', async () => {
        const rig = await playing();
        await reach(rig, line('A', 1, 2));
        await rig.preview('A voice sample.');
        rig.media.press('bookmark');
        await rig.advance(2_000);
        expect(notes(rig)).toEqual([`${line('A', 1, 1)} ${line('A', 1, 2)}`]);
        await rig.close();
    });

    it('the lock-screen button pressed twice writes the same note twice', async () => {
        const rig = await playing();
        await reach(rig, line('A', 1, 2));
        rig.media.press('bookmark');
        rig.media.press('bookmark');
        await rig.advance(100);
        const pair = `${line('A', 1, 1)} ${line('A', 1, 2)}`;
        expect(notes(rig)).toEqual([pair, pair]);
        await rig.close();
    });

    it.each([
        ['a skip', (rig: TtsRig) => rig.next()],
        ['a lock-screen scrub', async (rig: TtsRig) => { rig.media.scrub(3); await rig.advance(1_000); }],
    ])('covers the place reached after %s', async (_name, move) => {
        const rig = await playing();
        await reach(rig, line('A', 1, 1));
        await move(rig);
        await reach(rig, line('A', 1, 2));
        await pausePlay(rig);
        expect(notes(rig)).toEqual([`${line('A', 1, 1)} ${line('A', 1, 2)}`]);
        await rig.close();
    });

    describe('regression: a note after a tap or scrub took in an unheard sentence', () => {
        it.each([
            ['taps a later sentence', (rig: TtsRig) => rig.jumpTo(3)],
            ['scrubs to a later sentence', async (rig: TtsRig) => { rig.media.scrub(6); await rig.advance(1_000); }],
        ])('covers only the sentence reached when the listener %s', async (_name, move) => {
            const rig = await playing();
            await reach(rig, line('A', 1, 1));
            await move(rig);
            await reach(rig, line('A', 1, 4));
            await pausePlay(rig);
            expect(notes(rig)).toEqual([line('A', 1, 4)]);
            await rig.close();
        });
    });

    // Moving starts the audio again by itself, so the pause was not a gesture yet.
    it.each([
        ['skips forward', (rig: TtsRig) => rig.next()],
        ['skips back', (rig: TtsRig) => rig.prev()],
        ['taps another sentence', (rig: TtsRig) => rig.jumpTo(3)],
    ])('writes no note when a paused listener %s', async (_name, move) => {
        const rig = await playing();
        await reach(rig, line('A', 1, 2));
        await rig.pause();
        await move(rig);
        await rig.advance(500);
        expect(rig.audible).not.toBeNull();
        expect(notes(rig)).toEqual([]);
        await rig.close();
    });
});
