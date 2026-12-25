/**
 * Main-thread bridge to the worker-resident TTS engine.
 *
 * Creates the Web Worker, hosts the real audio backend ({@link TTSProviderManager}) and media
 * platform ({@link PlatformIntegration}) on the main thread, replicates the Zustand store state
 * into the worker, and applies the worker's write commands back to the stores. Returns a
 * Comlink proxy to the engine (a {@link WorkerTtsEngine}).
 *
 * The same `WorkerTtsEngine` + `EngineHost` contract is verified in `WorkerTtsEngine.test.ts`
 * over a MessageChannel; here the transport is a real `Worker`.
 *
 * NOTE: this returns an *async* (Comlink) engine, whereas the app talks to the synchronous
 * `TtsEngine` interface. `getAudioPlayer()` (mainThreadAudioPlayer.ts) bridges the two with
 * a `WorkerEngineHandle`, which awaits `createWorkerEngineClient()` once and queues
 * fire-and-forget calls until it resolves. See src/lib/tts/engine/PORTING-TO-WORKER.md.
 */
import * as Comlink from 'comlink';
import { installAppErrorTransferHandler } from '@lib/comlinkAppError';
import { Capacitor } from '@capacitor/core';
import { TTSProviderManager } from '@lib/tts/TTSProviderManager';
import { storeProviderBuildContext } from './providerBuildContext';
import { PlatformIntegration } from '@lib/tts/PlatformIntegration';
import { LexiconService } from '@lib/tts/LexiconService';
import { bookRepository } from '../repositories/BookRepository';
import { contentAnalysisRepository } from '../repositories/ContentAnalysisRepository';
import {
    genAIIsConfigured,
    genAIConfigure,
    genAIDetectContentTypes,
    genAIGenerateTableAdaptations,
} from './genaiPort';
import { createReplicatedSlices, bookSnapshotUpdates } from './replicationSpec';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useGenAIStore } from '@store/useGenAIStore';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { useToastStore } from '@store/useToastStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { createLogger } from '@lib/logger';
import type { WorkerTtsEngine, EngineHost } from '@lib/tts/engine/WorkerTtsEngine';
import type { EngineHostCommand } from '@lib/tts/engine/WorkerEngineContext';
import type { SnapshotListener } from '@lib/tts/engine/TtsEngine';

const logger = createLogger('WorkerEngineClient');

/**
 * Apply a worker write command to the real Zustand stores (mirrors createZustandEngineContext).
 * Exported for unit tests — every EngineHostCommand kind must map to the right store/repository
 * call (createWorkerEngineClient.hostCommands.test.ts).
 */
export function applyHostCommand(command: EngineHostCommand): void {
    switch (command.kind) {
        case 'setActiveLanguage': useTTSSettingsStore.getState().setActiveLanguage(command.lang); break;
        case 'updateTTSProgress':
            useReadingStateStore.getState().updateTTSProgress(command.bookId, command.queueIndex, command.sectionIndex);
            break;
        case 'addCompletedRange':
            useReadingStateStore.getState().addCompletedRange(command.bookId, command.cfiRange, command.type);
            break;
        case 'updatePlaybackPosition':
            useReadingStateStore.getState().updatePlaybackPosition(command.bookId, command.lastPlayedCfi);
            break;
        case 'addAnnotation': useAnnotationStore.getState().add(command.annotation); break;
        case 'showToast': useToastStore.getState().showToast(command.message, command.type); break;
        case 'addGenAILog': useGenAIStore.getState().addLog(command.entry); break;
        case 'setCurrentSection':
            useReaderUIStore.getState().setCurrentSection(command.title, command.sectionId);
            break;
        case 'setSectionTitle':
            useReaderUIStore.getState().setSectionTitle(command.title, command.sectionId);
            break;
        case 'saveReferenceStartCfi':
            contentAnalysisRepository.saveReferenceStartCfi(command.bookId, command.sectionId, command.cfi);
            break;
        case 'markAnalysisLoading':
            contentAnalysisRepository.markAnalysisLoading(command.bookId, command.sectionId);
            break;
        case 'markAnalysisError':
            contentAnalysisRepository.markAnalysisError(command.bookId, command.sectionId, command.error);
            break;
        case 'saveTableAdaptations':
            contentAnalysisRepository.saveTableAdaptations(command.bookId, command.sectionId, command.adaptations);
            break;
    }
}

