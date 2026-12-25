/**
 * What the user sees while listening: the real controller and stores on the
 * simulated engine. The rig checks throughout that the screen matches the sound.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { AppRig } from './appRig';
import { SPEECH_ENGINES, makeSimBook, type SpeechEngineName } from './index';

const engines = Object.keys(SPEECH_ENGINES) as SpeechEngineName[];
let app: AppRig;

afterEach(() => { app?.dispose(); });

const chapter = (book: string, n: number) => Array.from({ length: 4 }, (_, i) => `Book ${book} chapter ${n} sentence ${i + 1}.`);
const hearing = (text: string) => () => app.rig.audible === text;

describe.each(engines)('the player on a %s speech engine', (speech) => {
    it('shows what is heard through play, pause and resume', async () => {
        app = await AppRig.create({ speech });
        await app.openBook('A');
        await app.openChapter('A-ch1.xhtml', false);
        expect(app.screen).toMatchObject({ button: 'play', sentence: null, queue: chapter('A', 1) });
        await app.pressButton();
        await app.rig.until('sentence 2', hearing('Book A chapter 1 sentence 2.'));
        expect(app.screen).toMatchObject({ button: 'pause', sentence: 'Book A chapter 1 sentence 2.' });
        await app.pressButton();
        await app.rig.advance(1_000);
        expect(app.rig.audible).toBeNull();
        expect(app.screen).toMatchObject({ button: 'play', status: 'paused', sentence: 'Book A chapter 1 sentence 2.' });
        await app.pressButton();
        await app.rig.until('chapter 2', hearing('Book A chapter 2 sentence 1.'));
        expect(app.rig.heard).toEqual(chapter('A', 1));
        expect(app.toasts).toEqual([]);
        await app.close();
    });

    it('opens another book while audio plays', async () => {
        app = await AppRig.create({ speech });
        await app.openBook('A');
        await app.openChapter('A-ch1.xhtml');
        await app.rig.until('sentence 3', hearing('Book A chapter 1 sentence 3.'));
        await app.openBook('B');
        await app.openChapter('B-ch1.xhtml', false);
        await app.rig.advance(1_000);
        expect(app.rig.audible).toBeNull();
        expect(app.screen).toMatchObject({ button: 'play', queue: chapter('B', 1) });
        await app.pressButton();
        await app.rig.until('book B', hearing('Book B chapter 1 sentence 1.'));
        await app.openBook('A');
        await app.pressButton();
        await app.rig.until('book A where it was left', hearing('Book A chapter 1 sentence 3.'));
        await app.close();
    });

    it('applies speed and voice changes while playing and while paused', async () => {
        app = await AppRig.create({ speech });
        await app.openBook('A');
        await app.openChapter('A-ch1.xhtml');
        await app.rig.until('sentence 2', hearing('Book A chapter 1 sentence 2.'));
        await app.change('the voice twice', (s) => { s.setVoiceId('Sim English'); s.setVoiceId('Sim British'); });
        await app.change('the speed', (s) => s.setRate(2));
        await app.rig.until('sentence 3', hearing('Book A chapter 1 sentence 3.'));
        expect(app.rig.speech.records.at(-1)).toMatchObject({ voice: 'Sim British', rate: 2 });
        await app.pressButton();
        await app.change('voice and speed', (s) => { s.setVoiceId('Sim English'); s.setRate(1.5); });
        await app.rig.advance(1_000);
        expect(app.rig.audible).toBeNull();
        await app.pressButton();
        await app.rig.until('sentence 4', hearing('Book A chapter 1 sentence 4.'));
        expect(app.rig.speech.records.at(-1)).toMatchObject({ voice: 'Sim English', rate: 1.5 });
        expect(app.rig.heard).toEqual(chapter('A', 1).slice(0, 3));
        await app.close();
    });

    it('settings changed before the engine has booted are the ones it starts with', async () => {
        app = await AppRig.create({ speech, bootMs: 2_000 });
        await app.openBook('A');
        await app.change('voice and speed', (s) => { s.setVoiceId('Sim British'); s.setRate(1.5); });
        await app.openChapter('A-ch1.xhtml');
        await app.rig.until('sentence 1', hearing('Book A chapter 1 sentence 1.'));
        await app.rig.advance(500);
        expect(app.rig.speech.records.at(-1)).toMatchObject({ voice: 'Sim British', rate: 1.5 });
        expect(app.screen.voices).toEqual(['Sim English', 'Sim British', 'Sim Mandarin']);
        await app.close();
    });

    it('switches voice with the language of the book and back', async () => {
        app = await AppRig.create({ speech, books: [makeSimBook('A'), { ...makeSimBook('B'), language: 'zh' }] });
        await app.openBook('A');
        await app.change('the voice', (s) => s.setVoiceId('Sim British'));
        await app.openChapter('A-ch1.xhtml');
        await app.rig.until('book A', hearing('Book A chapter 1 sentence 2.'));
        await app.openBook('B');
        await app.openChapter('B-ch1.xhtml');
        await app.rig.until('book B', hearing('Book B chapter 1 sentence 2.'));
        expect([app.heardVoice, app.screen.voice]).toEqual(['Sim Mandarin', 'Sim Mandarin']);
        await app.openBook('A');
        await app.openChapter('A-ch2.xhtml');
        await app.rig.until('book A again', hearing('Book A chapter 2 sentence 2.'));
        expect([app.heardVoice, app.screen.voice]).toEqual(['Sim British', 'Sim British']);
        await app.close();
    });

    it('a failure shows one toast, and the next play works', async () => {
        app = await AppRig.create({ speech });
        await app.openBook('A');
        await app.openChapter('A-ch1.xhtml', false);
        // The second refusal is the one replay the engine grants itself.
        app.rig.speech.inject({ kind: 'refuse', code: 'synthesis-failed' });
        app.rig.speech.inject({ kind: 'refuse', code: 'synthesis-failed' });
        await app.pressButton();
        await app.rig.advance(2_000);
        expect(app.toasts).toHaveLength(1);
        expect(app.screen).toMatchObject({ button: 'play', status: 'stopped' });
        await app.pressButton();
        await app.rig.until('sentence 1', hearing('Book A chapter 1 sentence 1.'));
        expect(app.toasts).toHaveLength(1);
        await app.close();
    });

    it('reads on after the reader is opened again on the same book', async () => {
        app = await AppRig.create({ speech });
        await app.openBook('A');
        await app.openChapter('A-ch1.xhtml');
        await app.rig.until('sentence 2', hearing('Book A chapter 1 sentence 2.'));
        await app.openBook('A');
        await app.rig.until('chapter 2', hearing('Book A chapter 2 sentence 1.'));
        expect(app.rig.begun.slice(0, 4)).toEqual(chapter('A', 1));
        await app.close();
    });

    it('settles on the provider picked last', async () => {
        app = await AppRig.create({ speech });
        await app.openBook('A');
        await app.openChapter('A-ch1.xhtml');
        await app.rig.until('sentence 2', hearing('Book A chapter 1 sentence 2.'));
        await app.change('the provider and back', (s) => { s.setProviderId('openai'); s.setProviderId('webspeech'); });
        await app.rig.advance(2_000);
        expect(app.screen).toMatchObject({ button: 'play', voices: ['Sim English', 'Sim British', 'Sim Mandarin'] });
        await app.pressButton();
        await app.rig.until('sentence 3', hearing('Book A chapter 1 sentence 3.'));
        await app.close();
    });

    it('offers Play when the book is finished', async () => {
        app = await AppRig.create({ speech, books: [makeSimBook('A', { sections: 1 })] });
        await app.openBook('A');
        await app.openChapter('A-ch1.xhtml');
        await app.rig.until('the end', () => app.screen.status === 'completed');
        await app.rig.advance(5_000);
        expect(app.screen.button).toBe('play');
        await app.pressButton();
        await app.rig.until('sound again', () => app.rig.audible !== null);
        expect(app.screen.button).toBe('pause');
        await app.close();
    });

    it('keeps speaking with Default after the reader is opened again', async () => {
        app = await AppRig.create({ speech });
        await app.openBook('A');
        await app.change('the voice to Default', (s) => s.setVoiceId(''));
        await app.openBook('A');
        await app.openChapter('A-ch1.xhtml');
        await app.rig.until('sentence 1', hearing('Book A chapter 1 sentence 1.'));
        expect(app.screen.voice).toBeNull();
        expect(app.settings.profiles['en'].voiceId).toBe('');
        await app.close();
    });
});
