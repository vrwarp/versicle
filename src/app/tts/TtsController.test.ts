/**
 * TtsController unit tests — the command facade between the UI, the
 * split stores (persisted useTTSSettingsStore / ephemeral useTTSPlaybackStore)
 * and the engine.
 *
 * The engine is INJECTED as a fake (no module mock of the composition root):
 * the controller is the only production `getAudioPlayer()` consumer, and these
 * tests pin its responsibilities:
 *   1. the engine→store playback mirror into the EPHEMERAL store (incl. the
 *      loading/completed-as-playing flicker derivation),
 *   2. the settings→engine sync,
 *   3. the engine command sequences (loadVoices/downloadVoice/…),
 *   4. the voice-fallback algorithm (the voice-recall regression).
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { captureToasts } from '@test/harness';
import type { PlaybackSnapshot, SnapshotListener, TtsEngine } from '@lib/tts/engine/TtsEngine';
import type { TTSVoice } from '@lib/tts/providers/types';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { TtsController } from './TtsController';
import { LexiconService } from '@lib/tts/LexiconService';
import { ensureAiConsentForBook } from '@app/google/aiConsentPrompt';

// play()/autoplay-loads run the per-book AI consent pre-flight before
// forwarding to the engine; resolve it instantly here (its own behavior is
// pinned in app/google/aiConsentPrompt.test.ts).
vi.mock('@app/google/aiConsentPrompt', () => ({
    ensureAiConsentForBook: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@lib/tts/LexiconService', () => {
    const instance = { setGlobalBibleLexiconEnabled: vi.fn() };
    return { LexiconService: { getInstance: vi.fn(() => instance) } };
});

function makeFakeEngine() {
    let listener: SnapshotListener | undefined;
    let seq = 0;
    const voices: TTSVoice[] = [];
    const engine = {
        engineName: 'FakeEngine',
        play: vi.fn().mockResolvedValue(undefined),
        pause: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
        preview: vi.fn().mockResolvedValue(undefined),
        setSpeed: vi.fn().mockResolvedValue(undefined),
        setVoice: vi.fn().mockResolvedValue(undefined),
        setLanguage: vi.fn(),
        setProviderById: vi.fn().mockResolvedValue(undefined),
        init: vi.fn().mockResolvedValue(undefined),
        getVoices: vi.fn(async () => voices),
        downloadVoice: vi.fn().mockResolvedValue(undefined),
        deleteVoice: vi.fn().mockResolvedValue(undefined),
        isVoiceDownloaded: vi.fn().mockResolvedValue(false),
        subscribe: vi.fn((l: SnapshotListener) => { listener = l; return () => { listener = undefined; }; }),
        setBookId: vi.fn(),
        whenReady: vi.fn().mockResolvedValue(undefined),
        loadSection: vi.fn().mockResolvedValue(undefined),
        loadSectionBySectionId: vi.fn().mockResolvedValue(undefined),
        jumpTo: vi.fn().mockResolvedValue(undefined),
        seek: vi.fn().mockResolvedValue(undefined),
        skipToNextSection: vi.fn().mockResolvedValue(true),
        skipToPreviousSection: vi.fn().mockResolvedValue(true),
        setBackgroundAudioMode: vi.fn(),
        setBackgroundVolume: vi.fn(),
        setPrerollEnabled: vi.fn(),
    };
    /** Fire a snapshot into the controller mirror (full snapshots, like the handle). */
    const fire = (partial: Partial<PlaybackSnapshot>) => {
        const snapshot: PlaybackSnapshot = {
            seq: ++seq,
            status: 'stopped',
            queueId: `q${seq}`,
            queue: [],
            index: 0,
            sectionIndex: -1,
            activeCfi: null,
            providerFellBack: false,
            error: null,
            download: null,
            ...partial,
        };
        listener?.(snapshot);
    };
    return {
        engine: engine as unknown as TtsEngine,
        raw: engine,
        fire,
        setVoices: (v: TTSVoice[]) => { voices.length = 0; voices.push(...v); },
    };
}

const VOICE_EN = { id: 'v-en', name: 'English Voice', lang: 'en-US', provider: 'local' } as TTSVoice;
const VOICE_ZH = { id: 'v-zh', name: 'Chinese Voice', lang: 'zh-CN', provider: 'local' } as TTSVoice;

const settings = () => useTTSSettingsStore.getState();
const playback = () => useTTSPlaybackStore.getState();

