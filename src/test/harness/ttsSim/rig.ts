/**
 * TtsRig: the real read-aloud engine on simulated hardware.
 *
 * Everything between the play button and the speaker is production code
 * (`PlaybackController`, `TTSProviderManager`, the provider); everything
 * outside it is simulated (the clock, the browser's speech engine, the library,
 * the lock screen). A scenario presses buttons, lets time pass, and reads what
 * the listener heard:
 *
 *     const rig = await TtsRig.create({ speech: 'lateCancelEnd' });
 *     await rig.open('A');
 *     await rig.play();
 *     await rig.advance(5_000);
 *     await rig.next();
 *     expect(rig.heard).toEqual([...]);
 *     await rig.close();            // throws if any rule was ever broken
 */
import { PlaybackController } from '@lib/tts/engine/PlaybackController';
import type { PlaybackBackendFactory } from '@lib/tts/engine/PlaybackBackend';
import type { PlaybackSnapshot, TtsEngine } from '@lib/tts/engine/TtsEngine';
import type { TTSSettingsData } from '@lib/tts/engine/EngineContext';
import { TTSProviderManager } from '@lib/tts/TTSProviderManager';
import type { MediaPlatformFactory } from '@lib/tts/PlatformIntegration';
import { SimClock } from './clock';
import { SimHost, makeSimBook, makeSimStore, type SimBook, type SimStore } from './host';
import { SimMediaPlatform } from './media';
import { RuleKeeper } from './rules';
import { SimTimeline } from './timeline';
import { SPEECH_ENGINES, SimSpeechSynthesis, installSpeech, type SpeechEngineName, type SpeechEngineProfile, type SpokenRecord } from './webSpeech';

/** One thing that can make noise. The rig listens to all of them at once. */
export interface SimSpeaker {
    /** The text it is saying right now, or null for silence. */
    readonly audible: string | null;
    /** What it has said, stamped with the rig's clock. Counts towards what was heard. */
    readonly records?: readonly SpokenRecord[];
}

/** What a rig hands to {@link TtsRigOptions.transport} to build its engine from. */
export interface RigParts {
    readonly clock: SimClock;
    readonly host: SimHost;
    readonly backend: PlaybackBackendFactory;
    readonly media: MediaPlatformFactory;
}

export interface TtsRigOptions {
    /** Default: books A and B, three chapters of four sentences each. */
    readonly books?: readonly SimBook[];
    /** How the simulated browser speech engine behaves. Default 'polite'. */
    readonly speech?: SpeechEngineName | SpeechEngineProfile;
    /** State left by an earlier rig: this one starts where that one ended. */
    readonly store?: SimStore;
    readonly settings?: Partial<TTSSettingsData>;
    /** Replace the audio side. Default: the real provider manager on the simulated browser. */
    readonly backend?: PlaybackBackendFactory;
    /** Further sound sources (a simulated audio element, a native engine…). */
    readonly speakers?: readonly SimSpeaker[];
    /** Replace the lock-screen side. `rig.media` then hears nothing and presses nothing. */
    readonly platform?: MediaPlatformFactory;
    /** Where the engine lives. Default: in this thread. See workerRig.ts for the other place. */
    readonly transport?: (parts: RigParts) => TtsEngine;
}

export class TtsRig {
    readonly clock = new SimClock();
    readonly timeline = new SimTimeline(() => this.clock.now);
    readonly speech: SimSpeechSynthesis;
    readonly host: SimHost;
    readonly engine: PlaybackController;
    readonly media: SimMediaPlatform;
    /** Every snapshot the engine published. */
    readonly snapshots: PlaybackSnapshot[] = [];
    /** Messages the listener would see as an error. */
    readonly errors: string[] = [];
    private readonly speakers: readonly SimSpeaker[];
    private readonly rules = new RuleKeeper();
    private readonly undo: Array<() => void> = [];
    private readonly inFlight = new Map<number, string>();
    private commandCount = 0;
    private lastStatus = '';
    private previewText: string | null = null;

    /** Build a rig and let the engine finish starting up. */
    static async create(options: TtsRigOptions = {}): Promise<TtsRig> {
        const rig = new TtsRig(options);
        // Loading voices can take (simulated) time, so the clock has to run meanwhile.
        let ready = false;
        void rig.engine.init().then(() => { ready = true; });
        await rig.until('the engine to start up', () => ready, 10_000);
        return rig;
    }

    private constructor(options: TtsRigOptions) {
        const profile = typeof options.speech === 'object' ? options.speech : SPEECH_ENGINES[options.speech ?? 'polite'];
        this.speech = new SimSpeechSynthesis(profile, this.timeline);
        this.undo.push(installSpeech(this.speech));
        this.speakers = [this.speech, ...(options.speakers ?? [])];
        this.host = new SimHost(
            options.books ?? [makeSimBook('A'), makeSimBook('B')],
            options.store ?? makeSimStore(),
            options.settings ?? {},
            this.timeline,
        );

        let media: SimMediaPlatform | null = null;
        const parts: RigParts = {
            clock: this.clock,
            host: this.host,
            backend: options.backend ?? ((events) => new TTSProviderManager(events)),
            media: (events) => {
                media = new SimMediaPlatform(events, this.timeline);
                return options.platform?.(events) ?? media;
            },
        };
        // Scenarios use the engine interface; the few that reach for controller-only
        // members (next, prev, setQueue) are in-thread scenarios, hence the concrete type.
        this.engine = options.transport
            ? options.transport(parts) as PlaybackController
            : PlaybackController.createWithContext(parts.host.ctx, parts.backend, parts.media);
        if (!media) throw new Error('[ttsSim] the engine never built its media platform');
        this.media = media;

        this.engine.subscribe((snapshot) => {
            this.snapshots.push(snapshot);
            if (snapshot.error) {
                this.errors.push(snapshot.error.message);
                this.timeline.record('engine', 'reports an error', snapshot.error.message);
            }
            const line = `${snapshot.status} [${snapshot.sectionIndex}:${snapshot.index}]`;
            if (line !== this.lastStatus) this.timeline.record('engine', 'is', line);
            this.lastStatus = line;
        });
        this.clock.onStep(() => this.rules.check(this));
    }

