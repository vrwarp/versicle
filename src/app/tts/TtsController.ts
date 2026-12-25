/**
 * TtsController — the app-layer command facade over the TTS engine
 * (plan/overhaul/prep/phase5-tts-strangler.md §5b.4).
 *
 * Engine commands live here, not in the persisted settings store, so the
 * stores are pure state and the engine is reached from exactly one place:
 *
 *  - **Commands** (play/pause/stop/seek/jumpTo/preview/voice management/section
 *    navigation/dragnet invalidation): exposed as bound functions; UI components
 *    call them via the {@link useAudioCommands} hook.
 *  - **Engine → store mirror**: `initialize()` subscribes to the engine's
 *    PlaybackSnapshot stream and writes status/queue/index/cfi/error/download
 *    state into the EPHEMERAL `useTTSPlaybackStore` — including the tested
 *    `isAudiblePlayback` flicker derivation.
 *  - **Store → engine settings sync**: `initialize()` watches the PERSISTED
 *    `useTTSSettingsStore` (rate/voice via the active profile, language, preroll,
 *    background audio, provider, API keys, Bible-lexicon flag) and pushes
 *    changes.
 *  - **Voice resolution**: the active-voice fallback algorithm (saved profile
 *    voice → language match → English → first available) — it needs both the
 *    persisted profile and the runtime voice list, which live in different
 *    stores.
 *
 * Because the playback mirror lives in a store that is never persisted and never
 * replicated, an engine broadcast cannot re-enter the settings replication slice:
 * the engine → settings → worker echo loop is structurally impossible
 * (replication.test.ts pins it).
 *
 * `initialize()` runs as the `tts/initialize` boot task (src/app/boot/
 * deviceRegistration.ts) — by then the persisted store has rehydrated (including
 * the tts-storage → tts-settings migration), so the initial push replays the
 * persisted settings into the engine.
 */
import { getAudioPlayer } from './mainThreadAudioPlayer';
import { diagnostics } from '@data/repos/diagnostics';
import type { FlightSnapshot } from '~types/flight-recorder';
import type { TtsEngine, FlightRecorderExport } from '@lib/tts/engine/TtsEngine';
import { isAudiblePlayback } from '@lib/tts/engine/TtsEngine';
import { hasDefaultVoice } from '@lib/tts/providers/registry';
import { voicesForLanguage } from '@lib/tts/providers/voiceLanguage';
import type { TTSVoice } from '@lib/tts/providers/types';
import { LexiconService } from '@lib/tts/LexiconService';
import {
    useTTSSettingsStore,
    selectActiveRate,
    selectActiveVoiceId,
} from '@store/useTTSSettingsStore';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { ensureAiConsentForBook } from '@app/google/aiConsentPrompt';
import { createLogger } from '@lib/logger';

const logger = createLogger('TtsController');

/** Ids under which the platform's own speech is configured. */
const isDeviceProvider = (id: string): boolean =>
    id === 'local' || id === 'webspeech' || id === 'capacitor';

/**
 * Statuses the provider reports at 0% once a download is over. Their snapshot can
 * arrive after the command itself settled, so the mirror cannot rely on the
 * command to clear the progress bar.
 */
const ENDED_DOWNLOAD_STATUSES: ReadonlySet<string> = new Set(['Failed', 'Not Downloaded']);

/**
 * The voice to speak with when the provider has none for the active language:
 * the saved one if it is offered, then English, then the first. It must never be
 * written to the profile: that would replace the user's choice for the language
 * and outlive the shortage.
 */
function pickStandInVoice(voices: readonly TTSVoice[], savedVoiceId: string | null | undefined): TTSVoice | null {
    return voices.find((v) => v.id === savedVoiceId)
        ?? voices.find((v) => v.lang.startsWith('en'))
        ?? voices[0]
        ?? null;
}

