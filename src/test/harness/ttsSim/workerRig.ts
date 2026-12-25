/**
 * The rig with its engine behind the worker boundary, as production runs it:
 * the real `WorkerEngineHandle` on this side, the real `WorkerTtsEngine` on the
 * other, and Comlink over a MessageChannel between them. Speech, media and the
 * library stay on this side, where the browser has them.
 *
 * Messages are real macrotasks that fake timers do not control, so every port
 * counts what it sends and receives, and the clock stands still while a message
 * is on its way. Nothing depends on how many turns a round trip takes.
 */
import { vi } from 'vitest';
import * as Comlink from 'comlink';
import { WorkerEngineHandle } from '@app/tts/WorkerEngineHandle';
import type { WorkerEngineClient } from '@app/tts/createWorkerEngineClient';
import { WorkerTtsEngine, type BackendEvent, type EngineHost } from '@lib/tts/engine/WorkerTtsEngine';
import type { EngineHostCommand, EngineStateUpdate } from '@lib/tts/engine/WorkerEngineContext';
import type { GenAISettingsSnapshot, TTSSettingsData } from '@lib/tts/engine/EngineContext';
import type { TtsEngine } from '@lib/tts/engine/TtsEngine';
import type { SimHost } from './host';
import { TtsRig, type RigParts, type TtsRigOptions } from './rig';

export interface WorkerRigOptions extends Omit<TtsRigOptions, 'transport'> {
    /** How long the worker script takes to load, in simulated ms. */
    readonly bootMs?: number;
    /**
     * How long each message takes to be handled, in simulated ms: a busy thread
     * gets to its messages late. Things then happen on one side while news of
     * them is still on its way to the other. Default 0.
     */
    readonly hopMs?: number;
    /** What the app asks for in the same moment it creates the engine. */
    readonly beforeReady?: (engine: TtsEngine) => void;
}

/** Messages posted on any port and not yet handled at the other end. */
let inFlight = 0;
/** Simulated delay of every message, see {@link WorkerRigOptions.hopMs}. */
let hopMs = 0;
const counted = new WeakSet<MessagePort>();

/**
 * Comlink opens further channels of its own (one per callback it passes along),
 * so counting has to happen on the prototype. Installed once per test file: a
 * port left over from an earlier rig then still balances its own books.
 */
function countMessages(): void {
    const proto = MessagePort.prototype;
    const post = proto.postMessage;
    const listen = proto.addEventListener;
    proto.postMessage = function (this: MessagePort, ...args: unknown[]) {
        // Comlink says goodbye when a proxy is garbage collected, at a moment no
        // simulation controls. The rig is short-lived: nothing needs freeing.
        if ((args[0] as { type?: unknown } | null)?.type === 'RELEASE') return;
        const send = () => {
            Reflect.apply(post, this, args);
            inFlight++;
        };
        if (hopMs > 0) setTimeout(send, hopMs);
        else send();
    };
    proto.addEventListener = function (this: MessagePort, ...args: unknown[]) {
        if (args[0] === 'message' && !counted.has(this)) {
            counted.add(this);
            Reflect.apply(listen, this, ['message', () => { inFlight--; }]);
        }
        Reflect.apply(listen, this, args);
    };
}
countMessages();

/** The client the next handle will find when it loads its worker module. */
let bootNext: (() => Promise<WorkerEngineClient>) | null = null;

// The handle loads its client through a dynamic import. This is the one seam:
// the real client reads the app's stores, where the rig has its own library.
vi.doMock('@app/tts/createWorkerEngineClient', () => ({
    createWorkerEngineClient: () => {
        const boot = bootNext;
        bootNext = null;
        if (!boot) throw new Error('[ttsSim] a worker was started outside a worker rig');
        return boot();
    },
}));