    // --- What the listener experiences ---

    /** What can be heard right now, or null for silence. Two voices at once are a broken rule by themselves. */
    get audible(): string | null {
        const voices = this.speakers.map((speaker) => speaker.audible).filter((text) => text !== null);
        return voices.length > 0 ? voices.join(' + ') : null;
    }

    /** Sentences that were read to the end, in order. */
    get heard(): string[] {
        return this.spoken.filter((record) => record.outcome === 'finished').map((record) => record.text);
    }

    /** Sentences that were begun, in order, including those cut off. */
    get begun(): string[] {
        return this.spoken.map((record) => record.text);
    }

    /** What every speaker began to say, oldest first. */
    private get spoken(): SpokenRecord[] {
        return this.speakers.flatMap((speaker) => speaker.records ?? [])
            .filter((record) => record.startedAt !== null)
            .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
    }

    get status(): PlaybackSnapshot['status'] {
        return this.engine.snapshot().status;
    }

    /** The sentence the engine considers current. */
    get current(): string | undefined {
        const { queue, index } = this.engine.snapshot();
        return queue?.[index]?.text;
    }

    /** True while an injected 'stall' has the device hung: silence is then the device's fault. */
    get deviceStalled(): boolean {
        return this.speech.records.at(-1)?.outcome === 'stalled';
    }

    /** True while the sample text of the last {@link preview} is what can be heard. Not every command ends it. */
    get previewing(): boolean {
        return this.previewText !== null && this.audible === this.previewText;
    }

    /** Commands whose promise has not settled yet. */
    get pendingCommands(): string[] {
        return [...this.inFlight.values()];
    }

    /** Rules broken so far. */
    get violations(): readonly string[] {
        return this.rules.violations;
    }

    // --- What the listener does. Each presses the button and lets the immediate
    //     consequences happen; none waits for speech to finish. ---

    open(bookId: string | null): Promise<void> {
        return this.command(`opens book ${bookId}`, () => this.engine.setBookId(bookId));
    }

    play(): Promise<void> {
        return this.command('presses play', () => this.engine.play());
    }

    pause(): Promise<void> {
        return this.command('presses pause', () => this.engine.pause());
    }

    stop(): Promise<void> {
        return this.command('presses stop', () => this.engine.stop());
    }

    next(): Promise<void> {
        return this.command('skips forward', () => this.engine.next());
    }

    prev(): Promise<void> {
        return this.command('skips back', () => this.engine.prev());
    }

    jumpTo(index: number): Promise<void> {
        return this.command(`taps sentence ${index}`, () => this.engine.jumpTo(index));
    }

    /** Relative seek, as the ±10s buttons send it. */
    seek(offset: number): Promise<void> {
        return this.command(`seeks ${offset}`, () => this.engine.seek(offset));
    }

    loadChapter(index: number, autoPlay = true): Promise<void> {
        return this.command(`opens chapter ${index}${autoPlay ? '' : ' without playing'}`, () => this.engine.loadSection(index, autoPlay));
    }

    nextChapter(): Promise<void> {
        return this.command('skips to the next chapter', () => this.engine.skipToNextSection());
    }

    prevChapter(): Promise<void> {
        return this.command('skips to the previous chapter', () => this.engine.skipToPreviousSection());
    }

    setSpeed(speed: number): Promise<void> {
        return this.command(`sets speed ${speed}`, () => this.engine.setSpeed(speed));
    }

    setVoice(voiceId: string): Promise<void> {
        return this.command(`picks voice ${voiceId}`, () => this.engine.setVoice(voiceId));
    }

    preview(text: string): Promise<void> {
        this.previewText = text;
        return this.command('previews a voice', () => this.engine.preview(text));
    }

    /** Let `ms` of simulated time pass. */
    advance(ms: number): Promise<void> {
        return this.clock.advance(ms);
    }

    /** Let time pass until `done()`; fails with the timeline when it never happens. */
    async until(what: string, done: () => boolean, limitMs?: number): Promise<void> {
        try {
            await this.clock.until(what, done, limitMs);
        } catch (error) {
            throw new Error(`${(error as Error).message}\n${this.timeline.tail()}`, { cause: error });
        }
    }

    /** End the session. Throws, with the story so far, if any rule was broken along the way. */
    async close(): Promise<void> {
        try {
            await this.clock.settle();
            this.rules.check(this);
        } finally {
            this.dispose();
        }
        if (this.violations.length > 0) {
            throw new Error(`[ttsSim] broken rules:\n- ${this.violations.join('\n- ')}\n\n${this.timeline.tail()}`);
        }
    }

    /** Put the globals back without judging the session. Safe to call twice. */
    dispose(): void {
        void this.engine.stop();
        this.undo.splice(0).forEach((undo) => undo());
        this.clock.dispose();
    }

    private async command(what: string, run: () => Promise<unknown> | void): Promise<void> {
        this.timeline.record('user', what);
        const id = ++this.commandCount;
        this.inFlight.set(id, what);
        const settled = () => { this.inFlight.delete(id); };
        Promise.resolve(run()).then(settled, (error: unknown) => {
            settled();
            this.timeline.record('engine', 'command failed', `${what}: ${String(error)}`);
        });
        await this.clock.settle();
    }
}
