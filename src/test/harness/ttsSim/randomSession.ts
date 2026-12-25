/**
 * Random listening sessions: a seed becomes a list of things a listener (or a
 * failing device) does, the rig plays it out, and the always-true rules judge
 * it. Sessions are plain data, so a failing one can be shortened by leaving
 * steps out, printed, and pasted into a scenario ({@link playSession}).
 */
import { SeededRandom } from '@test/fuzz-utils';
import { TtsRig } from './rig';
import { SPEECH_ENGINES, type SpeechEngineName, type SpeechFault } from './webSpeech';

type Button = 'play' | 'pause' | 'stop' | 'next' | 'prev';

export type SessionStep =
    | { do: 'wait'; ms: number }
    /** `twice`: a second press before the first has had any effect. */
    | { do: Button | 'nextChapter' | 'prevChapter'; twice?: true }
    | { do: 'open'; book: string }
    | { do: 'jumpTo' | 'seek' | 'speed'; to: number }
    | { do: 'loadChapter'; to: number; autoPlay: boolean }
    | { do: 'voice'; id: string }
    | { do: 'preview' }
    | { do: 'lockScreen'; press: Button }
    | { do: 'scrub'; to: number[] }
    | { do: 'fault'; fault: SpeechFault };

export interface Session {
    readonly speech: SpeechEngineName;
    readonly steps: readonly SessionStep[];
}

const PROFILES = Object.keys(SPEECH_ENGINES) as SpeechEngineName[];
const BUTTONS: readonly Button[] = ['play', 'pause', 'stop', 'next', 'prev'];
/** Codes the speech API defines for an utterance that could not be spoken. */
const FAULT_CODES = ['synthesis-failed', 'network', 'audio-busy', 'not-allowed'];

/** The session a seed stands for. Neighbouring seeds use different speech engines. */
export function randomSession(seed: number): Session {
    // Neighbouring seeds start this generator almost alike, so spread them out.
    const rng = new SeededRandom(Math.imul(seed + 1, 0x9e3779b1) >>> 0);
    const steps: SessionStep[] = [{ do: 'open', book: 'A' }];
    const length = rng.nextInt(4, 25);
    while (steps.length < length) {
        steps.push(randomStep(rng));
        if (rng.next() < 0.6) steps.push({ do: 'wait', ms: randomWait(rng) });
    }
    return { speech: PROFILES[seed % PROFILES.length], steps };
}

function randomWait(rng: SeededRandom): number {
    // Mostly moments, where commands overlap; sometimes a few sentences.
    const roll = rng.next();
    if (roll < 0.5) return rng.nextInt(0, 60);
    return roll < 0.8 ? rng.nextInt(60, 1_500) : rng.nextInt(1_500, 9_000);
}

function randomStep(rng: SeededRandom): SessionStep {
    const roll = rng.next();
    if (roll < 0.45) {
        const button = rng.nextElement<Button | 'nextChapter' | 'prevChapter'>(['play', 'play', ...BUTTONS, 'nextChapter', 'prevChapter']);
        return rng.next() < 0.2 ? { do: button, twice: true } : { do: button };
    }
    if (roll < 0.53) return { do: 'lockScreen', press: rng.nextElement(BUTTONS) };
    if (roll < 0.61) return { do: 'loadChapter', to: rng.nextInt(0, 2), autoPlay: rng.next() < 0.8 };
    if (roll < 0.68) return { do: 'jumpTo', to: rng.nextInt(0, 3) };
    if (roll < 0.74) return { do: 'seek', to: rng.nextElement([-30, -10, 10, 30]) };
    if (roll < 0.79) return { do: 'scrub', to: Array.from({ length: rng.nextInt(1, 3) }, () => rng.nextInt(0, 12)) };
    if (roll < 0.84) return { do: 'speed', to: rng.nextElement([0.5, 1, 1.5, 2]) };
    if (roll < 0.87) return { do: 'voice', id: rng.nextElement(['Sim English', 'Sim British']) };
    if (roll < 0.90) return { do: 'preview' };
    if (roll < 0.95) return { do: 'open', book: rng.nextElement(['A', 'B']) };
    const code = rng.nextElement(FAULT_CODES);
    const afterWords = rng.nextInt(0, 3);
    return { do: 'fault', fault: rng.nextElement<SpeechFault>([{ kind: 'refuse', code }, { kind: 'die', code, afterWords }, { kind: 'stall', afterWords }]) };
}

