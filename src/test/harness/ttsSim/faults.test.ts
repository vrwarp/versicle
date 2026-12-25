/**
 * The fault matrix for the local speech engine: every way it can break, at
 * every place in a book, followed by everything a listener might do about it.
 *
 * The expected outcome is the same everywhere and is stated once, in
 * {@link expectToldOnceAndSilent} and {@link REACTIONS}: the listener is told
 * once, nothing keeps talking, and the next command works.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SPEECH_ENGINES, TtsRig, makeSimBook, type SpeechEngineName } from './index';
import type { SpeechFault } from './webSpeech';

let rig: TtsRig;

afterEach(() => { rig?.dispose(); });

const CHAPTERS = 2;
const SENTENCES = 3;
const books = [makeSimBook('A', { sections: CHAPTERS, sentences: SENTENCES }), makeSimBook('B', { sections: 1, sentences: 2 })];
const [bookA, bookB] = books.map((book) => book.sections.flatMap((section) => section.sentences));

const FAULTS: Record<string, SpeechFault> = {
    'refuses to start': { kind: 'refuse', code: 'synthesis-failed' },
    'dies at once': { kind: 'die', code: 'audio-hardware', afterWords: 0 },
    'dies after 2 words': { kind: 'die', code: 'network', afterWords: 2 },
    'goes silent after 2 words': { kind: 'stall', afterWords: 2 },
    // Chrome shares one speech engine between all tabs and extensions.
    'is interrupted by another app': { kind: 'die', code: 'interrupted', afterWords: 2 },
};

/** Where it happens, as an index into the sentences of book A. */
const PLACES: Record<string, number> = {
    'the first sentence': 0,
    'a sentence in the middle': 1,
    'the last sentence of a chapter': SENTENCES - 1,
    'the last sentence of the book': bookA.length - 1,
};

/**
 * What the listener does next, and the sentences that are then read to the
 * end. `at` is the index of the sentence that failed.
 */
const REACTIONS: Record<string, { act: () => Promise<void>; thenHears: (at: number) => string[] }> = {
    'does nothing': { act: () => rig.advance(60_000), thenHears: () => [] },
    'presses play': { act: () => rig.play(), thenHears: (at) => bookA.slice(at) },
    'pauses, then plays': {
        act: async () => { await rig.pause(); await rig.advance(1_000); await rig.play(); },
        thenHears: (at) => bookA.slice(at),
    },
    'stops, then plays': {
        act: async () => { await rig.stop(); await rig.advance(1_000); await rig.play(); },
        thenHears: (at) => bookA.slice(at),
    },
    'skips forward': {
        act: () => rig.next(),
        // Skipping past the last sentence of a chapter stops, fault or no fault.
        thenHears: (at) => (at % SENTENCES === SENTENCES - 1 ? [] : bookA.slice(at + 1)),
    },
    'skips to the next chapter': {
        act: () => rig.nextChapter(),
        thenHears: (at) => (at < SENTENCES ? bookA.slice(SENTENCES) : []),
    },
    'opens another book': {
        act: async () => { await rig.open('B'); await rig.loadChapter(0); },
        thenHears: () => bookB,
    },
};

async function startReading(speech: SpeechEngineName = 'polite'): Promise<void> {
    rig = await TtsRig.create({ speech, books });
    await rig.open('A');
}

/** Read book A up to the sentence at `at`, which then meets `fault`. */
async function readUntilFault(fault: SpeechFault, at: number): Promise<void> {
    if (at === 0) rig.speech.inject(fault);
    await rig.loadChapter(0);
    if (at > 0) {
        await rig.until('the sentence before the fault', () => rig.audible === bookA[at - 1]);
        rig.speech.inject(fault);
    }
    await rig.until('the fault', () => ['failed', 'stalled'].includes(rig.speech.records.at(-1)?.outcome ?? ''));
}

