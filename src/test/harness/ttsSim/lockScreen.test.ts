/**
 * The lock screen and headset: every button in every state and a scrub drag,
 * then the real platform integration on a simulated `navigator.mediaSession`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { PlatformIntegration } from '@lib/tts/PlatformIntegration';
import { TtsRig } from './index';
import { SimLockScreen } from './lockScreen';
import type { SimMediaPlatform } from './media';
import type { TtsRigOptions } from './rig';

let rig: TtsRig;
let screen: SimLockScreen | undefined;

afterEach(() => {
    rig?.dispose();
    screen?.dispose();
    screen = undefined;
});

const sentence = (n: number, chapter = 1) => `Book A chapter ${chapter} sentence ${n}.`;

type Button = Parameters<SimMediaPlatform['press']>[0];
const BUTTONS: Button[] = ['play', 'pause', 'stop', 'next', 'prev', 'bookmark'];

const STATES = {
    stopped: async () => { await rig.stop(); },
    loading: async () => { await rig.jumpTo(1); },
    playing: async () => { await rig.until('sound', () => rig.status === 'playing' && rig.audible !== null); },
    paused: async () => { await rig.advance(700); await rig.pause(); },
    completed: async () => {
        await rig.loadChapter(2);
        await rig.until('the book to end', () => rig.status === 'completed');
    },
};

/** A book open on chapter 1, playing. */
async function playing(options: TtsRigOptions = {}): Promise<void> {
    rig = await TtsRig.create(options);
    await rig.open('A');
    await rig.loadChapter(0);
    await rig.until('sentence 1', () => rig.audible === sentence(1));
}

async function press(button: Button): Promise<void> {
    rig.media.press(button);
    await rig.clock.settle();
}

describe.each(Object.keys(STATES) as (keyof typeof STATES)[])('lock screen buttons while %s', (state) => {
    it.each(BUTTONS)('%s, pressed twice, leaves the buttons working', async (button) => {
        await playing();
        await STATES[state]();
        await press(button);
        await press(button);
        await rig.advance(5_000);
        await press('stop');
        expect(rig.media.playbackState).toBe('stopped');
        await press('play');
        await rig.until('sound again', () => rig.audible !== null);
        expect(rig.media.playbackState).not.toBe('paused');
        await rig.close();
    });
});

describe('dragging the lock-screen scrubber', () => {
    it('lands on the sentence that covers the drop point', async () => {
        await playing();
        const length = sentence(1).length;
        await press('pause');
        rig.media.scrub(1, 3, (2 * length + 5) / 15);
        await press('play');
        await rig.until('sentence 3', () => rig.audible === sentence(3));
        expect(rig.begun).toEqual([sentence(1), sentence(3)]);
        expect(rig.errors).toEqual([]);
        await rig.close();
    });
});

/** The same engine with the production lock-screen code on a simulated browser. */
async function onARealMediaSession(): Promise<SimLockScreen> {
    const lockScreen = (screen = new SimLockScreen());
    await playing({ platform: (events) => new PlatformIntegration(events) });
    return lockScreen;
}

async function pressOn(lockScreen: SimLockScreen, action: MediaSessionAction): Promise<void> {
    lockScreen.press(action);
    await rig.clock.settle();
}

describe('regression: play pressed while already playing', () => {
    it('does not start the sentence over', async () => {
        const lockScreen = await onARealMediaSession();
        await rig.advance(700);
        await pressOn(lockScreen, 'play');
        await rig.until('sentence 2', () => rig.audible === sentence(2));
        expect(rig.begun).toEqual([sentence(1), sentence(2)]);
        await rig.close();
    });
});

describe('the real media session', () => {
    it('agrees with what is heard from the first sentence to the next chapter', async () => {
        const lockScreen = await onARealMediaSession();
        expect(lockScreen.metadata).toMatchObject({ title: 'Chapter 1', album: 'The book A' });
        expect(lockScreen.playbackState).toBe('playing');
        expect(lockScreen.keptAlive).toBe(true);
        await rig.until('the last sentence', () => rig.audible === sentence(4));
        const positions = lockScreen.positions.map((state) => state.position);
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
        await rig.until('chapter 2', () => rig.audible === sentence(1, 2));
        expect(lockScreen.metadata).toMatchObject({ title: 'Chapter 2' });
        expect(lockScreen.position?.position).toBe(0);
        expect(lockScreen.rejected).toEqual([]);
        await rig.close();
    });

    it('shows paused and releases the audio session, then stop clears it', async () => {
        const lockScreen = await onARealMediaSession();
        await pressOn(lockScreen, 'pause');
        await rig.advance(1_000);
        expect(lockScreen.playbackState).toBe('paused');
        expect(lockScreen.keptAlive).toBe(false);
        await pressOn(lockScreen, 'stop');
        expect(lockScreen.playbackState).toBe('none');
        await pressOn(lockScreen, 'play');
        await rig.until('sound', () => rig.audible !== null);
        expect(lockScreen.playbackState).toBe('playing');
        await rig.close();
    });

    it.each(['playing', 'paused'] as const)('shows a new speed at once while %s', async (state) => {
        const lockScreen = await onARealMediaSession();
        await STATES[state]();
        await rig.setSpeed(2);
        expect(lockScreen.position).toMatchObject({ playbackRate: 2, duration: (4 * sentence(1).length) / 15 });
        await rig.close();
    });
});
