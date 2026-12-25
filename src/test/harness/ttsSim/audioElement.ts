/**
 * SimAudioElement: a stand-in for `new Audio()` on simulated time.
 *
 * It keeps the media-element rules that players trip over: assigning `src`
 * aborts a pending play() and puts the rate back to `defaultPlaybackRate`,
 * play() resolves only once sound begins, pause() rejects a play() still
 * waiting, and a revoked object URL no longer loads.
 *
 * The audio itself is a {@link SimBlob} whose bytes spell out the sentence
 * ({@link encodeSpeech}), so the element knows what it is saying and for how long.
 */
import type { SpokenRecord } from './webSpeech';

const MAGIC = 'SIM-AUDIO:';
const LOAD_MS = 15;
const MS_PER_WORD = 300;
const TIMEUPDATE_MS = 250;

export function encodeSpeech(text: string): string {
    return MAGIC + text;
}

/** A Blob whose bytes are available at once: jsdom's reads them on timers of its own. */
export class SimBlob {
    readonly bytes: Uint8Array;
    readonly type: string;

    constructor(parts: ReadonlyArray<string | ArrayBuffer | Uint8Array | SimBlob> = [], options: { type?: string } = {}) {
        const chunks = parts.map((part) => {
            if (typeof part === 'string') return new TextEncoder().encode(part);
            return part instanceof SimBlob ? part.bytes : new Uint8Array(part);
        });
        this.bytes = Uint8Array.from(chunks.flatMap((chunk) => [...chunk]));
        this.type = options.type ?? '';
    }

    get size(): number {
        return this.bytes.length;
    }

    async arrayBuffer(): Promise<ArrayBuffer> {
        return new Uint8Array(this.bytes).buffer;
    }
}

/** What all audio elements of a session share: object URLs, autoplay policy, the record of what was said. */
export class SimAudioOutput {
    /** Every sentence whose audio began, oldest first. */
    readonly records: SpokenRecord[] = [];
    readonly elements: SimAudioElement[] = [];
    /** Refuse play(), as a browser does before the first tap. */
    autoplayBlocked = false;
    /** Told what the speaker does, once there is a session to tell. */
    report: (what: string, text: string) => void = () => {};
    /** The session's clock. */
    now: () => number = () => 0;
    private readonly files = new Map<string, SimBlob>();
    private urls = 0;

    get audible(): string | null {
        const saying = this.elements.map((element) => element.saying).filter((text) => text !== null);
        return saying.length > 0 ? saying.join(' + ') : null;
    }

    /** Object URLs not yet revoked. */
    get openUrls(): number {
        return this.files.size;
    }

    createObjectURL = (blob: SimBlob): string => {
        const url = `blob:sim/${++this.urls}`;
        this.files.set(url, blob);
        return url;
    };

    revokeObjectURL = (url: string): void => {
        this.files.delete(url);
    };

    /** The sentence behind a URL, or null when it is gone or not audio. */
    decode(url: string): string | null {
        const file = this.files.get(url);
        const content = file ? new TextDecoder().decode(file.bytes) : '';
        return content.startsWith(MAGIC) ? content.slice(MAGIC.length) : null;
    }
}

interface PendingPlay {
    readonly resolve: () => void;
    readonly reject: (reason: DOMException) => void;
}

export class SimAudioElement {
    ontimeupdate: (() => void) | null = null;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    error: { code: number; message: string } | null = null;
    paused = true;
    volume = 1;
    defaultPlaybackRate = 1;

    private url = '';
    private text: string | null = null;
    private rate = 1;
    /** Position in seconds when the clock last started or stopped it. */
    private position = 0;
    private runningSince: number | null = null;
    private pending: PendingPlay[] = [];
    private loading: ReturnType<typeof setTimeout> | null = null;
    private ending: ReturnType<typeof setTimeout> | null = null;
    private ticking: ReturnType<typeof setInterval> | null = null;
    private record: SpokenRecord | null = null;

    constructor(private readonly output: SimAudioOutput) {
        output.elements.push(this);
    }

