/**
 * SimNativeTts: the phone's own speech engine, behind the Capacitor plugin.
 *
 * Modelled on the source of `@capacitor-community/text-to-speech` 6.1.0, whose
 * behaviour differs from a browser's in ways that matter:
 *
 *  - every call crosses the bridge, so it takes effect a moment after it is made
 *    and its answer arrives a moment after that, always in order;
 *  - speak() resolves when the text has been SPOKEN, not when it starts;
 *  - queueStrategy 0 stops everything first, 1 waits behind what is queued;
 *  - Android's stop() forgets its callers: a speak() it cuts off never settles.
 *    On iOS the same speak() resolves, exactly as if it had been read;
 *  - an utterance that fails does not stop the queue: the next one just starts;
 *  - a voice is chosen by its position in the voice list, and a position that
 *    does not exist is ignored without an error.
 *
 * The provider imports the plugin module, so a test file hands it over:
 *
 *     vi.mock('@capacitor-community/text-to-speech', async () =>
 *         (await import('./nativeTts')).nativeSpeechModule);
 */
import { vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import type { SpeechSynthesisVoice, TTSOptions } from '@capacitor-community/text-to-speech';
import type { SimSpeaker, TtsRig, TtsRigOptions } from './rig';
import type { SimTimeline } from './timeline';

interface NativeTtsProfile {
    readonly platform: 'android' | 'ios';
    /** One way across the bridge. */
    readonly bridgeMs: number;
    /** From reaching the front of the queue to the first sound. */
    readonly startLatencyMs: number;
    /** Speaking time of one word at rate 1. */
    readonly msPerWord: number;
    /** Android binds to its speech service in the background: until then every call is refused. */
    readonly readyAfterMs: number;
}

/** What became of one speak() call that reached the device. */
interface NativeRecord {
    readonly text: string;
    readonly lang: string;
    /** The voice it is really spoken with. */
    readonly voice: string;
    readonly rate: number;
    begun: boolean;
    outcome: 'queued' | 'speaking' | 'finished' | 'cut' | 'failed';
}

interface NativeJob {
    readonly record: NativeRecord;
    readonly words: ReadonlyArray<{ start: number; end: number }>;
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout> | null;
}

type RangeListener = (info: { start: number; end: number; spokenWord: string }) => void;

/** Ordered by voiceURI, as the Android plugin sorts them. */
const VOICES: readonly SpeechSynthesisVoice[] = [
    { voiceURI: 'cmn-cn-x-sim', name: 'Chinese China', lang: 'zh-CN', localService: true, default: false },
    { voiceURI: 'en-gb-x-sim', name: 'English United Kingdom', lang: 'en-GB', localService: true, default: false },
    { voiceURI: 'en-us-x-sim-a', name: 'English United States', lang: 'en-US', localService: true, default: false },
    { voiceURI: 'en-us-x-sim-b', name: 'English United States', lang: 'en-US', localService: true, default: false },
];

/** The voice the system picks for a language, or undefined when it does not speak it. */
function systemVoice(lang: string): SpeechSynthesisVoice | undefined {
    const language = lang.split('-')[0];
    return VOICES.find((voice) => voice.lang === lang) ?? VOICES.find((voice) => voice.lang.split('-')[0] === language);
}

class SimNativeTts implements SimSpeaker {
    /** Every speak() the device accepted, oldest first. */
    readonly utterances: NativeRecord[] = [];
    timeline: SimTimeline | null = null;

    private readonly profile: NativeTtsProfile;
    private readonly queue: NativeJob[] = [];
    private current: NativeJob | null = null;
    private readonly listeners = new Set<RangeListener>();
    private readonly failures: number[] = [];
    /** First use, because the simulated clock does not exist yet at construction. */
    private bornAt: number | null = null;

    constructor(profile: Partial<NativeTtsProfile> = {}) {
        this.profile = { platform: 'android', bridgeMs: 5, startLatencyMs: 30, msPerWord: 300, readyAfterMs: 0, ...profile };
    }

    get audible(): string | null {
        return this.current?.record.outcome === 'speaking' ? this.current.record.text : null;
    }

    /** Sentences the device read to the end, in order. */
    get heard(): string[] {
        return this.utterances.filter((record) => record.outcome === 'finished').map((record) => record.text);
    }

    /** Sentences the device was asked to read, in order, heard or not. */
    get asked(): string[] {
        return this.utterances.map((record) => record.text);
    }

    /** Make the next utterance to reach the front of the queue fail after `afterWords` words. */
    failNext(afterWords = 0): void {
        this.failures.push(afterWords);
    }

    // --- The plugin's methods ---

    speak(options: TTSOptions): Promise<void> {
        return this.call((resolve, reject) => {
            const { text, lang = 'en-US', rate = 1, voice = -1, queueStrategy = 0 } = options;
            const fallback = systemVoice(lang);
            if (!fallback) {
                reject(new Error('This language is not supported.'));
                return;
            }
            if (queueStrategy === 0) this.silence();
            const record: NativeRecord = {
                text, lang, voice: (VOICES[voice] ?? fallback).voiceURI, rate, begun: false, outcome: 'queued',
            };
            this.utterances.push(record);
            const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
            this.queue.push({ record, words, resolve, reject, timer: null });
            this.pump();
        });
    }

    stop(): Promise<void> {
        return this.call((resolve) => {
            this.silence();
            resolve();
        });
    }

    getSupportedVoices(): Promise<{ voices: SpeechSynthesisVoice[] }> {
        return this.call((resolve) => resolve({ voices: [...VOICES] }));
    }

    async addListener(_event: 'onRangeStart', listener: RangeListener): Promise<{ remove: () => Promise<void> }> {
        this.listeners.add(listener);
        return { remove: async () => { this.listeners.delete(listener); } };
    }

    // --- The device ---

    /** Cross the bridge, run `native` there, and bring its answer back. */
    private call<T>(native: (resolve: (value: T) => void, reject: (error: Error) => void) => void): Promise<T> {
        this.bornAt ??= Date.now();
        const readyAt = this.bornAt + this.profile.readyAfterMs;
        return new Promise<T>((resolve, reject) => {
            const refuse = (error: Error) => this.crossBridge(() => reject(error));
            this.crossBridge(() => {
                if (Date.now() < readyAt) refuse(new Error('Not yet initialized or not available on this device.'));
                else native((value) => this.crossBridge(() => resolve(value)), refuse);
            });
        });
    }

    private crossBridge(arrive: () => void): void {
        setTimeout(arrive, this.profile.bridgeMs);
    }

    private pump(): void {
        if (this.current) return;
        const job = this.queue.shift();
        if (!job) return;
        this.current = job;
        const failAfter = this.failures.shift() ?? Infinity;
        job.timer = setTimeout(() => this.sayWord(job, 0, failAfter), this.profile.startLatencyMs);
    }

    private sayWord(job: NativeJob, index: number, failAfter: number): void {
        const word = job.words[index];
        if (index >= failAfter || !word) {
            const failed = index >= failAfter;
            job.record.outcome = failed ? 'failed' : 'finished';
            this.timeline?.record('device', failed ? 'fails' : 'finishes', JSON.stringify(job.record.text));
            this.current = null;
            if (failed) job.reject(new Error('Failed to read text.'));
            else job.resolve();
            this.pump();
            return;
        }
        if (!job.record.begun) {
            job.record.begun = true;
            job.record.outcome = 'speaking';
            this.timeline?.record('device', 'speaks', JSON.stringify(job.record.text));
        }
        const spokenWord = job.record.text.slice(word.start, word.end);
        this.crossBridge(() => this.listeners.forEach((listener) => listener({ ...word, spokenWord })));
        job.timer = setTimeout(() => this.sayWord(job, index + 1, failAfter), this.profile.msPerWord / job.record.rate);
    }

    /** What stop() and a flushing speak() do to everything spoken or queued. */
    private silence(): void {
        const removed = [...(this.current ? [this.current] : []), ...this.queue.splice(0)];
        this.current = null;
        for (const job of removed) {
            if (job.timer !== null) clearTimeout(job.timer);
            job.record.outcome = 'cut';
            if (job.record.begun) this.timeline?.record('device', 'is cut off in', JSON.stringify(job.record.text));
            if (this.profile.platform === 'ios') job.resolve();
        }
    }
}

let device: SimNativeTts | null = null;

function plugged(): SimNativeTts {
    if (!device) throw new Error('[ttsSim] no native device: create the rig with createNativeRig()');
    return device;
}

/** Stands in for the plugin module and talks to the device of the latest {@link createNativeRig}. */
export const nativeSpeechModule = {
    TextToSpeech: {
        speak: (options: TTSOptions) => plugged().speak(options),
        stop: () => plugged().stop(),
        getSupportedVoices: () => plugged().getSupportedVoices(),
        addListener: (event: 'onRangeStart', listener: RangeListener) => plugged().addListener(event, listener),
    },
};

/** A rig on a simulated phone. The caller restores mocks after each test. */
export async function createNativeRig(
    profile: Partial<NativeTtsProfile> = {}, options: TtsRigOptions = {},
): Promise<{ rig: TtsRig; phone: SimNativeTts }> {
    // Loaded late: the rig imports the provider, which imports the plugin, which is this file.
    const { TtsRig } = await import('./rig');
    const platform = profile.platform ?? 'android';
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue(platform);
    const phone = new SimNativeTts(profile);
    device = phone;
    const rig = await TtsRig.create({ ...options, speakers: [phone, ...(options.speakers ?? [])] });
    phone.timeline = rig.timeline;
    rig.host.ctx.platformName = platform;
    return { rig, phone };
}
