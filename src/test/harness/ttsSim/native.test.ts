/**
 * Read-aloud on a phone: the real CapacitorTTSProvider on simulated Android and
 * iOS system speech. The next sentence is queued on the device while the current
 * one is still being read, so the device's own queue is what scenarios watch.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeSimBook, type TtsRig } from './index';
import { createNativeRig } from './nativeTts';

vi.mock('@capacitor-community/text-to-speech', async () => (await import('./nativeTts')).nativeSpeechModule);

let rig: TtsRig;
let phone: Awaited<ReturnType<typeof createNativeRig>>['phone'];

async function start(...args: Parameters<typeof createNativeRig>): Promise<void> {
    ({ rig, phone } = await createNativeRig(...args));
    await rig.open('A');
}

afterEach(() => {
    rig?.dispose();
    vi.restoreAllMocks();
});

const line = (chapter: number, sentence: number) => `Book A chapter ${chapter} sentence ${sentence}.`;
const chapter = (n: number) => [1, 2, 3, 4].map((i) => line(n, i));
const bookOf = (...sentences: string[]) => ({ books: [{ id: 'A', title: 'A', sections: [{ id: 'a1', title: 'One', sentences }] }] });
const finished = () => rig.status === 'completed';

describe.each(['android', 'ios'] as const)('listening on %s', (platform) => {
    it.each([1, 80])('reads a whole book, asking the device for each sentence once (bridge %ims)', async (bridgeMs) => {
        await start({ platform, bridgeMs }, { books: [makeSimBook('A')] });
        await rig.loadChapter(0);
        await rig.until('the book to end', finished);
        const book = [...chapter(1), ...chapter(2), ...chapter(3)];
        expect(phone.heard).toEqual(book);
        expect(phone.asked).toEqual(book);
        await rig.close();
    });

    it('pauses mid-sentence without starting the queued one, then reads the same sentence again', async () => {
        await start({ platform });
        await rig.loadChapter(0);
        await rig.until('sentence 2', () => rig.audible === line(1, 2));
        await rig.advance(500);
        await rig.pause();
        await rig.advance(60_000);
        expect(rig.audible).toBeNull();
        await rig.play();
        await rig.until('chapter 2', () => rig.audible === line(2, 1));
        expect(phone.heard).toEqual(chapter(1));
        await rig.close();
    });

    it('stays silent when stopped while the first sentence is still crossing the bridge', async () => {
        await start({ platform, bridgeMs: 50 });
        for (const wait of [0, 60, 110, 160]) {
            await rig.loadChapter(0);
            await rig.advance(wait);
            await rig.stop();
            await rig.advance(5_000);
            expect(rig.audible).toBeNull();
            expect(rig.status).toBe('stopped');
        }
        expect(phone.heard).toEqual([]);
        await rig.close();
    });

    it('skips while the next sentence is already queued on the device', async () => {
        await start({ platform });
        await rig.loadChapter(0);
        await rig.advance(700);
        await rig.next();
        await rig.next();
        await rig.until('chapter 2', () => rig.audible === line(2, 1));
        expect(phone.heard).toEqual([line(1, 3), line(1, 4)]);
        await rig.close();
    });

    it('skips at the very moment the device moves on by itself', async () => {
        // Swept across the handover, where the device is one sentence ahead of the app.
        for (let offset = -10; offset <= 40; offset += 5) {
            await start({ platform, bridgeMs: 10 });
            await rig.loadChapter(0);
            await rig.until('sentence 1', () => rig.audible === line(1, 1));
            await rig.advance(6 * 300 + offset);
            await rig.next();
            await rig.until('chapter 2', () => rig.audible === line(2, 1));
            expect(phone.heard.slice(-1)).toEqual([line(1, 4)]);
            expect(new Set(phone.heard).size).toBe(phone.heard.length);
            await rig.close();
        }
    });

    it('applies a new speed and voice to the queued sentence too', async () => {
        await start({ platform });
        await rig.loadChapter(0);
        await rig.advance(700);
        await rig.setSpeed(2);
        await rig.setVoice('en-us-x-sim-b');
        await rig.until('chapter 2', () => rig.audible === line(2, 1));
        expect(phone.heard).toEqual(chapter(1));
        const read = phone.utterances.filter((record) => record.outcome === 'finished');
        expect(read.map(({ rate, voice }) => [rate, voice])).toEqual(chapter(1).map(() => [2, 'en-us-x-sim-b']));
        await rig.close();
    });

    it('reads two identical sentences in a row twice', async () => {
        const sentences = ['Never again.', 'Never again.', 'She left.'];
        await start({ platform }, bookOf(...sentences));
        await rig.loadChapter(0);
        await rig.until('the book to end', finished);
        expect(phone.asked).toEqual(sentences);
        expect(phone.heard).toEqual(sentences);
        await rig.close();
    });
});

describe('when Android speech goes wrong', () => {
    it.each([0, 2])('stops at the sentence that failed after %i words and can retry it', async (words) => {
        await start();
        await rig.loadChapter(0);
        await rig.until('sentence 1', () => rig.audible === line(1, 1));
        phone.failNext(words);
        await rig.until('the failure', () => rig.errors.length > 0);
        await rig.advance(10_000);
        expect(rig.errors).toHaveLength(1);
        expect(rig.audible).toBeNull();
        expect(rig.current).toBe(line(1, 2));
        await rig.play();
        await rig.until('chapter 2', () => rig.audible === line(2, 1));
        expect(phone.heard).toEqual(chapter(1));
        await rig.close();
    });

    it('says so, and stays silent, when background playback is not allowed', async () => {
        await start();
        const accept = rig.media.updatePlaybackState.bind(rig.media);
        rig.media.updatePlaybackState = (status) => {
            if (status === 'playing') throw new Error('foreground service not allowed');
            accept(status);
        };
        await rig.loadChapter(0);
        await rig.advance(5_000);
        expect(rig.status).toBe('stopped');
        expect(rig.errors).toContain('Cannot play in background');
        expect(phone.asked).toEqual([]);
        await rig.close();
    });

    it('uses the chosen voice even when the speech service was not ready at startup', async () => {
        await start({ readyAfterMs: 1_500 });
        await rig.setVoice('en-us-x-sim-b');
        await rig.advance(5_000);
        await rig.loadChapter(0);
        await rig.until('chapter 2', () => rig.audible === line(2, 1));
        expect(new Set(phone.utterances.map((record) => record.voice))).toEqual(new Set(['en-us-x-sim-b']));
        expect(phone.asked.slice(0, 5)).toEqual([...chapter(1), line(2, 1)]);
        await rig.close();
    });
});
