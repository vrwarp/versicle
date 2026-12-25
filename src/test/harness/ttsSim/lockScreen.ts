/**
 * SimLockScreen: the browser's `navigator.mediaSession` and the `<audio>`
 * element behind the silent keep-alive, so the REAL `PlatformIntegration` and
 * `MediaSessionManager` can run in the simulator. It refuses what browsers
 * refuse and remembers what it was told.
 */

/** The silent loop. It makes no sound, so only whether it runs matters. */
class SimKeepAliveAudio {
    src = '';
    loop = false;
    volume = 1;
    currentTime = 0;
    paused = true;
    readonly error = null;

    play(): Promise<void> {
        this.paused = false;
        return Promise.resolve();
    }

    pause(): void {
        this.paused = true;
    }
}

export class SimLockScreen {
    playbackState: MediaSessionPlaybackState = 'none';
    metadata: MediaMetadataInit | null = null;
    /** Every position state the browser accepted, in order. */
    readonly positions: Required<MediaPositionState>[] = [];
    /** Position states the browser threw on. */
    readonly rejected: MediaPositionState[] = [];
    private readonly handlers = new Map<MediaSessionAction, MediaSessionActionHandler>();
    private readonly audios: SimKeepAliveAudio[] = [];
    private readonly undo: Array<() => void> = [];

    /** Put the globals in place. Do this before the engine is built. */
    constructor() {
        const { audios } = this;
        this.define(globalThis.navigator, 'mediaSession', this.session());
        this.define(globalThis, 'MediaMetadata', class {
            constructor(init: MediaMetadataInit) { Object.assign(this, init); }
        });
        this.define(globalThis, 'Audio', class extends SimKeepAliveAudio {
            constructor() {
                super();
                audios.push(this);
            }
        });
    }

    get position(): Required<MediaPositionState> | undefined {
        return this.positions.at(-1);
    }

    /** True while the keep-alive holds the audio session. */
    get keptAlive(): boolean {
        return this.audios.some((audio) => !audio.paused);
    }

    /** Press a button, as the OS does. Throws if the page never registered it. */
    press(action: MediaSessionAction, details: { seekTime?: number } = {}): void {
        const handler = this.handlers.get(action);
        if (!handler) throw new Error(`[ttsSim] no handler for the '${action}' button`);
        handler({ action, ...details });
    }

    dispose(): void {
        this.undo.splice(0).forEach((undo) => undo());
    }

    private session() {
        // Arrow functions below need the lock screen, the accessors need it by name.
        const state = {
            setActionHandler: (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
                if (handler) this.handlers.set(action, handler);
                else this.handlers.delete(action);
            },
            setPositionState: (position?: MediaPositionState) => this.setPositionState(position),
        };
        return Object.defineProperties(state, {
            playbackState: {
                get: () => this.playbackState,
                set: (value: MediaSessionPlaybackState) => { this.playbackState = value; },
            },
            metadata: {
                get: () => this.metadata,
                set: (value: MediaMetadataInit | null) => { this.metadata = value; },
            },
        });
    }

    /** The checks of the Media Session specification. */
    private setPositionState(state?: MediaPositionState): void {
        if (!state || Object.keys(state).length === 0) return;
        const { duration, position = 0, playbackRate = 1 } = state;
        if (duration === undefined || !(duration >= 0) || !(position >= 0 && position <= duration)
            || !Number.isFinite(position) || !Number.isFinite(playbackRate) || playbackRate === 0) {
            this.rejected.push(state);
            throw new TypeError("Failed to execute 'setPositionState' on 'MediaSession'");
        }
        this.positions.push({ duration, position, playbackRate });
    }

    private define(target: object, name: string, value: unknown): void {
        const before = Object.getOwnPropertyDescriptor(target, name);
        Object.defineProperty(target, name, { configurable: true, writable: true, value });
        this.undo.push(() => {
            if (before) Object.defineProperty(target, name, before);
            else Reflect.deleteProperty(target, name);
        });
    }
}
