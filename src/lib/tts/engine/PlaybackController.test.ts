/**
 * PlaybackController unit suite — fake-driven, ZERO vi.mock (banned in the
 * engine dir): FakeEngineContext + FakePlaybackBackend + a recorded platform fake.
 *
 * Carries the named regression blocks absorbed from per-bug files:
 *  - AudioPlayerService.test.ts      → describe('regression: AudioPlayerService.test')
 *  - AudioPlayerService_LanguageSync → describe('regression: AudioPlayerService_LanguageSync')
 *  - AudioPlayerService_StateProtection → describe('regression: AudioPlayerService_StateProtection')
 * plus the session-persistence dedupe block.
 */
import { describe, it, expect, vi } from 'vitest';
import { PlaybackController } from './PlaybackController';
import { SEEK_SETTLE_MS } from './SeekCoalescer';
import { FakeEngineContext } from './FakeEngineContext';
import { FakePlaybackBackend } from './FakePlaybackBackend';
import { lexiconApplier } from '../LexiconApplier';
import type { MediaPlatformFactory, PlatformEvents } from '../PlatformIntegration';

function makePlatform() {
    let events: PlatformEvents | null = null;
    const playbackStates: string[] = [];
    const platform = {
        setBackgroundAudioMode: vi.fn(),
        getBackgroundAudioMode: vi.fn(() => 'off' as const),
        setBackgroundVolume: vi.fn(),
        updatePlaybackState: vi.fn((s: string) => { playbackStates.push(s); }),
        updateMetadata: vi.fn(),
        setPositionState: vi.fn(),
        stop: vi.fn().mockResolvedValue(undefined),
    };
    const factory: MediaPlatformFactory = (ev) => {
        events = ev;
        return platform;
    };
    return { factory, platform, playbackStates, getEvents: () => events };
}

function makeEngine(ctx = new FakeEngineContext()) {
    // The content pipeline reads the settings profiles during loadSection.
    if (!ctx.ttsSettings.profiles) {
        ctx.ttsSettings = {
            customAbbreviations: [],
            alwaysMerge: [],
            sentenceStarters: [],
            isBibleLexiconEnabled: false,
            profiles: { en: { voiceId: null, rate: 1.0, minSentenceLength: 0 } },
        };
    }
    const backendRef = FakePlaybackBackend.factory();
    const plat = makePlatform();
    const svc = PlaybackController.createWithContext(ctx, backendRef.factory, plat.factory);
    return { svc, ctx, backend: backendRef.get()!, ...plat };
}

/** Run a private status/queue mutation INSIDE the sequencer (C4 dev-assert). */
const sequenced = (svc: PlaybackController, fn: () => void) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (svc as any).taskSequencer.enqueue('test.sequenced', async () => fn()) as Promise<void>;

