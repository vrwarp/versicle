/**
 * AppRig: the read-aloud controls the user actually sees, on top of
 * {@link TtsRig}.
 *
 * The real `TtsController` and the real playback and settings stores drive the
 * rig's engine through {@link EngineLink}, which stands in for the worker
 * handle. A scenario changes settings and presses the button the way the
 * components do, then reads what is on screen: the button, the highlighted
 * sentence, the queue, the voice and the error toasts.
 */
import { TtsController } from '@app/tts/TtsController';
import { offersPause, type PlaybackSnapshot, type SnapshotListener, type TtsEngine } from '@lib/tts/engine/TtsEngine';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { TtsRig, type TtsRigOptions } from './rig';

/** How long the screen may trail the sound, in simulated ms. */
const SCREEN_GRACE_MS = 100;

type Settings = ReturnType<typeof useTTSSettingsStore.getState>;

export interface AppRigOptions extends TtsRigOptions {
    /** How long the engine worker takes to boot; commands sent earlier wait. Default 0. */
    readonly bootMs?: number;
    /** Settings saved by an earlier visit. */
    readonly saved?: Partial<Settings>;
}

/**
 * The app's side of the worker boundary. Like the real handle, commands wait
 * for the boot, arrive in order and later than they were sent, and settle
 * before the engine has carried them out; questions wait for their answer.
 */
function linkEngine(rig: TtsRig, booted: Promise<void>): TtsEngine {
    const questions = new Set<PropertyKey>([
        'init', 'getVoices', 'downloadVoice', 'deleteVoice', 'isVoiceDownloaded', 'skipToNextSection', 'skipToPreviousSection',
    ]);
    let cached: PlaybackSnapshot = rig.engine.snapshot();
    const listeners = new Set<SnapshotListener>();
    void booted.then(() => rig.engine.subscribe((snapshot) => {
        // A snapshot without a queue means the queue has not changed.
        cached = snapshot.queue ? snapshot : { ...snapshot, queue: cached.queue };
        listeners.forEach((listener) => listener(cached));
    }));
    return new Proxy<TtsEngine>(rig.engine, {
        get(engine, name) {
            if (name === 'whenReady') return () => booted;
            if (name === 'snapshot') return () => cached;
            if (name === 'subscribe') {
                return (listener: SnapshotListener) => {
                    listeners.add(listener);
                    return () => { listeners.delete(listener); };
                };
            }
            const member: unknown = Reflect.get(engine, name);
            if (typeof member !== 'function') return member;
            return (...args: unknown[]) => {
                const answer = booted.then((): unknown => Reflect.apply(member, engine, args));
                return questions.has(name) ? answer : Promise.resolve();
            };
        },
    });
}

export class AppRig {
    /** Error messages shown to the user, in order. */
    readonly toasts: string[] = [];
    private readonly undo: Array<() => void> = [];
    private readonly broken: string[] = [];
    private readonly wrongSince = new Map<string, number>();

    static async create({ bootMs = 0, saved = {}, ...options }: AppRigOptions = {}): Promise<AppRig> {
        // The stores outlive a rig, so every session starts from the shipped defaults.
        useTTSPlaybackStore.setState(useTTSPlaybackStore.getInitialState(), true);
        useTTSSettingsStore.setState({ ...useTTSSettingsStore.getInitialState(), ...saved }, true);
        const rig = await TtsRig.create(options);
        const booted = new Promise<void>((resolve) => { setTimeout(resolve, bootMs); });
        return new AppRig(rig, new TtsController(linkEngine(rig, booted)));
    }

    private constructor(readonly rig: TtsRig, private readonly controller: TtsController) {
        // The engine reads the language from, and writes it to, the settings
        // the user sees. The write crosses the worker boundary, so it lands later.
        const { config } = rig.host.ctx;
        const keepLanguage = config.setActiveLanguage;
        config.setActiveLanguage = (language) => {
            keepLanguage(language);
            setTimeout(() => useTTSSettingsStore.getState().setActiveLanguage(language), 0);
        };
        this.undo.push(useTTSSettingsStore.subscribe(({ activeLanguage }) => keepLanguage(activeLanguage)));
        // The reader shows an error and clears it once the store update has settled.
        this.undo.push(useTTSPlaybackStore.subscribe(({ lastError }, before) => {
            if (lastError === null || lastError === before.lastError) return;
            queueMicrotask(() => {
                const shown = useTTSPlaybackStore.getState().lastError;
                if (shown === null) return;
                this.toasts.push(shown);
                useTTSPlaybackStore.getState().clearError();
            });
        }));
        rig.clock.onStep(() => this.checkScreen());
        controller.initialize();
    }