export interface WorkerEngineClient {
    /** Comlink proxy to the worker-resident engine. */
    engine: Comlink.Remote<WorkerTtsEngine>;
    /** Subscribe to playback snapshots. Wraps the listener as a Comlink proxy automatically. */
    subscribe(listener: SnapshotListener): Promise<() => void>;
    /** Replicate the current language + progress for a book, then set it on the engine. */
    setBook(bookId: string | null): Promise<void>;
    /** Find out whether the worker still answers; `onLost` hears about it when it does not. */
    checkAlive(): void;
    /** Tear down the worker and store subscriptions. */
    dispose(): void;
}

/** How long a guarded worker call may take before it is reported as hung. */
const WORKER_GUARD_TIMEOUT_MS = 15000;

/** How long a running worker may take to answer a liveness probe. */
const WORKER_PROBE_TIMEOUT_MS = 5000;

/**
 * Spin up the TTS engine in a Worker and wire it to the main-thread backend + stores.
 */
export interface WorkerEngineClientOptions {
    /**
     * Verification only (window.__ttsWorkerSmokeTest): resolve backend play/preload
     * without producing audio. The caller injects the provider start/end events
     * itself, so the engine sees a deterministic provider; without this, the real
     * provider rejects in a headless browser and the engine (correctly) stops.
     */
    stubBackendPlayback?: boolean;
    /** The worker stopped answering after it had booted. It is gone, and so is its audio. */
    onLost?: () => void;
}