describe('PlaybackController', () => {
    it('wires ALL media-platform handlers (play/pause/stop/prev/next/seek/seekTo)', () => {
        const { getEvents } = makeEngine();
        const events = getEvents()!;
        // The seekto lock-screen handler regression (MediaSession suite) at the
        // engine level: the controller hands the platform every callback.
        for (const key of ['onPlay', 'onPause', 'onStop', 'onPrev', 'onNext', 'onSeek', 'onSeekTo'] as const) {
            expect(typeof events[key]).toBe('function');
        }
    });

    describe('regression: AudioPlayerService.test', () => {
        it('notifies listeners on subscribe with the stopped snapshot', async () => {
            const { svc } = makeEngine();
            const snap = await new Promise<{ status: string; error: unknown }>((resolve) => {
                svc.subscribe((s) => resolve({ status: s.status, error: s.error }));
            });
            expect(snap.status).toBe('stopped');
            expect(snap.error).toBeNull();
        });

        it('includes the chapter title in queue items including the preroll', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = [{ sectionId: 'sec1', title: 'Chapter 1', characterCount: 100 }];
            ctx.ttsContent['book1/sec1'] = { sentences: [{ text: 'Sentence sec1', cfi: 'cfi_sec1' }] };
            const { svc } = makeEngine(ctx);

            svc.setPrerollEnabled(true);
            void svc.setBookId('book1');
            await svc.loadSection(0, false);

            const queue = svc.getQueue();
            expect(queue.length).toBeGreaterThan(0);
            expect(queue[0].isPreroll).toBe(true);
            expect(queue[0].title).toBe('Chapter 1');
            expect(queue[1].text).toBe('Sentence sec1');
        });

        it('generates a preroll for empty chapters', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = [{ sectionId: 'sec-empty', title: 'Empty', characterCount: 0 }];
            ctx.ttsContent['book1/sec-empty'] = { sentences: [] };
            const { svc } = makeEngine(ctx);

            void svc.setBookId('book1');
            await svc.loadSection(0, false);

            const queue = svc.getQueue();
            expect(queue.length).toBe(1);
            expect(queue[0].isPreroll).toBe(true);
        });

        it('transitions to completed when the queue finishes, broadcasting a null CFI', async () => {
            const { svc, backend } = makeEngine();
            const statuses: string[] = [];
            const cfis: Array<string | null> = [];
            svc.subscribe((s) => { statuses.push(s.status); cfis.push(s.activeCfi); });

            await svc.setQueue([{ text: '1', cfi: '1' }]);
            await svc.play();
            backend.fireEnd();
            await vi.waitFor(() => expect(statuses).toContain('completed'));
            expect(cfis[statuses.indexOf('completed')]).toBeNull();
        });

        it('keeps pushing platform playback state on completed (background audio stays engaged)', async () => {
            const { svc, playbackStates } = makeEngine();
            await sequenced(svc, () => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (svc as any).setStatus('playing');
            });
            await sequenced(svc, () => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (svc as any).setStatus('completed');
            });
            expect(playbackStates).toEqual(['playing', 'completed']);
        });

        it('stops playback and resets state on book switch before queued work for the new book runs', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = [];
            ctx.sections['book2'] = [];
            const { svc, backend } = makeEngine(ctx);

            void svc.setBookId('book1');
            await svc.setQueue([{ text: 'Book 1', cfi: 'cfi1' }]);
            await svc.play();
            backend.fireStart();
            await vi.waitFor(() => expect(svc.snapshot().status).toBe('playing'));

            // The context switch is synchronous; the reset is the FIRST task.
            const switched = svc.setBookId('book2');
            await switched;

            expect(svc.snapshot().status).toBe('stopped');
            expect(svc.getQueue().length).toBe(0);
        });
    });

    describe('regression: a Chinese book is queued under the zh profile', () => {
        const sentences = [
            { text: '今天天气很好。', cfi: 'cfi_a' },
            { text: '我们去公园玩。', cfi: 'cfi_b' },
        ];

        it.each(['zh', 'zh-CN', 'zh-TW', 'zho', 'chi'])(
            'keeps short Chinese sentences apart when the book language is %s',
            async (language) => {
                const ctx = new FakeEngineContext();
                ctx.ttsSettings = {
                    customAbbreviations: [],
                    alwaysMerge: [],
                    sentenceStarters: [],
                    isBibleLexiconEnabled: false,
                    profiles: { zh: { voiceId: null, rate: 1.0, minSentenceLength: 6 } },
                };
                // The reader's choice; the import-time manifest says nothing.
                ctx.bookLanguages['book1'] = language;
                ctx.sections['book1'] = [{ sectionId: 'sec1', title: '第一章', characterCount: 14 }];
                ctx.ttsContent['book1/sec1'] = { sentences };
                const { svc } = makeEngine(ctx);

                svc.setPrerollEnabled(false);
                void svc.setBookId('book1');
                await svc.loadSection(0, false);

                expect(svc.getQueue().map((item) => item.text)).toEqual(sentences.map((s) => s.text));
            },
        );
    });

    describe('regression: the zh region tag still settles an ambiguous script', () => {
        it('announces a zh-CN chapter in Simplified when its text cannot tell', async () => {
            const ctx = new FakeEngineContext();
            ctx.bookLanguages['book1'] = 'zh-CN';
            ctx.sections['book1'] = [{ sectionId: 'sec1', title: '第一章', characterCount: 300 }];
            ctx.ttsContent['book1/sec1'] = { sentences: [{ text: '天地玄黄。', cfi: 'cfi_a' }] };
            const { svc } = makeEngine(ctx);

            svc.setPrerollEnabled(true);
            void svc.setBookId('book1');
            await svc.loadSection(0, false);

            expect(svc.getQueue()[0].text).toContain('预计');
        });
    });

    describe('regression: changing the book language re-segments the loaded section', () => {
        const sentences = [
            { text: '今天天气很好。', cfi: 'cfi_a' },
            { text: '我们去公园玩。', cfi: 'cfi_b' },
        ];

        async function loadUnderEnglish() {
            const ctx = new FakeEngineContext();
            ctx.ttsSettings = {
                customAbbreviations: [],
                alwaysMerge: [],
                sentenceStarters: [],
                isBibleLexiconEnabled: false,
                profiles: {
                    en: { voiceId: null, rate: 1.0, minSentenceLength: 36 },
                    zh: { voiceId: null, rate: 1.0, minSentenceLength: 6 },
                },
            };
            ctx.bookLanguages['book1'] = 'en';
            ctx.sections['book1'] = [{ sectionId: 'sec1', title: '第一章', characterCount: 14 }];
            ctx.ttsContent['book1/sec1'] = { sentences };
            const engine = makeEngine(ctx);
            engine.svc.setPrerollEnabled(false);
            void engine.svc.setBookId('book1');
            await engine.svc.loadSection(0, false);
            expect(engine.svc.getQueue()).toHaveLength(1);
            return engine;
        }

        it('rebuilds the queue while stopped', async () => {
            const { svc, ctx } = await loadUnderEnglish();

            ctx.bookLanguages['book1'] = 'zh-CN';
            ctx.emitBookChange();

            await vi.waitFor(() =>
                expect(svc.getQueue().map((item) => item.text)).toEqual(sentences.map((s) => s.text)));
        });

        it('rebuilds the queue and keeps playing', async () => {
            const { svc, ctx, backend } = await loadUnderEnglish();
            await svc.play();
            await vi.waitFor(() => expect(backend.played.length).toBe(1));

            ctx.bookLanguages['book1'] = 'zh';
            ctx.emitBookChange();

            await vi.waitFor(() => expect(backend.played.at(-1)?.text).toBe(sentences[0].text));
            expect(svc.getQueue()).toHaveLength(2);
        });
    });

    describe('regression: an audio bookmark over Chinese sentences has no stray space', () => {
        it.each([
            ['今天天气很好。', '我们去公园玩。', '今天天气很好。我们去公园玩。'],
            ['他说：“走吧。”', '“好。”', '他说：“走吧。”“好。”'],
            ['第一章', '开始', '第一章开始'],
            ['It rained.', 'We left.', 'It rained. We left.'],
            ['He said “go.”', '“Fine.”', 'He said “go.” “Fine.”'],
        ])('captures %s + %s', async (first, second, expected) => {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = [];
            const { svc } = makeEngine(ctx);
            void svc.setBookId('book1');
            await svc.setQueue([
                { text: first, cfi: 'epubcfi(/6/2!/4/2/1:0)' },
                { text: second, cfi: 'epubcfi(/6/2!/4/4/1:0)' },
            ], 1);

            await svc.captureBookmark();

            expect(ctx.addedAnnotations.map((a) => a.text)).toEqual([expected]);
        });
    });

    describe('regression: late provider events after pause/stop', () => {
        // A provider event that was already in flight when the user (or an
        // interruption) paused must not undo the pause. Native TTS "pause" is a
        // stop, so the engine can still receive the stopped utterance's start/end.
        it('ignores a provider start that arrives after a pause', async () => {
            const { svc, backend } = makeEngine();
            await svc.setQueue([{ text: 'One', cfi: '1' }, { text: 'Two', cfi: '2' }]);
            await svc.play();
            backend.fireStart();
            await vi.waitFor(() => expect(svc.snapshot().status).toBe('playing'));

            await svc.pause();
            backend.fireStart();
            await sequenced(svc, () => {});

            expect(svc.snapshot().status).toBe('paused');
        });

        it('ignores a provider end that arrives after a pause (no advance, no auto-resume)', async () => {
            const { svc, backend } = makeEngine();
            await svc.setQueue([{ text: 'One', cfi: '1' }, { text: 'Two', cfi: '2' }]);
            await svc.play();
            backend.fireStart();
            await vi.waitFor(() => expect(svc.snapshot().status).toBe('playing'));
            const playedBefore = backend.played.length;

            await svc.pause();
            backend.fireEnd();
            await sequenced(svc, () => {});

            expect(svc.snapshot().status).toBe('paused');
            expect(svc.getQueue().length).toBe(2);
            expect(svc.snapshot().index).toBe(0);
            expect(backend.played.length).toBe(playedBefore);
        });

        it('a stop during a voice preview does not cut the next real playback short', async () => {
            const { svc, backend } = makeEngine();
            await svc.preview('Preview text');
            await svc.stop();

            await svc.setQueue([{ text: 'One', cfi: '1' }, { text: 'Two', cfi: '2' }]);
            await svc.play();
            backend.fireStart();
            backend.fireEnd();

            // The finished first sentence advances to the second instead of being
            // treated as the end of the (long-gone) preview.
            await vi.waitFor(() => expect(svc.snapshot().index).toBe(1));
            expect(svc.snapshot().status).not.toBe('stopped');
        });
    });

    describe('regression: jumpTo while playing stays in the session', () => {
        // The 'tts-active' shortcut scope is live only while playing|paused. A
        // jump that flashed 'stopped' handed a quick second ArrowRight to the
        // reader's page turn, so the sentence skip was lost.
        it('never publishes a non-playing status and both quick jumps land', async () => {
            const { svc, backend } = makeEngine();
            await svc.setQueue([
                { text: 'One', cfi: '1' }, { text: 'Two', cfi: '2' }, { text: 'Three', cfi: '3' },
            ]);
            await svc.play();
            backend.fireStart();
            await vi.waitFor(() => expect(svc.snapshot().status).toBe('playing'));

            const statuses: string[] = [];
            const unsubscribe = svc.subscribe((s) => { statuses.push(s.status); });
            void svc.jumpTo(1);
            await svc.jumpTo(2);
            unsubscribe();

            expect(statuses.filter((s) => s !== 'playing')).toEqual([]);
            expect(svc.snapshot().index).toBe(2);
            expect(backend.played.at(-1)!.text).toBe('Three');
        });
    });

    describe('regression: a paused position survives browsing to another chapter and back', () => {
        it('reloads the chapter at the sentence it was paused on, not sentence 1', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = [
                { sectionId: 's0', title: 'One', characterCount: 100 },
                { sectionId: 's1', title: 'Two', characterCount: 100 },
            ];
            const sentences = (id: string) => [0, 1, 2, 3].map((i) => ({ text: `${id} sentence ${i}.`, cfi: `${id}-${i}` }));
            ctx.ttsContent['book1/s0'] = { sentences: sentences('s0') };
            ctx.ttsContent['book1/s1'] = { sentences: sentences('s1') };
            const { svc } = makeEngine(ctx);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const index = () => (svc as any).stateManager.currentIndex as number;

            void svc.setBookId('book1');
            await svc.loadSection(0, false);
            await svc.jumpTo(2);
            await svc.pause();
            expect(index()).toBe(2);

            // What the idle queue sync does when the reader turns to the next
            // chapter and back while audio is paused.
            await svc.loadSectionBySectionId('s1', false);
            expect(index()).toBe(0);
            await svc.loadSectionBySectionId('s0', false);

            expect(svc.getQueue()[index()].cfi).toBe('s0-2');
        });
    });

    describe('regression: a restored queue index from another device is kept in range', () => {
        it('starts at the first item instead of pointing past the end of the local queue', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = [];
            ctx.sessions['book1'] = {
                bookId: 'book1',
                playbackQueue: [{ text: 'Local one.', cfi: 'a' }, { text: 'Local two.', cfi: 'b' }],
                updatedAt: 1,
            } as never;
            // Another device is far ahead; this device has no progress of its own.
            ctx.progress['book1'] = { currentQueueIndex: 250, currentSectionIndex: 30 } as never;
            const { svc } = makeEngine(ctx);

            await svc.setBookId('book1');
            await vi.waitFor(() => expect(svc.getQueue()).toHaveLength(2));

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            expect((svc as any).stateManager.currentIndex).toBe(0);
        });
    });

    describe('session persistence (the SessionStore single owner; moved from QueueModel.test)', () => {
        it('persists queue content once per queueId; index moves do not re-save; masks do', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = [];
            const { svc } = makeEngine(ctx);
            void svc.setBookId('book1');

            const items = [
                { text: 'Hello', cfi: '1', sourceIndices: [0] },
                { text: 'World', cfi: '2', sourceIndices: [1] },
            ];
            await svc.setQueue(items, 0);
            expect(ctx.persistedQueues.length).toBe(1);
            expect(ctx.persistedQueues[0].bookId).toBe('book1');

            // Index-only moves keep the same queueId — no re-save.
            await sequenced(svc, () => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (svc as any).stateManager.next();
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (svc as any).stateManager.jumpTo(0);
            });
            expect(ctx.persistedQueues.length).toBe(1);

            // A content change (mask) stamps a new queueId — saved again, with
            // the masked flag included.
            await sequenced(svc, () => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (svc as any).stateManager.applySkippedMask(new Set([1]));
            });
            expect(ctx.persistedQueues.length).toBe(2);
            expect(ctx.persistedQueues[1].queue[1].isSkipped).toBe(true);
        });

        it('does not persist without a bookId, and a book-switch reset never clobbers the session with an empty queue', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = [];
            ctx.sections['book2'] = [];
            const { svc } = makeEngine(ctx);

            // No book → no writes.
            await svc.setQueue([{ text: 'Hello', cfi: '1' }]);
            expect(ctx.persistedQueues.length).toBe(0);

            void svc.setBookId('book1');
            await svc.setQueue([{ text: 'Hello', cfi: '1' }, { text: 'B', cfi: '2' }]);
            expect(ctx.persistedQueues.length).toBe(1);

            // The reset broadcast (empty queue, fresh queueId) must not write.
            await svc.setBookId('book2');
            expect(ctx.persistedQueues.length).toBe(1);
        });

        it('persists the pause timestamp on pause and clears it on stop (detached writes)', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = [];
            const { svc, backend } = makeEngine(ctx);
            void svc.setBookId('book1');
            await svc.setQueue([{ text: 'Hello', cfi: '1' }]);
            await svc.play();
            backend.fireStart();

            await svc.pause();
            await vi.waitFor(() => expect(ctx.persistedPauseTimes.length).toBeGreaterThan(0));
            expect(ctx.persistedPauseTimes.at(-1)).toEqual(
                { bookId: 'book1', lastPauseTime: expect.any(Number) });

            await svc.stop();
            await vi.waitFor(() =>
                expect(ctx.persistedPauseTimes.at(-1)).toEqual({ bookId: 'book1', lastPauseTime: null }));
        });
    });

    describe('regression: AudioPlayerService_LanguageSync', () => {
        it('proactively syncs TTS language and clears the lexicon cache on setBookId', async () => {
            const ctx = new FakeEngineContext();
            ctx.activeLanguage = 'en';
            ctx.bookLanguages['book-zh'] = 'zh';
            ctx.sections['book-zh'] = [];
            const { svc } = makeEngine(ctx);

            // Simulate previous playback state holding compiled rules.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (svc as any).activeLexicon = { rules: [{ target: 'test', replacement: 'replaced' }], version: 0 };

            await svc.setBookId('book-zh');

            expect(ctx.activeLanguage).toBe('zh');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            expect((svc as any).activeLexicon).toBeNull();
        });

        it('a mid-playback lexicon edit takes effect on the next sentence (5c-PR3, S15)', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = [];
            const { svc, backend } = makeEngine(ctx);
            void svc.setBookId('book1');
            await svc.setQueue([
                { text: 'cat one.', cfi: '1' },
                { text: 'cat two.', cfi: '2' },
            ]);

            // No rules yet: the first sentence plays verbatim.
            await svc.play();
            await vi.waitFor(() => expect(backend.played.length).toBe(1));
            expect(backend.played[0].text).toBe('cat one.');

            // User edits the lexicon mid-playback: the invalidation stream fires,
            // the engine drops its CompiledLexicon handle, and the NEXT sentence
            // is fetched with the new rules applied.
            ctx.lexiconRules = [{ id: '1', original: 'cat', replacement: 'feline', created: 0 } as never];
            ctx.emitLexiconChange();

            backend.fireEnd(); // advance to the second sentence
            await vi.waitFor(() => expect(backend.played.length).toBe(2));
            expect(backend.played[1].text).toBe('feline two.');
        });

        it('re-syncs when the current book’s language changes after the fact (Yjs metadata edit)', async () => {
            const ctx = new FakeEngineContext();
            ctx.activeLanguage = 'en';
            ctx.bookLanguages['book-en'] = 'en';
            ctx.sections['book-en'] = [];
            const { svc } = makeEngine(ctx);
            await svc.setBookId('book-en');
            expect(ctx.activeLanguage).toBe('en');

            ctx.bookLanguages['book-en'] = 'fr';
            ctx.emitBookChange();

            await vi.waitFor(() => expect(ctx.activeLanguage).toBe('fr'));
        });
    });

    describe('regression: AudioPlayerService_StateProtection', () => {
        it('does NOT write reading progress while the section index is -1 (reset state)', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book-1'] = [];
            const { svc } = makeEngine(ctx);

            const done = svc.setBookId('book-1');
            await done;
            await new Promise((r) => setTimeout(r, 10));

            expect(ctx.ttsProgressWrites.length).toBe(0);
        });

        it('writes reading progress once the section index is valid', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book-1'] = [];
            const { svc } = makeEngine(ctx);
            await svc.setBookId('book-1');

            await sequenced(svc, () => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (svc as any).stateManager.setQueue([{ text: 'test', cfi: 'cfi1', isSkipped: false }], 0, 5);
            });

            expect(ctx.ttsProgressWrites.at(-1)).toEqual({ bookId: 'book-1', queueIndex: 0, sectionIndex: 5 });
        });
    });

    describe('diagnostics over the engine surface (S9)', () => {
        it('exportDiagnostics serves the engine-side flight recorder buffer + stats', async () => {
            const { svc } = makeEngine();
            await svc.setQueue([{ text: 'x', cfi: '1' }]); // records engine events
            const exported = await svc.exportDiagnostics();
            expect(exported.stats.capacity).toBeGreaterThan(0);
            expect(exported.stats.eventCount).toBeGreaterThan(0);
            expect(exported.events.length).toBe(exported.stats.eventCount);
            expect(exported.events.some((e) => e.src === 'TSQ')).toBe(true);
        });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Scrubber seek. A drag on the OS media controls (Chrome's Global Media
    // Controls / lock screen) surfaces as pause → seekto(×N) → play. Two
    // regressions are pinned here:
    //   1) every seekto re-derived the index + rebuilt metadata + RE-SYNTHESIZED,
    //      so the drag felt laggy. The burst must coalesce into ONE commit.
    //   2) the pause→play bracketing the drag tripped the 5s "Dragnet"
    //      audio-bookmark gesture. A scrub must DISARM it.
    // ─────────────────────────────────────────────────────────────────────────
    describe('scrubber seek (coalescing + dragnet)', () => {
        // 30-char sentences: charsPerSecond=15 → prefixSums [0,30,60,90,120], so
        // t=3→idx1, t=5→idx2, t=7→idx3 (each tick would change the index).
        const FOUR = [
            { text: 'A'.repeat(30), cfi: 'epubcfi(/6/4!/4/2/1:0)' },
            { text: 'B'.repeat(30), cfi: 'epubcfi(/6/4!/4/2/1:50)' },
            { text: 'C'.repeat(30), cfi: 'epubcfi(/6/4!/4/2/1:100)' },
            { text: 'D'.repeat(30), cfi: 'epubcfi(/6/4!/4/2/1:150)' },
        ];

        async function startPlaying(ctx = new FakeEngineContext()) {
            ctx.sections['bk'] = [];
            const eng = makeEngine(ctx);
            void eng.svc.setBookId('bk');
            await eng.svc.setQueue(FOUR, 0);
            await eng.svc.play();
            await vi.waitFor(() => expect(eng.backend.played.length).toBe(1));
            eng.backend.fireStart();
            await vi.waitFor(() => expect(eng.svc.snapshot().status).toBe('playing'));
            return eng;
        }

        it('coalesces a burst of seekto ticks into ONE re-synthesis when the drag settles', async () => {
            const { svc, backend } = await startPlaying();

            svc.seekTo(3);
            svc.seekTo(5);
            svc.seekTo(7); // only this last target survives the coalescing

            // The drag settles onto the LAST target (index 3) with a single play.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await vi.waitFor(() => expect((svc as any).stateManager.currentIndex).toBe(3));
            // Let any stray per-tick synthesis surface, then assert there was none.
            await new Promise((r) => setTimeout(r, 60));
            expect(backend.played.length).toBe(2); // 1 initial + 1 settled commit (NOT 4)
            expect(backend.played.at(-1)!.text).toBe('D'.repeat(30));
        });

        it('a scrub (pause → seekto → play) does NOT capture an audio-bookmark', async () => {
            const ctx = new FakeEngineContext();
            const { svc, backend } = await startPlaying(ctx);

            svc.pause(); // arms the Dragnet (pause→play within 5s)
            await vi.waitFor(() => expect(svc.snapshot().status).toBe('paused'));
            svc.seekTo(7); // the scrub: must DISARM the gesture
            await svc.play();

            // Give the (suppressed) capture path time to run.
            await new Promise((r) => setTimeout(r, 60));
            expect(ctx.addedAnnotations.some((a) => a.type === 'audio-bookmark')).toBe(false);
            expect(backend.earcons).not.toContain('bookmark_captured');
        });

        it('a bare pause → play within 5s STILL captures an audio-bookmark (control)', async () => {
            const ctx = new FakeEngineContext();
            const { svc, backend } = await startPlaying(ctx);
            await svc.jumpTo(1); // capture spans the previous + current sentence

            svc.pause();
            await vi.waitFor(() => expect(svc.snapshot().status).toBe('paused'));
            await svc.play();

            await vi.waitFor(() =>
                expect(ctx.addedAnnotations.some((a) => a.type === 'audio-bookmark')).toBe(true));
            expect(backend.earcons).toContain('bookmark_captured');
        });

        it('cancels a pending scrub on stop (no stale seek fires after)', async () => {
            const { svc, backend } = await startPlaying();
            const playedBeforeStop = backend.played.length;

            svc.seekTo(7);
            await svc.stop();
            await vi.waitFor(() => expect(svc.snapshot().status).toBe('stopped'));

            // Wait past the settle window: the cancelled scrub must not re-synthesize.
            await new Promise((r) => setTimeout(r, 60));
            expect(backend.played.length).toBe(playedBeforeStop);
            expect(svc.snapshot().status).toBe('stopped');
        });

        it('discards a pending scrub when the queue changes before it settles', async () => {
            const { svc, backend } = await startPlaying();
            const playedBefore = backend.played.length;

            svc.seekTo(7); // pending against the original queue (would land on idx 3)
            // A new section/queue (same shape, so t=7 maps to idx 3 there TOO)
            // arrives before the drag settles → fresh queueId. Without the guard
            // the stale time would mis-apply and jump the new queue to index 3.
            await svc.setQueue(
                [0, 1, 2, 3].map((i) => ({ text: String.fromCharCode(87 + i).repeat(30), cfi: `epubcfi(/6/8!/4/2/1:${i})` })),
                0,
            );

            // Wait PAST the settle window (the timer still fires, then bails on the
            // queueId mismatch rather than mis-applying the stale time).
            await new Promise((r) => setTimeout(r, SEEK_SETTLE_MS + 80));
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            expect((svc as any).stateManager.currentIndex).toBe(0); // guard bailed (would be 3)
            expect(backend.played.length).toBe(playedBefore); // no stale re-synthesis
        });
    });

    describe('regression: preload targets the sentence that plays next', () => {
        it('skips masked items instead of synthesizing one that is never spoken', async () => {
            const { svc, backend } = makeEngine();
            await svc.setQueue([
                { text: 'One.', cfi: '1' },
                { text: 'Skipped a.', cfi: '2', isSkipped: true },
                { text: 'Skipped b.', cfi: '3', isSkipped: true },
                { text: 'Four.', cfi: '4' },
            ]);
            await svc.play();
            expect(backend.preloaded.map((p) => p.text)).toEqual(['Four.']);

            backend.fireEnd();
            await vi.waitFor(() => expect(backend.played.at(-1)?.text).toBe('Four.'));
            expect(backend.preloaded).toHaveLength(1);
        });
    });

    describe('regression: section inputs are read together', () => {
        it('starts the metadata and lexicon-preference reads while the content read is pending', async () => {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = [{ sectionId: 'sec1', title: 'Chapter 1', characterCount: 100 }];
            const { svc } = makeEngine(ctx);
            await svc.setBookId('book1');

            let releaseContent = () => {};
            ctx.content.getTTSPreparation = () => new Promise((resolve) => {
                releaseContent = () => resolve({ sentences: [{ text: 'Hello.', cfi: 'c1' }] } as never);
            });
            const getMetadata = vi.spyOn(ctx.book, 'getMetadata');
            const getPreference = vi.spyOn(ctx.lexicon, 'getBibleLexiconPreference');

            const loaded = svc.loadSection(0, false);
            await vi.waitFor(() => expect(getMetadata).toHaveBeenCalledTimes(1));
            expect(getPreference).toHaveBeenCalledTimes(1);
            expect(svc.getQueue()).toHaveLength(0);

            releaseContent();
            await loaded;
            expect(svc.getQueue().map((item) => item.text)).toEqual(['Hello.']);
        });
    });

    describe('regression: an unchanged state is not broadcast again', () => {
        it('publishes once per auto-advanced sentence, not again when its audio starts', async () => {
            const { svc, backend } = makeEngine();
            await svc.setQueue([{ text: 'One.', cfi: '1' }, { text: 'Two.', cfi: '2' }]);
            await svc.play();
            backend.fireStart();
            await sequenced(svc, () => {});

            const published: Array<{ index: number; status: string }> = [];
            svc.subscribe((s) => { published.push({ index: s.index, status: s.status }); });
            await new Promise((resolve) => setTimeout(resolve, 0)); // the subscribe replay
            published.length = 0;

            backend.fireEnd();
            await vi.waitFor(() => expect(backend.played).toHaveLength(2));
            backend.fireStart();
            await sequenced(svc, () => {});

            expect(published).toEqual([{ index: 1, status: 'playing' }]);
        });
    });

    describe('regression: a burst of speed or voice changes synthesizes once', () => {
        async function playing() {
            const eng = makeEngine();
            await eng.svc.setQueue([{ text: 'One.', cfi: '1' }, { text: 'Two.', cfi: '2' }]);
            await eng.svc.play();
            eng.backend.fireStart();
            await sequenced(eng.svc, () => {});
            expect(eng.backend.played).toHaveLength(1);
            return eng;
        }

        it('restarts the sentence only at the speed a slider drag ends on', async () => {
            const { svc, backend } = await playing();
            await Promise.all([1.1, 1.2, 1.3, 1.4].map((speed) => svc.setSpeed(speed)));
            expect(backend.played.slice(1)).toEqual([{ text: 'One.', voiceId: '', speed: 1.4 }]);
        });

        it('restarts the sentence only with the voice picked last', async () => {
            const { svc, backend } = await playing();
            await Promise.all(['a', 'b', 'c'].map((voiceId) => svc.setVoice(voiceId)));
            expect(backend.played.slice(1)).toEqual([{ text: 'One.', voiceId: 'c', speed: 1 }]);
        });

        it('still restarts when a drag returns to the speed it started from', async () => {
            const { svc, backend } = await playing();
            await Promise.all([svc.setSpeed(1.5), svc.setSpeed(1)]);
            expect(backend.played.slice(1)).toEqual([{ text: 'One.', voiceId: '', speed: 1 }]);
        });
    });

    describe('regression: restoring a session reads its section once', () => {
        async function restore(isEnabled: boolean) {
            const ctx = new FakeEngineContext();
            ctx.genAISettings = {
                isEnabled, isContentAnalysisEnabled: true, isTableAdaptationEnabled: true,
                contentFilterSkipTypes: ['reference'],
            } as never;
            ctx.sections['book1'] = [{ sectionId: 'sec1', characterCount: 100 }];
            ctx.ttsContent['book1/sec1'] = { sentences: [{ text: 'One.', cfi: 'epubcfi(/6/2!/4/2)', sourceIndices: [0] }] };
            ctx.sessions['book1'] = {
                bookId: 'book1',
                playbackQueue: [{ text: 'One.', cfi: 'epubcfi(/6/2!/4/2)', sourceIndices: [0] }],
                updatedAt: 1,
            } as never;
            ctx.progress['book1'] = { currentQueueIndex: 0, currentSectionIndex: 0 } as never;
            ctx.analyses['book1/sec1'] = {
                status: 'success', generatedAt: 1,
                tableAdaptations: [{ rootCfi: 'epubcfi(/6/2!/4/2)', text: 'Adapted.' }],
            } as never;
            const reads = vi.spyOn(ctx.content, 'getTTSPreparation');
            const { svc } = makeEngine(ctx);
            await svc.setBookId('book1');
            await vi.waitFor(() => expect(svc.getQueue()).toHaveLength(1));
            return { svc, ctx, reads };
        }

        it('shares one content read across the cached mask, detection and adaptations', async () => {
            const { svc, ctx, reads } = await restore(true);
            await vi.waitFor(() => expect(svc.getQueue()[0].text).toBe('Adapted.'));
            await vi.waitFor(() => expect(ctx.contentAnalysisFetchLog.length).toBeGreaterThan(0));
            await sequenced(svc, () => {});
            expect(reads).toHaveBeenCalledTimes(1);
        });

        it('reads no content with GenAI off', async () => {
            const { svc, reads } = await restore(false);
            await sequenced(svc, () => {});
            expect(reads).not.toHaveBeenCalled();
        });
    });

    describe('regression: each sentence takes one lexicon pass', () => {
        it('reuses the pass made for the preload when that sentence plays', async () => {
            const applyLexicon = vi.spyOn(lexiconApplier, 'applyLexicon');
            try {
                const ctx = new FakeEngineContext();
                ctx.lexiconRules = [{ id: '1', original: 'cat', replacement: 'feline', created: 0 } as never];
                const { svc, backend } = makeEngine(ctx);
                await svc.setQueue(['cat one.', 'cat two.', 'cat three.'].map((text) => ({ text, cfi: text })));
                await svc.play();
                backend.fireEnd();
                await vi.waitFor(() => expect(backend.played).toHaveLength(2));
                backend.fireEnd();
                await vi.waitFor(() => expect(backend.played).toHaveLength(3));

                expect(backend.played.map((p) => p.text)).toEqual(['feline one.', 'feline two.', 'feline three.']);
                expect(applyLexicon.mock.calls.map(([text]) => text)).toEqual(['cat one.', 'cat two.', 'cat three.']);
            } finally {
                applyLexicon.mockRestore();
            }
        });
    });

    describe('regression: the reader moves on while a section is still loading', () => {
        const SECTIONS = ['one', 'two', 'three'];
        /** Far above what any case needs, so an endless exchange ends in a failure and not a hang. */
        const REQUEST_LIMIT = 25;

        /** A reader that asks for every section it moves to, as useTTS does while nothing plays. */
        async function openInReader() {
            const ctx = new FakeEngineContext();
            ctx.sections['book1'] = SECTIONS.map((id) => ({ sectionId: id, title: `Spine ${id}`, characterCount: 100 }));
            for (const id of SECTIONS) {
                ctx.ttsContent[`book1/${id}`] = { sentences: [{ text: `Text of ${id}.`, cfi: `cfi_${id}` }] };
            }
            const { svc, backend } = makeEngine(ctx);

            const reader = { sectionId: '', title: '', requested: [] as string[] };
            const moveTo = (title: string, sectionId: string) => {
                const moved = sectionId !== reader.sectionId;
                Object.assign(reader, { title, sectionId });
                const audible = ['playing', 'loading'].includes(svc.snapshot().status);
                if (!moved || audible || reader.requested.length >= REQUEST_LIMIT) return;
                reader.requested.push(sectionId);
                void svc.loadSectionBySectionId(sectionId, false, title);
            };
            ctx.readerUI.setCurrentSection = moveTo;
            ctx.readerUI.setSectionTitle = (title, sectionId) => {
                if (sectionId === reader.sectionId) reader.title = title;
            };

            await svc.setBookId('book1');
            const settle = async () => {
                // Each pass outlasts every command queued before it, so the
                // count stops growing only when nobody asks for more.
                for (let seen = -1; seen !== reader.requested.length;) {
                    seen = reader.requested.length;
                    await sequenced(svc, () => {});
                }
            };
            return { svc, ctx, backend, reader, moveTo, settle };
        }

        it('settles on the section picked last, loading each one once', async () => {
            const { svc, reader, moveTo, settle } = await openInReader();
            moveTo('One', 'one');
            moveTo('Two', 'two');
            await settle();

            expect(reader.requested).toEqual(['one', 'two']);
            expect(reader.sectionId).toBe('two');
            expect(svc.getQueue().map((item) => item.text)).toEqual(['Text of two.']);
        });

        it('plays the section picked last', async () => {
            const { svc, backend, reader, moveTo, settle } = await openInReader();
            moveTo('One', 'one');
            moveTo('Two', 'two');
            await svc.play();
            await settle();

            expect(backend.played.map((p) => p.text)).toEqual(['Text of two.']);
            expect(reader.sectionId).toBe('two');
        });

        it('still names the section the reader is on, and only that one', async () => {
            const { ctx, reader, moveTo, settle } = await openInReader();
            ctx.content.getBookStructure = async () => ({
                toc: SECTIONS.map((id) => ({ id, href: id, label: `Contents ${id}` })),
                spineItems: [],
            }) as never;
            moveTo('One', 'one');
            moveTo('Two', 'two');
            expect(reader.title).toBe('Two');
            await settle();

            expect(reader).toMatchObject({ sectionId: 'two', title: 'Contents two' });
        });

        it('takes the reader along when playback runs into the next section', async () => {
            const { svc, backend, reader, moveTo, settle } = await openInReader();
            moveTo('One', 'one');
            await svc.play();
            backend.fireEnd();
            await vi.waitFor(() => expect(backend.played.map((p) => p.text)).toEqual(['Text of one.', 'Text of two.']));
            await settle();

            expect(reader).toMatchObject({ sectionId: 'two', title: 'Spine two' });
            expect(svc.snapshot().status).not.toBe('stopped');
        });

        it('takes the reader along when the listener skips a section, back or forth', async () => {
            const { svc, backend, reader, moveTo, settle } = await openInReader();
            moveTo('Two', 'two');
            await settle();

            await svc.skipToNextSection();
            await settle();
            expect(reader).toMatchObject({ sectionId: 'three', title: 'Spine three' });

            await svc.skipToPreviousSection();
            await settle();
            expect(reader).toMatchObject({ sectionId: 'two', title: 'Spine two' });
            expect(backend.played.map((p) => p.text)).toEqual(['Text of three.', 'Text of two.']);
        });

        it('plays the last of several quick skips made while paused', async () => {
            const { svc, reader, moveTo, settle } = await openInReader();
            moveTo('One', 'one');
            await svc.play();
            await svc.pause();
            // The first skip moves the reader before its audio starts, so the
            // reader asks for that section behind the second skip.
            void svc.skipToNextSection();
            void svc.skipToNextSection();
            await settle();

            expect(reader.requested).toEqual(['one', 'two']);
            expect(reader.sectionId).toBe('three');
            expect(svc.getQueue().map((item) => item.text)).toEqual(['Text of three.']);
            expect(svc.snapshot().status).toBe('loading');
        });

        it('leaves audio alone that started before the request got its turn', async () => {
            const { svc, backend, reader, moveTo, settle } = await openInReader();
            moveTo('One', 'one');
            void svc.play();
            moveTo('Two', 'two');
            await settle();

            expect(reader.requested).toEqual(['one', 'two']);
            expect(backend.played.map((p) => p.text)).toEqual(['Text of one.']);
            expect(svc.snapshot().status).toBe('loading');
        });

        it('takes the reader along when rewinding past the start of a section', async () => {
            const { svc, backend, reader, moveTo, settle } = await openInReader();
            moveTo('Two', 'two');
            await svc.play();
            await svc.seek(-1);
            await vi.waitFor(() => expect(backend.played.at(-1)?.text).toBe('Text of one.'));
            await settle();

            expect(reader).toMatchObject({ sectionId: 'one', title: 'Spine one' });
        });
    });
});
