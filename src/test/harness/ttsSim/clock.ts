/**
 * SimClock: the one source of time in the TTS simulator.
 *
 * Installs vitest's fake timers and moves them ONE TIMER AT A TIME, letting
 * every pending promise run in between. Two things follow: a scenario that
 * plays an hour of audio takes milliseconds and always runs the same way, and
 * observers (the invariant checker) get to look at the world after every single
 * event instead of only where a test happens to stop.
 */
import { vi } from 'vitest';

/** Taken before any fake timers exist: the only real-time primitive used here. */
const realSetImmediate = globalThis.setImmediate;

const START = Date.UTC(2026, 0, 1);

/**
 * A macrotask turn runs the whole microtask queue first, so one is enough for
 * promise chains. The second covers a chain that itself waited a turn.
 */
async function drain(): Promise<void> {
    for (let turn = 0; turn < 2; turn++) {
        await new Promise<void>((resolve) => { realSetImmediate(resolve); });
    }
}

export class SimClock {
    private readonly observers: Array<() => void> = [];

    constructor() {
        vi.useFakeTimers({ now: START });
    }

    /** Virtual milliseconds since the simulation began. */
    get now(): number {
        return Date.now() - START;
    }

    /** Call `observer` after every timer the clock fires. */
    onStep(observer: () => void): void {
        this.observers.push(observer);
    }

    /** Move time forward by `ms`, firing every timer on the way in order. */
    async advance(ms: number): Promise<void> {
        await drain();
        let arrived = false;
        setTimeout(() => { arrived = true; }, ms);
        while (!arrived) {
            vi.advanceTimersToNextTimer();
            await drain();
            this.observers.forEach((observer) => observer());
        }
    }

    /** Let everything that is due right now finish, without time passing. */
    async settle(): Promise<void> {
        for (let i = 0; i < 3; i++) await this.advance(0);
    }

    /** Advance until `done()` holds. Throws, naming `what`, if it never does within `limitMs`. */
    async until(what: string, done: () => boolean, limitMs = 120_000): Promise<void> {
        const deadline = this.now + limitMs;
        await this.settle();
        while (!done()) {
            if (this.now >= deadline) {
                throw new Error(`[ttsSim] gave up after ${limitMs}ms of simulated time waiting for: ${what}`);
            }
            await this.advance(20);
        }
    }

    dispose(): void {
        vi.useRealTimers();
    }
}
