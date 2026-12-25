/**
 * The Piper side of the simulator: a stand-in for the vendored synthesis worker
 * that speaks its message protocol on simulated time, and an audio element that
 * plays what it synthesizes. `PiperRuntime` and `PiperProvider` run unchanged.
 *
 * The "audio" is the text itself: every character becomes {@link MS_PER_CHAR}
 * samples holding its code, at 1000 samples a second. The player can therefore
 * say exactly what is audible, after caching, chunking and stitching.
 */
import { vi } from 'vitest';
import type { AudioSink } from '@lib/tts/engine/AudioSink';

const SAMPLE_RATE = 1000;
/** How long one character takes to say at normal speed. */
const MS_PER_CHAR = 60;
/** Script load plus the phonemizer and model set-up of a new worker. */
const BOOT_MS = 2_000;
const SYNTH_MS_PER_CHAR = 10;

export const SIM_VOICE_ID = 'piper:en_US-sim-high';
const SIM_MODEL_URL = 'https://huggingface.test/en_US-sim-high.onnx';

/**
 * What goes wrong with one synthesis: the worker reports an error, dies
 * (`onerror`), or stops answering altogether, as a wedged wasm thread does.
 */
export type PiperFault = 'error' | 'crash' | 'hang';

interface InitMessage {
    readonly kind: 'init';
    readonly requestId: number;
    readonly input: string;
    readonly blobs: Record<string, Blob>;
    readonly piperPhonemizeDataUrl: string;
}

function wavOf(text: string): Blob {
    const samples = text.length * MS_PER_CHAR;
    const view = new DataView(new ArrayBuffer(44 + samples * 2));
    const tag = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    tag(0, 'RIFF');
    view.setUint32(4, 36 + samples * 2, true);
    tag(8, 'WAVE');
    tag(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, SAMPLE_RATE, true);
    view.setUint32(28, SAMPLE_RATE * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    tag(36, 'data');
    view.setUint32(40, samples * 2, true);
    for (let i = 0; i < samples; i++) view.setUint16(44 + i * 2, text.charCodeAt(Math.floor(i / MS_PER_CHAR)), true);
    return new Blob([view.buffer], { type: 'audio/x-wav' });
}

/** Every worker the app started, and what each was asked to say. */
export class SimPiper {
    readonly workers: SimPiperWorker[] = [];
    /** Texts posted for synthesis, in order. */
    readonly requests: string[] = [];
    /** Consumed one per request, in order. */
    readonly faults: PiperFault[] = [];

    get liveWorkers(): number {
        return this.workers.filter((worker) => !worker.terminated).length;
    }

    /**
     * Put the worker, a model store holding one downloaded voice, and a dead
     * network in place of the browser's. Undone by `vi.unstubAllGlobals()`.
     */
    install(): void {
        const newWorker = () => {
            const worker = new SimPiperWorker(this);
            this.workers.push(worker);
            return worker;
        };
        vi.stubGlobal('Worker', function Worker() { return newWorker(); });
        const store = new Map([[SIM_MODEL_URL, 'model'], [`${SIM_MODEL_URL}.json`, '{}']]);
        vi.stubGlobal('caches', {
            open: async () => ({
                match: async (url: string) => {
                    const body = store.get(url);
                    return body === undefined ? undefined : { blob: async () => new Blob([body]) };
                },
                keys: async () => [...store.keys()].map((url) => ({ url })),
                delete: async (url: string) => store.delete(url),
            }),
        });
        vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    }
}

class SimPiperWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    terminated = false;
    /** Dead or wedged: later messages are never looked at. */
    private stuck = false;
    private readonly timers = new Set<ReturnType<typeof setTimeout>>();
    /** One thread: a request waits for the ones before it. */
    private busyUntil = Date.now() + BOOT_MS;

    constructor(private readonly piper: SimPiper) {}

    postMessage(message: InitMessage): void {
        if (this.terminated) return;
        this.piper.requests.push(message.input);
        const fault = this.piper.faults.shift();
        if (this.stuck) return;
        const start = Math.max(Date.now(), this.busyUntil);
        const took = Math.max(1, message.input.length * SYNTH_MS_PER_CHAR);
        this.busyUntil = start + took;
        const { requestId, input } = message;
        const url = message.piperPhonemizeDataUrl;
        if (!message.blobs[url]) {
            this.at(start, () => this.send({ kind: 'fetch', url, loaded: 1, total: 2 }));
            this.at(start, () => this.send({ kind: 'fetch', url, blob: new Blob(['espeak']) }));
        }
        if (fault === 'hang' || fault === 'crash') {
            this.at(start + took / 2, () => {
                this.stuck = true;
                if (fault === 'crash') this.onerror?.({ message: 'RuntimeError: memory access out of bounds' });
            });
            this.busyUntil = Number.MAX_SAFE_INTEGER;
            return;
        }
        this.at(start + took, () => {
            if (fault === 'error') {
                this.send({ kind: 'error', requestId, error: 'Error: inference failed' });
                return;
            }
            this.send({ kind: 'output', requestId, input, file: wavOf(input), duration: input.length * MS_PER_CHAR });
            this.send({ kind: 'complete', requestId });
        });
    }

    terminate(): void {
        this.terminated = true;
        this.timers.forEach((timer) => clearTimeout(timer));
        this.timers.clear();
    }

    private at(time: number, run: () => void): void {
        const timer = setTimeout(() => {
            this.timers.delete(timer);
            run();
        }, time - Date.now());
        this.timers.add(timer);
    }

    private send(data: unknown): void {
        if (!this.terminated) this.onmessage?.({ data });
    }
}

