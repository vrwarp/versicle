/**
 * Random listening sessions against every speech-engine behaviour.
 *
 * TTS_SIM_SEEDS=5000 runs more of them, TTS_SIM_FIRST_SEED=1234 starts
 * elsewhere (with TTS_SIM_SEEDS=1 it replays one seed). A failure prints the
 * shortest session that still fails; pin it below once its cause is fixed.
 */
import { describe, expect, it } from 'vitest';
import { playSession, randomSession, shrinkSession, whatBreaks } from './randomSession';

const SEEDS = Number(process.env.TTS_SIM_SEEDS ?? 120);
const FIRST_SEED = Number(process.env.TTS_SIM_FIRST_SEED ?? 0);
/** Shrinking replays a session many times, so a badly broken build reports only a few. */
const MAX_REPORTS = 3;

describe('random listening sessions', () => {
    it(`keeps every rule in ${SEEDS} sessions from seed ${FIRST_SEED}`, async () => {
        const reports: string[] = [];
        for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS && reports.length < MAX_REPORTS; seed++) {
            const session = randomSession(seed);
            if (await whatBreaks(session) === null) continue;
            const shortest = await shrinkSession(session);
            reports.push(`seed ${seed} on '${session.speech}'\n${JSON.stringify(shortest)}\n${await whatBreaks(shortest)}`);
        }
        expect(reports.join('\n\n')).toBe('');
    }, 30_000 + SEEDS * 100);
});
