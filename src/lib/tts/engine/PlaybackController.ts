import { isPlaybackInterruption, isProviderPlaybackError } from '../providers/types';
import type { ITTSProvider, TTSVoice } from '../providers/types';
import type { TTSQueueItem } from '~types/tts';
import { lexiconApplier } from '../LexiconApplier';
import type { SectionMetadata } from '~types/book';
import { TaskSequencer, type TaskContext } from '../TaskSequencer';
import { SectionAnalysisDriver, type SectionContent } from '../SectionAnalysisDriver';
import { buildSectionQueue } from '../SectionQueueBuilder';
import { resolveSectionTitle } from '../sectionTitle';
import { AbbreviationMerger } from '../abbreviationMerge';
import { resolveBiblePreference } from '../biblePreference';
import { QueueModel } from '../QueueModel';
import type { PlaybackBackend, PlaybackBackendFactory, TTSProviderEvents } from './PlaybackBackend';
import type {
    TtsEngine,
    TTSStatus,
    DownloadInfo,
    PlaybackError,
    PlaybackSnapshot,
    SnapshotListener,
    FlightRecorderExport,
} from './TtsEngine';
import { isAudiblePlayback } from './TtsEngine';
import type { MediaPlatform, MediaPlatformFactory } from '../PlatformIntegration';
import type { BackgroundAudioMode } from '../BackgroundAudio';
import { flightRecorder } from '../TTSFlightRecorder';
import type { EngineContext, CompiledLexicon } from './EngineContext';
import { AnalysisApplier } from './AnalysisApplier';
import { MediaMetadataPublisher, type BookPresentation } from './MediaMetadataPublisher';
import { DragnetGesture } from './DragnetGesture';
import { SeekCoalescer, SEEK_SETTLE_MS, type PendingSeek } from './SeekCoalescer';
import { createLogger } from '../../logger';
import { normalizeLanguageCode } from '../../language-utils';
import { coverUrl } from '@data/covers';

const logger = createLogger('PlaybackController');

/** How long opening a book waits for its saved session before going on without it. */
const SESSION_LOAD_TIMEOUT_MS = 8_000;

/**
 * PlaybackController — the TTS engine's orchestration core.
 *
 * The controller is the playback FSM and the SOLE status writer; everything
 * else is a composed unit behind a seam:
 *
 *  - {@link QueueModel} — the immutable queue/position model (no persistence);
 *  - {@link AnalysisApplier} — GenAI mask/adaptation application (subscriptions,
 *    timestamp dedup, sequenced mutation commands);
 *  - {@link MediaMetadataPublisher} — the ONE media-session metadata builder,
 *    book progress, deadbanded position pushes;
 *  - {@link DragnetGesture} — the pause→play audio-bookmark capture, with
 *    section-change invalidation INTERNAL to the engine;
 *  - `ctx.content` / `ctx.session` (EngineContext ports) — derived-content
 *    reads and the single-owner playback-session persistence (WebKit-detach
 *    discipline documented on the port);
 *  - {@link TaskSequencer} — every status/queue mutation runs as a sequenced
 *    task (the C4 dev-assert crashes in dev/test otherwise).
 *
 * Construction: `WorkerTtsEngine.connect` builds this directly inside the
 * worker (the production path); unit and parity tests build it with fakes via
 * `createWithContext`.
 */
/** How long a sentence may take to sound before the listener is shown 'loading'. */
const SLOW_START_MS = 1_000;

export class PlaybackController implements TtsEngine {
    readonly engineName: string = 'PlaybackController';
    // TaskSequencer ensures async operations are executed serially to prevent race conditions.
    private taskSequencer = new TaskSequencer();
    // SectionAnalysisDriver runs background GenAI detection/adaptation;
    // queue building is the pure SectionQueueBuilder, orchestrated in
    // loadSectionInternal.
    private analysisDriver: SectionAnalysisDriver;
    private readonly abbreviations = new AbbreviationMerger();
    // QueueModel manages the queue (immutably), current index, and position calculations.
    private stateManager = new QueueModel();
    private readonly analysis: AnalysisApplier;
    private readonly metadata: MediaMetadataPublisher;
    private readonly dragnet: DragnetGesture;

    private readonly ctx: EngineContext;
    private providerManager: PlaybackBackend;
    private platformIntegration: MediaPlatform;

    private status: TTSStatus = 'stopped';
    /**
     * Where a PAUSED session stood in each section it was browsed away from
     * (section index → queue index). While audio is not playing the queue
     * follows the page, and every such load starts at sentence 1 — so pausing
     * mid-chapter, glancing at the next chapter and coming back lost the
     * place. Forgotten as soon as playback starts or the book changes.
     */
    private pausedPositions = new Map<number, number>();
    private listeners: SnapshotListener[] = [];
    /** Monotonic snapshot sequence (the single outbound channel). */
    private seq = 0;
    /** The queueId carried by the previously PUBLISHED snapshot (broadcast diet). */
    private lastPublishedQueueId: string | null = null;
    /** The previously PUBLISHED snapshot (drops identical republishes). */
    private lastPublished: PlaybackSnapshot | null = null;
    /** The queueId last handed to the session store (persistence dedupe). */
    private lastPersistedQueueId: string | null = null;
    /** The assembled lexicon handle: null → refetch on next sentence. */
    private activeLexicon: CompiledLexicon | null = null;
    /** Counts lexicon edits, so rules read before an edit are not kept. */
    private lexiconChanges = 0;
    /** The status a voice preview hands back when it is over. */
    private statusAfterPreview: TTSStatus = 'stopped';
    /** Speed and voice of the latest sentence sent to the provider. */
    private spokenWith = '';
    /**
     * The lexicon output of the sentence handed to the last preload. That
     * sentence is normally the next one played, so its rule pass is reused.
     * Valid only for the same text under the same rules array.
     */
    private preparedText: { source: string; rules: CompiledLexicon['rules']; processed: string } | null = null;
    private speed: number = 1.0;
    private voiceId: string | null = null;
    /**
     * The provider id this engine last routed the backend to ('local' initially,
     * like the manager). Owns the fallback DECISION: recovery applies only
     * while a non-'local' provider is active, and flips this back to 'local' so the
     * failed sentence is replayed exactly once.
     */
    private currentProviderId: string = 'local';
    /**
     * The provider the user chose. It differs from {@link currentProviderId} only
     * after a fallback; the next explicit play() goes back to it.
     */
    private configuredProviderId: string = 'local';
    /** Where playback ran out of book: Play from here has nothing left to read on. */
    private finishedAt: { bookId: string | null; section: number; index: number } | null = null;
    /** True while the local voice stands in for a provider that failed. */
    private providerFellBack: boolean = false;
    private currentBookId: string | null = null;
    /**
     * The book the QUEUE was built from. It trails `currentBookId` between a
     * setBookId call and its reset task, so anything recorded about the queue
     * (progress, history, the saved session) must use this id.
     */
    private queueBookId: string | null = null;
    private currentCoverUrl: string | null = null;
    private playlist: SectionMetadata[] = [];
    private playlistPromise: Promise<void> | null = null;
    /** Releases a restore still waiting on the sections of the book being left. */
    private leaveBook: (() => void) | null = null;
    private sessionRestored: boolean = false;
    private prerollEnabled: boolean = false;
    private isPreviewing: boolean = false;
    /**
     * True from the moment a new utterance is chosen until the provider reports
     * it audible. Anything the provider says in between is about older audio.
     */
    private startPending: boolean = false;
    /** Counts utterances, so a queued provider event can tell whether its audio was superseded. */
    private utterance: number = 0;
    /** stop()/pause() calls whose task has not run yet. A start ahead of one of them is unwanted. */
    private pendingHalts: number = 0;
    /**
     * Coalesces a BURST of scrubber `seekto` actions into one settled apply, so
     * the lock-screen scrubber stops lagging (see {@link SeekCoalescer}). The
     * FSM mechanism of applying a settled seek stays here ({@link applySettledSeek});
     * this unit owns only the debounce/timer policy.
     */
    private readonly seekCoalescer: SeekCoalescer;
    private book: BookPresentation = {
        title: '', author: '', coverUrl: undefined, palette: undefined, perceptualPalette: undefined,
    };

