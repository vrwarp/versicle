/**
 * Listening through a cloud voice: the real providers, audio player and engine
 * against a simulated synthesis server and audio element.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOUD_NAMES, CloudSession, type CloudFault } from './cloudServer';
import { makeSimBook, type TtsRig } from './index';

let session: CloudSession;

beforeEach(() => {
    // Failing requests are reported on the console, which is not the subject here.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    session?.dispose();
    vi.restoreAllMocks();
});

const sentence = (n: number, chapter = 1) => `Book A chapter ${chapter} sentence ${n}.`;
const chapter = (n: number) => [1, 2, 3, 4].map((i) => sentence(i, n));
const oneChapter = { books: [makeSimBook('A', { sections: 1, sentences: 4 })] };

describe.each(CLOUD_NAMES)('listening through %s', (cloud) => {
    it('reads a whole book, paying for every sentence once', async () => {
        session = await CloudSession.open(cloud, { books: [makeSimBook('A', { sections: 2, sentences: 4 })] });
        const { rig, server, audio } = session;
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual([...chapter(1), ...chapter(2)]);
        expect(server.requests.map((request) => request.text)).toEqual(rig.heard);
        expect(audio.openUrls).toBe(0);
        await session.close();
    });

    it('pauses mid-sentence and picks the same sentence up without paying again', async () => {
        session = await CloudSession.open(cloud, oneChapter);
        const { rig } = session;
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 2', () => rig.audible === sentence(2));
        await rig.advance(500);
        await rig.pause();
        await rig.advance(60_000);
        expect(rig.audible).toBeNull();
        await rig.play();
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual(chapter(1));
        expect(session.paidTwice).toEqual([]);
        await session.close();
    });
});

describe('a cloud service in trouble', () => {
    const faults: CloudFault[] = ['offline', 'unauthorized', 'rateLimited', 'serverError', 'emptyBody', 'corruptAudio', 'hang'];

    it.each(faults)('reads everything with the local voice when it starts out %s', async (fault) => {
        session = await CloudSession.open('openai', oneChapter);
        const { rig, server } = session;
        server.down = fault;
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual(chapter(1));
        expect(rig.speech.records).toHaveLength(4);
        await session.close();
    });

    it.each(faults)('hands over to the local voice mid-chapter when it goes %s', async (fault) => {
        session = await CloudSession.open('openai', oneChapter);
        const { rig, server } = session;
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 1', () => rig.audible === sentence(1));
        await rig.until('the preload of sentence 2', () => server.requests.at(1)?.outcome === 'answered');
        server.down = fault;
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual(chapter(1));
        expect(session.audio.records).toHaveLength(2);
        await session.close();
    });

    it('shows loading, not playing, while the next sentence hangs', async () => {
        session = await CloudSession.open('openai', oneChapter);
        const { rig, server } = session;
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('sentence 1', () => rig.audible === sentence(1));
        await rig.until('the preload of sentence 2', () => server.requests.at(1)?.outcome === 'answered');
        server.down = 'hang';
        await rig.until('silence', () => rig.heard.length === 2 && rig.audible === null);
        await rig.advance(1_500);
        expect(rig.status).toBe('loading');
        expect(rig.engine.snapshot().providerFellBack).toBe(false);
        await rig.until('the device voice', () => rig.audible === sentence(3));
        expect(rig.status).toBe('playing');
        expect(rig.engine.snapshot().providerFellBack).toBe(true);
        await session.close();
    });

    it('retries a sentence whose preload failed before giving up on the service', async () => {
        session = await CloudSession.open('openai', oneChapter);
        const { rig, server } = session;
        server.inject(null, 'serverError');
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual(chapter(1));
        expect(rig.speech.records).toEqual([]);
        await session.close();
    });
});

describe('impatient listeners on a slow server', () => {
    const slowStart = async () => {
        session = await CloudSession.open('openai', oneChapter);
        session.server.latencyMs = 2_000;
        await session.rig.open('A');
        await session.rig.loadChapter(0);
        await session.rig.advance(500);
        return session.rig;
    };

    it('stays silent after stop, whenever the answer arrives', async () => {
        const rig = await slowStart();
        await rig.stop();
        await rig.advance(10_000);
        expect(rig.begun).toEqual([]);
        expect(rig.status).toBe('stopped');
        await session.close();
    });

    it('pauses before the first sound and starts from the same sentence', async () => {
        const rig = await slowStart();
        await rig.pause();
        await rig.advance(10_000);
        expect(rig.begun).toEqual([]);
        await rig.play();
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual(chapter(1));
        await session.close();
    });

    it('goes silent on a skip to a sentence that is not there yet', async () => {
        const rig = await slowStart();
        await rig.until('sentence 1', () => rig.audible === sentence(1));
        await rig.next();
        await rig.advance(200);
        expect(rig.audible).toBeNull();
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual(chapter(1).slice(1));
        expect(session.paidTwice).toEqual([]);
        await session.close();
    });

    it('skips at once although the first sentence never arrives', async () => {
        session = await CloudSession.open('openai', oneChapter);
        const { rig, server } = session;
        server.inject('hang');
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.advance(500);
        await rig.next();
        await rig.advance(1_000);
        expect(rig.audible).toBe(sentence(2));
        expect(rig.begun).toEqual([sentence(2)]);
        await session.close();
    });

    it.each<[string, (rig: TtsRig) => Promise<void>, string]>([
        ['taps a later sentence', (rig) => rig.jumpTo(2), 'Book A chapter 1 sentence 3.'],
        ['opens the next chapter', (rig) => rig.nextChapter(), 'Book A chapter 2 sentence 1.'],
        ['picks a chapter', (rig) => rig.loadChapter(2), 'Book A chapter 3 sentence 1.'],
        ['winds forward', (rig) => rig.seek(10), 'Book A chapter 1 sentence 2.'],
        ['goes back from the very start', (rig) => rig.prev(), 'Book A chapter 1 sentence 1.'],
        ['taps a sentence that is not there', (rig) => rig.jumpTo(99), 'Book A chapter 1 sentence 1.'],
    ])('obeys at once the listener who %s while the first sentence hangs', async (_, act, thenHears) => {
        session = await CloudSession.open('openai');
        const { rig, server } = session;
        server.inject('hang');
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.advance(500);
        await act(rig);
        await rig.advance(1_000);
        expect(rig.begun).toEqual([thenHears]);
        expect(rig.errors).toEqual([]);
        await session.close();
    });

    it('leaves the book at once although its first sentence never arrives', async () => {
        session = await CloudSession.open();
        const { rig, server } = session;
        server.inject('hang');
        await rig.open('A');
        await rig.loadChapter(0);
        await rig.advance(500);
        await rig.open('B');
        await rig.advance(1_000);
        expect(rig.status).toBe('stopped');
        await rig.loadChapter(0);
        await rig.advance(1_000);
        expect(rig.begun).toEqual(['Book B chapter 1 sentence 1.']);
        await session.close();
    });

    it('takes a speed change before the first sound', async () => {
        const rig = await slowStart();
        await rig.setSpeed(2);
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual(chapter(1));
        expect(session.audio.records.at(-1)?.rate).toBe(2);
        expect(session.paidTwice).toEqual([]);
        await session.close();
    });

    it('takes a voice change before the first sound', async () => {
        const rig = await slowStart();
        await rig.setVoice('nova');
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual(chapter(1));
        expect(session.server.requests.at(-1)?.voice).toBe('nova');
        await session.close();
    });

    it('switches service mid-sentence without an echo of the old one', async () => {
        const rig = await slowStart();
        await rig.until('sentence 1', () => rig.audible === sentence(1));
        await session.use('lemonfox');
        await rig.advance(10_000);
        expect(rig.audible).toBeNull();
        await rig.play();
        await rig.until('the book to end', () => rig.status === 'completed');
        expect(rig.heard).toEqual(chapter(1));
        await session.close();
    });
});