export class TtsController {
    private readonly engine: TtsEngine;
    private initialized = false;
    /** Mirror of the last setBookId — the consent prompt's subject. */
    private currentBookId: string | null = null;
    /** Bumped by whatever cancels a play still waiting on the consent prompt. */
    private playIntent = 0;
    /**
     * The provider id `loadVoices` has already applied to the engine. `null` means
     * "must (re-)apply" — the initial state, and what the settings watchers reset it
     * to when a swap is genuinely required (provider change, API-key commit).
     *
     * Why this exists: `loadVoices()` runs on EVERY reader mount (the useTTS mount
     * effect), and `PlaybackController.setProviderById` opens with an unconditional
     * `stopInternal()`. Re-issuing the provider that is already active therefore
     * killed in-flight audio — the "TTS stops when I come back into the book from
     * the library" bug. Pinned by regression: reader re-entry keeps playing.
     *
     * The engine can move off this provider on its own: a failing cloud voice is
     * replaced by the local one. The snapshot says so (`providerFellBack`), and the
     * user's provider is put back by the next `loadVoices()` that finds playback at
     * rest, or by the engine itself on the next explicit play().
     */
    private appliedProviderId: string | null = null;
    /**
     * Counts provider swaps. A `loadVoices` that finishes after a newer swap was
     * issued holds the previous provider's voices and must not publish them.
     */
    private providerSwaps = 0;

    constructor(engine: TtsEngine = getAudioPlayer()) {
        this.engine = engine;
    }