    private constructor(
        ctx: EngineContext,
        backendFactory: PlaybackBackendFactory,
        platformFactory: MediaPlatformFactory,
    ) {
        this.ctx = ctx;
        this.analysisDriver = new SectionAnalysisDriver(this.ctx);

        this.platformIntegration = platformFactory({
            onPlay: () => this.play(),
            onPause: () => this.pause(),
            onStop: () => this.stop(),
            onPrev: () => this.prev(),
            onNext: () => this.next(),
            onSeek: (offset) => this.seek(offset),
            onSeekTo: (time) => this.seekTo(time),
            onBookmark: () => { void this.captureBookmark(); },
        });

        // Provider events that drive the FSM (start/end/error) run as sequenced
        // tasks: the dev-assert makes any un-sequenced status/queue mutation a
        // crash in dev/test.
        // onTimeUpdate/onDownloadProgress are pure telemetry passthroughs — they
        // mutate neither status nor queue, and sequencing per-second time updates
        // would queue them behind synthesis tasks for no benefit.
        const providerEvents: TTSProviderEvents = {
            onStart: () => {
                this.startPending = false;
                void this.enqueue('provider.start', async () => {
                    // Only a start the engine is waiting for flips to 'playing'. A
                    // start that was in flight when playback paused or stopped (native
                    // TTS pause is a stop) must not undo that pause or stop.
                    if (this.status !== 'loading' && this.status !== 'playing') return;
                    this.setStatus('playing');
                });
            },
            onEnd: () => {
                // Judged on arrival: the audio still sounding while the next
                // sentence is synthesised can end, and so can audio that a
                // command queued ahead of this task is about to replace.
                if (this.startPending) return;
                const ended = this.utterance;
                void this.enqueue('provider.end', async () => {
                    if (ended === this.utterance) await this.handlePlaybackEnded();
                });
            },
            onError: (error) => {
                // A start that fails rejects play() instead, so an error event
                // during one is about the audio it replaces (see onEnd).
                if (this.startPending) return;
                const failed = this.utterance;
                void this.enqueue('provider.error', async () => {
                    // Audio that was paused, stopped or replaced meanwhile must
                    // not be brought back (or complained about) by its own late error.
                    const live = this.status === 'playing' || this.status === 'loading';
                    if (!live || failed !== this.utterance) return;

                    // Mid-playback failure on a non-local provider: recover inside
                    // THIS task (one sequenced task end-to-end — swap + replay).
                    // The manager doesn't self-swap or emit synthetic 'fallback'
                    // events, so this is the only fallback trigger on the event
                    // channel.
                    // A voice preview has no sentence to replay: it just fails.
                    if (this.currentProviderId !== 'local' && !this.isPreviewing) {
                        logger.warn("Cloud provider error during playback; falling back to local provider", error);
                        await this.recoverWithLocalProvider();
                        return;
                    }

                    logger.error("TTS Provider Error", error);
                    this.setStatus('stopped');
                    this.isPreviewing = false;
                    // Providers reject with Error instances OR plain
                    // { message } shapes (the provider contract pins both) —
                    // read .message structurally, never via instanceof.
                    const message = (error as { message?: unknown } | null | undefined)?.message;
                    this.notifyError(
                        "Playback Error: " +
                        (typeof message === 'string' && message ? message : "Unknown error"));
                });
            },
            onTimeUpdate: (currentTime) => {
                this.metadata.updatePosition(currentTime);
            },
            onDownloadProgress: (voiceId, percent, status) => {
                this.notifyDownloadProgress(voiceId, percent, status);
            }
        };
        this.providerManager = backendFactory(providerEvents);

        this.metadata = new MediaMetadataPublisher(this.platformIntegration, {
            queue: this.stateManager,
            getPlaylist: () => this.playlist,
            getBook: () => this.book,
            getSpeed: () => this.speed,
        });

        this.dragnet = new DragnetGesture({
            queue: this.stateManager,
            annotations: this.ctx.annotations,
            backend: () => this.providerManager,
            getBookId: () => this.currentBookId,
        });

        this.seekCoalescer = new SeekCoalescer({
            getQueueId: () => this.stateManager.queueId,
            settleMs: SEEK_SETTLE_MS,
            // Apply the settled scrub as a sequenced 'seekTo' task — ONCE per
            // drag, not per tick. Bail if superseded by a context
            // switch (epoch) or invalidated by a queue change (queueId) before the
            // task runs, rather than mutating a queue the scrub never targeted.
            onSettle: (pending) => {
                void this.enqueue('seekTo', async (ctx) => {
                    ctx.checkpoint();
                    if (!this.isSeekStillValid(pending)) return;
                    await this.applySettledSeek(pending.time);
                });
            },
        });

        // Mid-playback lexicon edits: any lexicon change drops the handle;
        // the next sentence refetches the assembled rules.
        this.ctx.lexicon.subscribe(() => {
            this.activeLexicon = null;
            this.lexiconChanges++;
        });

        this.analysis = new AnalysisApplier({
            ctx: this.ctx,
            driver: this.analysisDriver,
            queue: this.stateManager,
            enqueue: (label, task) => this.enqueue(label, task),
            getBookId: () => this.currentBookId,
            getSection: (sectionIndex) => this.playlist[sectionIndex],
        });
        this.analysis.start();

        // Subscribe to state manager changes
        this.stateManager.subscribe((snapshot) => {
            // Update Yjs Progress
            if (this.queueBookId && snapshot.currentSectionIndex !== -1) {
                this.ctx.readingState.updateTTSProgress(
                    this.queueBookId,
                    snapshot.currentIndex,
                    snapshot.currentSectionIndex
                );
            }
            // Section-change invalidation of a pending dragnet gesture is
            // INTERNAL to the engine.
            this.dragnet.noteSectionIndex(snapshot.currentSectionIndex);
            // Persistence (single owner: the SessionStore port), deduped on the
            // queue's content identity. Resets publish an EMPTY queue with a
            // fresh queueId and must NOT clobber the persisted session (the
            // restore that follows a book switch still reads it).
            if (this.queueBookId && snapshot.queue.length > 0 && snapshot.queueId !== this.lastPersistedQueueId) {
                this.lastPersistedQueueId = snapshot.queueId;
                this.ctx.session.persistQueue(this.queueBookId, snapshot.queue);
            }
            this.metadata.updateMediaSessionMetadata();
            this.publishSnapshot({ activeCfi: snapshot.currentItem?.cfi || null });
        });

        // Subscribe to book store changes for proactive language synchronization.
        // This ensures that if a user (or Yjs sync) updates the book's language,
        // the TTS system reactively switches its profile and voice.
        this.ctx.book.subscribe(() => {
            const bookId = this.currentBookId;
            if (!bookId) {
                return;
            }

            const currentLang = this.bookLanguage(bookId);

            // Trigger sync if language changed for the CURRENT book,
            // using activeLanguage to prevent unwarranted restarts.
            const lastLang = this.ctx.config.getActiveLanguage();

            if (currentLang !== lastLang) {
                logger.info(`Syncing TTS language to book: ${currentLang} (Book: ${bookId})`);
                this.ctx.config.setActiveLanguage(currentLang);

                // Force lexicon reload for the new language
                this.activeLexicon = null;

                // Sentence merging depends on the language, so the loaded queue is
                // rebuilt; if playing, this also applies the new voice/language.
                // Sequenced: a store subscription must not drive the FSM
                // outside the sequencer.
                void this.enqueue('languageSync.restart', async (ctx) => {
                    ctx.checkpoint();
                    await this.resegmentInternal();
                });
            }
        });

        // Flight Recorder Context
        flightRecorder.setContextProvider(() => {
            const queue = this.stateManager.queue;
            const idx = this.stateManager.currentIndex;
            let skippedCount = 0;
            for (let i = 0; i < queue.length; i++) {
                if (queue[i]?.isSkipped) skippedCount++;
            }
            return {
                bookId: this.currentBookId,
                sectionIndex: this.stateManager.currentSectionIndex,
                currentIndex: idx,
                queueLength: queue.length,
                status: this.status,
                skippedCount,
                nextItemSkipped: queue[idx + 1]?.isSkipped,
            };
        });

        // Anomaly callback: emit detailed queue diagnostics before the snapshot is frozen.
        // This captures the exact isSkipped values at the anomaly boundary.
        flightRecorder.onAnomalyDetected = (currentIndex: number, queueLen: number) => {
            const diag = this.stateManager.getSkipDiagnostics(currentIndex);
            flightRecorder.record('APS', 'playNext.queueDiag', {
                skippedCount: diag.skippedCount,
                firstSkipped: diag.firstSkippedIndex,
                lastSkipped: diag.lastSkippedIndex,
                rawRemaining: queueLen - currentIndex - 1,
                sample: JSON.stringify(diag.sample),
            });
        };

        // The C4 dev-assert: status writes and queue mutations
        // happen ONLY inside a running sequenced task — a crashing invariant
        // in dev/test instead of a convention.
        if (import.meta.env.DEV) {
            this.stateManager.setMutationGuard((op) => this.assertSequencedMutation(`QueueModel.${op}`));
        }
    }

    private bookLanguage(bookId: string): string {
        return normalizeLanguageCode(this.ctx.book.getBookLanguage(bookId));
    }

    private assertSequencedMutation(op: string): void {
        if (import.meta.env.DEV && !this.taskSequencer.isInsideTask()) {
            throw new Error(
                `[PlaybackController] ${op} outside a sequenced task — status/queue ` +
                'mutations must run through the TaskSequencer (5b-PR3 C4 invariant; ' +
                'plan/overhaul/prep/phase5-tts-strangler.md §5b.3)',
            );
        }
    }

    /**
     * Construct a PlaybackController with an explicitly injected context and playback
     * backend. This is the ONLY construction path: the worker host uses it
     * (WorkerTtsEngine.connect — the production wiring), and the unit and parity
     * suites use it with fakes.
     * Keeping all dependencies injected (no defaults) is what keeps this module free of
     * worker-unsafe imports. See {@link EngineContext} and {@link PlaybackBackend}.
     */
    static createWithContext(
        ctx: EngineContext,
        backendFactory: PlaybackBackendFactory,
        platformFactory: MediaPlatformFactory,
    ): PlaybackController {
        return new PlaybackController(ctx, backendFactory, platformFactory);
    }