interface Clip {
    readonly text: string;
    readonly lengthMs: number;
    positionMs: number;
}

/** An `<audio>` element on simulated time: `FakeAudioSink` whose clips run and end by themselves. */
export class SimAudioSink implements AudioSink {
    /** Clips that were started, and those that reached their end. */
    readonly begun: string[] = [];
    readonly heard: string[] = [];

    private clip: Clip | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;
    private rate = 1;
    private loads = 0;
    private onTimeUpdate: ((time: number) => void) | null = null;
    private onEnded: (() => void) | null = null;

    get audible(): string | null {
        return this.timer === null ? null : this.clip?.text ?? null;
    }

    async playBlob(blob: Blob): Promise<void> {
        this.stop();
        const load = this.loads;
        const view = new DataView(await blob.arrayBuffer());
        if (load !== this.loads) throw new DOMException('The play() request was interrupted', 'AbortError');
        // Like a real element, play what the header declares and no more.
        const samples = view.byteLength >= 44 ? view.getUint32(40, true) / 2 : 0;
        if (!samples || 44 + samples * 2 > view.byteLength) throw new DOMException('Unsupported source', 'NotSupportedError');
        let text = '';
        for (let i = 0; i < samples; i += MS_PER_CHAR) text += String.fromCharCode(view.getUint16(44 + i * 2, true));
        this.clip = { text, lengthMs: samples, positionMs: 0 };
        this.begun.push(text);
        this.run();
    }

    async playUrl(): Promise<void> {
        throw new DOMException('The simulator plays blobs only', 'NotSupportedError');
    }

    pause(): void {
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
    }

    async resume(): Promise<void> {
        if (this.clip) this.run();
    }

    stop(): void {
        this.loads++;
        this.pause();
        this.clip = null;
    }

    setRate(rate: number): void {
        this.rate = rate;
    }

    seek(time: number): void {
        if (this.clip) this.clip.positionMs = time * 1000;
    }

    getCurrentTime(): number {
        return (this.clip?.positionMs ?? 0) / 1000;
    }

    getDuration(): number {
        return (this.clip?.lengthMs ?? 0) / 1000;
    }

    setVolume(): void {}
    setOnError(): void {}
    playEarcon(): void {}

    setOnTimeUpdate(callback: (time: number) => void): void {
        this.onTimeUpdate = callback;
    }

    setOnEnded(callback: () => void): void {
        this.onEnded = callback;
    }

    destroy(): void {
        this.stop();
    }

    private run(): void {
        this.pause();
        this.timer = setInterval(() => {
            const clip = this.clip;
            if (!clip) return;
            clip.positionMs = Math.min(clip.lengthMs, clip.positionMs + 50 * this.rate);
            this.onTimeUpdate?.(clip.positionMs / 1000);
            if (clip.positionMs < clip.lengthMs || this.clip !== clip) return;
            this.pause();
            this.heard.push(clip.text);
            this.onEnded?.();
        }, 50);
    }
}