    /**
     * Boot task (`tts/initialize`): push the rehydrated settings to the engine,
     * wire the engine→store mirror, and start the store→engine settings sync.
     * Idempotent — subsequent calls are no-ops.
     */
    initialize(): void {
        if (this.initialized) return;
        this.initialized = true;

        const settings = useTTSSettingsStore.getState();

        // Replay the persisted settings into the engine (the active rate/voice
        // derive from the active profile).
        this.engine.setBackgroundAudioMode(settings.backgroundAudioMode);
        this.engine.setBackgroundVolume(settings.whiteNoiseVolume);
        this.engine.setPrerollEnabled(settings.prerollEnabled);
        void this.engine.setSpeed(selectActiveRate(settings));
        const voiceId = selectActiveVoiceId(settings);
        if (voiceId) {
            void this.engine.setVoice(voiceId);
        }
        // Sync lexicon state (main-thread service).
        LexiconService.getInstance().setGlobalBibleLexiconEnabled(settings.isBibleLexiconEnabled);

        // Engine readiness: the worker handle resolves once the worker has booted
        // and subscribed. UI gates on this.
        void this.engine.whenReady().then(
            () => useTTSPlaybackStore.setState({ engineReady: true }),
            (e) => logger.error('TTS engine did not become ready', e),
        );

        // Some browsers announce their voices only after the local provider gave up
        // waiting, which would leave the voice list empty for the whole session.
        // `appliedProviderId` is null until someone has asked for voices.
        window.speechSynthesis?.addEventListener?.('voiceschanged', () => {
            if (this.appliedProviderId !== null && useTTSPlaybackStore.getState().voices.length === 0) {
                void this.loadVoices();
            }
        });

        // Engine → store mirror (the single PlaybackSnapshot channel), writing
        // into the EPHEMERAL playback store. The handle delivers
        // FULL snapshots (queue re-attached from its cache when a broadcast
        // omitted it), so the queue spread below only guards against partial
        // snapshots from injected test engines.
        this.engine.subscribe((snap) => {
            useTTSPlaybackStore.setState({
                status: snap.status,
                // The tested flicker selector: 'loading'/'completed' count as playing
                // (see isAudiblePlayback in @lib/tts/engine/TtsEngine).
                isPlaying: isAudiblePlayback(snap.status),
                activeCfi: snap.activeCfi,
                currentIndex: snap.index,
                ...(snap.queue ? { queue: snap.queue } : {}),
                lastError: snap.error?.message ?? null,
                providerFellBack: snap.providerFellBack,
                ...(snap.download ? {
                    downloadProgress: snap.download.percent,
                    downloadStatus: snap.download.status,
                    downloadingVoiceId: snap.download.voiceId,
                    // 'Failed' and 'Not Downloaded' (delete) arrive as 0%:
                    // terminal states, not a download in flight.
                    isDownloading: snap.download.percent < 100
                        && !ENDED_DOWNLOAD_STATUSES.has(snap.download.status)
                } : {})
            });
        });

        // Store → engine settings sync. Each push fires only when its field
        // actually changed. Engine-originated mirror writes land in the PLAYBACK
        // store, which has no subscription here — they cannot echo back as
        // commands (or as replication pushes).
        useTTSSettingsStore.subscribe((s, prev) => {
            if (s.activeLanguage !== prev.activeLanguage) {
                this.engine.setLanguage(s.activeLanguage);
                // Re-resolve the active voice against the loaded voice list.
                this.resolveActiveVoice();
            }
            const rate = selectActiveRate(s);
            if (rate !== selectActiveRate(prev)) {
                void this.engine.setSpeed(rate);
            }
            const voiceId = selectActiveVoiceId(s);
            // A language switch is owned by resolveActiveVoice above. `s` predates
            // the voice it recorded, so pushing from here would undo it.
            if (s.activeLanguage === prev.activeLanguage && voiceId === '' && voiceId !== selectActiveVoiceId(prev)) {
                this.resolveActiveVoice();
            } else if (s.activeLanguage === prev.activeLanguage && voiceId !== selectActiveVoiceId(prev)) {
                // '' is the engine's "provider default" — pushed explicitly, or
                // picking Default left the previous voice speaking.
                void this.engine.setVoice(voiceId ?? '');
                // Keep the resolved voice object in the playback store current.
                const voices = useTTSPlaybackStore.getState().voices;
                useTTSPlaybackStore.setState({ voice: voices.find((v) => v.id === voiceId) ?? null });
            }
            if (s.prerollEnabled !== prev.prerollEnabled) {
                this.engine.setPrerollEnabled(s.prerollEnabled);
            }
            if (s.backgroundAudioMode !== prev.backgroundAudioMode) {
                this.engine.setBackgroundAudioMode(s.backgroundAudioMode);
            }
            if (s.whiteNoiseVolume !== prev.whiteNoiseVolume) {
                this.engine.setBackgroundVolume(s.whiteNoiseVolume);
            }
            if (s.isBibleLexiconEnabled !== prev.isBibleLexiconEnabled) {
                LexiconService.getInstance().setGlobalBibleLexiconEnabled(s.isBibleLexiconEnabled);
            }
            if (s.providerId !== prev.providerId) {
                // Provider switch: re-init the provider and reload its voices.
                void this.loadVoices();
            } else if (s.apiKeys !== prev.apiKeys
                && s.providerId in s.apiKeys
                && s.apiKeys[s.providerId as keyof typeof s.apiKeys] !== prev.apiKeys[s.providerId as keyof typeof prev.apiKeys]) {
                // API key committed for the ACTIVE provider: force a re-init. The id
                // is unchanged, so the idempotence guard must be invalidated by
                // hand — the provider instance really does have to be rebuilt.
                this.appliedProviderId = null;
                void this.loadVoices();
            }
        });
    }

