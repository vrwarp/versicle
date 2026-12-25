/**
 * SimSpeechSynthesis: a simulated browser speech engine.
 *
 * `window.speechSynthesis` is where most read-aloud bugs come from, because
 * browsers disagree about what it does: what a cancelled utterance fires (an
 * error, an `end`, or nothing) and when, whether cancel() clears the paused
 * flag, when the voice list appears, and what happens to text with nothing to
 * pronounce. Those differences are DATA here ({@link SpeechEngineProfile}), so
 * one scenario can run against every behaviour, and a test can break the
 * engine on purpose ({@link SimSpeechSynthesis.inject}).
 *
 * It uses plain setTimeout, so it runs on whatever clock is installed.
 */
import type { SimTimeline } from './timeline';

export interface SpeechEngineProfile {
    readonly name: string;
    /** Delay between speak() reaching the front of the queue and `start`. */
    readonly startLatencyMs: number;
    /** Speaking time of one word at rate 1. */
    readonly msPerWord: number;
    /** When getVoices() fills up and `voiceschanged` fires. 0: filled from the start. */
    readonly voicesAfterMs: number;
    /** What an utterance fires when cancel() removes it. */
    readonly onCancel: 'error' | 'end' | 'nothing';
    /** How long after cancel() that event arrives. 0: inside the cancel() call. */
    readonly cancelEventDelayMs: number;
    /** The specification says cancel() leaves the paused flag alone. Not every engine agrees. */
    readonly cancelKeepsPaused: boolean;
    /** False where pause() just ends speech (Chrome on Android). */
    readonly pauseWorks: boolean;
    /** What an utterance with no words fires. */
    readonly onSilentText: 'start-end' | 'end' | 'nothing';
    /** Whether word `boundary` events exist. */
    readonly boundaries: boolean;
}

const base: SpeechEngineProfile = {
    name: 'polite',
    startLatencyMs: 20,
    msPerWord: 300,
    voicesAfterMs: 0,
    onCancel: 'error',
    cancelEventDelayMs: 0,
    cancelKeepsPaused: false,
    pauseWorks: true,
    onSilentText: 'start-end',
    boundaries: true,
};

/**
 * Named behaviours. Each isolates a family of quirks seen in the wild; none
 * claims to be an exact copy of one browser version.
 */
export const SPEECH_ENGINES = {
    /** Does the obvious thing, at once. */
    polite: base,
    /** Reports a cancelled utterance a moment LATER, when the next one is already queued. */
    lateCancelError: { ...base, name: 'lateCancelError', voicesAfterMs: 150, cancelEventDelayMs: 5 },
    /** Reports a cancelled utterance as a normal `end`, a moment later. */
    lateCancelEnd: { ...base, name: 'lateCancelEnd', onCancel: 'end', cancelEventDelayMs: 40, boundaries: false },
    /** Says nothing at all about a cancelled utterance, or about text with no words. */
    silent: { ...base, name: 'silent', onCancel: 'nothing', onSilentText: 'nothing', boundaries: false },
    /** Follows the specification to the letter: cancel() does not un-pause. */
    strictPaused: { ...base, name: 'strictPaused', cancelKeepsPaused: true, cancelEventDelayMs: 5 },
    /** pause() ends speech, and word-less text ends without ever starting. */
    noPause: { ...base, name: 'noPause', pauseWorks: false, onSilentText: 'end', startLatencyMs: 250 },
} as const satisfies Record<string, SpeechEngineProfile>;

export type SpeechEngineName = keyof typeof SPEECH_ENGINES;

/** A fault for the next utterance that reaches the front of the queue. */
export type SpeechFault =
    /** Fails before `start`. */
    | { kind: 'refuse'; code: string }
    /** Fails after `afterWords` words. */
    | { kind: 'die'; code: string; afterWords: number }
    /** Goes quiet after `afterWords` words and never fires another event. */
    | { kind: 'stall'; afterWords: number };

export interface SimVoice {
    readonly name: string;
    readonly lang: string;
    readonly voiceURI: string;
    readonly localService: boolean;
    readonly default: boolean;
}

const VOICES: readonly SimVoice[] = [
    { name: 'Sim English', lang: 'en-US', voiceURI: 'sim-en', localService: true, default: true },
    { name: 'Sim British', lang: 'en-GB', voiceURI: 'sim-gb', localService: true, default: false },
    { name: 'Sim Mandarin', lang: 'zh-CN', voiceURI: 'sim-zh', localService: true, default: false },
];

export class SimSpeechEvent extends Event {
    readonly charIndex: number;
    readonly charLength: number;
    readonly name: string;
    readonly error: string;
    readonly utterance: SimUtterance;

