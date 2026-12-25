/**
 * The unit tests and the Playwright suite each have their own speech double:
 * SimSpeechSynthesis and verification/tts-polyfill.js. One table of
 * expectations runs against both, under every named behaviour, so a browser
 * quirk cannot exist in one and not in the other.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SimClock } from './clock';
import {
    SimSpeechSynthesis,
    SimUtterance,
    SPEECH_ENGINES,
    type SpeechEngineName,
    type SpeechEngineProfile,
} from './webSpeech';

/** The polyfill keeps the pace it always had; the simulator is set to match. */
const MS_PER_WORD = 400;

const SOURCE = readFileSync(resolve(process.cwd(), 'verification/tts-polyfill.js'), 'utf8');

interface Utterance extends EventTarget {
    rate: number;
    onstart: unknown;
}

interface Engine {
    readonly speaking: boolean;
    readonly paused: boolean;
    readonly pending: boolean;
    getVoices(): unknown[];
    speak(utterance: Utterance): void;
    cancel(): void;
    pause(): void;
    resume(): void;
}

interface Subject {
    readonly engine: Engine;
    utterance(text: string): Utterance;
}

interface PolyfillWindow {
    __mockTTSBehaviour?: string;
    top?: PolyfillWindow;
    speechSynthesis?: Engine;
    SpeechSynthesisUtterance?: new (text: string) => Utterance;
}

/** Run the polyfill against a window of its own, as an init script would. */
function loadPolyfill(behaviour?: string): Required<Omit<PolyfillWindow, '__mockTTSBehaviour'>> {
    const page: PolyfillWindow = { __mockTTSBehaviour: behaviour };
    page.top = page;
    const quiet = { log: () => {}, warn: () => {}, error: console.error };
    new Function('window', 'console', SOURCE)(page, quiet);
    return page as Required<Omit<PolyfillWindow, '__mockTTSBehaviour'>>;
}

const SUBJECTS: Record<string, (behaviour: SpeechEngineName) => Subject> = {
    'SimSpeechSynthesis': (behaviour) => {
        const profile: SpeechEngineProfile = { ...SPEECH_ENGINES[behaviour], msPerWord: MS_PER_WORD };
        const synth = new SimSpeechSynthesis(profile);
        return {
            engine: {
                get speaking() { return synth.speaking; },
                get paused() { return synth.paused; },
                get pending() { return synth.pending; },
                getVoices: () => synth.getVoices(),
                speak: (u) => synth.speak(u as SimUtterance),
                cancel: () => synth.cancel(),
                pause: () => synth.pause(),
                resume: () => synth.resume(),
            },
            utterance: (text) => new SimUtterance(text),
        };
    },
    'tts-polyfill.js': (behaviour) => {
        const page = loadPolyfill(behaviour);
        return {
            engine: page.speechSynthesis,
            utterance: (text) => new page.SpeechSynthesisUtterance(text),
        };
    },
};

interface Stage {
    readonly engine: Engine;
    say(text: string): void;
    wait(ms: number): Promise<void>;
    note(): void;
}

interface Scenario {
    readonly name: string;
    readonly run: (stage: Stage) => Promise<void>;
    /** What every behaviour does, unless it is listed under `but`. */
    readonly expected: string[];
    readonly but?: Partial<Record<SpeechEngineName, string[]>>;
}