    private enqueue<T>(label: string, task: (ctx: TaskContext) => Promise<T>): Promise<T | void> {
        return this.taskSequencer.enqueue(label, task);
    }

    /**
     * Switch the active book. The CONTEXT SWITCH happens synchronously at call
     * time — the epoch bump (which makes every previously enqueued task stale),
     * `currentBookId`, and the metadata/playlist load kickoffs — while
     * the status/queue mutations (stop + reset) run as a sequenced task, per
     * the C4 dev-assert. The returned promise resolves when the reset task has
     * run; fire-and-forget callers may ignore it.
     */
    setBookId(bookId: string | null): Promise<void> {
        if (this.currentBookId === bookId) return Promise.resolve();
        this.pausedPositions.clear();

        this.taskSequencer.bumpEpoch('setBookId');
        // The reset below is queued behind any start still being synthesised.
        this.announceHalt();

        if (this.currentCoverUrl) {
            if (typeof URL !== 'undefined' && URL.revokeObjectURL) {
                URL.revokeObjectURL(this.currentCoverUrl);
            }
            this.currentCoverUrl = null;
        }

        if (bookId) {
            // Proactively sync language to ensure proper voices are loaded before playback starts
            const currentLang = this.bookLanguage(bookId);
            if (currentLang !== this.ctx.config.getActiveLanguage()) {
                this.ctx.config.setActiveLanguage(currentLang);
            }
        }

        this.currentBookId = bookId;
        this.leaveBook?.();
        this.leaveBook = null;
        // Dropped now, not when the new list arrives: if that load fails, the
        // old book's sections must not be offered as the new book's.
        this.playlist = [];
        this.sessionRestored = false;
        this.analysis.reset();
        this.book = { title: '', author: '', coverUrl: undefined, palette: undefined, perceptualPalette: undefined };
        this.activeLexicon = null;
        this.dragnet.clear('setBookId');
        this.dragnet.forgetLeap();
        this.seekCoalescer.cancel();
        this.lastPersistedQueueId = null;

        // Stop playback and reset queue state to prevent leakage of old book
        // state. Enqueued — but protected against in-flight tasks of
        // the OLD book by the epoch bump above: any earlier-enqueued task that
        // checkpoints (play, loadSection…) bails instead of touching the not-
        // yet-reset queue.
        const reset = this.enqueue('setBookId.reset', async () => {
            this.pendingHalts--;
            if (this.status !== 'stopped') {
                // A paused book saved its place (and its pause time) when it paused.
                if (isAudiblePlayback(this.status)) void this.savePlaybackState('stopped').catch(() => {});
                this.setStatus('stopped');
                this.providerManager.stop();
                this.platformIntegration.stop().catch(e => logger.error("Failed to stop platform integration", e));
            }
            // The stop above silences a voice preview without an end event.
            this.isPreviewing = false;
            this.stateManager.reset();
            this.queueBookId = bookId;
        });

        if (bookId) {
            this.ctx.book.getMetadata(bookId).then(metadata => {
                if (this.currentBookId === bookId) {
                    let coverUrlStr: string | undefined = metadata?.coverUrl;
                    // `hasCover` says a cover EXISTS; `coverBlob` is present
                    // only in the fallback lane (BookRepository withholds the
                    // bytes while the page is SW controlled, so nothing pins
                    // the library's thumbnails). Bytes withheld ⇒ the SW route
                    // is live by construction — use it. This runs in the TTS
                    // worker, where `navigator.serviceWorker` does not exist,
                    // so the controller probe alone cannot answer it.
                    const coverExists = metadata?.hasCover ?? !!metadata?.coverBlob;
                    if (!coverUrlStr && coverExists) {
                        const hasController = typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;
                        if (hasController || !metadata?.coverBlob) {
                            coverUrlStr = coverUrl(bookId);
                        } else if (typeof URL !== 'undefined' && URL.createObjectURL) {
                            if (this.currentCoverUrl) {
                                URL.revokeObjectURL(this.currentCoverUrl);
                            }
                            this.currentCoverUrl = URL.createObjectURL(metadata.coverBlob);
                            coverUrlStr = this.currentCoverUrl;
                        }
                    }
                    this.book = {
                        title: metadata?.title || '',
                        author: metadata?.author || '',
                        coverUrl: coverUrlStr,
                        palette: metadata?.coverPalette,
                        perceptualPalette: metadata?.perceptualPalette,
                    };
                    this.metadata.updateMediaSessionMetadata();
                }
            }).catch(e => logger.warn("Failed to load book metadata", e));

            this.playlistPromise = this.ctx.content.getSections(bookId).then(sections => {
                if (this.currentBookId === bookId) this.playlist = sections;
            });
            const left = new Promise<void>(resolve => { this.leaveBook = resolve; });
            this.restoreQueue(bookId, Promise.race([this.playlistPromise, left]), left);
            this.playlistPromise = this.playlistPromise.catch(e => logger.error("Failed to load playlist", e));
        } else {
            this.playlistPromise = null;
        }

        return reset as Promise<void>;
    }

    /**
     * Enqueued by setBookId itself, right behind the reset, so that whatever the
     * caller asks for next (play, a section load) finds the saved session in
     * place. A restore that ran later stopped audio that had just started.
     */
    private restoreQueue(bookId: string, playlistSettled: Promise<void>, left: Promise<void>) {
        // NOTE: the book-id guard below is deliberately NOT converted to
        // ctx.checkpoint(): stop() also bumps the epoch, and a user stop
        // between setBookId and the playlist resolving must not cancel the
        // restore (the queue should still be there for the next play).
        void this.enqueue('restoreQueue', async () => {
            try {
                await playlistSettled;
                if (this.currentBookId !== bookId) return;

                const session = await this.loadSessionWhileWanted(bookId, left);
                const state = session ? { bookId, queue: session.playbackQueue, updatedAt: session.updatedAt } : undefined;
                const progress = this.ctx.readingState.getProgress(bookId);

                if (this.currentBookId !== bookId) return;

                if (state && state.queue && state.queue.length > 0) {
                    await this.stopInternal();

                    // `progress` can be ANOTHER device's (getProgress falls back
                    // to the most recent device when this one has none), while
                    // the queue is this device's saved session. An index past
                    // the end of that queue left Play with nothing to speak.
                    const savedIndex = progress?.currentQueueIndex || 0;
                    const currentIndex = savedIndex >= 0 && savedIndex < state.queue.length ? savedIndex : 0;
                    const sectionIndex = progress?.currentSectionIndex ?? -1;

                    // Detect stale isSkipped flags persisted from a prior session
                    let skippedCount = 0;
                    let firstSkipped = -1;
                    let lastSkipped = -1;
                    for (let i = 0; i < state.queue.length; i++) {
                        if (state.queue[i]?.isSkipped) {
                            skippedCount++;
                            if (firstSkipped === -1) firstSkipped = i;
                            lastSkipped = i;
                        }
                    }

                    flightRecorder.record('APS', 'restoreQueue', {
                        queueLen: state.queue.length,
                        currentIndex,
                        sectionIndex,
                        skippedCount,
                        firstSkipped,
                        lastSkipped,
                    });

                    // Clear stale isSkipped flags — the content analysis pipeline
                    // will re-apply them asynchronously from current GenAI settings.
                    const cleanedQueue = skippedCount > 0
                        ? state.queue.map(item => item.isSkipped ? { ...item, isSkipped: false } : item)
                        : state.queue;

                    // The restored queue's identity matches what's already persisted —
                    // don't immediately write it back.
                    this.stateManager.setQueue(cleanedQueue, currentIndex, sectionIndex);
                    // Subscription handles metadata and listeners

                    // Trigger background content analysis (GenAI) for the restored section
                    if (sectionIndex >= 0 && sectionIndex < this.playlist.length) {
                        const section = this.playlist[sectionIndex];

                        // One detached read serves the cached re-application, the
                        // mask detection and the table adaptations. With analysis
                        // off, none of them reads anything.
                        const genAI = this.ctx.genAI.getSettings();
                        if (genAI.isEnabled && (genAI.isContentAnalysisEnabled || genAI.isTableAdaptationEnabled)) {
                            const reading = this.analysis.readContent(bookId, section.sectionId);
                            this.analysis.applyCachedAnalysis(bookId, section.sectionId, reading);
                            void reading.then((content) => this.analysisDriver.triggerAnalysis(
                                bookId,
                                section.sectionId,
                                content,
                                this.analysis.maskCallback(bookId, sectionIndex, section.sectionId),
                                this.analysis.adaptationsCallback(bookId, sectionIndex)
                            ));
                        } else {
                            // Clears stale marks a cached analysis left on the queue.
                            this.analysis.applyCachedAnalysis(bookId, section.sectionId);
                        }
                    }
                }
            } catch (e) {
                logger.error("Failed to restore TTS queue", e);
            }
        });
    }

