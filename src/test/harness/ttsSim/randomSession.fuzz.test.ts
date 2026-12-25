/**
 * Random listening sessions against every speech-engine behaviour.
 *
 * TTS_SIM_SEEDS=5000 runs more of them, TTS_SIM_FIRST_SEED=1234 starts
 * elsewhere (with TTS_SIM_SEEDS=1 it replays one seed). A failure prints the
 * shortest session that still fails; pin it below once its cause is fixed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { playSession, randomSession, shrinkSession, whatBreaks, type Session } from './randomSession';

const SEEDS = Number(process.env.TTS_SIM_SEEDS ?? 120);
const FIRST_SEED = Number(process.env.TTS_SIM_FIRST_SEED ?? 0);
/** Shrinking replays a session many times, so a badly broken build reports only a few. */
const MAX_REPORTS = Number(process.env.TTS_SIM_REPORTS ?? 3);

// Sessions break the device on purpose; the engine's log of it would bury a report.
beforeEach(() => {
    for (const level of ['warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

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

/** Shortened failures of earlier runs, by what the listener noticed. */
const SOLVED: Record<string, Session> = {
    'pressing play without an open book kept a voice preview talking while the player said stopped':
        { speech: 'silent', steps: [{ do: 'preview' }, { do: 'play' }, { do: 'wait', ms: 1_000 }] },
    'skipping back to the first sentence from pause returned to the paused sentence': {
        speech: 'polite',
        steps: [
            { do: 'open', book: 'A' }, { do: 'loadChapter', to: 0, autoPlay: true }, { do: 'wait', ms: 100 },
            { do: 'next' }, { do: 'wait', ms: 100 }, { do: 'pause' }, { do: 'wait', ms: 100 }, { do: 'prev' },
        ],
    },
};

describe('regression: sessions that once failed', () => {
    it.each(Object.entries(SOLVED))('%s', async (_what, session) => {
        await playSession(session);
    });
});
