/**
 * Piper read-aloud on the simulator: the real `PiperRuntime` and `PiperProvider`
 * against a simulated synthesis worker, alone and under the whole engine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PiperRuntime } from '@lib/tts/providers/PiperRuntime';
import { PiperProvider } from '@lib/tts/providers/PiperProvider';
import { TTSCache } from '@lib/tts/TTSCache';
import { TTSProviderManager } from '@lib/tts/TTSProviderManager';
import type { CacheAudioBlob } from '~types/cache';
import { SimClock } from './clock';
import { SIM_VOICE_ID, SimAudioSink, SimPiper } from './piperWorker';
import { TtsRig } from './index';

/** The audio cache in memory: IndexedDB and SHA-256 do not run on simulated time. */
class MemoryCache extends TTSCache {
    private readonly rows = new Map<string, CacheAudioBlob>();
    override async generateKey(text: string, voiceId: string) { return `${voiceId}|${text}`; }
    override async get(key: string) { return this.rows.get(key); }
    override async put(key: string, audio: ArrayBuffer) {
        this.rows.set(key, { key, audio, createdAt: 0, lastAccessed: 0 });
    }
}

const options = { voiceId: SIM_VOICE_ID, speed: 1 };
let piper: SimPiper;
let sink: SimAudioSink;

beforeEach(() => {
    piper = new SimPiper();
    sink = new SimAudioSink();
    piper.install();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('the Piper provider on a simulated worker', () => {
    let clock: SimClock;
    let provider: PiperProvider;
    let outcomes: string[];

    beforeEach(async () => {
        clock = new SimClock();
        provider = new PiperProvider('en', sink, new MemoryCache(), new PiperRuntime());
        await provider.init();
        outcomes = [];
    });

    afterEach(() => {
        provider.dispose();
        clock.dispose();
    });

    const play = (text: string) => {
        void provider.play(text, options).then(
            () => outcomes.push(`${text} started`),
            (error: Error) => outcomes.push(`${text} ${error.name}: ${error.message}`),
        );
    };

    it('says sentences one after another from a single worker', async () => {
        for (const text of ['One.', 'Two.', 'Three.']) {
            play(text);
            await clock.until(text, () => sink.heard.includes(text));
        }
        expect(sink.heard).toEqual(['One.', 'Two.', 'Three.']);
        expect(piper.workers).toHaveLength(1);
    });

    it('stays silent when stopped during synthesis', async () => {
        play('Never heard.');
        await clock.advance(500);
        provider.stop();
        await clock.advance(10_000);
        expect(sink.begun).toEqual([]);
        expect(outcomes).toEqual([expect.stringContaining('AbortError')]);
    });

    it('lets the second of two quick plays win', async () => {
        play('First.');
        play('Second.');
        await clock.advance(10_000);
        expect(sink.begun).toEqual(['Second.']);
        expect(outcomes).toEqual([expect.stringContaining('First. AbortError'), 'Second. started']);
    });

    it('replaces a crashed worker for the next sentence', async () => {
        piper.faults.push('crash');
        play('Doomed.');
        await clock.advance(5_000);
        play('Next.');
        await clock.advance(5_000);
        expect(outcomes).toEqual([expect.stringContaining('crashed'), 'Next. started']);
        expect(piper.liveWorkers).toBe(1);
    });

    it('keeps the worker after an error reply', async () => {
        piper.faults.push('error');
        play('Doomed.');
        await clock.advance(5_000);
        play('Next.');
        await clock.advance(5_000);
        expect(outcomes).toEqual([expect.stringContaining('inference failed'), 'Next. started']);
        expect(piper.workers).toHaveLength(1);
    });

    it('leaves no worker behind when disposed while it boots', async () => {
        play('Never heard.');
        await clock.advance(500);
        provider.dispose();
        await clock.advance(10_000);
        expect(piper.liveWorkers).toBe(0);
        expect(sink.begun).toEqual([]);
        expect(outcomes).toEqual([expect.stringContaining('AbortError')]);
    });

    it('splits a long text into chunks and plays them stitched in order', async () => {
        const text = Array.from({ length: 30 }, (_, i) => `This is long sentence number ${i + 1}.`).join(' ');
        play(text);
        await clock.until('the whole text', () => sink.heard.length === 1, 200_000);
        expect(piper.requests.length).toBeGreaterThan(1);
        expect(sink.heard[0].replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
    });

    it('synthesizes a preloaded sentence once', async () => {
        void provider.preload('Ahead.', options);
        await clock.advance(100);
        play('Ahead.');
        await clock.advance(5_000);
        expect(piper.requests).toEqual(['Ahead.']);
        expect(sink.heard).toEqual(['Ahead.']);
    });

    describe('regression: a worker that stops answering', () => {
        it('gives up on it and serves the next sentence from a new one', async () => {
            piper.faults.push('hang');
            play('Stuck.');
            await clock.advance(180_000);
            expect(outcomes).toEqual([expect.stringContaining('stopped responding')]);
            play('Next.');
            await clock.advance(5_000);
            expect(sink.heard).toEqual(['Next.']);
            expect(piper.liveWorkers).toBe(1);
        });
    });
});

describe('the whole engine reading with Piper', () => {
    let rig: TtsRig;

    afterEach(() => { rig?.dispose(); });

    const chapter = Array.from({ length: 4 }, (_, i) => `Book A chapter 1 sentence ${i + 1}.`);

    async function start(): Promise<TtsRig> {
        rig = await TtsRig.create({
            speakers: [sink],
            backend: (events) => new TTSProviderManager(events, sink),
        });
        void rig.engine.setProvider(new PiperProvider('en', sink, new MemoryCache(), new PiperRuntime()));
        await rig.clock.settle();
        void rig.engine.init();
        await rig.clock.settle();
        await rig.open('A');
        await rig.setVoice(SIM_VOICE_ID);
        await rig.loadChapter(0);
        return rig;
    }

    it('reads a chapter, every sentence once, in order', async () => {
        await start();
        await rig.until('chapter 2', () => sink.audible === 'Book A chapter 2 sentence 1.');
        expect(sink.heard).toEqual(chapter);
        expect(piper.requests.filter((text) => text === chapter[1])).toHaveLength(1);
        await rig.close();
    });

    it('pauses mid-sentence and picks it up where it was', async () => {
        await start();
        await rig.until('sentence 2', () => sink.audible === chapter[1]);
        await rig.pause();
        await rig.advance(60_000);
        expect(sink.audible).toBeNull();
        await rig.play();
        await rig.until('chapter 2', () => sink.audible === 'Book A chapter 2 sentence 1.');
        expect(sink.heard).toEqual(chapter);
        await rig.close();
    });

    it('skips forward while the first sentence is still being synthesized', async () => {
        await start();
        await rig.advance(500);
        await rig.next();
        await rig.until('chapter 2', () => sink.audible === 'Book A chapter 2 sentence 1.');
        expect(sink.heard).toEqual(chapter.slice(1));
        await rig.close();
    });

    it('carries on with the local voice when the worker crashes', async () => {
        piper.faults.push('crash');
        await start();
        await rig.until('the local voice', () => rig.speech.audible === chapter[0]);
        await rig.until('sentence 1 to end', () => rig.heard.includes(chapter[0]));
        expect(sink.begun).toEqual([]);
        await rig.close();
    });
});