describe('TtsController', () => {
    // initialize() subscribes to the settings store for the app's lifetime. Left
    // over controllers from earlier tests re-notify each other and hide ordering
    // bugs a lone (production) controller has, so every test drops its own.
    const settingsUnsubs: (() => void)[] = [];
    const realSubscribe = useTTSSettingsStore.subscribe;

    afterEach(() => {
        settingsUnsubs.splice(0).forEach((unsub) => unsub());
        useTTSSettingsStore.subscribe = realSubscribe;
    });

    beforeEach(() => {
        vi.clearAllMocks();
        useTTSSettingsStore.subscribe = (listener) => {
            const unsub = realSubscribe(listener);
            settingsUnsubs.push(unsub);
            return unsub;
        };
        useTTSSettingsStore.setState({
            activeLanguage: 'en',
            profiles: { en: { voiceId: null, rate: 1, minSentenceLength: 36 } },
            providerId: 'webspeech',
            apiKeys: { google: '', openai: '', lemonfox: '' },
            prerollEnabled: false,
            backgroundAudioMode: 'silence',
            whiteNoiseVolume: 0.1,
            isBibleLexiconEnabled: true,
        });
        useTTSPlaybackStore.setState({
            status: 'stopped',
            isPlaying: false,
            activeCfi: null,
            currentIndex: 0,
            queue: [],
            lastError: null,
            engineReady: false,
            voices: [],
            voice: null,
            isDownloading: false,
            downloadProgress: 0,
            downloadStatus: null,
            downloadingVoiceId: null,
        });
    });

    describe('initialize: rehydrated-settings replay (the old onRehydrateStorage side effects)', () => {
        it('pushes persisted background/preroll/speed/voice settings and syncs the lexicon flag', () => {
            useTTSSettingsStore.setState({
                backgroundAudioMode: 'noise',
                whiteNoiseVolume: 0.4,
                prerollEnabled: true,
                profiles: { en: { voiceId: 'v-en', rate: 1.5, minSentenceLength: 36 } },
                isBibleLexiconEnabled: false,
            });
            const { engine, raw } = makeFakeEngine();
            new TtsController(engine).initialize();

            expect(raw.setBackgroundAudioMode).toHaveBeenCalledWith('noise');
            expect(raw.setBackgroundVolume).toHaveBeenCalledWith(0.4);
            expect(raw.setPrerollEnabled).toHaveBeenCalledWith(true);
            expect(raw.setSpeed).toHaveBeenCalledWith(1.5);
            expect(raw.setVoice).toHaveBeenCalledWith('v-en');
            expect(LexiconService.getInstance().setGlobalBibleLexiconEnabled).toHaveBeenCalledWith(false);
        });

        it('marks engineReady once the engine reports ready', async () => {
            const { engine } = makeFakeEngine();
            new TtsController(engine).initialize();
            await vi.waitFor(() => expect(playback().engineReady).toBe(true));
        });

        it('is idempotent: a second initialize() does not double-subscribe', () => {
            const { engine, raw } = makeFakeEngine();
            const controller = new TtsController(engine);
            controller.initialize();
            controller.initialize();
            expect(raw.subscribe).toHaveBeenCalledTimes(1);
        });
    });

    // The engine→store mirror writes into the ephemeral useTTSPlaybackStore.
    describe('regression: useTTSStore initialize (engine→playback-store mirror)', () => {
        it('mirrors engine broadcasts, deriving isPlaying for loading/completed (flicker guard)', () => {
            const { engine, fire } = makeFakeEngine();
            new TtsController(engine).initialize();

            fire({ status: 'playing', activeCfi: 'cfi-1', index: 2 });
            expect(playback().isPlaying).toBe(true);
            expect(playback().status).toBe('playing');
            expect(playback().activeCfi).toBe('cfi-1');
            expect(playback().currentIndex).toBe(2);

            fire({ status: 'paused' });
            expect(playback().isPlaying).toBe(false);
            expect(playback().status).toBe('paused');

            // 'loading' must read as playing (prevents play/pause button flicker).
            fire({ status: 'loading' });
            expect(playback().isPlaying).toBe(true);

            // 'completed' must read as playing (keeps background audio + UI active).
            fire({ status: 'completed' });
            expect(playback().isPlaying).toBe(true);

            fire({ status: 'stopped' });
            expect(playback().isPlaying).toBe(false);
        });

        it('merges download info only when present (error broadcasts keep download state)', () => {
            const { engine, fire } = makeFakeEngine();
            new TtsController(engine).initialize();

            fire({ download: { voiceId: 'v1', percent: 40, status: 'Downloading' } });
            expect(playback().downloadProgress).toBe(40);
            expect(playback().isDownloading).toBe(true);
            expect(playback().downloadingVoiceId).toBe('v1');

            // A broadcast WITHOUT download info must not clobber it.
            fire({ error: { code: 'TTS_PLAYBACK_ERROR', message: 'boom' } });
            expect(playback().downloadProgress).toBe(40);
            expect(playback().lastError).toBe('boom');

            fire({ download: { voiceId: 'v1', percent: 100, status: 'Ready' } });
            expect(playback().isDownloading).toBe(false);
        });

        describe('regression: a failed or deleted voice download is not "downloading"', () => {
            it.each(['Failed', 'Not Downloaded'])('treats "%s" as finished', (status) => {
                const { engine, fire } = makeFakeEngine();
                new TtsController(engine).initialize();
                fire({ download: { voiceId: 'v1', percent: 0, status: 'Starting download...' } });
                expect(playback().isDownloading).toBe(true);

                fire({ download: { voiceId: 'v1', percent: 0, status } });

                expect(playback()).toMatchObject({ isDownloading: false, downloadStatus: status });
            });
        });

        it('the mirror never touches the persisted settings store (echo-loop guard)', () => {
            const { engine, fire } = makeFakeEngine();
            new TtsController(engine).initialize();
            const settingsSpy = vi.fn();
            const unsub = useTTSSettingsStore.subscribe(settingsSpy);

            fire({ status: 'playing', index: 1, queue: [{ text: 'x', cfi: 'c' }] });
            fire({ status: 'paused', index: 1 });

            expect(settingsSpy).not.toHaveBeenCalled();
            unsub();
        });
    });

    describe('settings→engine sync (the engine calls that used to live in store setters)', () => {
        it('pushes rate changes as setSpeed (active language only)', () => {
            const { engine, raw } = makeFakeEngine();
            new TtsController(engine).initialize();
            raw.setSpeed.mockClear();

            settings().setRate(1.5);
            expect(raw.setSpeed).toHaveBeenCalledWith(1.5);

            raw.setSpeed.mockClear();
            settings().setRate(2.0, 'zh'); // inactive language: profile-only write
            expect(raw.setSpeed).not.toHaveBeenCalled();
        });

        it('pushes voice changes as setVoice and resolves the playback-store voice object', () => {
            useTTSPlaybackStore.setState({ voices: [VOICE_EN, VOICE_ZH] });
            const { engine, raw } = makeFakeEngine();
            new TtsController(engine).initialize();
            raw.setVoice.mockClear();

            settings().setVoiceId('v-en');
            expect(raw.setVoice).toHaveBeenCalledWith('v-en');
            expect(playback().voice).toEqual(VOICE_EN);
        });

        describe('regression: picking the Default voice resets the engine voice', () => {
            it('pushes the empty (provider-default) voice id when the profile voice is cleared', () => {
                useTTSPlaybackStore.setState({ voices: [VOICE_EN, VOICE_ZH] });
                const { engine, raw } = makeFakeEngine();
                new TtsController(engine).initialize();
                settings().setVoiceId('v-en');
                raw.setVoice.mockClear();

                settings().setVoiceId(null);

                expect(raw.setVoice).toHaveBeenCalledWith('');
                expect(playback().voice).toBeNull();
            });
        });

        describe('regression: the Default voice was replaced by the next voice load', () => {
            const pickDefault = async (providerId: 'webspeech' | 'openai' | 'piper') => {
                useTTSSettingsStore.setState({ providerId });
                const { engine, raw, setVoices } = makeFakeEngine();
                const provider = providerId === 'webspeech' ? 'local' : providerId;
                setVoices([VOICE_EN, VOICE_ZH].map((v) => ({ ...v, provider }) as TTSVoice));
                const controller = new TtsController(engine);
                controller.initialize();
                await controller.loadVoices();
                settings().setVoiceId('');
                await controller.loadVoices();
                return { raw, controller };
            };

            it.each(['webspeech', 'openai'] as const)('keeps Default across a reload and a language round trip on %s', async (provider) => {
                const { raw } = await pickDefault(provider);
                expect(settings().profiles['en'].voiceId).toBe('');
                expect(playback().voice).toBeNull();
                expect(raw.setVoice).toHaveBeenLastCalledWith('');
                settings().setActiveLanguage('zh');
                settings().setActiveLanguage('en');
                expect(settings().profiles['en'].voiceId).toBe('');
                expect(raw.setVoice).toHaveBeenLastCalledWith('');
            });

            it('speaks with a listed voice on Piper, which has no default, and still remembers the choice', async () => {
                const { raw } = await pickDefault('piper');
                expect(raw.setVoice).toHaveBeenLastCalledWith('v-en');
                expect(settings().profiles['en'].voiceId).toBe('');
            });
        });

        it('pushes language + profile rate/voice when the active language switches', () => {
            useTTSSettingsStore.setState({
                profiles: {
                    en: { voiceId: 'v-en', rate: 1, minSentenceLength: 36 },
                    zh: { voiceId: 'v-zh', rate: 1.5, minSentenceLength: 6 },
                },
            });
            useTTSPlaybackStore.setState({ voices: [VOICE_EN, VOICE_ZH] });
            const { engine, raw } = makeFakeEngine();
            new TtsController(engine).initialize();
            raw.setSpeed.mockClear();
            raw.setVoice.mockClear();

            settings().setActiveLanguage('zh');

            expect(raw.setLanguage).toHaveBeenCalledWith('zh');
            expect(raw.setSpeed).toHaveBeenCalledWith(1.5);
            expect(raw.setVoice).toHaveBeenCalledWith('v-zh');
            expect(playback().voice).toEqual(VOICE_ZH);
        });

        it('pushes preroll/background-audio/volume toggles', () => {
            const { engine, raw } = makeFakeEngine();
            new TtsController(engine).initialize();

            settings().setPrerollEnabled(true);
            expect(raw.setPrerollEnabled).toHaveBeenLastCalledWith(true);

            settings().setBackgroundAudioMode('off');
            expect(raw.setBackgroundAudioMode).toHaveBeenLastCalledWith('off');

            settings().setWhiteNoiseVolume(0.7);
            expect(raw.setBackgroundVolume).toHaveBeenLastCalledWith(0.7);
        });

        it('syncs the Bible-lexicon flag to LexiconService', () => {
            const { engine } = makeFakeEngine();
            new TtsController(engine).initialize();
            vi.mocked(LexiconService.getInstance().setGlobalBibleLexiconEnabled).mockClear();

            settings().setBibleLexiconEnabled(false);
            expect(LexiconService.getInstance().setGlobalBibleLexiconEnabled).toHaveBeenCalledWith(false);
        });

        it('a provider switch routes the id to the engine and reloads voices', async () => {
            const { engine, raw } = makeFakeEngine();
            new TtsController(engine).initialize();

            settings().setProviderId('google');

            await vi.waitFor(() => {
                expect(raw.setProviderById).toHaveBeenCalledWith('google');
                expect(raw.getVoices).toHaveBeenCalled();
            });
            expect(raw.init).toHaveBeenCalled();
        });

        it('an API-key commit for the ACTIVE provider re-initializes it; other keys do not', async () => {
            useTTSSettingsStore.setState({ providerId: 'google' });
            const { engine, raw } = makeFakeEngine();
            new TtsController(engine).initialize();
            raw.setProviderById.mockClear();

            settings().setApiKey('openai', 'irrelevant-key');
            await new Promise((r) => setTimeout(r, 0));
            expect(raw.setProviderById).not.toHaveBeenCalled();

            settings().setApiKey('google', 'fresh-key');
            await vi.waitFor(() => expect(raw.setProviderById).toHaveBeenCalledWith('google'));
        });

        it('engine-originated mirror writes do not echo back as engine commands', () => {
            const { engine, raw, fire } = makeFakeEngine();
            new TtsController(engine).initialize();
            raw.setSpeed.mockClear();
            raw.setVoice.mockClear();
            raw.setProviderById.mockClear();

            fire({ status: 'playing', activeCfi: 'cfi-1', index: 1 });
            fire({ status: 'paused', activeCfi: 'cfi-1', index: 1 });

            expect(raw.setSpeed).not.toHaveBeenCalled();
            expect(raw.setVoice).not.toHaveBeenCalled();
            expect(raw.setProviderById).not.toHaveBeenCalled();
        });
    });

    // Regression: useTTSStore_voice_recall — the saved profile voice must survive
    // language re-application while the runtime voice list is empty, and resolve
    // once voices exist.
    describe('regression: useTTSStore_voice_recall', () => {
        it('does NOT wipe the profile voiceId when voices are not loaded yet', () => {
            useTTSSettingsStore.setState({
                activeLanguage: 'zh',
                profiles: { zh: { voiceId: 'saved-voice-id', rate: 1, minSentenceLength: 6 } },
            });
            useTTSPlaybackStore.setState({ voices: [] });
            const { engine } = makeFakeEngine();
            new TtsController(engine).initialize();

            // Language re-application (e.g. the book-language sync host command).
            settings().setActiveLanguage('zh');

            expect(settings().profiles['zh'].voiceId).toBe('saved-voice-id');
        });

        it('picks a default voice when the saved id is not in the loaded list', () => {
            useTTSSettingsStore.setState({
                profiles: { en: { voiceId: 'non-existent-voice', rate: 1, minSentenceLength: 36 } },
            });
            useTTSPlaybackStore.setState({ voices: [VOICE_EN] });
            const { engine } = makeFakeEngine();
            new TtsController(engine).initialize();

            settings().setActiveLanguage('zh'); // away …
            settings().setActiveLanguage('en'); // … and back, with voices loaded

            expect(settings().profiles['en'].voiceId).toBe('v-en');
            expect(playback().voice).toEqual(VOICE_EN);
        });

        it('keeps the saved voiceId when it IS in the loaded list', () => {
            const saved = { id: 'saved-voice-id', name: 'Saved Voice', lang: 'en-US', provider: 'local' } as TTSVoice;
            useTTSSettingsStore.setState({
                activeLanguage: 'zh',
                profiles: {
                    zh: { voiceId: null, rate: 1, minSentenceLength: 6 },
                    en: { voiceId: 'saved-voice-id', rate: 1, minSentenceLength: 36 },
                },
            });
            useTTSPlaybackStore.setState({ voices: [saved, VOICE_EN] });
            const { engine } = makeFakeEngine();
            new TtsController(engine).initialize();

            settings().setActiveLanguage('en');

            expect(settings().profiles['en'].voiceId).toBe('saved-voice-id');
            expect(playback().voice).toEqual(saved);
        });
    });

    describe('regression: a language switch leaves the engine on the resolved voice', () => {
        it('does not overwrite the freshly resolved voice with the unresolved profile id', () => {
            useTTSSettingsStore.setState({
                profiles: { en: { voiceId: 'v-en', rate: 1, minSentenceLength: 36 } },
            });
            useTTSPlaybackStore.setState({ voices: [VOICE_EN, VOICE_ZH], voice: VOICE_EN });
            const { engine, raw } = makeFakeEngine();
            new TtsController(engine).initialize();

            settings().setActiveLanguage('zh'); // first Chinese book: no saved voice yet

            expect(raw.setVoice).toHaveBeenLastCalledWith('v-zh');
            expect(playback().voice).toEqual(VOICE_ZH);
            expect(settings().profiles['zh'].voiceId).toBe('v-zh');
        });

        it('falls back to a voice the provider has when none speaks the language', () => {
            useTTSSettingsStore.setState({
                profiles: { en: { voiceId: 'v-en', rate: 1, minSentenceLength: 36 } },
            });
            useTTSPlaybackStore.setState({ voices: [VOICE_EN], voice: VOICE_EN });
            const { engine, raw } = makeFakeEngine();
            new TtsController(engine).initialize();
            raw.setVoice.mockClear();

            settings().setActiveLanguage('zh');

            expect(raw.setVoice).toHaveBeenLastCalledWith('v-en');
            expect(playback().voice).toEqual(VOICE_EN);
        });

        it('pushes the saved voice id when the voice list is not loaded yet', () => {
            useTTSSettingsStore.setState({
                profiles: {
                    en: { voiceId: 'v-en', rate: 1, minSentenceLength: 36 },
                    zh: { voiceId: 'v-zh', rate: 1, minSentenceLength: 6 },
                },
            });
            const { engine, raw } = makeFakeEngine();
            new TtsController(engine).initialize();

            settings().setActiveLanguage('zh');

            expect(raw.setVoice).toHaveBeenLastCalledWith('v-zh');
        });
    });

    describe('voice management commands', () => {
        it('loadVoices re-applies the current providerId, inits, and stores the voice list', async () => {
            const { engine, raw, setVoices } = makeFakeEngine();
            setVoices([VOICE_EN, VOICE_ZH]);
            const controller = new TtsController(engine);

            await controller.loadVoices();

            expect(raw.setProviderById).toHaveBeenCalledWith('webspeech');
            expect(raw.init).toHaveBeenCalled();
            expect(playback().voices).toEqual([VOICE_EN, VOICE_ZH]);
        });

        it('loadVoices picks the active-language voice and records it in the profile', async () => {
            const { engine, raw, setVoices } = makeFakeEngine();
            setVoices([VOICE_ZH, VOICE_EN]);
            const controller = new TtsController(engine);

            await controller.loadVoices();

            expect(playback().voice).toEqual(VOICE_EN);
            expect(settings().profiles['en'].voiceId).toBe('v-en');
            expect(raw.setVoice).toHaveBeenCalledWith('v-en');
        });

        describe('regression: a Chinese book gets a Mandarin voice', () => {
            const tagged = (lang: string): TTSVoice => ({ id: lang, name: lang, lang, provider: 'google' });
            const useChinese = (voiceId: string | null) => useTTSSettingsStore.setState({
                activeLanguage: 'zh',
                profiles: { zh: { voiceId, rate: 1, minSentenceLength: 6 } },
            });

            it('finds Google\'s cmn-CN voices instead of falling back to English', async () => {
                const { engine, setVoices } = makeFakeEngine();
                setVoices([tagged('en-US'), tagged('yue-HK'), tagged('cmn-CN')]);
                useChinese(null);
                await new TtsController(engine).loadVoices();
                expect(playback().voice?.id).toBe('cmn-CN');
            });

            it('replaces the English stand-in once a Chinese voice is installed', async () => {
                const { engine, setVoices } = makeFakeEngine();
                const controller = new TtsController(engine);
                useChinese(null);
                setVoices([tagged('en-US')]);
                await controller.loadVoices();
                expect(playback().voice?.id).toBe('en-US');
                expect(settings().profiles.zh.voiceId).toBeNull();

                setVoices([tagged('en-US'), tagged('zh-CN')]);
                await controller.loadVoices();
                expect(playback().voice?.id).toBe('zh-CN');
                expect(settings().profiles.zh.voiceId).toBe('zh-CN');
            });

            it('keeps the OpenAI voice chosen for Chinese, which has no zh tag', () => {
                new TtsController(makeFakeEngine().engine).initialize();
                const openai = (id: string): TTSVoice => ({ id, name: id, lang: 'en', readsChinese: true, provider: 'openai' });
                useTTSSettingsStore.setState({ profiles: { zh: { voiceId: 'nova', rate: 1, minSentenceLength: 6 } } });
                useTTSPlaybackStore.setState({ voices: [openai('alloy'), openai('nova')] });
                settings().setActiveLanguage('zh');
                expect(playback().voice?.id).toBe('nova');
            });

            it('does not pick a Cantonese voice listed before a Mandarin one', () => {
                new TtsController(makeFakeEngine().engine).initialize();
                useTTSPlaybackStore.setState({ voices: [tagged('zh-HK'), tagged('zh-CN')] });
                settings().setActiveLanguage('zh');
                expect(playback().voice?.id).toBe('zh-CN');
            });
        });

        it('loadVoices prefers the saved profile voice when it exists in the list', async () => {
            useTTSSettingsStore.setState({
                profiles: { en: { voiceId: 'v-en', rate: 1, minSentenceLength: 36 } },
            });
            const second = { id: 'v-en-2', name: 'Other English', lang: 'en-GB', provider: 'local' } as TTSVoice;
            const { engine, setVoices } = makeFakeEngine();
            setVoices([second, VOICE_EN]);

            await new TtsController(engine).loadVoices();

            expect(playback().voice?.id).toBe('v-en');
        });

        // Regression: reader re-entry keeps playing.
        //
        // `useTTS` calls loadVoices() on EVERY reader mount, so leaving a book for
        // the library and walking back in re-ran the provider swap — and
        // PlaybackController.setProviderById opens with stopInternal(), which killed
        // the audio that had happily kept playing over in the library.
        describe('regression: re-resolving the saved voice writes nothing', () => {
            it('a repeated loadVoices leaves the persisted settings store untouched', async () => {
                const { engine, setVoices } = makeFakeEngine();
                setVoices([VOICE_EN]);
                const controller = new TtsController(engine);
                await controller.loadVoices();
                expect(settings().profiles.en?.voiceId).toBe('v-en');

                const onWrite = vi.fn();
                const unsub = useTTSSettingsStore.subscribe(onWrite);
                await controller.loadVoices();
                unsub();
                expect(onWrite).not.toHaveBeenCalled();
                expect(playback().voice?.id).toBe('v-en');
            });
        });

        it('loadVoices does NOT re-swap the provider when it is already applied', async () => {
            const { engine, raw } = makeFakeEngine();
            const controller = new TtsController(engine);

            await controller.loadVoices();
            expect(raw.setProviderById).toHaveBeenCalledTimes(1);
            raw.setProviderById.mockClear();

            // The second reader mount: voices reload, provider stays put.
            await controller.loadVoices();

            expect(raw.setProviderById).not.toHaveBeenCalled();
            expect(raw.getVoices).toHaveBeenCalledTimes(2);
        });

        describe('regression: a failed cloud provider stayed replaced for the whole session', () => {
            const fallBack = async (status: PlaybackSnapshot['status']) => {
                useTTSSettingsStore.setState({ providerId: 'google' });
                const { engine, raw, fire } = makeFakeEngine();
                const controller = new TtsController(engine);
                controller.initialize();
                await controller.loadVoices();
                raw.setProviderById.mockClear();
                fire({ status, providerFellBack: true });
                return { controller, raw };
            };

            it('puts it back on the next load once playback is at rest', async () => {
                const { controller, raw } = await fallBack('stopped');
                expect(useTTSPlaybackStore.getState().providerFellBack).toBe(true);
                await controller.loadVoices();
                expect(raw.setProviderById).toHaveBeenCalledExactlyOnceWith('google');
                expect(useTTSPlaybackStore.getState().providerFellBack).toBe(false);
            });

            it.each(['playing', 'loading', 'paused'] as const)('leaves the device voice alone while %s', async (status) => {
                const { controller, raw } = await fallBack(status);
                await controller.loadVoices();
                expect(raw.setProviderById).not.toHaveBeenCalled();
            });

            it('tries again at once when asked to', async () => {
                const { controller, raw } = await fallBack('playing');
                await controller.retryProvider();
                expect(raw.setProviderById).toHaveBeenCalledExactlyOnceWith('google');
            });
        });

        describe('regression: a voice list that cannot be loaded', () => {
            it("clears the previous provider's voices instead of keeping them on offer", async () => {
                const { engine, raw, setVoices } = makeFakeEngine();
                setVoices([VOICE_EN]);
                const controller = new TtsController(engine);
                await controller.loadVoices();
                expect(playback().voices).toEqual([VOICE_EN]);

                useTTSSettingsStore.setState({ providerId: 'google' });
                raw.getVoices.mockRejectedValueOnce(new Error('Google TTS List Voices Error: 403'));
                await expect(controller.loadVoices()).resolves.toBeUndefined();

                expect(playback().voices).toEqual([]);
                expect(playback().voice).toBeNull();
                // The saved choice survives: the list may load next time.
                expect(settings().profiles['en'].voiceId).toBe('v-en');
            });

            it('ignores a list that arrives after the provider changed again', async () => {
                useTTSSettingsStore.setState({ providerId: 'google' });
                const { engine, raw } = makeFakeEngine();
                const controller = new TtsController(engine);
                raw.getVoices.mockImplementationOnce(async () => {
                    useTTSSettingsStore.setState({ providerId: 'openai' });
                    return [VOICE_EN];
                });
                useTTSPlaybackStore.setState({ voices: [] });

                await controller.loadVoices();

                expect(playback().voices).toEqual([]);
            });
        });

        it('an API-key commit still forces the swap a later loadVoices would skip', async () => {
            useTTSSettingsStore.setState({ providerId: 'google' });
            const { engine, raw } = makeFakeEngine();
            const controller = new TtsController(engine);
            controller.initialize();

            await controller.loadVoices();
            raw.setProviderById.mockClear();

            settings().setApiKey('google', 'fresh-key');

            await vi.waitFor(() => expect(raw.setProviderById).toHaveBeenCalledWith('google'));
        });

        it('downloadVoice tracks progress state and surfaces failures', async () => {
            const { engine, raw } = makeFakeEngine();
            const controller = new TtsController(engine);

            await controller.downloadVoice('v-piper');
            expect(raw.downloadVoice).toHaveBeenCalledWith('v-piper');
            expect(playback().downloadStatus).toBe('Ready');
            expect(playback().downloadProgress).toBe(100);

            raw.downloadVoice.mockRejectedValueOnce(new Error('ERR_FETCH 0x1f'));
            await controller.downloadVoice('v-piper');
            expect(playback().downloadStatus).toBe('Failed');
            // Shown to the reader as a toast, so it says what to do.
            expect(playback().lastError).toBe('The voice could not be downloaded. Check your connection and try again.');
            // The next download starts from zero, not from where the last one ended.
            expect(playback().downloadProgress).toBe(0);
            expect(playback().isDownloading).toBe(false);
        });

        it('deleteVoice resets the download state', async () => {
            useTTSPlaybackStore.setState({ isDownloading: true, downloadProgress: 80, downloadStatus: 'Downloading', downloadingVoiceId: 'v-piper' });
            const { engine, raw } = makeFakeEngine();

            await new TtsController(engine).deleteVoice('v-piper');

            expect(raw.deleteVoice).toHaveBeenCalledWith('v-piper');
            expect(playback()).toMatchObject({
                isDownloading: false,
                downloadProgress: 0,
                downloadStatus: 'Not Downloaded',
                downloadingVoiceId: null,
            });
        });
    });

    describe('regression: a stand-in voice never becomes the saved choice', () => {
        it('keeps the saved voice while the provider has none for the language, then uses the language voice', async () => {
            useTTSSettingsStore.setState({
                activeLanguage: 'zh',
                profiles: { zh: { voiceId: 'v-zh', rate: 1, minSentenceLength: 6 } },
            });
            const { engine, raw, setVoices } = makeFakeEngine();
            const controller = new TtsController(engine);
            controller.initialize();

            setVoices([VOICE_EN]);
            await controller.loadVoices();
            expect(raw.setVoice).toHaveBeenLastCalledWith('v-en');
            expect(settings().profiles['zh'].voiceId).toBe('v-zh');

            const otherZh = { ...VOICE_ZH, id: 'v-zh-0' };
            setVoices([VOICE_EN, otherZh, VOICE_ZH]);
            await controller.loadVoices();
            expect(raw.setVoice).toHaveBeenLastCalledWith('v-zh');
            expect(playback().voice).toEqual(VOICE_ZH);
        });

        it('prefers a voice of the language over a saved voice of another one', async () => {
            useTTSSettingsStore.setState({
                activeLanguage: 'zh',
                profiles: { zh: { voiceId: 'v-en', rate: 1, minSentenceLength: 6 } },
            });
            const { engine, setVoices } = makeFakeEngine();
            setVoices([VOICE_EN, VOICE_ZH]);

            await new TtsController(engine).loadVoices();

            expect(playback().voice).toEqual(VOICE_ZH);
        });
    });

    describe('regression: overlapping voice loads', () => {
        it('drops the voice list of a provider the user already switched away from', async () => {
            const googleVoice: TTSVoice = { ...VOICE_EN, id: 'g-en', provider: 'google' };
            const openaiVoice: TTSVoice = { ...VOICE_EN, id: 'o-en', provider: 'openai' };
            const { engine, raw } = makeFakeEngine();
            const controller = new TtsController(engine);
            controller.initialize();
            let deliverGoogle: (v: TTSVoice[]) => void = () => {};
            raw.getVoices
                .mockImplementationOnce(() => new Promise((resolve) => { deliverGoogle = resolve; }))
                .mockImplementationOnce(async () => [openaiVoice]);

            settings().setProviderId('google');
            await vi.waitFor(() => expect(raw.getVoices).toHaveBeenCalledTimes(1));
            settings().setProviderId('openai');
            await vi.waitFor(() => expect(playback().voice).toEqual(openaiVoice));

            deliverGoogle([googleVoice]);
            await new Promise((r) => setTimeout(r, 0));

            expect(playback().voices).toEqual([openaiVoice]);
            expect(settings().profiles['en'].voiceId).toBe('o-en');
            expect(raw.setVoice).toHaveBeenLastCalledWith('o-en');
        });

        it('swaps the provider once when two loads start together', async () => {
            const { engine, raw } = makeFakeEngine();
            const controller = new TtsController(engine);

            await Promise.all([controller.loadVoices(), controller.loadVoices()]);

            expect(raw.setProviderById).toHaveBeenCalledTimes(1);
        });

        it('retries the swap after the engine refused it', async () => {
            const { engine, raw } = makeFakeEngine();
            const controller = new TtsController(engine);
            raw.setProviderById.mockRejectedValueOnce(new Error('worker busy'));

            await controller.loadVoices().catch(() => {});
            await controller.loadVoices();

            expect(raw.setProviderById).toHaveBeenCalledTimes(2);
        });
    });

    describe('regression: browser voices announced after the first load gave up', () => {
        const realSpeech = window.speechSynthesis;
        let speech: EventTarget;

        beforeEach(() => {
            speech = new EventTarget();
            Object.assign(window, { speechSynthesis: speech });
        });
        afterEach(() => {
            Object.assign(window, { speechSynthesis: realSpeech });
        });

        it('fills the empty voice list, and leaves a filled one alone', async () => {
            const { engine, raw } = makeFakeEngine();
            const controller = new TtsController(engine);
            controller.initialize();

            // Nothing asked for voices yet: an announcement must not start the provider.
            speech.dispatchEvent(new Event('voiceschanged'));
            expect(raw.setProviderById).not.toHaveBeenCalled();

            await controller.loadVoices();
            expect(playback().voices).toEqual([]);

            raw.getVoices.mockResolvedValue([VOICE_EN]);
            speech.dispatchEvent(new Event('voiceschanged'));
            await vi.waitFor(() => expect(playback().voices).toEqual([VOICE_EN]));
            expect(playback().voice).toEqual(VOICE_EN);

            raw.getVoices.mockClear();
            speech.dispatchEvent(new Event('voiceschanged'));
            expect(raw.getVoices).not.toHaveBeenCalled();
        });
    });

    describe('regression: failures of un-awaited engine calls', () => {
        it('loadVoices settles and reports the reason when the voice list cannot be fetched', async () => {
            const toasts = captureToasts();
            const { engine, raw } = makeFakeEngine();
            raw.getVoices.mockRejectedValueOnce(new Error('Google TTS List Voices Error: Forbidden'));

            await expect(new TtsController(engine).loadVoices()).resolves.toBeUndefined();

            expect(toasts.messages()).toEqual(['Could not load voices. Google TTS List Voices Error: Forbidden']);
        });

        it('an engine that fails to boot is not an unhandled rejection', async () => {
            const { engine, raw } = makeFakeEngine();
            raw.whenReady.mockRejectedValueOnce(new Error('worker failed to load'));
            const unhandled = vi.fn();
            process.on('unhandledRejection', unhandled);
            try {
                new TtsController(engine).initialize();
                await new Promise((r) => setTimeout(r, 10));
            } finally {
                process.off('unhandledRejection', unhandled);
            }

            expect(unhandled).not.toHaveBeenCalled();
            expect(playback().engineReady).toBe(false);
        });
    });

    describe('regression: a play waiting on the consent prompt', () => {
        const openPrompt = () => {
            let answer: () => void = () => {};
            vi.mocked(ensureAiConsentForBook).mockImplementationOnce(
                () => new Promise<void>((resolve) => { answer = resolve; }),
            );
            return () => answer();
        };

        it.each([
            ['the user opened another book', (c: TtsController) => c.setBookId('book-2')],
            ['playback was stopped', (c: TtsController) => c.stop()],
            ['playback was paused', (c: TtsController) => c.pause()],
        ])('is dropped once %s', async (_why, interrupt) => {
            const { engine, raw } = makeFakeEngine();
            const c = new TtsController(engine);
            c.setBookId('book-1');

            const answerPlay = openPrompt();
            c.play();
            const answerLoad = openPrompt();
            c.loadSectionBySectionId('sec-1', true);
            interrupt(c);
            answerPlay();
            answerLoad();
            await new Promise((r) => setTimeout(r, 0));

            expect(raw.play).not.toHaveBeenCalled();
            expect(raw.loadSectionBySectionId).not.toHaveBeenCalled();
        });

        it('survives a repeated setBookId for the same book', async () => {
            const { engine, raw } = makeFakeEngine();
            const c = new TtsController(engine);
            c.setBookId('book-1');

            const answer = openPrompt();
            c.play();
            c.setBookId('book-1');
            answer();

            await vi.waitFor(() => expect(raw.play).toHaveBeenCalled());
        });
    });

    describe('playback + navigation commands route to the engine', () => {
        it('forwards the simple commands', async () => {
            const { engine, raw } = makeFakeEngine();
            const c = new TtsController(engine);

            // play() resolves the per-book AI consent pre-flight first (one
            // microtask with the prompt mocked); the engine call follows.
            c.play();
            await vi.waitFor(() => expect(raw.play).toHaveBeenCalled());
            c.pause(); expect(raw.pause).toHaveBeenCalled();
            c.stop(); expect(raw.stop).toHaveBeenCalled();
            c.jumpTo(3); expect(raw.jumpTo).toHaveBeenCalledWith(3);
            c.seek(-15); expect(raw.seek).toHaveBeenCalledWith(-15);
            c.preview('hello'); expect(raw.preview).toHaveBeenCalledWith('hello');
            c.setBookId('book-1'); expect(raw.setBookId).toHaveBeenCalledWith('book-1');
            c.loadSectionBySectionId('sec-1', false, 'Title');
            expect(raw.loadSectionBySectionId).toHaveBeenCalledWith('sec-1', false, 'Title');
        });

        it('play() runs the per-book AI consent pre-flight with the current book (P9)', async () => {
            const { engine, raw } = makeFakeEngine();
            const c = new TtsController(engine);

            c.setBookId('book-42');
            c.play();
            await vi.waitFor(() => expect(raw.play).toHaveBeenCalled());
            expect(ensureAiConsentForBook).toHaveBeenCalledWith('book-42');

            // Autoplay loads are plays too.
            c.loadSectionBySectionId('sec-1', true, 'Title');
            await vi.waitFor(() =>
                expect(raw.loadSectionBySectionId).toHaveBeenCalledWith('sec-1', true, 'Title'));
        });

        it('a failing consent prompt never blocks playback (P9)', async () => {
            const { engine, raw } = makeFakeEngine();
            const c = new TtsController(engine);
            vi.mocked(ensureAiConsentForBook).mockRejectedValueOnce(new Error('dialog torn down'));

            c.play();
            await vi.waitFor(() => expect(raw.play).toHaveBeenCalled());
        });

        it('commands stay bound when destructured (useAudioCommands contract)', async () => {
            const { engine, raw } = makeFakeEngine();
            const { play, skipToNextSection } = new TtsController(engine);

            play();
            await expect(skipToNextSection()).resolves.toBe(true);
            await vi.waitFor(() => expect(raw.play).toHaveBeenCalled());
            expect(raw.skipToNextSection).toHaveBeenCalled();
        });
    });

    describe('regression: a voice refresh after a fallback kept the device voice as the cloud one', () => {
        it('leaves the list and the saved voice alone while the device speaks for the provider', async () => {
            const cloud = { id: 'alloy', name: 'Alloy', lang: 'en', provider: 'openai' } as TTSVoice;
            useTTSSettingsStore.setState({
                providerId: 'openai',
                profiles: { en: { voiceId: 'alloy', rate: 1, minSentenceLength: 36 } },
            });
            const { engine, raw } = makeFakeEngine();
            raw.getVoices.mockResolvedValue([cloud]);
            const controller = new TtsController(engine);
            await controller.loadVoices();
            raw.setVoice.mockClear();

            // The engine fell back: it now lists the device's voices.
            raw.getVoices.mockResolvedValue([VOICE_EN]);
            await controller.loadVoices();

            expect(settings().profiles['en'].voiceId).toBe('alloy');
            expect(playback().voices).toEqual([cloud]);
            expect(raw.setVoice).not.toHaveBeenCalled();
        });

        it.each(['webspeech', 'capacitor'] as const)('still lists device voices for %s', async (providerId) => {
            useTTSSettingsStore.setState({ providerId });
            const { engine, setVoices } = makeFakeEngine();
            setVoices([VOICE_EN]);
            await new TtsController(engine).loadVoices();
            expect(playback().voices).toEqual([VOICE_EN]);
        });
    });
});