/** Like `TtsRig.create`, with the engine in a (simulated) worker. */
export async function createWorkerRig({ bootMs = 0, hopMs: hop = 0, beforeReady, ...options }: WorkerRigOptions = {}): Promise<TtsRig> {
    // Loaded ahead, so that the handle's own import only costs promise turns.
    await import('@app/tts/createWorkerEngineClient');
    return TtsRig.create({
        ...options,
        transport: (parts) => {
            hopMs = hop;
            parts.clock.holdWhile(() => inFlight > 0);
            bootNext = connectWorker(parts, bootMs);
            // The handle turns itself off where there is no Worker (jsdom).
            vi.stubGlobal('Worker', class {});
            try {
                const handle = new WorkerEngineHandle();
                beforeReady?.(handle);
                return handle;
            } finally {
                vi.unstubAllGlobals();
            }
        },
    });
}

/** The main-thread half of the bridge: `createWorkerEngineClient` with the rig's parts. */
function connectWorker({ host, backend: makeBackend, media: makeMedia }: RigParts, bootMs: number): () => Promise<WorkerEngineClient> {
    const { port1, port2 } = new MessageChannel();
    const { ctx } = host;
    Comlink.expose(new WorkerTtsEngine({ content: ctx.content, session: ctx.session }), port1);
    const engine = Comlink.wrap<WorkerTtsEngine>(port2);

    const send = (event: BackendEvent) => { void engine.dispatchBackendEvent(event); };
    const backend = makeBackend({
        onStart: () => send({ type: 'start' }),
        onEnd: () => send({ type: 'end' }),
        onError: (error) => send({ type: 'error', error: error instanceof Error ? { message: error.message } : error }),
        onTimeUpdate: (currentTime) => send({ type: 'timeupdate', currentTime }),
        onDownloadProgress: (voiceId, percent, status) => send({ type: 'downloadProgress', voiceId, percent, status }),
    });
    const media = makeMedia({
        onPlay: () => { void engine.play(); },
        onPause: () => { void engine.pause(); },
        onStop: () => { void engine.stop(); },
        onPrev: () => { void engine.seek(-1); },
        onNext: () => { void engine.seek(1); },
        onSeek: (offset) => { void engine.seek(offset); },
        onSeekTo: (time) => { void engine.seekTo(time); },
        onBookmark: () => { void engine.captureBookmark(); },
    });

    let currentBookId: string | null = null;
    const replicate = (update: EngineStateUpdate) => engine.applyStateUpdate(update);
    const progressOf = (bookId: string): EngineStateUpdate => ({
        kind: 'progress', bookId, progress: ctx.readingState.getProgress(bookId),
    });

    const engineHost: EngineHost = {
        platformName: () => ctx.platform.getPlatform(),
        backendInit: async () => backend.init(),
        backendPlay: async (text, options) => backend.play(text, options),
        backendPreload: async (text, options) => backend.preload(text, options),
        backendPause: async () => backend.pause(),
        backendStop: async () => backend.stop(),
        backendGetVoices: () => backend.getVoices(),
        backendSetLocale: async (locale) => backend.setLocale(locale),
        backendPlayEarcon: async (type) => backend.playEarcon(type),
        backendDownloadVoice: (voiceId) => backend.downloadVoice(voiceId),
        backendDeleteVoice: (voiceId) => backend.deleteVoice(voiceId),
        backendIsVoiceDownloaded: (voiceId) => backend.isVoiceDownloaded(voiceId),
        backendSetProviderById: async (providerId) => backend.setProviderById(providerId),
        platformUpdateMetadata: (metadata) => media.updateMetadata(metadata),
        platformUpdatePlaybackState: (status) => media.updatePlaybackState(status),
        platformSetPositionState: (state) => media.setPositionState(state),
        platformSetBackgroundAudioMode: (mode, isPlaying) => media.setBackgroundAudioMode(mode, isPlaying),
        platformSetBackgroundVolume: (volume) => media.setBackgroundVolume(volume),
        platformStop: () => media.stop(),
        lexiconGetCompiled: (bookId, language) => ctx.lexicon.getCompiled(bookId, language),
        lexiconGetBiblePreference: () => ctx.lexicon.getBibleLexiconPreference(),
        getContentAnalysis: (bookId, sectionId) => ctx.contentAnalysis.getContentAnalysis(bookId, sectionId),
        getBookMetadata: (bookId) => ctx.book.getMetadata(bookId),
        genAIIsConfigured: async () => ctx.genAI.isConfigured(),
        genAIConfigure: (apiKey, model) => ctx.genAI.configure(apiKey, model),
        genAIDetectContentTypes: (nodes, hints, context) => ctx.genAI.detectContentTypes(nodes, hints, context),
        genAIGenerateTableAdaptations: (nodes, budget) => ctx.genAI.generateTableAdaptations(nodes, budget),
        applyHostCommand: (command) => {
            applyToHost(host, command);
            // The store echoes the open book's position back, as the live subscription does.
            if (command.kind === 'updateTTSProgress' && command.bookId === currentBookId) void replicate(progressOf(command.bookId));
        },
    };

    return async () => {
        if (bootMs > 0) await new Promise<void>((resolve) => { setTimeout(resolve, bootMs); });
        await engine.connect(Comlink.proxy(engineHost));
        await Promise.all([
            replicate({ kind: 'settings', settings: ctx.ttsSettings as TTSSettingsData }),
            replicate({ kind: 'activeLanguage', lang: ctx.activeLanguage }),
            replicate({ kind: 'genAI', settings: ctx.genAISettings as GenAISettingsSnapshot }),
            replicate({ kind: 'lexicon', version: 0 }),
            replicate({ kind: 'analysis', snapshot: { sections: ctx.analyses } }),
        ]);
        return {
            engine,
            subscribe: async (listener) => {
                const unsubscribe = await engine.subscribe(Comlink.proxy(listener));
                return () => { void unsubscribe(); };
            },
            setBook: async (bookId) => {
                currentBookId = bookId;
                const updates: EngineStateUpdate[] = bookId
                    ? [{ kind: 'bookLanguage', bookId, lang: ctx.book.getBookLanguage(bookId) }, progressOf(bookId)]
                    : [];
                await Promise.all([...updates.map(replicate), engine.setBookId(bookId)]);
            },
            checkAlive: () => {},
            dispose: () => {
                port1.close();
                port2.close();
            },
        };
    };
}