export async function createWorkerEngineClient(options: WorkerEngineClientOptions = {}): Promise<WorkerEngineClient> {
    const worker = new Worker(new URL('../../workers/tts.worker.ts', import.meta.url), { type: 'module' });

    // Surface worker load/runtime errors — otherwise a module-init failure inside the worker
    // would leave every Comlink call hanging forever (no response, no rejection).
    // During boot such an error is final, so the guarded calls below reject on it at once.
    let failBoot: (error: Error) => void = () => {};
    const bootFailure = new Promise<never>((_, reject) => { failBoot = reject; });
    bootFailure.catch(() => {}); // Also reported by whichever guarded call is racing it.
    worker.addEventListener('error', (e: ErrorEvent) => {
        // A script that could not be fetched fires a plain Event with no message.
        const detail = `${e.message || 'worker script failed to load'}${e.filename ? ` (${e.filename}:${e.lineno})` : ''}`;
        logger.error('TTS worker error', detail);
        failBoot(new Error(`TTS worker failed: ${detail}`));
        // Once running, a worker survives most uncaught errors.
        if (running) checkAlive();
    });

    // The host side of the AppError transfer handler: errors the host's GenAI
    // calls throw reach the worker's detector WITH their `code` (the terminal
    // fallback for a validation-rejected answer branches on it).
    installAppErrorTransferHandler();
    const engine = Comlink.wrap<WorkerTtsEngine>(worker);

    // Browsers do not reliably report a worker that was killed (out of memory, say): it
    // just never answers again, and the player would show 'playing' for good.
    let running = false;
    let probing = false;
    const answers = async (): Promise<boolean> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const silence = new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), WORKER_PROBE_TIMEOUT_MS);
        });
        try {
            // Any answer will do, a rejection included.
            return await Promise.race([engine.hasReplicated([]).then(() => true, () => true), silence]);
        } finally {
            clearTimeout(timer);
        }
    };
    const checkAlive = () => {
        if (!running || probing) return;
        probing = true;
        void (async () => {
            // Twice: a page that was frozen mid-probe wakes up to an expired timer.
            const alive = await answers() || await answers();
            probing = false;
            if (alive || !running) return;
            logger.error('TTS worker stopped answering');
            backend.stop();
            void platform.stop();
            platform.updatePlaybackState('stopped');
            dispose();
            options.onLost?.();
        })().catch((e) => logger.error('TTS worker liveness check failed', e));
    };

    const withWorkerGuard = async <T>(label: string, op: Promise<T>): Promise<T> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(
                () => reject(new Error(`TTS worker ${label} timed out`)),
                WORKER_GUARD_TIMEOUT_MS,
            );
        });
        try {
            return await Promise.race([op, timeout, bootFailure]);
        } finally {
            // Don't leave a dangling timer per guarded call once the op has settled.
            clearTimeout(timer);
        }
    };

    // The real audio backend lives on the main thread; its events are forwarded into the
    // worker. The build-context source is injected HERE (the composition root) — the
    // manager itself never reads a store.
    // Each playback event carries the number of the last play/stop received here, so the
    // worker can drop one that crossed a newer command on the way (see BackendEvent).
    let command: number | undefined;
    const backend = new TTSProviderManager({
        onStart: () => { void engine.dispatchBackendEvent({ type: 'start', command }); },
        onEnd: () => {
            void engine.dispatchBackendEvent({ type: 'end', command });
            checkAlive(); // the next sentence is up to the worker
        },
        onError: (error) => {
            const safe = error instanceof Error ? { message: error.message } : error;
            void engine.dispatchBackendEvent({ type: 'error', error: safe, command });
        },
        onTimeUpdate: (currentTime) => { void engine.dispatchBackendEvent({ type: 'timeupdate', currentTime, command }); },
        onDownloadProgress: (voiceId, percent, status) => {
            void engine.dispatchBackendEvent({ type: 'downloadProgress', voiceId, percent, status });
        },
    }, undefined, storeProviderBuildContext);

    // The real media platform (lock screen / background audio) on the main thread.
    // These logs are the FINAL hop of an OS transport command (notification / lock screen /
    // Bluetooth -> native -> MediaSessionManager -> here -> worker engine). If a control does
    // nothing, check whether the matching line appears (and compare against the native
    // "onMediaAction" emit + the MediaSessionManager "OS->JS onMediaAction" line).
    const platform = new PlatformIntegration({
        onPlay: () => { logger.info('transport play -> engine.play()'); void engine.play(); },
        onPause: () => { logger.info('transport pause -> engine.pause()'); engine.pause(); },
        onStop: () => { logger.info('transport stop -> engine.stop()'); engine.stop(); },
        // Hardware/OS prev-next (car steering wheel, headset, lock-screen skip buttons) step by
        // ONE SENTENCE, not a chapter: on these surfaces the listener can't see the screen, and
        // the dominant need is "rewind the sentence I just missed" — a whole-chapter jump loses
        // their place entirely. engine.seek(±1) is the sentence step (sign-only offset) and still
        // crosses a chapter boundary when pressed at the queue edge. Chapter skips remain on the
        // in-app pill, which calls skipTo*Section directly (not through this transport path).
        onPrev: () => { logger.info('transport prev -> engine.seek(-1) (sentence step)'); engine.seek(-1); },
        onNext: () => { logger.info('transport next -> engine.seek(1) (sentence step)'); engine.seek(1); },
        onSeek: (offset) => { logger.info('transport seek -> engine.seek(' + offset + ')'); engine.seek(offset); },
        // Absolute scrubber drag on the OS media notification / lock screen: the native
        // layer emits `seekto` with an absolute time (seconds) in the section-queue domain
        // we publish via setPositionState. Route it to the engine's absolute seek — NOT
        // engine.seek(), whose offset only carries a sign (sentence-step navigation).
        onSeekTo: (time) => { logger.info('transport seekTo -> engine.seekTo(' + time + ')'); engine.seekTo(time); },
        // "Bookmark" custom action on the Android media notification (plugin
        // v4.1.0). Routes to the worker engine, which captures an audio-bookmark
        // at the current location (the same capture the pause→play Dragnet uses).
        onBookmark: () => { logger.info('transport bookmark -> engine.captureBookmark()'); void engine.captureBookmark(); },
        // Android media session could not be created (capacitor-media-session 7213e7e): the
        // plugin retries once and then starts sessionless instead of throwing out of
        // Service.onCreate, which used to take the whole app process down on launch. Reading
        // aloud is unaffected, so this is 'info', not 'error' — but it is worth saying out
        // loud, because otherwise the lock-screen controls are just silently missing. The
        // toast lands here rather than in MediaSessionManager because src/lib may not reach
        // src/store (depcruise `lib-not-to-store`).
        onSessionUnavailable: (reason) => {
            logger.warn('media session unavailable — no lock-screen/notification controls:', reason);
            useToastStore.getState().showToast('tts.mediaSessionUnavailable', 'info', 10000);
        },
    });

    const host: EngineHost = {
        platformName: () => Capacitor.getPlatform(),
        backendInit: () => backend.init(),
        backendPlay: (text, playOptions, playCommand) => {
            command = playCommand;
            return options.stubBackendPlayback
                ? Promise.resolve()
                : backend.play(text, playOptions) as Promise<void>;
        },
        backendPreload: async (text, playOptions) => {
            if (!options.stubBackendPlayback) backend.preload(text, playOptions);
        },
        backendPause: async () => backend.pause(),
        backendStop: async (stopCommand) => {
            command = stopCommand;
            backend.stop();
        },
        backendGetVoices: () => backend.getVoices(),
        backendSetLocale: async (locale) => backend.setLocale(locale),
        backendPlayEarcon: async (type) => backend.playEarcon(type),
        backendDownloadVoice: (voiceId) => backend.downloadVoice(voiceId),
        backendDeleteVoice: (voiceId) => backend.deleteVoice(voiceId),
        backendIsVoiceDownloaded: (voiceId) => backend.isVoiceDownloaded(voiceId),
        backendSetProviderById: async (providerId) => backend.setProviderById(providerId),
        platformUpdateMetadata: (metadata) => platform.updateMetadata(metadata),
        platformUpdatePlaybackState: (status) => platform.updatePlaybackState(status),
        platformSetPositionState: (state) => platform.setPositionState(state),
        platformSetBackgroundAudioMode: (mode, isPlaying) => platform.setBackgroundAudioMode(mode, isPlaying),
        platformSetBackgroundVolume: (volume) => platform.setBackgroundVolume(volume),
        platformStop: () => platform.stop(),
        lexiconGetCompiled: (bookId, language) => LexiconService.getInstance().getCompiled(bookId, language),
        lexiconGetBiblePreference: (bookId) => LexiconService.getInstance().getEffectiveBiblePreference(bookId),
        getContentAnalysis: async (bookId, sectionId) =>
            contentAnalysisRepository.getContentAnalysis(bookId, sectionId),
        getBookMetadata: (bookId) => bookRepository.getBookMetadata(bookId),
        genAIIsConfigured: async () => genAIIsConfigured(),
        genAIConfigure: (apiKey, model) => genAIConfigure(apiKey, model),
        genAIDetectContentTypes: (nodes, hints, context) =>
            genAIDetectContentTypes(nodes, hints, context),
        genAIGenerateTableAdaptations: (nodes, thinkingBudget, context) =>
            genAIGenerateTableAdaptations(nodes, thinkingBudget, context),
        applyHostCommand,
    };

    let sliceUnsubs: Array<() => void> = [];
    const dispose = () => {
        running = false;
        try { sliceUnsubs.forEach((unsub) => unsub()); } catch (e) { logger.warn('dispose error', e); }
        worker.terminate();
    };

    try {
        await withWorkerGuard('connect', engine.connect(Comlink.proxy(host)));
    } catch (e) {
        // Nobody else holds this worker yet, so a failed boot has to stop it here.
        dispose();
        throw e;
    }

    // --- State replication, driven entirely by the declarative spec (replicationSpec.ts). ---
    // Boot snapshots are awaited before this function resolves, so by the time the handle
    // reports ready, every boot slice has been replicated at least once (the worker context
    // throws on reads of never-replicated slices — no silent defaults).
    let currentBookId: string | null = null;
    const slices = createReplicatedSlices({ getCurrentBookId: () => currentBookId });
    // Snapshots and live subscriptions start in one synchronous step: a store change that
    // landed between the two would reach the worker through neither.
    const bootSnapshots = slices.flatMap((slice) => slice.snapshot())
        .map((update) => engine.applyStateUpdate(update));
    sliceUnsubs = slices.map((slice) =>
        slice.subscribe((update) => { void engine.applyStateUpdate(update); }));

    // Readiness gate: refuse to hand out the engine unless every boot slice actually landed.
    const bootKinds = slices.filter((s) => s.replication === 'boot').map((s) => s.kind);
    try {
        await withWorkerGuard('boot replication', Promise.all(bootSnapshots));
        if (!(await withWorkerGuard('readiness check', engine.hasReplicated(bootKinds)))) {
            throw new Error(`TTS worker boot replication incomplete (expected: ${bootKinds.join(', ')})`);
        }
    } catch (e) {
        dispose();
        throw e;
    }

    const setBook = async (bookId: string | null) => {
        currentBookId = bookId;
        // Post everything in one go. The worker handles messages in posting order, so the
        // per-book reads land before setBookId needs them; awaiting each reply instead would
        // let a command issued right after setBook reach the worker ahead of the switch.
        const updates = bookId ? bookSnapshotUpdates(bookId) : [];
        await Promise.all([
            ...updates.map((update) => engine.applyStateUpdate(update)),
            engine.setBookId(bookId),
        ]);
    };

    const subscribe = async (listener: SnapshotListener): Promise<() => void> => {
        const remoteUnsub = await engine.subscribe(Comlink.proxy(listener));
        return () => { void remoteUnsub(); };
    };

    running = true;
    return { engine, subscribe, setBook, checkAlive, dispose };
}