    constructor(type: string, utterance: SimUtterance, init: { charIndex?: number; charLength?: number; name?: string; error?: string } = {}) {
        super(type);
        this.utterance = utterance;
        this.charIndex = init.charIndex ?? 0;
        this.charLength = init.charLength ?? 0;
        this.name = init.name ?? '';
        this.error = init.error ?? '';
    }
}

type SpeechHandler = ((event: SimSpeechEvent) => void) | null;

/** Stands in for `SpeechSynthesisUtterance`. */
export class SimUtterance extends EventTarget {
    text: string;
    lang = '';
    voice: SimVoice | null = null;
    rate = 1;
    pitch = 1;
    volume = 1;
    onstart: SpeechHandler = null;
    onend: SpeechHandler = null;
    onerror: SpeechHandler = null;
    onpause: SpeechHandler = null;
    onresume: SpeechHandler = null;
    onboundary: SpeechHandler = null;
    onmark: SpeechHandler = null;

    constructor(text = '') {
        super();
        this.text = text;
    }
}

/** What became of one utterance. */
export interface SpokenRecord {
    readonly text: string;
    readonly voice: string | null;
    readonly lang: string;
    readonly rate: number;
    startedAt: number | null;
    endedAt: number | null;
    outcome: 'queued' | 'speaking' | 'finished' | 'cut' | 'failed' | 'stalled';
}

interface Job {
    readonly utterance: SimUtterance;
    readonly record: SpokenRecord;
    readonly words: Array<{ index: number; length: number }>;
    nextWord: number;
    fault: SpeechFault | null;
    /** The step to run when the current wait is over, and how much of that wait is left. */
    step: (() => void) | null;
    remainingMs: number;
    waitingSince: number;
    timer: ReturnType<typeof setTimeout> | null;
}

export class SimSpeechSynthesis extends EventTarget {
    onvoiceschanged: ((event: Event) => void) | null = null;
    paused = false;
    /** Every utterance ever handed to speak(), oldest first. */
    readonly records: SpokenRecord[] = [];

    private queue: Job[] = [];
    private current: Job | null = null;
    private readonly faults: SpeechFault[] = [];
    private voices: readonly SimVoice[] = [];
    private readonly bornAt = Date.now();

    constructor(
        readonly profile: SpeechEngineProfile = SPEECH_ENGINES.polite,
        private readonly timeline?: SimTimeline,
    ) {
        super();
        if (profile.voicesAfterMs === 0) {
            this.voices = VOICES;
        } else {
            setTimeout(() => {
                this.voices = VOICES;
                const event = new Event('voiceschanged');
                this.onvoiceschanged?.(event);
                this.dispatchEvent(event);
            }, profile.voicesAfterMs);
        }
    }

    get speaking(): boolean {
        return this.current !== null;
    }

    get pending(): boolean {
        return this.queue.length > 0;
    }

    /** The text coming out of the speaker right now, or null for silence. */
    get audible(): string | null {
        const job = this.current;
        return job && !this.paused && job.record.outcome === 'speaking' ? job.record.text : null;
    }

    getVoices(): SimVoice[] {
        return [...this.voices];
    }

    /** Break the next utterance to reach the front of the queue. Faults queue up. */
    inject(fault: SpeechFault): void {
        this.faults.push(fault);
    }

    /** Forget injected faults that no utterance has met yet: the device is well again. */
    clearFaults(): void {
        this.faults.length = 0;
    }