/** Entries read `time text event detail`; flags read `speaking/paused/pending`. */
const SCENARIOS: Scenario[] = [
    {
        name: 'reads word by word, one utterance after the other',
        run: async ({ say, wait, note }) => {
            say('One two');
            say('Three');
            note();
            await wait(2000);
            note();
        },
        expected: [
            'true/false/true',
            '20 One two start', '20 One two boundary 0', '420 One two boundary 4', '820 One two end',
            '840 Three start', '840 Three boundary 0', '1240 Three end',
            'false/false/false',
        ],
        but: {
            lateCancelEnd: [
                'true/false/true',
                '20 One two start', '820 One two end', '840 Three start', '1240 Three end',
                'false/false/false',
            ],
            silent: [
                'true/false/true',
                '20 One two start', '820 One two end', '840 Three start', '1240 Three end',
                'false/false/false',
            ],
            noPause: [
                'true/false/true',
                '250 One two start', '250 One two boundary 0', '650 One two boundary 4', '1050 One two end',
                '1300 Three start', '1300 Three boundary 0', '1700 Three end',
                'false/false/false',
            ],
        },
    },
    {
        name: 'reports what cancel() removed',
        run: async ({ engine, say, wait, note }) => {
            say('One two');
            say('Three');
            await wait(300);
            engine.cancel();
            note();
            await wait(1000);
        },
        expected: [
            '20 One two start', '20 One two boundary 0',
            '300 One two error interrupted', '300 Three error canceled',
            'false/false/false',
        ],
        but: {
            lateCancelError: [
                '20 One two start', '20 One two boundary 0',
                'false/false/false',
                '305 One two error interrupted', '305 Three error canceled',
            ],
            strictPaused: [
                '20 One two start', '20 One two boundary 0',
                'false/false/false',
                '305 One two error interrupted', '305 Three error canceled',
            ],
            lateCancelEnd: ['20 One two start', 'false/false/false', '340 One two end', '340 Three end'],
            silent: ['20 One two start', 'false/false/false'],
            noPause: ['250 One two start', '250 One two boundary 0', '300 One two error interrupted', '300 Three error canceled', 'false/false/false'],
        },
    },
    {
        name: 'holds its place while paused',
        run: async ({ engine, say, wait, note }) => {
            say('One two');
            await wait(320);
            engine.pause();
            note();
            await wait(5000);
            engine.resume();
            await wait(1000);
        },
        expected: [
            '20 One two start', '20 One two boundary 0', '320 One two pause', 'true/true/false',
            '5320 One two resume', '5420 One two boundary 4', '5820 One two end',
        ],
        but: {
            lateCancelEnd: ['20 One two start', '320 One two pause', 'true/true/false', '5320 One two resume', '5820 One two end'],
            silent: ['20 One two start', '320 One two pause', 'true/true/false', '5320 One two resume', '5820 One two end'],
            noPause: ['250 One two start', '250 One two boundary 0', '320 One two error interrupted', 'false/false/false'],
        },
    },
    {
        name: 'remembers a pause() made while idle',
        run: async ({ engine, say, wait, note }) => {
            engine.pause();
            say('One');
            note();
            await wait(1000);
            engine.resume();
            await wait(1000);
        },
        expected: ['false/true/true', '1020 One start', '1020 One boundary 0', '1420 One end'],
        but: {
            lateCancelEnd: ['false/true/true', '1020 One start', '1420 One end'],
            silent: ['false/true/true', '1020 One start', '1420 One end'],
            noPause: ['true/false/false', '250 One start', '250 One boundary 0', '650 One end'],
        },
    },
    {
        name: 'clears the paused flag on cancel(), unless it follows the specification',
        run: async ({ engine, say, wait, note }) => {
            engine.pause();
            engine.cancel();
            say('One');
            note();
            await wait(1000);
        },
        expected: ['true/false/false', '20 One start', '20 One boundary 0', '420 One end'],
        but: {
            lateCancelEnd: ['true/false/false', '20 One start', '420 One end'],
            silent: ['true/false/false', '20 One start', '420 One end'],
            strictPaused: ['false/true/true'],
            noPause: ['true/false/false', '250 One start', '250 One boundary 0', '650 One end'],
        },
    },
    {
        name: 'handles text with nothing to pronounce',
        run: async ({ say, wait }) => {
            say('...');
            await wait(1000);
        },
        expected: ['20 ... start', '20 ... end'],
        but: { silent: [], noPause: ['250 ... end'] },
    },
    {
        name: 'starts the next utterance after a cancel() without waiting for the old one',
        run: async ({ engine, say, wait }) => {
            say('One');
            await wait(300);
            engine.cancel();
            say('Two');
            await wait(1000);
        },
        expected: [
            '20 One start', '20 One boundary 0', '300 One error interrupted',
            '320 Two start', '320 Two boundary 0', '720 Two end',
        ],
        but: {
            lateCancelError: ['20 One start', '20 One boundary 0', '305 One error interrupted', '320 Two start', '320 Two boundary 0', '720 Two end'],
            strictPaused: ['20 One start', '20 One boundary 0', '305 One error interrupted', '320 Two start', '320 Two boundary 0', '720 Two end'],
            lateCancelEnd: ['20 One start', '320 Two start', '340 One end', '720 Two end'],
            silent: ['20 One start', '320 Two start', '720 Two end'],
            noPause: ['250 One start', '250 One boundary 0', '300 One error interrupted', '550 Two start', '550 Two boundary 0', '950 Two end'],
        },
    },
];