    /**
     * Re-select the voice for a language change: the profile's saved voice for
     * the new language, else the first voice matching it. When the loaded list has
     * no voice for the language at all, warn and speak with a voice the provider
     * does have. RETAIN the saved id when the list is not loaded yet (the
     * voice-recall regression).
     */
    private resolveActiveVoice(): void {
        const settings = useTTSSettingsStore.getState();
        const lang = settings.activeLanguage;
        const voices = useTTSPlaybackStore.getState().voices;
        const profileVoiceId = selectActiveVoiceId(settings);

        if (voices.length === 0) {
            useTTSPlaybackStore.setState({ voice: null });
            void this.engine.setVoice(profileVoiceId ?? '');
            return;
        }

        if (this.speakWithDefaultVoice(profileVoiceId)) return;

        const languageVoices = voicesForLanguage(voices, lang);
        if (languageVoices.length === 0) {
            // Warn user if no voices for this language
            import('@store/useToastStore').then(({ useToastStore }) => {
                useToastStore.getState().showToast(`No voices found for ${lang}. Audio playback may not work.`, 'error');
            }).catch((e) => logger.warn('Could not show the no-voices toast', e));

            const standIn = pickStandInVoice(voices, profileVoiceId);
            useTTSPlaybackStore.setState({ voice: standIn });
            void this.engine.setVoice(standIn?.id ?? '');
            return;
        }

        const selected = languageVoices.find((v) => v.id === profileVoiceId) ?? languageVoices[0];
        // Record the resolution in the profile.
        this.recordProfileVoice(lang, selected.id);
        useTTSPlaybackStore.setState({ voice: selected });
        void this.engine.setVoice(selected.id);
    }

    /** Honour a saved "Default": the provider's own voice, so no entry of its list. */
    private speakWithDefaultVoice(profileVoiceId: string | null | undefined): boolean {
        if (profileVoiceId !== '' || !hasDefaultVoice(useTTSSettingsStore.getState().providerId)) return false;
        useTTSPlaybackStore.setState({ voice: null });
        void this.engine.setVoice('');
        return true;
    }

    /**
     * Save a resolved voice id in the language's profile, unless it is already there.
     * Every settings write rebuilds `profiles`, which re-persists the store, wakes all of
     * its subscribers and replicates the settings into the worker; `loadVoices()` runs on
     * every reader mount and nearly always resolves the voice the profile already names.
     */
    private recordProfileVoice(lang: string, voiceId: string): void {
        const settings = useTTSSettingsStore.getState();
        const saved = settings.profiles[lang]?.voiceId;
        // '' is a choice too: a voice standing in for "Default" must not replace it.
        if (saved === voiceId || saved === '') return;
        settings.setVoiceId(voiceId, lang);
    }

    // --- Playback commands (bound: components destructure them from useAudioCommands) ---

    play = (): void => {
        // Ask-on-first-TTS-play per-book AI consent (the gate is at the
        // egress boundary — playback itself NEVER blocks on the answer, the
        // dialog just resolves before the pipeline can reach the model).
        void this.withAiConsent(() => void this.engine.play());
    };

    /**
     * Resolve the per-book AI consent prompt, then run; failures never block. A
     * pause, stop or book switch issued while the prompt was open wins over it.
     */
    private async withAiConsent(run: () => void): Promise<void> {
        const intent = this.playIntent;
        try {
            await ensureAiConsentForBook(this.currentBookId);
        } catch (e) {
            logger.warn('AI consent prompt failed; continuing without an answer', e);
        }
        if (intent === this.playIntent) run();
    }

    pause = (): void => {
        this.playIntent++;
        void this.engine.pause();
    };

    stop = (): void => {
        this.playIntent++;
        void this.engine.stop();
    };

    jumpTo = (index: number): void => {
        void this.engine.jumpTo(index);
    };

    seek = (seconds: number): void => {
        void this.engine.seek(seconds);
    };

    preview = (text: string): void => {
        void this.engine.preview(text);
    };

    // --- Book / section navigation ---

    setBookId = (bookId: string | null): void => {
        if (bookId !== this.currentBookId) this.playIntent++;
        this.currentBookId = bookId;
        this.engine.setBookId(bookId);
    };

    /**
     * Stop and unload the audio session if it belongs to `bookId` (the book is
     * going away). Audio for any other book is left alone.
     */
    releaseBook = (bookId: string): void => {
        if (this.currentBookId === bookId) this.setBookId(null);
    };

    loadSectionBySectionId = (sectionId: string, autoPlay = true, title?: string): void => {
        if (autoPlay) {
            // Autoplay is a play: same consent pre-flight as play().
            void this.withAiConsent(() =>
                void this.engine.loadSectionBySectionId(sectionId, autoPlay, title));
            return;
        }
        void this.engine.loadSectionBySectionId(sectionId, autoPlay, title);
    };