    /** What the user sees. */
    get screen() {
        const { status, isPlaying, activeCfi, queue, currentIndex, voices, voice } = useTTSPlaybackStore.getState();
        return {
            status,
            button: offersPause({ isPlaying, status }) ? 'pause' as const : 'play' as const,
            /** The highlighted sentence, or null when nothing is highlighted. */
            sentence: status === 'stopped' || !activeCfi ? null : this.rig.host.textAt(activeCfi) ?? null,
            /** The queue row marked as current. */
            row: queue[currentIndex]?.text ?? null,
            queue: queue.map((item) => item.text),
            voices: voices.map((v) => v.id),
            voice: voice?.id ?? null,
        };
    }

    get settings(): Settings {
        return useTTSSettingsStore.getState();
    }

    /** The voice of the utterance begun last. */
    get heardVoice(): string | null {
        return this.rig.speech.records.filter((record) => record.startedAt !== null).at(-1)?.voice ?? null;
    }

    /** Open a book the way the reader does: name the book, load the voices. */
    openBook(bookId: string): Promise<void> {
        return this.act(`opens book ${bookId} in the reader`, () => {
            this.controller.setBookId(bookId);
            void this.controller.loadVoices();
        });
    }

    /** Press the play/pause button, which does whatever it currently shows. */
    pressButton(): Promise<void> {
        const { button } = this.screen;
        return this.act(`presses the ${button} button`, () => this.controller[button]());
    }

    /** The user pages to a chapter; `autoPlay` when they ask to hear it. */
    openChapter(sectionId: string, autoPlay = true): Promise<void> {
        return this.act(`opens ${sectionId}`, () => this.controller.loadSectionBySectionId(sectionId, autoPlay));
    }

    /** Change something on the settings screen. */
    change(what: string, change: (settings: Settings) => void): Promise<void> {
        return this.act(`changes ${what}`, () => change(this.settings));
    }

    /** End the session. Throws if the engine or the screen ever broke a rule. */
    async close(): Promise<void> {
        const story = this.rig.timeline;
        try {
            await this.rig.close();
        } finally {
            this.dispose();
        }
        if (this.broken.length > 0) throw new Error(`[ttsSim] the screen was wrong:\n- ${this.broken.join('\n- ')}\n\n${story.tail()}`);
    }

    /** Safe to call twice. */
    dispose(): void {
        this.undo.splice(0).forEach((undo) => undo());
        this.rig.dispose();
    }

    private async act(what: string, run: () => void): Promise<void> {
        this.rig.timeline.record('user', what);
        run();
        await this.rig.clock.settle();
    }

    /** What the user sees must match what the user hears, except for a moment. */
    private checkScreen(): void {
        const { audible } = this.rig;
        const { button, sentence, row, voice } = this.screen;
        const wrong: Record<string, string | false> = {
            button: audible !== null && button === 'play' && `the button offers Play while ${JSON.stringify(audible)} is heard`,
            sentence: audible !== null && audible !== sentence && `hears ${JSON.stringify(audible)}, sees ${JSON.stringify(sentence)} highlighted`,
            row: audible !== null && audible !== row && `hears ${JSON.stringify(audible)}, the queue marks ${JSON.stringify(row)}`,
            voice: audible !== null && voice !== null && this.heardVoice !== voice && `hears ${this.heardVoice}, the voice list shows ${voice}`,
        };
        for (const [part, problem] of Object.entries(wrong)) {
            if (problem === false) {
                this.wrongSince.delete(part);
                continue;
            }
            const since = this.wrongSince.get(part) ?? this.rig.clock.now;
            this.wrongSince.set(part, since);
            if (this.rig.clock.now - since < SCREEN_GRACE_MS || this.broken.some((line) => line.startsWith(`${part}:`))) continue;
            this.broken.push(`${part}: ${problem}`);
            this.rig.timeline.record('rule', 'SCREEN WRONG', `${part}: ${problem}`);
        }
    }
}
