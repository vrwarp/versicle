/**
 * PiperProvider unit suite: the provider drives an injectable PiperRuntime, so
 * this suite injects {@link FakePiperRuntime} instead of vi.mock (banned in
 * providers/). Covers voice filtering, the stale-while-revalidate catalog, the
 * OFFLINE voices enumeration (catalog unreachable + downloaded model ⇒ voice
 * listed and synthesizable), the transactional download, and the speed policy.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PiperProvider } from './PiperProvider';
import { FakePiperRuntime } from './FakePiperRuntime';
import { PiperRuntime, stitchWavs } from './PiperRuntime';
import { FakeAudioSink } from '../engine/FakeAudioSink';
import { InMemoryTTSCache } from './describeProviderContract';

const HF_BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/';

// Mock data representing a subset of voices.json
const mockVoicesJson = {
  "ar_JO-kareem-low": {
      key: "ar_JO-kareem-low",
      name: "kareem",
      language: { code: "ar_JO" },
      quality: "low",
      num_speakers: 1,
      speaker_id_map: {},
      files: { "ar/ar_JO/kareem/low/ar_JO-kareem-low.onnx": {}, "ar/ar_JO/kareem/low/ar_JO-kareem-low.onnx.json": {} }
  },
  "zh_CN-huayan-medium": {
      key: "zh_CN-huayan-medium",
      name: "huayan",
      language: { code: "zh_CN" },
      quality: "medium",
      num_speakers: 1,
      speaker_id_map: {},
      files: { "zh/zh_CN/huayan/medium/zh_CN-huayan-medium.onnx": {}, "zh/zh_CN/huayan/medium/zh_CN-huayan-medium.onnx.json": {} }
  },
  "en_US-ryan-high": {
      key: "en_US-ryan-high",
      name: "ryan",
      language: { code: "en_US" },
      quality: "high",
      num_speakers: 1,
      speaker_id_map: {},
      files: { "en/en_US/ryan/high/en_US-ryan-high.onnx": {}, "en/en_US/ryan/high/en_US-ryan-high.onnx.json": {} }
  },
  "en_US-libritts-high": {
      key: "en_US-libritts-high",
      name: "libritts",
      language: { code: "en_US" },
      quality: "high",
      num_speakers: 904,
      speaker_id_map: { "p1": 0, "p2": 1 },
      files: { "en/en_US/libritts/high/en_US-libritts-high.onnx": {}, "en/en_US/libritts/high/en_US-libritts-high.onnx.json": {} }
  },
  "en_GB-alan-medium": {
      key: "en_GB-alan-medium",
      name: "alan",
      language: { code: "en_GB" },
      quality: "medium",
      num_speakers: 1,
      speaker_id_map: {},
      files: { "en/en_GB/alan/medium/en_GB-alan-medium.onnx": {}, "en/en_GB/alan/medium/en_GB-alan-medium.onnx.json": {} }
  }
};

describe('PiperProvider', () => {
    let provider: PiperProvider;
    let runtime: FakePiperRuntime;

    function makeProvider(): PiperProvider {
        runtime = new FakePiperRuntime();
        return new PiperProvider('en', new FakeAudioSink(), new InMemoryTTSCache(), runtime.asRuntime());
    }

    beforeEach(() => {
        provider = makeProvider();
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            text: async () => JSON.stringify(mockVoicesJson),
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('should filter voices to only include single speaker en_US and zh_CN voices', async () => {
        await provider.init();
        const voices = await provider.getVoices();

        // Should include ryan
        expect(voices.find(v => v.id === 'piper:en_US-ryan-high')).toBeDefined();

        // Should include huayan (zh_CN)
        expect(voices.find(v => v.id === 'piper:zh_CN-huayan-medium')).toBeDefined();

        // Should NOT include kareem (wrong language)
        expect(voices.find(v => v.id.includes('kareem'))).toBeUndefined();

        // Should NOT include libritts (too many speakers)
        expect(voices.find(v => v.id.includes('libritts'))).toBeUndefined();

        // Should NOT include alan (en_GB - strictly following en_US request)
        expect(voices.find(v => v.id.includes('alan'))).toBeUndefined();
    });

    describe('offline catalog (5a-PR3)', () => {
        it('serves the catalog stale-while-revalidate from the cache when the network is down', async () => {
            runtime.catalogJson = mockVoicesJson;
            global.fetch = vi.fn().mockRejectedValue(new TypeError('network down'));

            await provider.init();
            const voices = await provider.getVoices();

            expect(voices.find(v => v.id === 'piper:en_US-ryan-high')).toBeDefined();
        });

        it('caches a fresh catalog for the next offline init', async () => {
            await provider.init();
            expect(runtime.catalogJson).toEqual(mockVoicesJson);
        });

        it('OFFLINE + cold catalog: downloaded voices are enumerated from the model cache and stay synthesizable', async () => {
            const modelUrl = `${HF_BASE}en/en_US/ryan/high/en_US-ryan-high.onnx`;
            runtime.downloadedModelUrls = [modelUrl];
            global.fetch = vi.fn().mockRejectedValue(new TypeError('network down'));

            await provider.init();
            const voices = await provider.getVoices();

            const voice = voices.find(v => v.id === 'piper:en_US-ryan-high');
            expect(voice).toBeDefined();
            expect(voice!.lang).toBe('en-US');

            // …and 'Voice not found' cannot hit a downloaded voice:
            // @ts-expect-error - accessing protected
            const segment = await provider.fetchAudioData('Hello offline.', { voiceId: 'piper:en_US-ryan-high', speed: 1.0 });
            expect(segment.audio).toBeInstanceOf(Blob);
            expect(runtime.generated[0]).toMatchObject({ modelUrl, configUrl: `${modelUrl}.json` });
        });
    });

    describe('regression: voice list survives a bad network', () => {
        it('does not overwrite the cached catalog with a page that is not JSON', async () => {
            runtime.catalogJson = mockVoicesJson;
            const cachePut = vi.spyOn(runtime, 'cachePut');
            // A captive portal answers every URL with its own 200 login page.
            const text = vi.fn(async () => '<html>Sign in to WiFi</html>');
            global.fetch = vi.fn().mockResolvedValue({ ok: true, text });

            await provider.init();
            await vi.waitFor(() => expect(text).toHaveBeenCalled());
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(cachePut).not.toHaveBeenCalled();
        });

        it('lists downloaded voices again when the offline list is reloaded', async () => {
            runtime.downloadedModelUrls = [`${HF_BASE}en/en_US/ryan/high/en_US-ryan-high.onnx`];
            global.fetch = vi.fn().mockRejectedValue(new TypeError('network down'));

            await provider.init();
            await provider.init();

            expect((await provider.getVoices()).map((v) => v.id)).toEqual(['piper:en_US-ryan-high']);
        });
    });


    describe('regression: repeated init() does not reload the catalog', () => {
        // init() runs on every reader mount.
        it('warm cache: refreshes once, applies the refreshed copy once, then does nothing', async () => {
            const { 'en_US-ryan-high': ryan } = mockVoicesJson;
            runtime.catalogJson = { 'en_US-ryan-high': ryan };
            const cacheReads = vi.spyOn(runtime, 'cacheMatch');

            await provider.init();
            expect(await provider.getVoices()).toHaveLength(1);
            await vi.waitFor(() => expect(runtime.catalogJson).toEqual(mockVoicesJson));
            await new Promise((resolve) => setTimeout(resolve, 0));

            for (let i = 0; i < 4; i++) await provider.init();

            expect(await provider.getVoices()).toHaveLength(2);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            expect(cacheReads).toHaveBeenCalledTimes(2);
        });

        it('keeps retrying while no network copy has been seen', async () => {
            runtime.catalogJson = mockVoicesJson;
            global.fetch = vi.fn().mockRejectedValue(new TypeError('network down'));
            await provider.init();
            await provider.init();
            expect(global.fetch).toHaveBeenCalledTimes(2);
        });
    });

    describe('transactional download (keeper) + awaited deletes (D17)', () => {
        it('stages, commits (awaited), then verifies with a model load', async () => {
            await provider.init();
            // Stage fetches return blobs
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                blob: async () => new Blob(['model-bytes']),
            });

            await provider.downloadVoice('piper:en_US-ryan-high');

            const modelUrl = `${HF_BASE}en/en_US/ryan/high/en_US-ryan-high.onnx`;
            expect(runtime.savedModels.has(modelUrl)).toBe(true);
            expect(runtime.savedModels.has(`${modelUrl}.json`)).toBe(true);
            // Verification load ran through the runtime with empty input.
            expect(runtime.generated.at(-1)).toMatchObject({ text: '', modelUrl });
        });

        it('rolls back the cache when verification fails', async () => {
            await provider.init();
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                blob: async () => new Blob(['model-bytes']),
            });
            vi.spyOn(console, 'error').mockImplementation(() => {});
            runtime.failNextGenerate = new Error('corrupt model');

            await expect(provider.downloadVoice('piper:en_US-ryan-high')).rejects.toThrow('corrupt model');

            const modelUrl = `${HF_BASE}en/en_US/ryan/high/en_US-ryan-high.onnx`;
            expect(runtime.deletedModels).toContainEqual([modelUrl, `${modelUrl}.json`]);
            expect(runtime.savedModels.has(modelUrl)).toBe(false);
        });

        it('deleteVoice awaits the cache delete', async () => {
            await provider.init();
            await provider.deleteVoice('piper:en_US-ryan-high');
            const modelUrl = `${HF_BASE}en/en_US/ryan/high/en_US-ryan-high.onnx`;
            expect(runtime.deletedModels).toContainEqual([modelUrl, `${modelUrl}.json`]);
        });
    });

    describe('regression: splitting a very long sentence', () => {
        it('does not cut a number in two at its thousands separator', async () => {
            await provider.init();
            const text = `${'word '.repeat(90)}cost 12,500 dollars ${'more '.repeat(30)}`.trim();

            // @ts-expect-error - accessing protected
            await provider.fetchAudioData(text, { voiceId: 'piper:en_US-ryan-high', speed: 1.0 });

            const spoken = runtime.generated.map((req) => req.text);
            expect(spoken.length).toBeGreaterThan(1);
            expect(spoken.some((chunk) => chunk.includes('12,500'))).toBe(true);
            expect(spoken.join(' ')).toBe(text);
        });
    });

    describe('regression: a voice counts as downloaded only when it is complete', () => {
        const voiceId = 'piper:en_US-ryan-high';

        beforeEach(async () => {
            await provider.init();
            global.fetch = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['bytes']) });
        });

        it('is not reported as downloaded when the app closes between the two saves', async () => {
            const save = runtime.saveModel.bind(runtime);
            // The first file is written, then the page goes away: nothing after it runs.
            vi.spyOn(runtime, 'saveModel')
                .mockImplementationOnce(save)
                .mockImplementation(() => new Promise(() => {}));

            void provider.downloadVoice(voiceId);
            await vi.waitFor(() => expect(runtime.savedModels.size).toBe(1));

            expect(await provider.isVoiceDownloaded(voiceId)).toBe(false);
        });
    });

    describe('regression: stopping while speech is being synthesized', () => {
        const options = { voiceId: 'piper:en_US-ryan-high', speed: 1.0 };
        /** 800 characters, over the 500 that go to the worker in one request. */
        const LONG_TEXT = 'Seven words are in this short sentence. '.repeat(20);
        let sink: FakeAudioSink;
        let requested: string[];
        let finish: Array<() => void>;

        beforeEach(async () => {
            runtime = new FakePiperRuntime();
            sink = new FakeAudioSink();
            provider = new PiperProvider('en', sink, new InMemoryTTSCache(), runtime.asRuntime());
            await provider.init();
            requested = [];
            finish = [];
            const generate = runtime.generate.bind(runtime);
            vi.spyOn(runtime, 'generate').mockImplementation(async (req) => {
                requested.push(req.text);
                await new Promise<void>((resolve) => { finish.push(resolve); });
                return generate(req);
            });
        });

        const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

        it('rejects as an interruption, plays nothing and skips the remaining chunks', async () => {
            const playBlob = vi.spyOn(sink, 'playBlob');
            const outcome = provider.play(LONG_TEXT, options).then(() => 'played', (e: Error) => e.name);
            await vi.waitFor(() => expect(requested).toHaveLength(1));

            provider.stop();
            finish[0]();
            await settle();
            finish[1]?.();

            expect(await outcome).toBe('AbortError');
            expect(requested).toHaveLength(1);
            expect(playBlob).not.toHaveBeenCalled();
        });

        it('reuses the chunk still in the worker when the same text is wanted after the stop', async () => {
            // @ts-expect-error - accessing protected
            const abandoned = provider.fetchAudioData('Next sentence.', options);
            const interrupted = expect(abandoned).rejects.toMatchObject({ name: 'AbortError' });
            provider.stop();
            // @ts-expect-error - accessing protected
            const wanted = provider.fetchAudioData('Next sentence.', options);
            finish.forEach((done) => done());

            await interrupted;
            expect((await wanted).audio).toBeInstanceOf(Blob);
            expect(requested).toEqual(['Next sentence.']);
        });

        it('reports a provider swap as an interruption, not as a Piper failure', async () => {
            // The real runtime rejects its pending request from inside dispose().
            let failPending: (e: Error) => void = () => {};
            vi.spyOn(runtime, 'generate').mockImplementation((req) => new Promise((_, reject) => {
                requested.push(req.text);
                failPending = reject;
            }));
            vi.spyOn(runtime, 'dispose').mockImplementation(() => failPending(new Error('PiperRuntime is disposed')));
            const outcome = provider.play('Hello.', options).then(() => 'played', (e: Error) => e.name);
            await vi.waitFor(() => expect(requested).toHaveLength(1));

            provider.dispose();

            expect(await outcome).toBe('AbortError');
        });
    });

    it('dispose() tears the runtime down with the provider', async () => {
        provider.dispose();
        expect(runtime.disposed).toBe(true);
    });

    describe('regression: speed policy — synthesis always at 1.0', () => {
        it('issues identical generate requests regardless of playback speed (no speed field exists)', async () => {
            await provider.init();

            // @ts-expect-error - accessing protected
            await provider.fetchAudioData('Hello world.', { voiceId: 'piper:en_US-ryan-high', speed: 1.0 });
            // @ts-expect-error - accessing protected
            await provider.fetchAudioData('Hello world.', { voiceId: 'piper:en_US-ryan-high', speed: 2.5 });

            expect(runtime.generated.length).toBe(2);
            const [first, second] = runtime.generated;
            // All request fields except the progress callback must be identical:
            // the playback speed is applied at the audio sink, never at synthesis —
            // and the request type has no speed field at all, by construction.
            const strip = (req: typeof first) => {
                const { onProgress, ...rest } = req;
                void onProgress;
                return rest;
            };
            expect(strip(first)).toEqual(strip(second));
            expect(JSON.stringify(strip(first))).not.toContain('2.5');
        });
    });

    describe('regression: long Chinese sentences are cut where a reader would pause', () => {
        const chunksFor = async (text: string) => {
            await provider.init();
            // @ts-expect-error - accessing protected
            await provider.fetchAudioData(text, { voiceId: 'piper:zh_CN-huayan-medium', speed: 1.0 });
            return runtime.generated.map((req) => req.text);
        };

        it('keeps a closing quote with the sentence it closes', async () => {
            const said = `「${'好'.repeat(98)}。`;
            expect(await chunksFor(`${said}」他说`)).toEqual([`${said}」`, '他说']);
        });

        it('does not cut a number at its thousands separator', async () => {
            const chunks = await chunksFor(`${'他'.repeat(80)}，${'花'.repeat(10)}1,500,000元${'买'.repeat(20)}`);
            expect(chunks[0]).toMatch(/^他{80}[，,]$/);
            expect(chunks[1]).toContain('1,500,000元');
        });

        it('never cuts a rare character in half', async () => {
            const text = `好${'𠮷'.repeat(80)}`;
            const chunks = await chunksFor(text);
            expect(chunks.length).toBeGreaterThan(1);
            expect(chunks.join('')).toBe(text);
            for (const chunk of chunks) expect(chunk).not.toMatch(/\p{Surrogate}/u);
        });
    });

    describe('regression: idle teardown (PiperRuntime)', () => {
        // `PiperRuntime.dispose()` is only reached from `PiperProvider.dispose()` on a
        // PROVIDER SWAP, so without an idle timer stopping playback would leave the nested Piper
        // worker — the ort WASM heap (~10 MB), the loaded model and the espeak MEMFS image
        // (~18 MB) — alive for the rest of the session. The idle timer tears it down; the next
        // request rebuilds the worker and re-reads the model pair from the Cache API.
        const MODEL_URL = 'https://example.test/voice.onnx';
        const CONFIG_URL = 'https://example.test/voice.onnx.json';
        const IDLE_MS = 60_000;

        class StubWorker {
            static created: StubWorker[] = [];
            terminated = false;
            onmessage: ((event: { data: unknown }) => void) | null = null;
            onerror: ((event: unknown) => void) | null = null;
            constructor() { StubWorker.created.push(this); }
            postMessage(data: { requestId: number }) {
                // Reply on the request-id protocol (patch 7), on a real microtask so fake
                // timers cannot stall it.
                void Promise.resolve().then(() => this.onmessage?.({
                    data: { kind: 'output', requestId: data.requestId, file: new Blob(), duration: 1 },
                }));
            }
            terminate() { this.terminated = true; }
        }

        let cacheMatches: string[];

        beforeEach(() => {
            StubWorker.created = [];
            cacheMatches = [];
            const store = new Map<string, Blob>([
                [MODEL_URL, new Blob(['model'])],
                [CONFIG_URL, new Blob(['{}'])],
            ]);
            vi.stubGlobal('Worker', StubWorker);
            // Minimal Cache API double. It yields `{ blob() }` rather than a real Response:
            // the test env's Blob is not accepted by node's undici Response constructor, and
            // `getModelPair` only ever calls `.blob()`.
            vi.stubGlobal('caches', {
                open: async () => ({
                    match: async (url: string) => {
                        cacheMatches.push(url);
                        const blob = store.get(url);
                        return blob ? { blob: async () => blob } : undefined;
                    },
                }),
            });
            vi.useFakeTimers();
        });

        afterEach(() => {
            vi.useRealTimers();
            vi.unstubAllGlobals();
        });

        const request = { text: 'Hello.', modelUrl: MODEL_URL, configUrl: CONFIG_URL };

        it('terminates the idle worker and re-creates it on the next generate', async () => {
            const runtime = new PiperRuntime({ idleTeardownMs: IDLE_MS });
            await runtime.generate(request);
            expect(StubWorker.created).toHaveLength(1);
            expect(StubWorker.created[0].terminated).toBe(false);

            await vi.advanceTimersByTimeAsync(IDLE_MS);
            expect(StubWorker.created[0].terminated, 'the idle worker must be torn down').toBe(true);

            // Behaviour preserved: the next request rebuilds the worker...
            cacheMatches.length = 0;
            await runtime.generate(request);
            expect(StubWorker.created).toHaveLength(2);
            expect(StubWorker.created[1].terminated).toBe(false);
            // ...and the model pair comes back from the Cache API (the hot LRU was dropped).
            expect(cacheMatches.sort()).toEqual([MODEL_URL, CONFIG_URL].sort());

            runtime.dispose();
        });

        it('re-arms the window on every request, so continuous synthesis never tears down', async () => {
            const runtime = new PiperRuntime({ idleTeardownMs: IDLE_MS });
            await runtime.generate(request);

            for (let i = 0; i < 3; i++) {
                await vi.advanceTimersByTimeAsync(IDLE_MS - 1_000);
                await runtime.generate(request);
                expect(StubWorker.created).toHaveLength(1);
                expect(StubWorker.created[0].terminated).toBe(false);
            }

            // The hot model pair survives too: only the first request touched the cache.
            expect(cacheMatches).toEqual([MODEL_URL, CONFIG_URL]);
            runtime.dispose();
        });

        it('leaves no live timer behind dispose()', async () => {
            const runtime = new PiperRuntime({ idleTeardownMs: IDLE_MS });
            await runtime.generate(request);
            expect(vi.getTimerCount()).toBe(1);

            runtime.dispose();
            expect(vi.getTimerCount(), 'dispose() must not leave the idle timer armed').toBe(0);
            expect(StubWorker.created[0].terminated).toBe(true);
        });
    });

    describe('regression: worker-fetched models stay within the memory budget (PiperRuntime)', () => {
        type InitMessage = {
            requestId: number;
            modelUrl: string;
            modelConfigUrl: string;
            piperPhonemizeDataUrl: string;
            blobs: Record<string, Blob>;
        };
        const inits: InitMessage[] = [];

        /** Mirrors the vendored worker: fetches what `blobs` lacks and reports it back. */
        class FetchingWorker {
            onmessage: ((event: { data: unknown }) => void) | null = null;
            onerror: ((event: unknown) => void) | null = null;
            postMessage(data: InitMessage) {
                inits.push(data);
                void Promise.resolve().then(() => {
                    for (const url of [data.modelConfigUrl, data.piperPhonemizeDataUrl, data.modelUrl]) {
                        if (data.blobs[url]) continue;
                        this.onmessage?.({ data: { kind: 'fetch', url } });
                        for (let loaded = 1; loaded <= 1000; loaded++) {
                            this.onmessage?.({ data: { kind: 'fetch', url, loaded, total: 1000 } });
                        }
                        this.onmessage?.({ data: { kind: 'fetch', url, blob: new Blob([url]) } });
                    }
                    this.onmessage?.({
                        data: { kind: 'output', requestId: data.requestId, file: new Blob(), duration: 1 },
                    });
                });
            }
            terminate() {}
        }

        const voice = (name: string) => ({
            text: 'Hello.',
            modelUrl: `https://example.test/${name}.onnx`,
            configUrl: `https://example.test/${name}.onnx.json`,
        });
        const modelsIn = (init: InitMessage) => Object.keys(init.blobs).filter((url) => url.endsWith('.onnx'));

        beforeEach(() => {
            inits.length = 0;
            vi.stubGlobal('Worker', FetchingWorker);
            vi.stubGlobal('caches', { open: async () => ({ match: async () => undefined, delete: async () => true }) });
        });

        afterEach(() => {
            vi.unstubAllGlobals();
        });

        it('reuses a fetched model, sends only the requested one, and evicts beyond the budget', async () => {
            const runtime = new PiperRuntime({ maxModelsInMemory: 2, idleTeardownMs: 0 });
            for (const name of ['a', 'a', 'b', 'c', 'c', 'a']) await runtime.generate(voice(name));

            const url = (name: string) => voice(name).modelUrl;
            expect(inits.map(modelsIn)).toEqual([[], [url('a')], [], [], [url('c')], []]);
            // The shared assets are fetched once, whichever voice is active.
            expect(inits.slice(1).every((init) => init.blobs[init.piperPhonemizeDataUrl])).toBe(true);
            runtime.dispose();
        });

        it('drops the fetched blobs of a deleted model', async () => {
            const runtime = new PiperRuntime({ idleTeardownMs: 0 });
            const { modelUrl, configUrl } = voice('a');
            await runtime.generate(voice('a'));
            await runtime.deleteModel(modelUrl, configUrl);
            await runtime.generate(voice('a'));
            expect(modelsIn(inits[1])).toEqual([]);
            runtime.dispose();
        });

        it('reports each download percent once', async () => {
            const runtime = new PiperRuntime({ idleTeardownMs: 0 });
            const percents: number[] = [];
            await runtime.generate({ ...voice('a'), onProgress: (percent) => percents.push(percent) });

            // Three files, 0..100 each, instead of one report per XHR progress event.
            expect(percents).toEqual([0, 1, 2].flatMap(() => Array.from({ length: 101 }, (_, i) => i)));
            runtime.dispose();
        });
    });

    describe('stitchWavs', () => {
        /** A WAV with an extra chunk before `data`, so the header is not the plain 44 bytes. */
        const wav = (samples: number[]): Blob => {
            const bytes = new Uint8Array(54 + samples.length);
            const view = new DataView(bytes.buffer);
            const ascii = (offset: number, text: string) =>
                [...text].forEach((char, i) => { bytes[offset + i] = char.charCodeAt(0); });
            ascii(0, 'RIFF');
            view.setUint32(4, bytes.length - 8, true);
            ascii(8, 'WAVEfmt ');
            view.setUint32(16, 16, true);
            ascii(36, 'LIST');
            view.setUint32(40, 2, true);
            ascii(46, 'data');
            view.setUint32(50, samples.length, true);
            bytes.set(samples, 54);
            return new Blob([bytes]);
        };

        it('joins the sample data of every part under one header', async () => {
            const parts = [wav([1, 2, 3, 4]), wav([5, 6]), wav([7, 8])];
            const joined = new Uint8Array(await (await stitchWavs(parts)).arrayBuffer());
            const expected = new Uint8Array(await wav([1, 2, 3, 4, 5, 6, 7, 8]).arrayBuffer());
            expect([...joined]).toEqual([...expected]);
        });
    });
});