    skipToNextSection = (): Promise<boolean> => {
        return this.engine.skipToNextSection();
    };

    skipToPreviousSection = (): Promise<boolean> => {
        return this.engine.skipToPreviousSection();
    };

    // --- Diagnostics (the LIVE buffer/stats and the snapshot capture go
    // over the engine handle — in production the WORKER-side flight recorder,
    // the one that actually sees engine traffic; never the main-thread module
    // singleton. The PERSISTED snapshots are plain IndexedDB rows shared by
    // both contexts, served from the diagnostics repo.) ---

    exportDiagnostics = (): Promise<FlightRecorderExport> => {
        return this.engine.exportDiagnostics();
    };

    triggerDiagnosticsSnapshot = (trigger: string, note?: string): Promise<string | null> => {
        return this.engine.triggerDiagnosticsSnapshot(trigger, note);
    };

    listDiagnosticSnapshots = async (): Promise<Omit<FlightSnapshot, 'eventsJSON'>[]> => {
        try {
            return await diagnostics.listSnapshots();
        } catch (e) {
            logger.error('Failed to list diagnostic snapshots', e);
            return [];
        }
    };

    deleteDiagnosticSnapshot = async (id: string): Promise<void> => {
        try {
            await diagnostics.deleteSnapshot(id);
        } catch { /* best effort */ }
    };

    clearDiagnosticSnapshots = async (): Promise<void> => {
        try {
            await diagnostics.clearSnapshots();
        } catch { /* best effort */ }
    };

    shareDiagnosticSnapshot = async (id: string): Promise<void> => {
        const snapshot = await diagnostics.getSnapshot(id);
        if (!snapshot) return;
        const { exportGzipped } = await import('@lib/exportGzipped');
        const filename = `flight_${snapshot.trigger}_${new Date(snapshot.createdAt)
            .toISOString().slice(0, 16).replace(/:/g, '-')}.json`;
        await exportGzipped({
            filename,
            data: snapshot.eventsJSON,
            mimeType: 'application/json',
        });
    };

    // --- Voice management ---

    /**
     * (Re-)apply the configured provider on the engine, load its voice list into
     * the playback store, and re-select the best voice for the active language
     * (saved profile voice → language match → English → first). The resolved
     * voice lands in the playback store; its id is saved in the settings profile
     * only when it speaks the active language.
     *
     * Safe to call while audio is playing: the provider swap is skipped when the
     * requested provider is already the applied one (see {@link appliedProviderId}).
     *
     * Never rejects: most callers do not await it, so a failure (a rejected API
     * key, no network) is reported as a toast. Not through `lastError`: only the
     * reader shows that, and the provider can be changed from the library.
     */
    loadVoices = async (): Promise<void> => {
        try {
            await this.applyProviderAndLoadVoices();
        } catch (e) {
            logger.warn('Loading voices failed', e);
            const reason = e instanceof Error ? e.message : String(e);
            const { useToastStore } = await import('@store/useToastStore');
            useToastStore.getState().showToast(`Could not load voices. ${reason}`, 'error');
        }
    };

    /** Put the chosen provider back after the engine fell back to the local voice. Stops playback. */
    retryProvider = (): Promise<void> => {
        this.appliedProviderId = null;
        return this.loadVoices();
    };

