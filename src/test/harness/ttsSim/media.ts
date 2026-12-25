/**
 * SimMediaPlatform: the lock screen, headset buttons and background-audio
 * switch, as the engine sees them. Remembers what it was last told and can
 * press its own buttons.
 */
import type { BackgroundAudioMode } from '@lib/tts/BackgroundAudio';
import type { MediaPlatform, PlatformEvents } from '@lib/tts/PlatformIntegration';
import type { SimTimeline } from './timeline';

export class SimMediaPlatform implements MediaPlatform {
    playbackState: Parameters<MediaPlatform['updatePlaybackState']>[0] = 'stopped';
    metadata: Parameters<MediaPlatform['updateMetadata']>[0] | null = null;
    position: Parameters<MediaPlatform['setPositionState']>[0] | null = null;
    backgroundVolume = 1;
    /** How often the whole media session was torn down. */
    teardowns = 0;
    private mode: BackgroundAudioMode = 'silence';

    constructor(private readonly events: PlatformEvents, private readonly timeline: SimTimeline) {}

    /** Press a button on the lock screen or a headset. */
    press(button: 'play' | 'pause' | 'stop' | 'next' | 'prev' | 'bookmark'): void {
        this.timeline.record('media', `presses ${button}`);
        const { events } = this;
        ({
            play: events.onPlay,
            pause: events.onPause,
            stop: events.onStop,
            next: events.onNext,
            prev: events.onPrev,
            bookmark: events.onBookmark,
        })[button]();
    }

    /** Drag the lock-screen scrubber through `seconds`, the way the OS reports a drag. */
    scrub(...seconds: number[]): void {
        this.timeline.record('media', 'scrubs', seconds.join(' → '));
        seconds.forEach((time) => this.events.onSeekTo(time));
    }

    setBackgroundAudioMode(mode: BackgroundAudioMode): void {
        this.mode = mode;
    }

    getBackgroundAudioMode(): BackgroundAudioMode {
        return this.mode;
    }

    setBackgroundVolume(volume: number): void {
        this.backgroundVolume = volume;
    }

    updatePlaybackState(status: SimMediaPlatform['playbackState']): void {
        this.playbackState = status;
    }

    updateMetadata(metadata: NonNullable<SimMediaPlatform['metadata']>): void {
        this.metadata = metadata;
    }

    setPositionState(state: NonNullable<SimMediaPlatform['position']>): void {
        this.position = state;
    }

    async stop(): Promise<void> {
        this.teardowns++;
        this.metadata = null;
    }
}