/** What the app's stores do with the worker's writes, done to the simulated library. */
function applyToHost({ ctx }: SimHost, command: EngineHostCommand): void {
    switch (command.kind) {
        case 'setActiveLanguage': ctx.config.setActiveLanguage(command.lang); break;
        case 'updateTTSProgress': ctx.readingState.updateTTSProgress(command.bookId, command.queueIndex, command.sectionIndex); break;
        case 'addCompletedRange': ctx.readingState.addCompletedRange(command.bookId, command.cfiRange, command.type); break;
        case 'updatePlaybackPosition': ctx.readingState.updatePlaybackPosition(command.bookId, command.lastPlayedCfi); break;
        case 'addAnnotation': ctx.annotations.add(command.annotation); break;
        case 'showToast': ctx.notifications.showToast(command.message, command.type); break;
        case 'addGenAILog': ctx.genAI.addLog(command.entry); break;
        case 'setCurrentSection': ctx.readerUI.setCurrentSection(command.title, command.sectionId); break;
        case 'setSectionTitle': ctx.readerUI.setSectionTitle(command.title, command.sectionId); break;
        case 'saveReferenceStartCfi': ctx.contentAnalysis.saveReferenceStartCfi(command.bookId, command.sectionId, command.cfi); break;
        case 'markAnalysisLoading': ctx.contentAnalysis.markAnalysisLoading(); break;
        case 'markAnalysisError': ctx.contentAnalysis.markAnalysisError(); break;
        case 'saveTableAdaptations': ctx.contentAnalysis.saveTableAdaptations(command.bookId, command.sectionId, command.adaptations); break;
    }
}