    /** The sentence coming out of this element right now. */
    get saying(): string | null {
        return this.runningSince !== null ? this.text : null;
    }

    get src(): string {
        return this.url;
    }

    /** The media load algorithm. */
    set src(url: string) {
        this.halt();
        this.cut();
        this.paused = true;
        this.rejectPending('AbortError', 'The play() request was interrupted by a new load request.');
        if (this.loading !== null) clearTimeout(this.loading);
        this.url = url;
        this.text = null;
        this.error = null;
        this.position = 0;
        this.rate = this.defaultPlaybackRate;
        this.loading = setTimeout(() => this.loaded(), LOAD_MS);
    }

    get duration(): number {
        return this.text === null ? NaN : (this.text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) * MS_PER_WORD / 1000;
    }

    get currentTime(): number {
        if (this.runningSince === null) return this.position;
        return Math.min(this.duration, this.position + (Date.now() - this.runningSince) / 1000 * this.rate);
    }

    set currentTime(seconds: number) {
        this.reposition(() => { this.position = seconds; });
    }

    get playbackRate(): number {
        return this.rate;
    }

    set playbackRate(rate: number) {
        this.reposition(() => { this.rate = rate; });
    }

    play(): Promise<void> {
        if (this.output.autoplayBlocked) {
            return Promise.reject(new DOMException('play() failed because the user did not interact with the document first.', 'NotAllowedError'));
        }
        if (this.error) return Promise.reject(new DOMException('The element has no supported sources.', 'NotSupportedError'));
        this.paused = false;
        return new Promise((resolve, reject) => {
            this.pending.push({ resolve, reject });
            if (this.text !== null) this.run();
        });
    }

    pause(): void {
        if (this.paused) return;
        this.halt();
        this.paused = true;
        this.rejectPending('AbortError', 'The play() request was interrupted by a call to pause().');
    }

    private loaded(): void {
        this.loading = null;
        this.text = this.output.decode(this.url);
        if (this.text === null) {
            this.error = { code: 4, message: 'Format error' };
            this.output.report('cannot play', this.url);
            this.onerror?.();
            this.rejectPending('NotSupportedError', 'Failed to load because no supported source was found.');
            return;
        }
        if (!this.paused) this.run();
    }

    private run(): void {
        if (this.runningSince === null) {
            if (this.position >= this.duration) this.position = 0;
            if (!this.record && this.text !== null) {
                this.record = { text: this.text, voice: 'audio', lang: '', rate: this.rate, startedAt: this.output.now(), endedAt: null, outcome: 'speaking' };
                this.output.records.push(this.record);
                this.output.report('speaks', this.text);
            }
            this.startClock();
        }
        this.pending.splice(0).forEach(({ resolve }) => resolve());
    }

    private startClock(): void {
        this.runningSince = Date.now();
        this.ending = setTimeout(() => this.finish(), (this.duration - this.position) * 1000 / this.rate);
        this.ticking = setInterval(() => this.ontimeupdate?.(), TIMEUPDATE_MS);
    }

    /** Stop the sound where it is. */
    private halt(): void {
        this.position = this.currentTime;
        this.runningSince = null;
        if (this.ending !== null) clearTimeout(this.ending);
        if (this.ticking !== null) clearInterval(this.ticking);
    }

    private reposition(change: () => void): void {
        const running = this.runningSince !== null;
        this.halt();
        change();
        if (running) this.startClock();
    }

    private finish(): void {
        this.halt();
        this.position = this.duration;
        this.paused = true;
        if (this.record) {
            this.record.outcome = 'finished';
            this.record.endedAt = this.output.now();
            this.output.report('finishes', this.record.text);
            this.record = null;
        }
        this.ontimeupdate?.();
        this.onended?.();
    }

    private cut(): void {
        if (!this.record) return;
        this.record.outcome = 'cut';
        this.record.endedAt = this.output.now();
        this.record = null;
    }

    private rejectPending(name: string, message: string): void {
        this.pending.splice(0).forEach(({ reject }) => reject(new DOMException(message, name)));
    }
}
