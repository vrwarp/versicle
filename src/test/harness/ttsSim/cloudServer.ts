/**
 * The cloud listening path: a synthesis server behind `fetch`, a simulated
 * audio element, and a rig whose voice is a real cloud provider using both.
 */
import { TTSCache } from '@lib/tts/TTSCache';
import { AudioElementPlayer } from '@lib/tts/AudioElementPlayer';
import type { AudioSink } from '@lib/tts/engine/AudioSink';
import type { ITTSProvider } from '@lib/tts/providers/types';
import { GoogleTTSProvider } from '@lib/tts/providers/GoogleTTSProvider';
import { LemonFoxProvider } from '@lib/tts/providers/LemonFoxProvider';
import { OpenAIProvider } from '@lib/tts/providers/OpenAIProvider';
import type { CacheAudioBlob } from '~types/cache';
import { SimAudioElement, SimAudioOutput, SimBlob, encodeSpeech } from './audioElement';
import { TtsRig, type TtsRigOptions } from './rig';

/** What can go wrong with one request. */
export type CloudFault =
    /** The network is gone: fetch rejects with a TypeError. */
    | 'offline'
    | 'unauthorized'
    | 'rateLimited'
    | 'serverError'
    /** Status 200 with nothing in it. */
    | 'emptyBody'
    /** Status 200 with bytes no decoder accepts. */
    | 'corruptAudio'
    /** Never answers. Only an abort or a timeout ends it. */
    | 'hang';

const REFUSALS: Partial<Record<CloudFault, [status: number, statusText: string]>> = {
    unauthorized: [401, 'Unauthorized'],
    rateLimited: [429, 'Too Many Requests'],
    serverError: [500, 'Internal Server Error'],
};

interface CloudRequest {
    readonly text: string;
    readonly voice: string;
    outcome: 'waiting' | 'answered' | 'failed' | 'aborted';
}

export class SimCloudServer {
    /** Every synthesis request that left the device: each one costs money. */
    readonly requests: CloudRequest[] = [];
    latencyMs = 200;
    /** While set, every request meets this fault. */
    down: CloudFault | null = null;
    private readonly faults: Array<CloudFault | null> = [];

    /** Break upcoming requests in order; null lets one through. */
    inject(...faults: Array<CloudFault | null>): void {
        this.faults.push(...faults);
    }

    readonly fetch = (url: string, init: RequestInit = {}): Promise<Response> => {
        if (url.endsWith('/voices')) {
            const voices = [{ name: 'en-US-Standard-A', ssmlGender: 'FEMALE', languageCodes: ['en-US'] }];
            return Promise.resolve(answer(200, 'OK', JSON.stringify({ voices })));
        }
        const google = url.includes('googleapis');
        const body = JSON.parse(String(init.body));
        const request: CloudRequest = {
            text: google ? body.input.text : body.input,
            voice: google ? body.voice.name : body.voice,
            outcome: 'waiting',
        };
        this.requests.push(request);
        const fault = this.faults.shift() ?? this.down;
        const { signal } = init;
        return new Promise((resolve, reject) => {
            const abort = () => {
                clearTimeout(timer);
                request.outcome = 'aborted';
                reject(signal?.reason);
            };
            const timer = fault === 'hang' ? undefined : setTimeout(() => {
                signal?.removeEventListener('abort', abort);
                request.outcome = fault === null ? 'answered' : 'failed';
                if (fault === 'offline') reject(new TypeError('Failed to fetch'));
                else resolve(respond(request.text, fault, google));
            }, this.latencyMs);
            if (signal?.aborted) abort();
            else signal?.addEventListener('abort', abort, { once: true });
        });
    };
}

function respond(text: string, fault: CloudFault | null, google: boolean): Response {
    const refusal = fault && REFUSALS[fault];
    if (refusal) return answer(refusal[0], refusal[1], '', fault === 'rateLimited' ? { 'retry-after': '20' } : {});
    const audio = fault === 'emptyBody' ? '' : fault === 'corruptAudio' ? 'noise' : encodeSpeech(text);
    return answer(200, 'OK', google ? JSON.stringify({ audioContent: window.btoa(audio) }) : audio);
}