    speak(utterance: SimUtterance): void {
        const record: SpokenRecord = {
            text: utterance.text,
            voice: utterance.voice?.name ?? null,
            lang: utterance.lang,
            rate: utterance.rate,
            startedAt: null,
            endedAt: null,
            outcome: 'queued',
        };
        this.records.push(record);
        const words = [...utterance.text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ index: m.index, length: m[0].length }));
        this.queue.push({
            utterance, record, words, nextWord: 0, fault: null, step: null, remainingMs: 0, waitingSince: 0, timer: null,
        });
        this.pump();
    }

    cancel(): void {
        const removed = [...(this.current ? [this.current] : []), ...this.queue];
        this.current = null;
        this.queue = [];
        if (!this.profile.cancelKeepsPaused) this.paused = false;
        for (const job of removed) this.cut(job);
    }

    pause(): void {
        const job = this.current;
        if (!this.profile.pauseWorks) {
            this.cancel();
            return;
        }
        if (this.paused) return;
        this.paused = true;
        if (!job) return;
        if (job.timer !== null) {
            clearTimeout(job.timer);
            job.timer = null;
            job.remainingMs = Math.max(0, job.remainingMs - (Date.now() - job.waitingSince));
        }
        if (job.record.startedAt !== null) this.fire(job, 'pause');
    }

    resume(): void {
        if (!this.paused) return;
        this.paused = false;
        const job = this.current;
        if (job) {
            if (job.record.startedAt !== null) this.fire(job, 'resume');
            if (job.step) this.wait(job, job.remainingMs, job.step);
        }
        this.pump();
    }

    private get now(): number {
        return Date.now() - this.bornAt;
    }

    private pump(): void {
        if (this.current || this.paused) return;
        const job = this.queue.shift();
        if (!job) return;
        this.current = job;
        job.fault = this.faults.shift() ?? null;
        this.wait(job, this.profile.startLatencyMs, () => this.begin(job));
    }

    private wait(job: Job, ms: number, step: () => void): void {
        job.step = step;
        job.remainingMs = ms;
        job.waitingSince = Date.now();
        job.timer = setTimeout(() => {
            job.timer = null;
            job.step = null;
            step();
        }, ms);
    }

    private begin(job: Job): void {
        if (job.fault?.kind === 'refuse') {
            this.fail(job, job.fault.code);
            return;
        }
        if (job.words.length === 0) {
            if (this.profile.onSilentText === 'start-end') this.fire(job, 'start');
            this.finish(job, this.profile.onSilentText !== 'nothing');
            return;
        }
        job.record.startedAt = this.now;
        job.record.outcome = 'speaking';
        this.timeline?.record('device', 'speaks', quote(job.record.text));
        this.fire(job, 'start');
        // A start handler may have cancelled us.
        if (this.current === job) this.sayNextWord(job);
    }

    private sayNextWord(job: Job): void {
        const { fault } = job;
        if (fault?.kind === 'die' && job.nextWord >= fault.afterWords) {
            this.fail(job, fault.code);
            return;
        }
        if (fault?.kind === 'stall' && job.nextWord >= fault.afterWords) {
            job.record.outcome = 'stalled';
            this.timeline?.record('device', 'goes quiet without a word', quote(job.record.text));
            return;
        }
        const word = job.words[job.nextWord];
        if (!word) {
            this.finish(job, true);
            return;
        }
        if (this.profile.boundaries) {
            this.fire(job, 'boundary', { charIndex: word.index, charLength: word.length, name: 'word' });
            if (this.current !== job) return;
        }
        job.nextWord++;
        this.wait(job, this.profile.msPerWord / (job.utterance.rate || 1), () => this.sayNextWord(job));
    }

    private finish(job: Job, announce: boolean): void {
        job.record.outcome = 'finished';
        job.record.endedAt = this.now;
        this.current = null;
        this.timeline?.record('device', 'finishes', quote(job.record.text));
        if (announce) this.fire(job, 'end', { charIndex: job.utterance.text.length });
        this.pump();
    }

    private fail(job: Job, code: string): void {
        job.record.outcome = 'failed';
        job.record.endedAt = this.now;
        this.current = null;
        this.timeline?.record('device', `fails (${code})`, quote(job.record.text));
        this.fire(job, 'error', { error: code });
        this.pump();
    }

    private cut(job: Job): void {
        if (job.timer !== null) clearTimeout(job.timer);
        const hadStarted = job.record.startedAt !== null;
        job.record.outcome = 'cut';
        job.record.endedAt = this.now;
        if (hadStarted) this.timeline?.record('device', 'is cut off in', quote(job.record.text));
        const report = () => {
            if (this.profile.onCancel === 'error') this.fire(job, 'error', { error: hadStarted ? 'interrupted' : 'canceled' });
            else if (this.profile.onCancel === 'end') this.fire(job, 'end');
        };
        if (this.profile.cancelEventDelayMs === 0) report();
        else setTimeout(report, this.profile.cancelEventDelayMs);
    }

    private fire(job: Job, type: 'start' | 'end' | 'error' | 'pause' | 'resume' | 'boundary', init?: ConstructorParameters<typeof SimSpeechEvent>[2]): void {
        const event = new SimSpeechEvent(type, job.utterance, init);
        job.utterance[`on${type}`]?.(event);
        job.utterance.dispatchEvent(event);
    }
}

function quote(text: string): string {
    return JSON.stringify(text.length > 60 ? `${text.slice(0, 57)}...` : text);
}

/** Put `synth` where the app looks for the browser's speech engine. Returns the undo. */
export function installSpeech(synth: SimSpeechSynthesis): () => void {
    // Assignment, not defineProperty: src/test/setup.ts defines both as
    // writable but not configurable.
    const replacements = { speechSynthesis: synth, SpeechSynthesisUtterance: SimUtterance };
    const before = Object.keys(replacements).map((name) => [name, Reflect.get(window, name)] as const);
    for (const [name, value] of Object.entries(replacements)) Reflect.set(window, name, value);
    return () => {
        for (const [name, value] of before) Reflect.set(window, name, value);
    };
}
