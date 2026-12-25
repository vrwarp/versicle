/**
 * Changing settings while listening: speed, voice, provider, language,
 * pronunciation rules, announcements and voice previews, each in the states a
 * listener can be in.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TtsRig, makeSimBook, type SpeechEngineName } from './index';

const engines: SpeechEngineName[] = ['polite', 'lateCancelEnd', 'silent', 'strictPaused'];
let rig: TtsRig;

afterEach(() => { rig?.dispose(); });

const sentence = (n: number) => `Book A chapter 1 sentence ${n}.`;
const chapter = [1, 2, 3, 4].map(sentence);
const BRITISH = 'Sim British';

async function start(speech: SpeechEngineName): Promise<TtsRig> {
    rig = await TtsRig.create({ speech });
    await rig.open('A');
    await rig.loadChapter(0, false);
    return rig;
}

/** Play until sentence `n` has been audible for `intoMs`. */
async function listenTo(n: number, intoMs: number): Promise<void> {
    await rig.play();
    await rig.until(`sentence ${n}`, () => rig.audible === sentence(n));
    await rig.advance(intoMs);
}

const nextChapter = () => rig.until('chapter 2', () => rig.audible === 'Book A chapter 2 sentence 1.');
const lastRecord = () => rig.speech.records[rig.speech.records.length - 1];

describe.each(engines)('changing settings on a %s speech engine', (speech) => {
    it.each([['start', 0], ['middle', 600], ['end', 1_400]] as const)(
        'a new speed and voice at the %s of a sentence restart only that sentence', async (_where, intoMs) => {
            await start(speech);
            await listenTo(2, intoMs);
            const before = rig.speech.records.length;
            await rig.setSpeed(2);
            await rig.setVoice(BRITISH);
            await nextChapter();
            const after = rig.speech.records.slice(before);
            expect(after.every((r) => r.rate === 2)).toBe(true);
            expect(lastRecord().voice).toBe(BRITISH);
            expect(rig.heard).toEqual(chapter);
            await rig.close();
        });

    it('a slider dragged through ten speeds restarts the sentence once', async () => {
        await start(speech);
        await listenTo(2, 600);
        const before = rig.speech.records.length;
        for (let step = 1; step <= 10; step++) void rig.setSpeed(1 + step / 10);
        await rig.advance(200);
        expect(rig.speech.records.slice(before).map((r) => [r.text, r.rate])).toEqual([[sentence(2), 2]]);
        await nextChapter();
        expect(rig.heard).toEqual(chapter);
        await rig.close();
    });

    it.each(['stopped', 'paused', 'completed'] as const)('makes no sound when %s', async (state) => {
        await start(speech);
        if (state === 'paused') {
            await listenTo(2, 600);
            await rig.pause();
        } else if (state === 'completed') {
            await rig.loadChapter(2);
            await rig.until('the book to end', () => rig.status === 'completed');
        }
        const before = rig.speech.records.length;
        await rig.setSpeed(1.5);
        await rig.setVoice(BRITISH);
        rig.host.ctx.lexiconRules = [{ id: 'r', original: 'sentence', replacement: 'line', created: 0 }];
        rig.host.ctx.emitLexiconChange();
        rig.host.ctx.bookLanguages.A = 'zh';
        rig.host.ctx.emitBookChange();
        await rig.advance(10_000);
        expect(rig.speech.records).toHaveLength(before);
        expect(rig.status).toBe(state);
        await rig.close();
    });

    it('uses the new speed and voice on resuming from pause', async () => {
        await start(speech);
        await listenTo(2, 600);
        await rig.pause();
        await rig.setSpeed(1.5);
        await rig.setVoice(BRITISH);
        await rig.play();
        await rig.until('sound', () => rig.audible !== null);
        expect([lastRecord().text, lastRecord().rate, lastRecord().voice]).toEqual([sentence(2), 1.5, BRITISH]);
        await rig.close();
    });

    it('applies an edited pronunciation rule from the next sentence', async () => {
        await start(speech);
        await listenTo(1, 600);
        rig.host.ctx.lexiconRules = [{ id: 'r', original: 'sentence', replacement: 'line', created: 0 }];
        rig.host.ctx.emitLexiconChange();
        expect(rig.audible).toBe(sentence(1));
        await rig.advance(3_000);
        expect(rig.audible).toContain('line 2');
        await rig.close();
    });

    it.each(['playing', 'paused'] as const)('changing provider while %s falls silent and keeps the place', async (state) => {
        await start(speech);
        await listenTo(2, 600);
        if (state === 'paused') await rig.pause();
        await rig.engine.setProviderById('local');
        await rig.advance(5_000);
        expect([rig.audible, rig.status]).toEqual([null, 'stopped']);
        await rig.play();
        await nextChapter();
        expect(rig.heard).toEqual(chapter);
        await rig.close();
    });

    it.each(['paused', 'completed'] as const)('a voice preview while %s leaves it %s', async (state) => {
        await start(speech);
        if (state === 'paused') {
            await listenTo(2, 600);
            await rig.pause();
        } else {
            await rig.loadChapter(2);
            await rig.until('the book to end', () => rig.status === 'completed');
        }
        const place = rig.current;
        await rig.preview('A short sample.');
        await rig.advance(200);
        // A second sample cuts the first; the state to return to is still the original one.
        await rig.preview('Another sample.');
        await rig.until('the sample to finish', () => rig.status !== 'playing' && rig.status !== 'loading');
        await rig.advance(5_000);
        expect([rig.status, rig.current, rig.audible]).toEqual([state, place, null]);
        await rig.close();
    });
});

describe('regression: a rule edited while the rules are being read', () => {
    it('is used from the next sentence', async () => {
        rig = await TtsRig.create({ books: [makeSimBook('A')] });
        const { ctx } = rig.host;
        const read = ctx.lexicon.getCompiled;
        // Reading the rules takes a moment in the app (IndexedDB).
        ctx.lexicon.getCompiled = async (bookId, language) => {
            const compiled = await read(bookId, language);
            await new Promise((resolve) => { setTimeout(resolve, 200); });
            return compiled;
        };
        await rig.open('A');
        await rig.loadChapter(0, false);
        await rig.play();
        await rig.advance(50);
        ctx.lexiconRules = [{ id: 'r', original: 'sentence', replacement: 'line', created: 0 }];
        ctx.emitLexiconChange();
        await rig.until('sentence 2', () => rig.audible?.endsWith('2.') === true);
        expect(rig.audible).toContain('line 2');
        await rig.close();
    });
});