    private async applyProviderAndLoadVoices(): Promise<void> {
        // Ensure provider is set on player (in case of fresh load). The id is plain
        // data on both engine paths; the main-thread backend constructs the live
        // provider (with API keys + active language) via the shared factory.
        //
        // The swap is DESTRUCTIVE (the engine stops playback before rebuilding the
        // provider), so it is issued only when something actually changed.
        const { providerId } = useTTSSettingsStore.getState();
        const { providerFellBack, status } = useTTSPlaybackStore.getState();
        const atRest = status === 'stopped' || status === 'completed';
        const swapNeeded = this.appliedProviderId !== providerId || (providerFellBack && atRest);
        const swap = swapNeeded ? ++this.providerSwaps : this.providerSwaps;
        if (swapNeeded) {
            // Marked before the await so an overlapping call does not swap again
            // (each swap stops playback).
            this.appliedProviderId = providerId;
            useTTSPlaybackStore.setState({ providerFellBack: false });
            try {
                await this.engine.setProviderById(providerId);
            } catch (e) {
                if (swap === this.providerSwaps) this.appliedProviderId = null;
                throw e;
            }
        }
        let voices: TTSVoice[];
        try {
            await this.engine.init();
            voices = await this.engine.getVoices();
        } catch (e) {
            // The provider this load was for is gone; its failure is not news.
            if (swap !== this.providerSwaps) return;
            // The previous provider's voices must not stay on offer under the new
            // provider's name. The saved profile id is kept for a later load.
            if (swapNeeded) useTTSPlaybackStore.setState({ voices: [], voice: null });
            throw e;
        }
        if (swap !== this.providerSwaps || useTTSSettingsStore.getState().providerId !== providerId) return;

        // After a fallback the engine answers with the device's voices. They are not
        // the configured provider's: resolving against them would overwrite the
        // voice the user saved for it.
        if (!isDeviceProvider(providerId) && voices.some((v) => v.provider === 'local')) return;

        useTTSPlaybackStore.setState({
            voices,
            // With nothing listed, a voice still resolved here is the previous provider's.
            ...(voices.length === 0 ? { voice: null } : {}),
        });

        const settings = useTTSSettingsStore.getState();
        const currentVoice = useTTSPlaybackStore.getState().voice;
        const activeLang = settings.activeLanguage;
        const profileVoiceId = settings.profiles[activeLang]?.voiceId;
        if (this.speakWithDefaultVoice(profileVoiceId)) return;

        const languageVoices = voicesForLanguage(voices, activeLang);

        // Keep the current voice if it is still offered and speaks the active
        // language, else the profile's saved voice, else any voice of the language.
        const languageVoice = languageVoices.find(v => v.id === currentVoice?.id)
            ?? languageVoices.find(v => v.id === profileVoiceId)
            ?? languageVoices[0];
        const targetVoice = languageVoice ?? pickStandInVoice(voices, profileVoiceId);

        if (targetVoice) {
            // Re-set voice to ensure player knows about it (idempotent — the
            // engine guards on identity).
            void this.engine.setVoice(targetVoice.id);
            useTTSPlaybackStore.setState({ voice: targetVoice });
        }
        if (languageVoice) {
            this.recordProfileVoice(activeLang, languageVoice.id);
        }
    }

    downloadVoice = async (voiceId: string): Promise<void> => {
        try {
            useTTSPlaybackStore.setState({ isDownloading: true, downloadingVoiceId: voiceId, downloadStatus: 'Starting...', downloadProgress: 0 });
            await this.engine.downloadVoice(voiceId);
            useTTSPlaybackStore.setState({ isDownloading: false, downloadStatus: 'Ready', downloadProgress: 100 });
        } catch (e) {
            logger.warn('Voice download failed', e);
            useTTSPlaybackStore.setState({ isDownloading: false, downloadStatus: 'Failed', lastError: 'The voice could not be downloaded. Check your connection and try again.' });
        }
    };

    deleteVoice = async (voiceId: string): Promise<void> => {
        await this.engine.deleteVoice(voiceId);
        useTTSPlaybackStore.setState({ isDownloading: false, downloadProgress: 0, downloadStatus: 'Not Downloaded', downloadingVoiceId: null });
    };

    checkVoiceDownloaded = (voiceId: string): Promise<boolean> => {
        return this.engine.isVoiceDownloaded(voiceId);
    };
}

let instance: TtsController | null = null;

/** The app-wide controller singleton (constructed over the production engine). */
export function getTtsController(): TtsController {
    if (!instance) {
        instance = new TtsController();
    }
    return instance;
}
