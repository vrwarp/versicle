/**
 * SimTimeline: one time-ordered log of everything that happened in a simulated
 * session, whoever did it. It is what a failing scenario prints, so a wrong
 * transcript can be read like a story instead of being re-run under a debugger.
 */
export type SimActor = 'user' | 'engine' | 'device' | 'host' | 'media' | 'rule';

export interface SimEvent {
    /** Virtual milliseconds since the simulation began. */
    readonly at: number;
    readonly actor: SimActor;
    readonly what: string;
    readonly detail: string;
}

export class SimTimeline {
    readonly events: SimEvent[] = [];

    constructor(private readonly now: () => number) {}

    record(actor: SimActor, what: string, detail = ''): void {
        this.events.push({ at: this.now(), actor, what, detail });
    }

    /** The last `count` events, one per line. */
    tail(count = 40): string {
        const hidden = Math.max(0, this.events.length - count);
        const lines = this.events.slice(-count).map((e) =>
            `${String(e.at).padStart(8)}ms  ${e.actor.padEnd(6)}  ${e.what}${e.detail ? `  ${e.detail}` : ''}`);
        return [...(hidden ? [`  … ${hidden} earlier events`] : []), ...lines].join('\n');
    }
}