/** The slice of Response the providers read, without a body stream that runs on real time. */
function answer(status: number, statusText: string, body: string, headers: Record<string, string> = {}): Response {
    return {
        ok: status < 300,
        status,
        statusText,
        headers: new Headers(headers),
        text: async () => body,
        json: async () => JSON.parse(body),
        blob: async () => new SimBlob([body], { type: 'audio/mpeg' }),
    } as unknown as Response;
}

/** The audio cache without IndexedDB, which would answer on real time. */
class SimTTSCache extends TTSCache {
    private readonly rows = new Map<string, CacheAudioBlob>();

    override async generateKey(text: string, voiceId: string): Promise<string> {
        return `${text}|${voiceId}`;
    }

    override async get(key: string): Promise<CacheAudioBlob | undefined> {
        return this.rows.get(key);
    }

    override async put(key: string, audio: ArrayBuffer): Promise<void> {
        this.rows.set(key, { key, audio, createdAt: Date.now(), lastAccessed: Date.now() } as CacheAudioBlob);
    }
}

type CloudBuilder = (sink: AudioSink, cache: TTSCache) => ITTSProvider;

const CLOUDS = {
    google: { voice: 'en-US-Standard-A', build: (sink, cache) => new GoogleTTSProvider('key', sink, cache) },
    openai: { voice: 'alloy', build: (sink, cache) => new OpenAIProvider('key', sink, cache) },
    lemonfox: { voice: 'heart', build: (sink, cache) => new LemonFoxProvider('key', sink, cache) },
} as const satisfies Record<string, { voice: string; build: CloudBuilder }>;

type CloudName = keyof typeof CLOUDS;
export const CLOUD_NAMES = Object.keys(CLOUDS) as CloudName[];

/** A session on a cloud voice. Dispose it in afterEach: it replaces globals. */
export class CloudSession {
    readonly server = new SimCloudServer();
    readonly audio = new SimAudioOutput();
    private readonly cache = new SimTTSCache();
    private readonly undo: Array<() => void> = [];
    private player!: AudioElementPlayer;
    rig!: TtsRig;

    static async open(cloud: CloudName = 'openai', options: TtsRigOptions = {}): Promise<CloudSession> {
        const session = new CloudSession();
        try {
            await session.start(cloud, options);
        } catch (error) {
            session.dispose();
            throw error;
        }
        return session;
    }

    private async start(cloud: CloudName, options: TtsRigOptions): Promise<void> {
        const { server, audio } = this;
        this.replace(globalThis, 'fetch', server.fetch);
        this.replace(globalThis, 'Blob', SimBlob);
        this.replace(URL, 'createObjectURL', audio.createObjectURL);
        this.replace(URL, 'revokeObjectURL', audio.revokeObjectURL);
        this.replace(globalThis, 'Audio', function Audio() { return new SimAudioElement(audio); });
        this.player = new AudioElementPlayer();
        const rig = this.rig = await TtsRig.create({ ...options, speakers: [audio, ...(options.speakers ?? [])] });
        audio.now = () => rig.clock.now;
        audio.report = (what, text) => rig.timeline.record('device', what, JSON.stringify(text));
        await this.use(cloud);
    }

    /** Pick this cloud service, and one of its voices, in the settings. */
    async use(cloud: CloudName): Promise<void> {
        const { voice, build } = CLOUDS[cloud];
        void this.rig.engine.setProvider(build(this.player, this.cache));
        await this.rig.setVoice(voice);
    }

    /** Requests per sentence, for sentences that were paid for more than once. */
    get paidTwice(): string[] {
        const paid = this.server.requests.filter((r) => r.outcome === 'answered').map((r) => `${r.voice}: ${r.text}`);
        return paid.filter((line, i) => paid.indexOf(line) !== i);
    }

    async close(): Promise<void> {
        await this.rig.close();
        this.dispose();
    }

    dispose(): void {
        this.rig?.dispose();
        this.undo.splice(0).reverse().forEach((undo) => undo());
    }

    private replace(target: object, name: string, value: unknown): void {
        const before: unknown = Reflect.get(target, name);
        Reflect.set(target, name, value);
        this.undo.push(() => { Reflect.set(target, name, before); });
    }
}