function expectToldOnceAndSilent(): void {
    expect(rig.errors).toHaveLength(1);
    expect(rig.status).toBe('stopped');
    expect(rig.audible).toBeNull();
}

/** Let playback run out, then compare what was heard since `from`. */
async function expectToHear(from: number, expected: string[]): Promise<void> {
    await rig.until('playback to run out', () => rig.status === 'completed' || rig.status === 'stopped');
    expect(rig.heard.slice(from)).toEqual(expected);
}

describe.each(Object.entries(FAULTS))('a voice that %s', (_, fault) => {
    describe.each(Object.entries(PLACES))('on %s', (__, at) => {
        it.each(Object.entries(REACTIONS))('is reported once; the listener %s', async (___, { act, thenHears }) => {
            await startReading();
            await readUntilFault(fault, at);
            await rig.until('the listener to be told', () => rig.errors.length > 0);
            expectToldOnceAndSilent();
            expect(rig.heard).toEqual(bookA.slice(0, at));

            await act();
            await expectToHear(at, thenHears(at));
            expect(rig.errors).toHaveLength(1);
            await rig.close();
        });
    });

    it('during a preview is reported once and leaves the book playable', async () => {
        await startReading();
        await rig.loadChapter(0, false);
        rig.speech.inject(fault);
        await rig.preview('This is how the voice sounds.');
        await rig.until('the listener to be told', () => rig.errors.length > 0);
        expectToldOnceAndSilent();
        await rig.play();
        await expectToHear(0, bookA);
        await rig.close();
    });
});

describe.each(Object.keys(SPEECH_ENGINES) as SpeechEngineName[])('a voice that goes silent on a %s speech engine', (speech) => {
    // Until the listener is told, the button still reads Pause, and a bare 'play'
    // is what headsets repeat, so the engine ignores it: pausing first is the way.
    const beforeBeingTold = Object.entries(REACTIONS).filter(([name]) => name !== 'does nothing' && name !== 'presses play');
    it.each(beforeBeingTold)(
        'obeys the listener who %s before being told', async (_, { act, thenHears }) => {
            await startReading(speech);
            await readUntilFault({ kind: 'stall', afterWords: 1 }, 1);
            await rig.advance(2_000);
            await act();
            await expectToHear(1, thenHears(1));
            expect(rig.errors).toEqual([]);
            await rig.close();
        });
});

describe('a healthy voice is never taken for a silent one', () => {
    it.each([true, false])('when it speaks at a third of normal speed (boundary events: %s)', async (boundaries) => {
        const words = 'the quick brown fox jumps over the lazy dog and '.repeat(8).trim();
        const speech = { ...SPEECH_ENGINES.polite, msPerWord: 1_000, boundaries };
        rig = await TtsRig.create({ speech, books: [{ id: 'A', title: 'Slow', sections: [{ id: 'a', sentences: [words] }] }] });
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('the book to end', () => rig.status === 'completed' || rig.errors.length > 0, 300_000);
        expect(rig.errors).toEqual([]);
        expect(rig.heard).toEqual([words]);
        await rig.close();
    });

    it('when it is paused for an hour', async () => {
        await startReading();
        await rig.loadChapter(0);
        await rig.advance(700);
        await rig.pause();
        await rig.advance(3_600_000);
        expect(rig.status).toBe('paused');
        await rig.play();
        await expectToHear(0, bookA);
        expect(rig.errors).toEqual([]);
        await rig.close();
    });
});

describe('a voice list that arrives late or never', () => {
    it.each([
        ['late', 5_000],
        ['never', 2_000_000_000],
    ])('%s still reads the book, every sentence once', async (_, voicesAfterMs) => {
        rig = await TtsRig.create({ speech: { ...SPEECH_ENGINES.polite, voicesAfterMs }, books });
        await rig.open('A');
        await rig.loadChapter(0);
        await expectToHear(0, bookA);
        expect(rig.errors).toEqual([]);
        await rig.close();
    });
});