    /**
     * The saved session, unless the read never answers (a hung IndexedDB
     * transaction on WebKit). The restore holds the command queue, so an
     * unbounded wait left every later button press dead, in any book.
     */
    private async loadSessionWhileWanted(bookId: string, left: Promise<void>) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const gaveUp = new Promise<undefined>(resolve => {
            timer = setTimeout(() => resolve(undefined), SESSION_LOAD_TIMEOUT_MS);
            void left.then(() => resolve(undefined));
        });
        try {
            return await Promise.race([this.ctx.session.loadSession(bookId), gaveUp]);
        } finally {
            clearTimeout(timer);
        }
    }

    public setBackgroundAudioMode(mode: BackgroundAudioMode) {
        this.platformIntegration.setBackgroundAudioMode(mode, this.status === 'playing' || this.status === 'loading');
    }

    public setBackgroundVolume(volume: number) {
        this.platformIntegration.setBackgroundVolume(volume);
    }

    public setPrerollEnabled(enabled: boolean) {
        this.prerollEnabled = enabled;
    }

    /**
     * The newest provider swap. It waits its turn behind other commands, so provider
     * queries wait for it: asked earlier, they would be answered by the old provider.
     */
    private providerSwap: Promise<unknown> = Promise.resolve();

    /** Swap the active provider by id — the uniform engine API on both transports. */
    public setProviderById(providerId: string) {
        // A start still waiting on the outgoing provider must not hold the swap back.
        this.announceHalt();
        const swap = this.enqueue('setProviderById', async () => {
            this.pendingHalts--;
            await this.stopInternal();
            this.providerManager.setProviderById(providerId);
            this.currentProviderId = providerId;
            this.configuredProviderId = providerId;
            this.providerFellBack = false;
            this.publishSnapshot();
        });
        this.providerSwap = swap.catch(() => {});
        return swap;
    }

    /**
     * In-process/test seam: install a live provider instance through the backend's optional
     * direct-injection hook. Not part of the {@link TtsEngine} app contract.
     */
    public setProvider(provider: ITTSProvider) {
        return this.enqueue('setProvider', async () => {
            await this.stopInternal();
            this.providerManager.setProvider?.(provider);
            this.currentProviderId = provider.id;
            this.configuredProviderId = provider.id;
            this.providerFellBack = false;
        });
    }

    /**
     * The single fallback path: swap the backend to the platform's local
     * provider and replay the current sentence ONCE.
     * Always runs INSIDE the sequenced task that observed the failure:
     * `playInternal`'s rejection handler awaits it in the same `play` task, and the
     * mid-playback error event awaits it inside its own `provider.error` task — the
     * fallback is one sequenced task end-to-end. The id guard makes a doubly-
     * triggered recovery a no-op, so a provider failure can never double-fire the
     * replay.
     */
    private async recoverWithLocalProvider(): Promise<void> {
        if (this.currentProviderId === 'local') return; // already recovered
        logger.warn('Falling back to local provider...');
        this.currentProviderId = 'local';
        this.providerFellBack = true;
        this.providerManager.setProviderById('local');
        await this.playInternal(true);
    }

    /**
     * A fallback covers the listening session it happened in, not every later one:
     * one rate-limited or offline moment used to leave the device voice speaking
     * until the app was reloaded, while settings still named the chosen provider.
     * An explicit play() therefore tries the user's provider again (and falls back
     * again if it still fails). init() because Piper resolves voices from the list
     * it loads there; providers report an init failure themselves.
     */
    private async restoreConfiguredProvider(): Promise<void> {
        if (this.currentProviderId === this.configuredProviderId) return;
        logger.info(`Retrying the configured provider '${this.configuredProviderId}' after a fallback`);
        this.providerManager.setProviderById(this.configuredProviderId);
        this.currentProviderId = this.configuredProviderId;
        this.providerFellBack = false;
        await this.providerManager.init();
    }

    /**
     * Resolves when the engine is ready to accept commands. The in-process engine is ready
     * at construction; the worker handle resolves once the worker has booted and subscribed.
     */
    public whenReady(): Promise<void> {
        return Promise.resolve();
    }

    // init() and getVoices() are not sequenced, and the main-thread handle fires
    // setProviderById without waiting for it. Without waiting here, both could
    // reach the OUTGOING provider: the new one was never initialized and the
    // voice picker kept the previous provider's voices.
    async init() {
        await this.providerSwap;
        await this.providerManager.init();
    }

    async getVoices(): Promise<TTSVoice[]> {
        await this.providerSwap;
        return this.providerManager.getVoices();
    }

    // Voice artifacts belong to a provider too (see init/getVoices above): asked of
    // the outgoing one, a download resolves without fetching anything and a
    // downloaded voice reads as missing.
    async downloadVoice(voiceId: string): Promise<void> {
        await this.providerSwap;
        await this.providerManager.downloadVoice(voiceId);
    }

    async deleteVoice(voiceId: string): Promise<void> {
        await this.providerSwap;
        await this.providerManager.deleteVoice(voiceId);
    }

    async isVoiceDownloaded(voiceId: string): Promise<boolean> {
        await this.providerSwap;
        return await this.providerManager.isVoiceDownloaded(voiceId);
    }

    public getQueue(): ReadonlyArray<TTSQueueItem> {
        return this.stateManager.queue;
    }

    public loadSection(sectionIndex: number, autoPlay: boolean = true) {
        // Context-switch command: bump before enqueueing ourselves so
        // previously queued navigation/playback tasks go stale.
        this.taskSequencer.bumpEpoch('loadSection');
        this.seekCoalescer.cancel();
        return this.enqueueMove('loadSection', async (ctx) => {
            if (this.playlistPromise) await this.playlistPromise;
            // Epoch checkpoint: setBookId bumps the epoch synchronously, so a load
            // enqueued for the old book cancels here (P17/P18 own this behavior).
            ctx.checkpoint();
            return this.loadSectionInternal(sectionIndex, autoPlay);
        });
    }

    public loadSectionBySectionId(sectionId: string, autoPlay: boolean = true, sectionTitle?: string) {
        return this.enqueue('loadSectionBySectionId', async (ctx) => {
            if (this.playlistPromise) await this.playlistPromise;
            // Epoch checkpoint: stale after setBookId/stop/loadSection bumped
            // the epoch (P18 pins the setBookId case).
            ctx.checkpoint();

            const index = this.playlist.findIndex(s => s.sectionId === sectionId);

            flightRecorder.record('APS', 'loadSectionBySectionId.guard', {
                sectionId,
                found: index !== -1,
                currentSecIdx: this.stateManager.currentSectionIndex,
                targetIdx: index,
                autoPlay
            });

            if (index !== -1) {
                // Without autoplay this only gets a section ready for the next Play. There is nothing to do if
                // it is already loaded (e.g. from restore: keep the current index/progress), or if audio started
                // while the request waited behind a play or a skip. Loading it then would stop that audio.
                const isLoaded = this.stateManager.currentSectionIndex === index && this.stateManager.queue.length > 0;
                if (!autoPlay && (isLoaded || isAudiblePlayback(this.status))) {
                    flightRecorder.record('APS', 'loadSectionBySectionId.guard', { reason: 'bail' });
                    return;
                }
                flightRecorder.record('APS', 'loadSectionBySectionId.guard', { reason: 'proceed' });
                await this.loadSectionInternal(index, autoPlay, { sectionTitle, readerAsked: !autoPlay });
            }
        });
    }

    // Section skips are sequenced tasks: they mutate the queue via
    // loadSectionInternal. Like every relative move, they are meaningless once a
    // context switch replaced the queue they were asked for, hence the checkpoints.
    public async skipToNextSection(): Promise<boolean> {
        const loaded = await this.enqueueMove('skipToNextSection', () => this.advanceToNextChapter());
        return loaded ?? false;
    }

    public async skipToPreviousSection(): Promise<boolean> {
        const loaded = await this.enqueueMove('skipToPreviousSection', async () => {
            if (!this.currentBookId || this.playlist.length === 0) return false;
            const bookId = this.currentBookId;
            let prevSectionIndex = this.stateManager.currentSectionIndex - 1;
            while (this.currentBookId === bookId && prevSectionIndex >= 0) {
                const ok = await this.loadSectionInternal(prevSectionIndex, true);
                if (ok) return true;
                prevSectionIndex--;
            }
            return false;
        });
        return loaded ?? false;
    }

    setQueue(items: TTSQueueItem[], startIndex: number = 0) {
        return this.enqueue('setQueue', async () => {
            if (this.stateManager.isIdenticalTo(items)) {
                this.stateManager.setQueue(items, startIndex, this.stateManager.currentSectionIndex);
                // persist and notify are automatic (the state-manager subscription).
                return;
            }

            await this.stopInternal();

            this.stateManager.setQueue(items, startIndex, this.stateManager.currentSectionIndex);
            // persist and notify automatic.
        });
    }

    jumpTo(index: number) {
        // An explicit pick supersedes a scrub that has not settled yet.
        this.seekCoalescer.cancel();
        return this.enqueueMove('jumpTo', async () => {
            const from = this.stateManager.currentIndex;
            if (this.stateManager.jumpTo(index)) {
                this.dragnet.noteLeap(from, index);
                // The listener chose the position: the first play must not move
                // it back to the last played sentence.
                this.sessionRestored = true;
                if (this.status === 'playing' || this.status === 'loading') {
                    // Hop sentences inside the live session (like prev() and
                    // setSpeed()): a transient 'stopped' would hand the arrow
                    // keys back to page turns mid-jump, so a quick second
                    // ArrowRight turned the page instead of skipping again.
                    this.providerManager.stop();
                } else {
                    await this.stopInternal();
                }
                await this.playInternal();
            }
        });
    }

    async preview(text: string): Promise<void> {
        return this.enqueue('preview', async () => {
            // Stopped before its turn: the halt queued behind it settles the status.
            if (this.pendingHalts > 0) return;
            // A sample over a paused or finished book leaves it that way; a
            // second sample keeps the state from before the first.
            if (!this.isPreviewing) {
                this.statusAfterPreview = this.status === 'paused' || this.status === 'completed' ? this.status : 'stopped';
            }
            if (this.statusAfterPreview === 'stopped') await this.stopInternal();
            else this.providerManager.stop();
            this.isPreviewing = true;
            this.setStatus('playing');
            this.beginUtterance();

            try {
                const voiceId = this.voiceId || '';
                await this.providerManager.play(text, {
                    voiceId,
                    speed: this.speed
                });
                this.startPending = false;
            } catch (e) {
                if (this.pendingHalts > 0) return; // cancelled by the user; see playInternal
                this.setStatus('stopped');
                this.isPreviewing = false;
                if (isPlaybackInterruption(e)) {
                    logger.debug("Preview interrupted", e);
                    return;
                }
                logger.error("Preview error", e);
                this.notifyError(e instanceof Error ? e.message : "Preview error");
            }
        });
    }

    /**
     * Capture an audio-bookmark at the current location on demand, driven by
     * the OS media-notification "Bookmark" custom action (capacitor-media-session
     * 4.1.0). Runs INSIDE the sequencer — like the pause→play Dragnet capture —
     * so it observes a consistent queue snapshot, and a capture that went stale
     * (a stop/setBookId/loadSection bumped the epoch after it was enqueued)
     * cancels at its checkpoint before touching the store.
     */
    captureBookmark(): Promise<void> {
        flightRecorder.record('APS', 'captureBookmark', { status: this.status });
        return this.enqueue('captureBookmark', async (ctx) => {
            ctx.checkpoint();
            await this.dragnet.captureNow();
        }) as Promise<void>;
    }

    async play(): Promise<void> {
        flightRecorder.record('APS', 'play', { status: this.status });
        // Dragnet capture is part of the play task: the pause->play
        // gesture check runs INSIDE the sequencer with the timestamp evaluated
        // at task time. A play that went stale (stop/setBookId/loadSection
        // bumped the epoch after it was enqueued) cancels before capturing or
        // synthesizing.
        return this.enqueue('play', async (ctx) => {
            ctx.checkpoint();
            // A scrubber drag ends with seekto → play (the OS media controls
            // pause on grab and resume on release). Land on the dropped position
            // here — index only; playInternal resumes — instead of racing the
            // settle timer, which would briefly resume at the PRE-drag spot and
            // then jump. The dragnet was already disarmed by seekTo, so the
            // capture below correctly no-ops for a scrub.
            const dropped = this.seekCoalescer.flush();
            if (dropped && this.isSeekStillValid(dropped)) {
                this.seekIndexTo(dropped.time);
            } else if (this.status === 'playing' && !this.isPreviewing) {
                // Headsets and car kits repeat 'play'; starting again would
                // make the listener hear the sentence from the top.
                return;
            }
            await this.dragnet.maybeCapture();
            await this.restoreConfiguredProvider();
            if (!dropped) this.rewindFinishedChapter();
            return this.playInternal();
        }) as Promise<void>;
    }

    /**
     * The book ended here and the listener has not moved since: read its last
     * chapter again, rather than only the last sentence.
     */
    private rewindFinishedChapter(): void {
        const at = this.finishedAt;
        const { currentSectionIndex, currentIndex, queue } = this.stateManager;
        if (!at || at.bookId !== this.currentBookId || at.section !== currentSectionIndex || at.index !== currentIndex) return;
        const first = queue.findIndex(item => !item.isSkipped);
        if (first !== -1) this.stateManager.jumpTo(first);
        this.sessionRestored = true; // not back to the last played sentence
    }

    private async playInternal(force: boolean = false): Promise<void> {
        this.pausedPositions.clear();
        if (this.status === 'paused' && !force) {
            return this.resumeInternal();
        }

        const initialBookId = this.currentBookId;

        // A voice sample sets the status, but it is not a first play of the book.
        if ((this.status === 'stopped' || this.isPreviewing) && initialBookId && !this.sessionRestored) {
            this.sessionRestored = true;
            try {
                const book = await this.ctx.book.getMetadata(initialBookId);
                if (this.currentBookId !== initialBookId) return;

                if (book) {
                    if (book.lastPlayedCfi && this.stateManager.currentIndex === 0) {
                        const index = this.stateManager.queue.findIndex(item => item.cfi === book.lastPlayedCfi);
                        if (index >= 0) this.stateManager.jumpTo(index);
                    }
                    if (book.lastPauseTime) return this.resumeInternal();
                }
            } catch (e) {
                logger.warn("Failed to restore playback state", e);
            }
        }

        const item = this.stateManager.getCurrentItem();
        flightRecorder.record('APS', 'playInternal', {
            index: this.stateManager.currentIndex,
            textPreview: item?.text,
            cfi: item?.cfi
        });

        if (!item) {
            // A voice preview may be speaking even though there is no book audio.
            this.providerManager.stop();
            this.isPreviewing = false;
            this.setStatus('stopped');
            // the snapshot is published by setStatus
            return;
        }

        if (this.status !== 'playing') {
            const engaged = this.metadata.engageBackgroundMode(item);
            if (this.currentBookId !== initialBookId) return;

            if (!engaged && this.ctx.platform.getPlatform() === 'android') {
                this.setStatus('stopped');
                this.notifyError("Cannot play in background");
                return;
            }
            this.setStatus('loading');
        }

        this.finishedAt = null;
        this.beginUtterance();
        // Book audio replaces a running preview, whose flag would otherwise make
        // the end of this sentence stop playback.
        this.isPreviewing = false;

        // Ensure persistence before play (deduped on queueId — a no-op unless
        // the queue content changed since the last persist).
        this.persistQueueNow();

        let slowStart: ReturnType<typeof setTimeout> | undefined;
        try {
            const voiceId = this.voiceId || '';

            let rules = this.activeLexicon?.rules;
            if (!rules) {
                const bookLang = initialBookId ? this.bookLanguage(initialBookId) : 'en';
                const changes = this.lexiconChanges;
                const compiled = await this.ctx.lexicon.getCompiled(initialBookId || undefined, bookLang);
                if (this.currentBookId !== initialBookId) return;
                rules = compiled.rules;
                // Edited during the read: use these once and read again next sentence.
                if (changes === this.lexiconChanges) this.activeLexicon = compiled;
            }

            const prepared = this.preparedText;
            const processedText = prepared && prepared.source === item.text && prepared.rules === rules
                ? prepared.processed
                : lexiconApplier.applyLexicon(item.text, rules);

            // The stop or pause queued behind this task sets the status.
            if (this.pendingHalts > 0) return;

            this.spokenWith = `${this.speed} ${this.voiceId}`;
            // Between sentences the status stays 'playing' so nothing flickers. A
            // start that takes this long is silence the listener should see.
            slowStart = setTimeout(() => {
                if (this.startPending && this.status === 'playing' && this.pendingHalts === 0) this.setStatus('loading');
            }, SLOW_START_MS);
            await this.providerManager.play(processedText, {
                voiceId,
                speed: this.speed
            });
            this.startPending = false;
            clearTimeout(slowStart);

            // The item next() will land on: skipped ones are never spoken, and
            // native TTS queues whatever is preloaded right behind this sentence.
            const currentIndex = this.stateManager.currentIndex;
            const nextItem = this.stateManager.queue.find((candidate, i) => i > currentIndex && !candidate.isSkipped);
            if (nextItem) {
                const nextProcessed = lexiconApplier.applyLexicon(nextItem.text, rules);
                this.preparedText = { source: nextItem.text, rules, processed: nextProcessed };
                this.providerManager.preload(nextProcessed, {
                    voiceId,
                    speed: this.speed
                });
            }

        } catch (e) {
            clearTimeout(slowStart);
            // A deliberate stop or pause cut the start short, in whatever shape
            // the provider reports that. The halt's own task sets the status;
            // surfacing it would toast the user for their own action.
            if (this.pendingHalts > 0) {
                logger.debug("Playback start cancelled", e);
                return;
            }
            if (isPlaybackInterruption(e)) {
                // Interrupted from outside (e.g. the OS paused the element while
                // it was starting). Nothing else will move the status on, so
                // settle on 'paused': Play then retries this sentence.
                logger.debug("Playback start interrupted", e);
                this.setStatus('paused');
                return;
            }
            if (isProviderPlaybackError(e) && this.currentProviderId !== 'local') {
                // The single failure path: providers reject exactly once; the manager
                // rethrows typed and does NOT self-swap. Recovery completes INSIDE the
                // task that observed the failure (one sequenced task end-to-end) —
                // the failed sentence replays exactly once.
                logger.warn("Cloud provider failed to start playback; falling back to local provider", e);
                await this.recoverWithLocalProvider();
                return;
            }
            logger.error("Play error", e);
            this.setStatus('stopped');
            this.notifyError(e instanceof Error ? e.message : "Playback error");
        }
    }

    /** Everything the provider reports from here on, until the start, concerns older audio. */
    private beginUtterance(): void {
        this.utterance++;
        this.startPending = true;
    }

    private async resumeInternal(): Promise<void> {
        this.sessionRestored = true;
        return this.playInternal(true);
    }

    /**
     * Cancel a start that is still waiting on the provider, at call time: the
     * halting task itself is queued behind that start, and a cloud synthesis
     * can hold the queue for as long as its network timeout.
     */
    private announceHalt(): void {
        this.pendingHalts++;
        if (this.startPending) this.providerManager.stop();
    }

    /**
     * Enqueue a command that leaves the current sentence. A start still waiting
     * for its audio is no longer wanted and would hold the command back, so it
     * ends now. Relative moves mean nothing once a context switch replaced the
     * queue they were asked for, hence the checkpoint.
     */
    private enqueueMove<T>(label: string, move: (ctx: TaskContext) => Promise<T>): Promise<T | void> {
        this.announceHalt();
        return this.enqueue(label, async (ctx) => {
            this.pendingHalts--; // before the checkpoint: a move that went stale is over too
            ctx.checkpoint();
            const result = await move(ctx);
            // The move had nowhere to go and nothing replaced the start it ended.
            if (this.startPending && this.pendingHalts === 0 && isAudiblePlayback(this.status)) await this.playInternal();
            return result;
        });
    }

    pause() {
        this.dragnet.armPause();
        this.announceHalt();
        return this.enqueue('pause', async () => {
            this.pendingHalts--;
            flightRecorder.record('APS', 'pause', { index: this.stateManager.currentIndex });
            if (this.status === 'stopped') {
                // Nothing to pause, so no pause for the next Play to bookmark either.
                this.dragnet.clear('pause while stopped');
                return;
            }
            this.providerManager.pause();
            this.setStatus('paused');
            // Persist best-effort, OUTSIDE the sequencer. The session-state IndexedDB
            // write can hang indefinitely on WebKit (its transaction never settles);
            // awaiting it here would wedge the TaskSequencer so every subsequent
            // play/pause/skip task queues behind it forever (isPlaying never flips,
            // skip never advances). Detach it so playback control stays responsive.
            // (The policy lives on the SessionStore port — see EngineContext.)
            void this.savePlaybackState('paused').catch(() => {});
        });
    }

    stop() {
        // Context-switch command: bump before enqueueing ourselves so
        // previously queued playback tasks (play/loadSection) cancel at their
        // checkpoints instead of racing the stop.
        this.taskSequencer.bumpEpoch('stop');
        this.seekCoalescer.cancel();
        this.announceHalt();
        return this.enqueue('stop', async () => {
            this.pendingHalts--;
            await this.stopInternal();
        });
    }

    private async stopInternal() {
        flightRecorder.record('APS', 'stop', { status: this.status });
        // Detach the persistence write (see pause()): on WebKit the session-state
        // IndexedDB transaction can hang and would otherwise wedge the sequencer.
        void this.savePlaybackState('stopped').catch(() => {});
        await this.platformIntegration.stop();
        this.setStatus('stopped');
        // A stop ends any voice preview too; otherwise the flag outlives it and
        // the next real sentence's end is mistaken for the preview's end.
        this.isPreviewing = false;
        this.providerManager.stop();
    }

    next() {
        return this.enqueueMove('next', async () => {
            this.sessionRestored = true; // the listener chose the position (see jumpTo)
            flightRecorder.record('APS', 'next', { hasNext: this.stateManager.hasNext() });
            if (this.stateManager.hasNext()) {
                this.stateManager.next();
                if (this.status === 'paused') this.setStatus('stopped');
                await this.playInternal();
            } else if (!await this.advanceToNextChapter()) {
                await this.stopInternal();
            }
        });
    }

    prev() {
        return this.enqueueMove('prev', async () => {
            this.sessionRestored = true; // the listener chose the position (see jumpTo)
            flightRecorder.record('APS', 'prev', { hasPrev: this.stateManager.hasPrev() });
            if (this.stateManager.hasPrev()) {
                this.stateManager.prev();
                if (this.status === 'paused') this.setStatus('stopped');
                await this.playInternal();
            }
        });
    }

    setLanguage(lang: string) {
        this.providerManager.setLocale(lang);
    }

    setSpeed(speed: number) {
        if (this.speed === speed) return;
        this.speed = speed;
        return this.enqueue('setSpeed', async () => {
            // Superseded while queued (a slider drag sends one command per
            // step): the task of the newest value restarts the sentence once.
            if (this.speed !== speed) return;
            if (this.isPreviewing) return; // applies to the next utterance
            // The sentence does not change, so nothing else tells the lock
            // screen: it would keep moving its scrubber at the old rate.
            this.metadata.updatePosition(0);
            if (this.isAlreadySpoken()) return;
            if (this.status === 'playing' || this.status === 'loading') {
                this.providerManager.stop();
                await this.playInternal();
            }
        });
    }

    seekTo(time: number) {
        // A scrubber drag is NAVIGATION, not a pause→resume "Dragnet" gesture.
        // The OS media controls surface a drag as pause → seekto(×N) → play, and
        // a quick grab-drag-release lands inside the 5s Dragnet capture window —
        // so without this it captures a spurious audio-bookmark. Disarm here,
        // mirroring the loadSection / section-change invalidation. (Synchronous,
        // like pause()'s armPause(), so it wins regardless of how the burst
        // interleaves with the sequencer.)
        this.dragnet.clear('seekTo');
        // Coalesce the burst: SeekCoalescer keeps only the latest target and
        // settles ONCE (the onSettle handler wired in the constructor). seekTo is
        // fire-and-forget on every transport (WorkerTtsEngine / WorkerEngineHandle
        // / createWorkerEngineClient never await it), so returning now is safe.
        this.seekCoalescer.schedule(time);
        return Promise.resolve();
    }

    /**
     * Whether a coalesced scrub is still applicable: it targets the SAME queue
     * it was scheduled against (a section/chapter/book navigation — loadSection,
     * skipTo*, advanceToNextChapter, setBookId — stamps a fresh queueId) and the
     * queue is non-empty. (A plain stop keeps the queueId, hence the explicit
     * `this.seekCoalescer.cancel()` on the stop path.)
     */
    private isSeekStillValid(pending: PendingSeek): boolean {
        return pending.queueId === this.stateManager.queueId && this.stateManager.queue.length > 0;
    }

    /**
     * Move the queue index to the seek `time`; if that maps to the SAME item,
     * step forward one (a seek that doesn't move snaps to the next
     * sentence) — unless it targets the item's start, which replays it.
     * Returns false only at the end of the queue — the
     * caller decides whether to advance a chapter ({@link applySettledSeek}) or
     * just resume the last item (the play() takeover).
     */
    private seekIndexTo(time: number): boolean {
        this.sessionRestored = true; // the listener chose the position (see jumpTo)
        const from = this.stateManager.currentIndex;
        if (this.stateManager.seekToTime(time)) {
            this.dragnet.noteLeap(from, this.stateManager.currentIndex);
            return true;
        }
        if (time <= this.stateManager.getCurrentPosition(0)) return true;
        if (this.stateManager.hasNext()) {
            this.stateManager.next();
            return true;
        }
        return false;
    }

    /**
     * Apply a settled scrub (the FSM mechanism behind {@link SeekCoalescer}):
     * move the index, then — only if playback was live — re-synthesize from the
     * new position. Runs ONCE per settled drag, inside the sequenced 'seekTo' task.
     */
    private async applySettledSeek(time: number): Promise<void> {
        const wasPlaying = (this.status === 'playing' || this.status === 'loading');
        if (!this.seekIndexTo(time)) {
            // Loading the next chapter also plays it, so a scrub made while
            // paused or stopped stays on the last sentence instead.
            if (wasPlaying) await this.advanceToNextChapter();
            return;
        }
        if (wasPlaying) {
            this.providerManager.stop();
            await this.playInternal();
        }
        // else: paused/stopped — the index moved and the state-manager
        // subscription already pushed fresh metadata/position; nothing to synth.
    }

    seek(offset: number) {
        return this.enqueueMove('seek', async () => {
            this.sessionRestored = true; // the listener chose the position (see jumpTo)
            if (offset > 0) {
                if (this.stateManager.hasNext()) {
                    this.stateManager.next();
                    await this.playInternal();
                } else {
                    await this.advanceToNextChapter();
                }
            } else {
                if (this.stateManager.hasPrev()) {
                    this.stateManager.prev();
                    await this.playInternal();
                } else {
                    await this.retreatToPreviousChapter();
                }
            }
        });
    }

    /**
     * True when the sentence was last started with the present speed and voice.
     * Changes queue up while a sentence starts (a dragged slider sends many):
     * the first restart picks up the newest values, so the rest have no work.
     */
    private isAlreadySpoken(): boolean {
        return this.spokenWith === `${this.speed} ${this.voiceId}`;
    }

    setVoice(voiceId: string) {
        if (this.voiceId === voiceId) return;
        this.voiceId = voiceId;
        return this.enqueue('setVoice', async () => {
            if (this.voiceId !== voiceId) return; // superseded, as in setSpeed
            if (this.isPreviewing) return; // applies to the next utterance
            if (this.isAlreadySpoken()) return;
            if (this.status === 'playing' || this.status === 'loading') {
                this.providerManager.stop();
                await this.playInternal();
            }
        });
    }

    /**
     * The provider's `end` event, executed as the sequenced `provider.end`
     * task: record history, then advance to the next visible item,
     * the next chapter, or completion.
     */
    private async handlePlaybackEnded(): Promise<void> {
        if (this.isPreviewing) {
            this.setStatus(this.statusAfterPreview);
            this.isPreviewing = false;
            return;
        }
        // An end that arrives while paused belongs to the utterance the pause
        // stopped: don't record it as heard and don't advance. Resuming replays
        // the current sentence (playInternal treats 'paused' as resume).
        if (this.status === 'stopped' || this.status === 'paused') return;

        if (this.queueBookId) {
            const item = this.stateManager.getCurrentItem();
            if (item && item.cfi && !item.isPreroll) {
                try {
                    this.ctx.readingState.addCompletedRange(this.queueBookId, item.cfi, 'tts');
                } catch (e) {
                    logger.error("Failed to update history", e);
                }
            }
        }

        const hasNext = this.stateManager.hasNext();
        flightRecorder.record('APS', 'playNext', {
            index: this.stateManager.currentIndex,
            hasNext,
            queueLen: this.stateManager.queue.length
        });

        if (hasNext) {
            this.platformIntegration.setBackgroundAudioMode(this.platformIntegration.getBackgroundAudioMode(), true);

            this.stateManager.next();
            await this.playInternal();
        } else {
            const loaded = await this.advanceToNextChapter();
            if (!loaded) {
                flightRecorder.record('APS', 'playNext.completed');
                this.finishedAt = {
                    bookId: this.currentBookId,
                    section: this.stateManager.currentSectionIndex,
                    index: this.stateManager.currentIndex,
                };
                this.setStatus('completed');
            }
        }
    }

    private setStatus(status: TTSStatus) {
        this.assertSequencedMutation('setStatus');
        const oldStatus = this.status;
        // Only what was audible counts as heard: not a start that never came
        // through, and not a preview, which speaks sample text.
        if (!this.isPreviewing && !this.startPending && (oldStatus === 'playing' || oldStatus === 'loading') && (status === 'paused' || status === 'stopped')) {
            if (this.queueBookId) {
                const item = this.stateManager.getCurrentItem();
                if (item && item.cfi && !item.isPreroll) {
                    try {
                        this.ctx.readingState.addCompletedRange(this.queueBookId, item.cfi, 'tts');
                    } catch (e) {
                        logger.error("Failed to update history", e);
                    }
                }
            }
        }

        flightRecorder.record('APS', 'status', { from: oldStatus, to: status });
        this.status = status;

        if (status === 'stopped' || status === 'paused') {
            this.activeLexicon = null;
        }

        this.platformIntegration.updatePlaybackState(status);

        const currentCfi = (this.stateManager.getCurrentItem() && (status === 'playing' || status === 'loading' || status === 'paused'))
            ? this.stateManager.getCurrentItem()!.cfi
            : null;

        this.publishSnapshot({ activeCfi: currentCfi });
    }

    /**
     * THE single emission point of the engine: every outbound
     * notification — queue changes, status transitions, errors, download
     * progress — funnels through here and leaves as one immutable
     * {@link PlaybackSnapshot} with a monotonic `seq`. The queue itself is
     * attached only when its content identity (`queueId`) changed since the
     * last publish (the broadcast diet); consumers keep their cached array
     * otherwise. A publish that repeats the previous one is dropped: the
     * provider's `start` re-enters 'playing' for every auto-advanced sentence,
     * and each publish costs a structured clone, a cross-thread round trip and
     * a store write. Errors and download progress are events, never dropped.
     */
    private publishSnapshot(opts: {
        activeCfi?: string | null;
        error?: PlaybackError | null;
        download?: DownloadInfo | null;
    } = {}) {
        const queueId = this.stateManager.queueId;
        const includeQueue = queueId !== this.lastPublishedQueueId;
        const index = this.stateManager.currentIndex;
        const sectionIndex = this.stateManager.currentSectionIndex;
        const activeCfi = opts.activeCfi !== undefined
            ? opts.activeCfi
            : (this.stateManager.getCurrentItem()?.cfi || null);

        const last = this.lastPublished;
        if (last && !includeQueue
            && !opts.error && !opts.download && !last.error && !last.download
            && last.status === this.status
            && last.index === index
            && last.sectionIndex === sectionIndex
            && last.activeCfi === activeCfi
            && last.providerFellBack === this.providerFellBack) {
            return;
        }
        this.lastPublishedQueueId = queueId;

        const snapshot: PlaybackSnapshot = {
            seq: ++this.seq,
            status: this.status,
            queueId,
            ...(includeQueue ? { queue: this.stateManager.queue } : {}),
            index,
            sectionIndex,
            activeCfi,
            providerFellBack: this.providerFellBack,
            error: opts.error ?? null,
            download: opts.download ?? null,
        };
        this.lastPublished = snapshot;
        this.listeners.forEach(l => l(snapshot));
    }

    /** The latest playback state as a full snapshot (queue always attached). */
    public snapshot(): PlaybackSnapshot {
        return {
            seq: this.seq,
            status: this.status,
            queueId: this.stateManager.queueId,
            queue: this.stateManager.queue,
            index: this.stateManager.currentIndex,
            sectionIndex: this.stateManager.currentSectionIndex,
            activeCfi: this.stateManager.getCurrentItem()?.cfi || null,
            providerFellBack: this.providerFellBack,
            error: null,
            download: null,
        };
    }

    subscribe(listener: SnapshotListener): () => void {
        let isSubscribed = true;
        this.listeners.push(listener);
        // Replay the current state on the next tick (full snapshot incl. queue;
        // state is read at fire time).
        setTimeout(() => {
            if (isSubscribed) {
                listener(this.snapshot());
            }
        }, 0);
        return () => {
            isSubscribed = false;
            this.listeners = this.listeners.filter(l => l !== listener);
        };
    }

    private notifyError(message: string, code: string = 'TTS_PLAYBACK_ERROR') {
        this.publishSnapshot({ error: { code, message } });
    }

    private notifyDownloadProgress(voiceId: string, percent: number, status: string) {
        this.publishSnapshot({ download: { voiceId, percent, status } });
    }

    // --- Diagnostics (served over the engine handle so the UI reads the
    // ENGINE-side flight recorder — in production, the worker's instance) ---

    async exportDiagnostics(): Promise<FlightRecorderExport> {
        return flightRecorder.exportForHandle();
    }

    triggerDiagnosticsSnapshot(trigger: string, note: string = ''): Promise<string | null> {
        return flightRecorder.snapshot(trigger, note);
    }

    /** Persist queue content NOW (deduped on queueId; reset/empty never persists). */
    private persistQueueNow(): void {
        if (!this.queueBookId) return;
        const queue = this.stateManager.queue;
        if (queue.length === 0) return;
        if (this.stateManager.queueId === this.lastPersistedQueueId) return;
        this.lastPersistedQueueId = this.stateManager.queueId;
        this.ctx.session.persistQueue(this.queueBookId, queue);
    }

    /**
     * @param request.readerAsked The reader is on this section and wants it
     *   ready to play: name the section, but do not move the reader.
     * @param request.startAtEnd Start at the last item (rewinding into a section).
     */
    private async loadSectionInternal(
        sectionIndex: number,
        autoPlay: boolean,
        { sectionTitle, readerAsked = false, startAtEnd = false, inPlace = false, resumeAt }: {
            sectionTitle?: string;
            readerAsked?: boolean;
            startAtEnd?: boolean;
            /** The loaded section is being rebuilt: a paused or finished book stays that way. */
            inPlace?: boolean;
            /** Raw source sentence to start on. */
            resumeAt?: number;
        } = {},
    ): Promise<boolean> {
        if (!this.currentBookId || sectionIndex < 0 || sectionIndex >= this.playlist.length) return false;

        // Clear dragnet state on navigation to prevent capturing previous section context
        this.dragnet.clear('loadSection');
        this.dragnet.forgetLeap();
        this.analysis.reset();

        const section = this.playlist[sectionIndex];
        const bookId = this.currentBookId;
        // Captured before the load below stops the session.
        const leftPausedAt =
            !autoPlay && this.status === 'paused' && this.stateManager.currentSectionIndex !== sectionIndex
                ? { section: this.stateManager.currentSectionIndex, index: this.stateManager.currentIndex }
                : null;

        // --- Host orchestration of the PURE SectionQueueBuilder: fetch content,
        // resolve the title, build — then the HOST writes the reader UI. The
        // builder never touches ports.
        let newQueue: TTSQueueItem[] | null = null;
        let content: SectionContent | null = null;
        try {
            // Independent reads (one IndexedDB, two host round-trips) overlap:
            // the listener hears their total as the gap between chapters.
            const [ttsContent, bookMetadata, biblePref] = await Promise.all([
                this.ctx.content.getTTSPreparation(bookId, section.sectionId),
                this.ctx.book.getMetadata(bookId),
                this.ctx.lexicon.getBibleLexiconPreference(bookId),
            ]);
            content = {
                sentences: ttsContent?.sentences || [],
                citationMarkers: ttsContent?.citationMarkers || [],
            };

            // The book store's language (the one the reader can change), not the
            // import-time manifest's; normalized because profiles are keyed 'en'/'zh'.
            const language = this.bookLanguage(bookId);
            // A zh tag's region/script still breaks Simplified/Traditional ties.
            const tag = this.ctx.book.getBookLanguage(bookId);
            const queueLanguage = language === 'zh' && tag.startsWith('zh') ? tag : language;

            const title = await resolveSectionTitle(
                { contentAnalysis: this.ctx.contentAnalysis, content: this.ctx.content },
                { bookId, sectionId: section.sectionId, metadata: bookMetadata, spineTitle: sectionTitle || section.title },
            );

            const settings = this.ctx.config.getSettings();
            const includeBible = resolveBiblePreference(biblePref, settings.isBibleLexiconEnabled);

            const built = buildSectionQueue(content.sentences, {
                abbreviations: await this.abbreviations.merge(settings.customAbbreviations, includeBible),
                alwaysMerge: settings.alwaysMerge,
                sentenceStarters: settings.sentenceStarters,
                minSentenceLength: settings.profiles[language]?.minSentenceLength
                    ?? this.ctx.config.getDefaultMinSentenceLength(language),
                language: queueLanguage,
                sanitize: settings.sanitizationEnabled,
            }, {
                sectionTitle: title,
                sectionIndex,
                prerollEnabled: this.prerollEnabled,
                speed: this.speed,
                characterCount: section.characterCount,
            });
            // Another book was opened during the reads above: anything written from
            // here on would be saved as that book's queue and position.
            if (this.currentBookId !== bookId) return false;
            newQueue = await this.skipKnownNotes(built.queue, bookId, section.sectionId, content);
            if (this.currentBookId !== bookId) return false;

            // Sync the Reader UI (CompassPill stays accurate during auto-advance).
            // The HOST write — the builder never touches UI ports.
            if (readerAsked) {
                this.ctx.readerUI.setSectionTitle(built.title, section.sectionId);
            } else {
                this.ctx.readerUI.setCurrentSection(built.title, section.sectionId);
            }
        } catch (e) {
            logger.error("Failed to load section content", e);
            newQueue = null;
        }

        flightRecorder.record('APS', 'loadSectionInternal', {
            sectionIndex,
            sectionId: section.sectionId,
            queueLen: newQueue?.length || 0,
            autoPlay
        });

        if (newQueue && newQueue.length > 0) {
            if (autoPlay) {
                this.providerManager.stop();
                // Detached persistence (see pause()): never let the session-state
                // IndexedDB write wedge cross-section navigation on WebKit.
                void this.savePlaybackState('stopped').catch(() => {});
                // As in stopInternal: the stop above ended any voice preview.
                this.isPreviewing = false;
                this.setStatus('loading');
            } else if (inPlace) {
                this.providerManager.stop();
            } else {
                await this.stopInternal();
                if (this.currentBookId !== bookId) return false;
            }

            if (leftPausedAt && leftPausedAt.section >= 0 && leftPausedAt.index > 0) {
                this.pausedPositions.set(leftPausedAt.section, leftPausedAt.index);
            }
            const remembered = autoPlay ? undefined : this.pausedPositions.get(sectionIndex);
            this.pausedPositions.delete(sectionIndex);
            const resumeIndex = resumeAt === undefined
                ? -1
                : newQueue.findIndex((item) => item.sourceIndices?.includes(resumeAt));
            const read = newQueue.map((item, i) => (item.isSkipped ? -1 : i)).filter(i => i !== -1);
            let startIndex = remembered !== undefined && remembered < newQueue.length ? remembered : read[0] ?? 0;
            if (resumeIndex !== -1) startIndex = resumeIndex;
            if (startAtEnd) startIndex = read.at(-1) ?? newQueue.length - 1;

            this.stateManager.setQueue(newQueue, startIndex, sectionIndex);
            // Automatic persist and notify (the state-manager subscription).

            if (autoPlay) {
                await this.playInternal();
                if (this.currentBookId !== bookId) return false;
            }

            this.analysis.applyCachedAnalysis(bookId, section.sectionId, content ?? undefined);
            // ONE analysis trigger, carrying {sentences, citationMarkers} TOGETHER.
            void this.analysisDriver.triggerAnalysis(
                bookId,
                section.sectionId,
                content ?? undefined,
                this.analysis.maskCallback(bookId, sectionIndex, section.sectionId),
                this.analysis.adaptationsCallback(bookId, sectionIndex)
            );
            void this.analysisDriver.prewarmNextSection(bookId, sectionIndex, this.playlist);
            return true;
        }

        return false;
    }

    /** Rebuild the loaded queue for the book's new language, on the sentence it was at. */
    private async resegmentInternal(): Promise<void> {
        // A preview reports 'playing' too, but there is no sentence to restart.
        if (this.isPreviewing) return;
        const wasPlaying = this.status === 'playing' || this.status === 'loading';
        const resumeAt = this.stateManager.getCurrentItem()?.sourceIndices?.[0];
        const sectionIndex = this.stateManager.currentSectionIndex;
        if (this.stateManager.queue.length > 0 && sectionIndex >= 0 && sectionIndex < this.playlist.length) {
            if (await this.loadSectionInternal(sectionIndex, wasPlaying, { inPlace: true, resumeAt })) return;
        }
        if (wasPlaying) await this.playInternal(true);
    }

    /**
     * Mark the sentences an EARLIER analysis found to be notes. Later verdicts
     * reach the live queue through the {@link AnalysisApplier}; one already known
     * has to count before playback picks the sentence to start from.
     */
    private async skipKnownNotes(
        queue: TTSQueueItem[], bookId: string, sectionId: string, content: SectionContent,
    ): Promise<TTSQueueItem[]> {
        const { isEnabled, isContentAnalysisEnabled, contentFilterSkipTypes } = this.ctx.genAI.getSettings();
        if (!isEnabled || !isContentAnalysisEnabled || !contentFilterSkipTypes?.length) return queue;
        // Without a finished verdict this would wait for the model.
        if (this.ctx.contentAnalysis.getAnalysis(bookId, sectionId)?.status !== 'success') return queue;
        const mask = await this.analysisDriver.detectContentSkipMask(bookId, sectionId, contentFilterSkipTypes, content);
        if (!mask?.size) return queue;
        return queue.map(item => (item.sourceIndices?.length && item.sourceIndices.every(i => mask.has(i))
            ? { ...item, isSkipped: true }
            : item));
    }

    private async advanceToNextChapter(): Promise<boolean> {
        if (!this.currentBookId || this.playlist.length === 0) return false;

        const bookId = this.currentBookId;
        let nextSectionIndex = this.stateManager.currentSectionIndex + 1;
        if (this.stateManager.currentSectionIndex === -1) nextSectionIndex = 0;

        while (this.currentBookId === bookId && nextSectionIndex < this.playlist.length) {
            flightRecorder.record('APS', 'playNext.advance', {
                fromSection: this.stateManager.currentSectionIndex,
                toSection: nextSectionIndex
            });
            const loaded = await this.loadSectionInternal(nextSectionIndex, true);
            if (loaded) return true;
            nextSectionIndex++;
        }
        return false;
    }

    private async retreatToPreviousChapter(): Promise<boolean> {
        if (!this.currentBookId || this.playlist.length === 0) return false;

        const bookId = this.currentBookId;
        let prevSectionIndex = this.stateManager.currentSectionIndex - 1;

        while (this.currentBookId === bookId && prevSectionIndex >= 0) {
            // Autoplay hops inside the live session; loading without it would stop
            // the media session, which can end background playback on Android.
            const loaded = await this.loadSectionInternal(prevSectionIndex, true, { startAtEnd: true });
            if (loaded) return true;
            prevSectionIndex--;
        }
        return false;
    }

    private async savePlaybackState(status: TTSStatus) {
        if (!this.queueBookId) return;

        // updatePlaybackPosition in Yjs
        const currentItem = this.stateManager.getCurrentItem();
        const lastPlayedCfi = (currentItem && currentItem.cfi) ? currentItem.cfi : undefined;

        if (lastPlayedCfi) {
            this.ctx.readingState.updatePlaybackPosition(this.queueBookId, lastPlayedCfi);
        }

        // Persist the pause timestamp through the SessionStore port (callers
        // detach this promise — the WebKit policy on the port).
        const isPaused = status === 'paused';
        await this.ctx.session.persistPauseTime(this.queueBookId, isPaused ? Date.now() : null);
    }
}
