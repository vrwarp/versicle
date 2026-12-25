/**
 * Rules: what must be true of read-aloud at EVERY moment, whatever the
 * scenario. The rig evaluates them after each clock step, so ordinary scenarios
 * and random sessions alike fail on trouble nobody thought to assert.
 *
 * Most rules allow a grace period. Starting a sentence takes a moment, and a
 * rule is broken only when the bad state LASTS.
 */
import { lexiconApplier } from '@lib/tts/LexiconApplier';
import type { TtsRig } from './rig';

export interface Rule {
    readonly name: string;
    /** How long the state may persist before it counts, in simulated ms. */
    readonly graceMs: number;
    /** A description of what is wrong right now, or null when all is well. */
    readonly broken: (rig: TtsRig) => string | null;
}

export const RULES: readonly Rule[] = [
    {
        name: 'silent when not playing',
        graceMs: 100,
        broken: (rig) => {
            const { status } = rig.engine.snapshot();
            const audible = rig.audible;
            return status !== 'playing' && status !== 'loading' && audible !== null
                ? `status is '${status}' but the listener hears ${JSON.stringify(audible)}` : null;
        },
    },
    {
        name: 'audible when playing',
        graceMs: 3_000,
        broken: (rig) => rig.engine.snapshot().status === 'playing' && rig.audible === null && !rig.deviceStalled
            ? "status is 'playing' but nothing can be heard" : null,
    },
    {
        name: 'loading ends',
        graceMs: 45_000,
        broken: (rig) => rig.engine.snapshot().status === 'loading' ? "status is stuck on 'loading'" : null,
    },
    {
        name: 'what is heard is what is highlighted',
        graceMs: 100,
        broken: (rig) => {
            const { status, queue, index } = rig.engine.snapshot();
            const audible = rig.audible;
            if (status !== 'playing' || audible === null || rig.previewing) return null;
            const current = queue?.[index]?.text;
            // The voice says what the pronunciation rules make of the sentence.
            const said = current && lexiconApplier.applyLexicon(current, rig.host.ctx.lexiconRules);
            return audible !== current && audible !== said ? `hears ${JSON.stringify(audible)} while the queue shows ${JSON.stringify(current)}` : null;
        },
    },
    {
        name: 'index stays inside the queue',
        graceMs: 0,
        broken: (rig) => {
            const { queue, index } = rig.engine.snapshot();
            const length = queue?.length ?? 0;
            return length > 0 && (index < 0 || index >= length) ? `index ${index} of a queue of ${length}` : null;
        },
    },
    {
        name: 'books do not mix',
        graceMs: 0,
        broken: (rig) => rig.host.foreignWrites[0] ?? null,
    },
    {
        name: 'commands finish',
        graceMs: 45_000,
        broken: (rig) => rig.pendingCommands.length > 0 ? `never finished: ${rig.pendingCommands.join(', ')}` : null,
    },
];

/** Tracks how long each rule has been broken and collects the ones that outlast their grace. */
export class RuleKeeper {
    private readonly brokenSince = new Map<Rule, number>();
    readonly violations: string[] = [];

    constructor(private readonly rules: readonly Rule[] = RULES) {}

    check(rig: TtsRig): void {
        for (const rule of this.rules) {
            const problem = rule.broken(rig);
            if (problem === null) {
                this.brokenSince.delete(rule);
                continue;
            }
            const since = this.brokenSince.get(rule) ?? rig.clock.now;
            this.brokenSince.set(rule, since);
            const line = `${rule.name}: ${problem}`;
            if (rig.clock.now - since >= rule.graceMs && !this.violations.some((v) => v.startsWith(`${rule.name}:`))) {
                this.violations.push(line);
                rig.timeline.record('rule', 'BROKEN', line);
            }
        }
    }
}