let clock: SimClock;
beforeEach(() => { clock = new SimClock(); });
afterEach(() => { clock.dispose(); });

async function play(subject: Subject, scenario: Scenario): Promise<string[]> {
    const log: string[] = [];
    const { engine } = subject;
    await scenario.run({
        engine,
        say: (text) => {
            const utterance = subject.utterance(text);
            for (const type of ['start', 'boundary', 'pause', 'resume', 'end', 'error']) {
                utterance.addEventListener(type, (event) => {
                    const detail = type === 'error' ? ` ${Reflect.get(event, 'error')}`
                        : type === 'boundary' ? ` ${Reflect.get(event, 'charIndex')}` : '';
                    log.push(`${clock.now} ${text} ${type}${detail}`);
                });
            }
            engine.speak(utterance);
        },
        wait: (ms) => clock.advance(ms),
        note: () => log.push(`${engine.speaking}/${engine.paused}/${engine.pending}`),
    });
    return log;
}

describe.each(Object.keys(SUBJECTS))('%s', (subjectName) => {
    describe.each(Object.keys(SPEECH_ENGINES) as SpeechEngineName[])('as %s', (behaviour) => {
        it.each(SCENARIOS)('$name', async (scenario) => {
            const subject = SUBJECTS[subjectName](behaviour);
            expect(await play(subject, scenario)).toEqual(scenario.but?.[behaviour] ?? scenario.expected);
        });
    });
});

describe('tts-polyfill.js on its own', () => {
    it('behaves politely unless a spec chooses otherwise', async () => {
        const page = loadPolyfill();
        const seen: string[] = [];
        const utterance = new page.SpeechSynthesisUtterance('One');
        utterance.addEventListener('error', () => seen.push('error'));
        page.speechSynthesis.speak(utterance);
        page.speechSynthesis.cancel();
        expect(seen).toEqual(['error']);
    });

    it('refuses a behaviour it does not know', () => {
        expect(() => loadPolyfill('polit')).toThrow('unknown __mockTTSBehaviour');
    });

    it('keeps the readout the specs look for', async () => {
        const page = loadPolyfill();
        const readout = () => document.getElementById('tts-debug');
        const state = () => [readout()?.textContent, readout()?.getAttribute('data-status')];
        const utterance = new page.SpeechSynthesisUtterance('Hello world');
        utterance.rate = 0.5;

        page.speechSynthesis.speak(utterance);
        expect(readout()?.getAttribute('data-rate')).toBe('0.5');
        await clock.advance(30);
        expect(state()).toEqual(['Hello', 'speaking']);
        page.speechSynthesis.pause();
        expect(state()).toEqual(['[[PAUSED]]', 'paused']);
        page.speechSynthesis.resume();
        expect(state()).toEqual(['[[RESUMED]]', 'resumed']);
        await clock.advance(2000);
        expect(state()).toEqual(['[[END]]', 'end']);
        page.speechSynthesis.speak(utterance);
        await clock.advance(30);
        page.speechSynthesis.cancel();
        expect(state()).toEqual(['[[CANCELED]]', 'canceled']);
    });
});