/** Where a single sentence move from `from` must land, or null when the step is no such move. */
function landing(step: SessionStep, from: number, length: number): number | null {
    switch (step.do) {
        case 'next': return step.twice ? null : Math.min(from + 1, length - 1);
        case 'prev': return step.twice ? null : Math.max(from - 1, 0);
        case 'jumpTo': return step.to < length ? step.to : from;
        default: return null;
    }
}

/**
 * A press on an engine with nothing else to do has to move exactly where it
 * says. Presses that overlap other commands may be overtaken, so only the
 * rules judge those.
 */
async function takeAndCheck(rig: TtsRig, step: SessionStep): Promise<void> {
    const before = rig.engine.snapshot();
    const length = before.queue?.length ?? 0;
    // Lock-screen presses are not among the pending commands, but show as a sentence about to start.
    const idle = rig.pendingCommands.length === 0 && rig.speech.records.at(-1)?.outcome !== 'queued';
    const expected = length > 0 && idle ? landing(step, before.index, length) : null;
    await take(rig, step);
    const { index } = rig.engine.snapshot();
    if (expected !== null && index !== expected) {
        throw new Error(`[ttsSim] ${JSON.stringify(step)} moved from sentence ${before.index} to ${index} instead of ${expected}\n${rig.timeline.tail()}`);
    }
}

async function take(rig: TtsRig, step: SessionStep): Promise<void> {
    switch (step.do) {
        case 'wait': return rig.advance(step.ms);
        case 'open': return rig.open(step.book);
        case 'jumpTo': return rig.jumpTo(step.to);
        case 'seek': return rig.seek(step.to);
        case 'speed': return rig.setSpeed(step.to);
        case 'loadChapter': return rig.loadChapter(step.to, step.autoPlay);
        case 'voice': return rig.setVoice(step.id);
        case 'preview': return rig.preview('This is how I sound.');
        case 'lockScreen':
            rig.media.press(step.press);
            return rig.advance(0);
        case 'scrub':
            rig.media.scrub(...step.to);
            return rig.advance(0);
        case 'fault':
            rig.timeline.record('device', 'will misbehave', JSON.stringify(step.fault));
            rig.speech.inject(step.fault);
            return;
        default:
            if (step.twice) await Promise.all([rig[step.do](), rig[step.do]()]);
            else await rig[step.do]();
    }
}

/**
 * Play a session out, then ask whether the reader still works: stop has to
 * bring silence, and a freshly opened chapter has to be read to its end.
 * Throws, with the timeline, on any broken rule.
 */
export async function playSession({ speech, steps }: Session): Promise<void> {
    const rig = await TtsRig.create({ speech });
    const demand = (what: string, ok: boolean) => {
        if (!ok) throw new Error(`[ttsSim] ${what}\n${[...rig.violations, rig.timeline.tail()].join('\n')}`);
    };
    try {
        for (const step of steps) await takeAndCheck(rig, step);

        rig.speech.clearFaults();
        await rig.stop();
        await rig.advance(5_000);
        demand(`after stop the listener hears ${JSON.stringify(rig.audible)}, status '${rig.status}'`, rig.audible === null && rig.status === 'stopped');

        await rig.open('A');
        const before = rig.heard.length;
        await rig.loadChapter(1);
        await rig.until('chapter 3 to begin', () => rig.audible === 'Book A chapter 3 sentence 1.', 60_000);
        const heard = rig.heard.slice(before);
        demand(`chapter 2 was read as ${JSON.stringify(heard)}`,
            heard.join() === [1, 2, 3, 4].map((n) => `Book A chapter 2 sentence ${n}.`).join());
        await rig.close();
    } finally {
        rig.dispose();
    }
}

/** Why a session fails, or null when it is fine. */
export async function whatBreaks(session: Session): Promise<string | null> {
    try {
        await playSession(session);
        return null;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

/** Leave steps out for as long as the session still fails, whatever the failure. */
export async function shrinkSession(session: Session): Promise<Session> {
    let { steps } = session;
    for (let size = Math.ceil(steps.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) {
        for (let at = 0; at < steps.length;) {
            const fewer = [...steps.slice(0, at), ...steps.slice(at + size)];
            if (await whatBreaks({ ...session, steps: fewer }) !== null) steps = fewer;
            else at += size;
        }
    }
    return { ...session, steps };
}
