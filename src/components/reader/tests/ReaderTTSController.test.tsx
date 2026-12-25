import type { ReactElement } from 'react';
import { render, fireEvent, act } from '@testing-library/react';
import { ReaderTTSController } from '../ReaderTTSController';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { arrivedByJump, markNavigationJump, resetNavigationIntentForTests } from '@domains/reader/session/navigationIntent';
import { autoResetStores, makeTTSQueue, seedStore } from '@test/harness';
import { HighlightLayerManager, type AnnotatingRendition } from '@domains/reader/engine/HighlightLayerManager';
import type { ReaderEngine, ReaderEngineEvent } from '@domains/reader/engine/ReaderEngine';
import { ReaderCommandsProvider, type ReaderCommands } from '@domains/reader/ui/ReaderCommands';
import { KeyboardShortcutHost } from '@app/shortcuts/KeyboardShortcutHost';

// Engine-port stub over a fake rendition: the pins below assert the
// underlying epub.js (fake rendition) call shapes.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const makeEngineStub = (rendition: any): ReaderEngine =>
    ({
        display: rendition.display,
        highlights: new HighlightLayerManager(rendition as AnnotatingRendition),
        // useAudioFollowDetach binds gesture listeners to rendered iframe docs;
        // the stub has none, so the engine just reports an empty, inert surface.
        getContentViews: () => [],
        subscribe: () => () => { },
    }) as unknown as ReaderEngine;

// The controller rides the ReaderCommands context for the engine — the
// provider stands in for the shell.
const noopCommands: ReaderCommands = {
    jumpTo: () => { },
    jumpToEnd: () => { },
    nextPage: () => { }, prevPage: () => { },
    nextChapter: () => { }, prevChapter: () => { },
    playFromSelection: () => { },
    refineSelection: () => null,
};
// The controller's keys are KeyboardShortcutService registrations; the host
// (normally mounted by RootLayout) provides the single window keydown
// listener these suites drive with fireEvent.
const withEngine = (engine: ReaderEngine | null, ui: ReactElement) => (
    <ReaderCommandsProvider commands={noopCommands} engine={engine}>
        <KeyboardShortcutHost />
        {ui}
    </ReaderCommandsProvider>
);

// Seeds the REAL useTTSPlaybackStore (state via setState) instead of
// vi.mock'ing the store module, so the test compiles against the real
// TTSState shape. Engine commands come from the TtsController facade, so the
// command spies mock the useAudioCommands hook module instead of living on
// the store.

const { mockJumpTo, mockPlay, mockPause, mockStop } = vi.hoisted(() => ({
    mockJumpTo: vi.fn(),
    mockPlay: vi.fn(),
    mockPause: vi.fn(),
    mockStop: vi.fn(),
}));

vi.mock('@app/tts/useAudioCommands', () => ({
    useAudioCommands: () => ({
        jumpTo: mockJumpTo,
        play: mockPlay,
        pause: mockPause,
        stop: mockStop,
    }),
}));

// Mock Rendition (simplified)
const mockRendition = {
    display: vi.fn().mockResolvedValue(undefined),
    annotations: {
        add: vi.fn(),
        remove: vi.fn()
    },
    views: vi.fn().mockReturnValue([])
};

describe('ReaderTTSController', () => {
    autoResetStores(useTTSPlaybackStore);

    beforeEach(() => {
        vi.spyOn(console, 'error').mockImplementation(() => { });
        vi.clearAllMocks();
        // autoResetStores only resets the TTS store; keep follow-mode pinned
        // to its default (ON) so suites stay isolated.
        useReaderUIStore.setState({ followingAudio: true });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const setup = (status: 'playing' | 'paused' | 'stopped' = 'stopped', queueLength = 5, currentIndex = 0) => {
        seedStore(useTTSPlaybackStore, {
            activeCfi: 'epubcfi(/6/4!/4/2)',
            currentIndex,
            status,
            isPlaying: status === 'playing',
            queue: makeTTSQueue(queueLength)
        });

        return render(
            withEngine(
                makeEngineStub(mockRendition),
                <ReaderTTSController viewMode="paginated" />,
            )
        );
    };

    it('handles ArrowRight: jumps to next sentence when playing', () => {
        setup('playing', 5, 0);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(mockJumpTo).toHaveBeenCalledWith(1);
    });

    it('handles ArrowRight: does nothing when stopped (useReaderNavigation owns page turns)', () => {
        setup('stopped', 5, 0);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(mockJumpTo).not.toHaveBeenCalled();
    });

    it('handles ArrowLeft: jumps to previous sentence when playing', () => {
        setup('playing', 5, 1);
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(mockJumpTo).toHaveBeenCalledWith(0);
    });

    it('handles ArrowLeft: does nothing when stopped (useReaderNavigation owns page turns)', () => {
        setup('stopped', 5, 0);
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(mockJumpTo).not.toHaveBeenCalled();
    });

    it('handles Space: pauses when playing', () => {
        setup('playing');
        fireEvent.keyDown(window, { key: ' ' });
        expect(mockPause).toHaveBeenCalled();
        expect(mockPlay).not.toHaveBeenCalled();
    });

    it('handles Space: plays when paused', () => {
        setup('paused');
        fireEvent.keyDown(window, { key: ' ' });
        expect(mockPlay).toHaveBeenCalled();
        expect(mockPause).not.toHaveBeenCalled();
    });

    it('handles Space: does nothing when stopped (default behavior)', () => {
        setup('stopped');
        const preventDefault = vi.fn();
        fireEvent.keyDown(window, { key: ' ', preventDefault });
        expect(mockPlay).not.toHaveBeenCalled();
        expect(mockPause).not.toHaveBeenCalled();
        expect(preventDefault).not.toHaveBeenCalled();
    });

    it('handles Escape: stops when playing', () => {
        setup('playing');
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(mockStop).toHaveBeenCalled();
    });

    it('handles Escape: stops when paused', () => {
        setup('paused');
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(mockStop).toHaveBeenCalled();
    });

    it('handles Escape: does nothing when stopped', () => {
        setup('stopped');
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(mockStop).not.toHaveBeenCalled();
    });

    describe('characterization: TTS highlight single-node invariant + orphan sweep (P6 entry gate)', () => {
        // Pins the epub.js call pattern of the TTS sentence highlight.
        // HighlightLayerManager centralizes the orphaned-SVG DOM sweep; the
        // observable add/remove/sweep sequence asserted here must not change.
        const makePaneWithOrphan = () => {
            const pane = document.createElement('div');
            pane.innerHTML = '<svg><g class="tts-highlight"></g></svg>';
            return pane;
        };

        const makeRendition = (panes: HTMLElement[]) => ({
            display: vi.fn().mockResolvedValue(undefined),
            annotations: { add: vi.fn(), remove: vi.fn() },
            views: vi.fn().mockReturnValue(panes.map(element => ({ pane: { element } }))),
        });

        const renderWith = (rendition: ReturnType<typeof makeRendition>,
            status: 'playing' | 'paused' | 'stopped', activeCfi = 'epubcfi(/6/4!/4/2)') => {
            seedStore(useTTSPlaybackStore, {
                activeCfi,
                currentIndex: 0,
                status,
                isPlaying: status === 'playing',
                queue: makeTTSQueue(3)
            });
            return render(
                withEngine(
                    makeEngineStub(rendition),
                    <ReaderTTSController viewMode="paginated" />,
                )
            );
        };

        it('adds exactly ONE tts-highlight per active sentence and sweeps orphaned SVG nodes first', () => {
            const pane = makePaneWithOrphan();
            const rendition = makeRendition([pane]);

            renderWith(rendition, 'playing');

            // Orphan sweep ran against every view pane…
            expect(pane.querySelectorAll('g.tts-highlight').length).toBe(0);
            // …then exactly one highlight was added for the active CFI.
            expect(rendition.annotations.add).toHaveBeenCalledTimes(1);
            expect(rendition.annotations.add).toHaveBeenCalledWith(
                'highlight', 'epubcfi(/6/4!/4/2)', {}, expect.any(Function), 'tts-highlight'
            );
            expect(rendition.display).toHaveBeenCalledWith('epubcfi(/6/4!/4/2)');
        });

        it('removes the previous highlight (and re-sweeps) when the active sentence advances', () => {
            const rendition = makeRendition([makePaneWithOrphan()]);
            renderWith(rendition, 'playing', 'cfi-A');
            expect(rendition.annotations.add).toHaveBeenCalledTimes(1);

            act(() => {
                useTTSPlaybackStore.setState({ activeCfi: 'cfi-B' });
            });

            expect(rendition.annotations.remove).toHaveBeenCalledWith('cfi-A', 'highlight');
            // One add per CFI — never two live highlights.
            const addedCfis = rendition.annotations.add.mock.calls.map(c => c[1]);
            expect(addedCfis).toEqual(['cfi-A', 'cfi-B']);
        });

        it('keeps a single highlight across pause/resume (status change re-applies, never duplicates)', () => {
            const rendition = makeRendition([makePaneWithOrphan()]);
            renderWith(rendition, 'playing', 'cfi-A');

            act(() => { useTTSPlaybackStore.setState({ status: 'paused', isPlaying: false }); });
            act(() => { useTTSPlaybackStore.setState({ status: 'playing', isPlaying: true }); });

            const addedCfis = rendition.annotations.add.mock.calls.map(c => c[1]);
            const removedCfis = rendition.annotations.remove.mock.calls.map(c => c[0]);
            // Every add for cfi-A is preceded by a remove of cfi-A (add count
            // never exceeds remove count + 1) — the single-node invariant.
            expect(addedCfis.every(c => c === 'cfi-A')).toBe(true);
            expect(addedCfis.length).toBeLessThanOrEqual(removedCfis.length + 1);
        });

        it('stops highlighting (no add) once status is stopped', () => {
            const rendition = makeRendition([makePaneWithOrphan()]);
            renderWith(rendition, 'stopped');
            expect(rendition.annotations.add).not.toHaveBeenCalled();
        });

        it('reconciles on visibilitychange: display + remove + sweep + re-add for the fresh CFI', () => {
            const pane = makePaneWithOrphan();
            const rendition = makeRendition([pane]);
            renderWith(rendition, 'playing', 'cfi-A');
            rendition.annotations.add.mockClear();
            rendition.annotations.remove.mockClear();
            rendition.display.mockClear();

            // Simulate a background queue advance, then return to foreground.
            act(() => { useTTSPlaybackStore.setState({ activeCfi: 'cfi-FRESH' }); });
            pane.innerHTML = '<svg><g class="tts-highlight"></g></svg>'; // orphan re-appears
            Object.defineProperty(document, 'visibilityState', { value: 'visible', writable: true, configurable: true });
            fireEvent(document, new Event('visibilitychange'));

            expect(rendition.display).toHaveBeenCalledWith('cfi-FRESH');
            expect(rendition.annotations.remove).toHaveBeenCalledWith('cfi-FRESH', 'highlight');
            expect(pane.querySelectorAll('g.tts-highlight').length).toBe(0);
            const lastAdd = rendition.annotations.add.mock.calls.at(-1);
            expect(lastAdd?.[1]).toBe('cfi-FRESH');
            expect(lastAdd?.[4]).toBe('tts-highlight');
        });
    });

    describe('regression: unlock resize drags the page back to the pre-sleep page (Android)', () => {
        // Just enough epub.js (0.3.93) to reproduce the race: display() only
        // ENQUEUES, and the rendition queue advances on animation frames —
        // none run while the page is hidden. `location` is where the last
        // display that actually RAN landed. A resize mirrors
        // Rendition.onResized: emit 'resized', THEN enqueue display(location).
        const makeQueuedReader = () => {
            const queue: string[] = [];
            const listeners = new Set<(e: ReaderEngineEvent) => void>();
            const rendition = {
                location: null as string | null,
                display: vi.fn((target: string) => {
                    queue.push(target);
                    return Promise.resolve();
                }),
                annotations: { add: vi.fn(), remove: vi.fn() },
                views: () => [],
            };
            const engine = {
                display: rendition.display,
                highlights: new HighlightLayerManager(rendition),
                getContentViews: () => [],
                subscribe: (listener: (e: ReaderEngineEvent) => void) => {
                    listeners.add(listener);
                    return () => { listeners.delete(listener); };
                },
            } as unknown as ReaderEngine;
            return {
                engine,
                rendition,
                /** Run animation frames until the display queue drains. */
                flushFrames: () => {
                    while (queue.length) rendition.location = queue.shift()!;
                },
                resize: () => {
                    listeners.forEach((listener) => listener({ type: 'resized' }));
                    if (rendition.location) rendition.display(rendition.location);
                },
            };
        };

        const setVisibility = (state: DocumentVisibilityState) => {
            Object.defineProperty(document, 'visibilityState', { value: state, writable: true, configurable: true });
            fireEvent(document, new Event('visibilitychange'));
        };

        afterEach(() => {
            Object.defineProperty(document, 'visibilityState', { value: 'visible', writable: true, configurable: true });
        });

        const renderPlaying = (engine: ReaderEngine, status: 'playing' | 'stopped' = 'playing') => {
            seedStore(useTTSPlaybackStore, {
                activeCfi: 'cfi-A',
                currentIndex: 0,
                status,
                isPlaying: status === 'playing',
                queue: makeTTSQueue(3),
            });
            return render(withEngine(engine, <ReaderTTSController viewMode="paginated" />));
        };

        it('lands on the spoken sentence when the WebView resizes as the phone is unlocked', async () => {
            const reader = makeQueuedReader();
            renderPlaying(reader.engine);
            reader.flushFrames();
            expect(reader.rendition.location).toBe('cfi-A');

            // Screen off: no frames, and TTS keeps advancing.
            setVisibility('hidden');
            act(() => { useTTSPlaybackStore.setState({ activeCfi: 'cfi-B' }); });
            act(() => { useTTSPlaybackStore.setState({ activeCfi: 'cfi-C' }); });

            // Unlock: the reconciliation queues display(cfi-C) and re-highlights,
            // then the insets settle and the WebView resizes before a frame runs.
            setVisibility('visible');
            await act(async () => { reader.resize(); });
            reader.flushFrames();

            expect(reader.engine.highlights.has('tts', 'cfi-C')).toBe(true);
            // The highlight is only visible if the page is on it.
            expect(reader.rendition.location).toBe('cfi-C');
        });

        it('leaves the page epub.js restores alone when the user has scrolled away', async () => {
            const reader = makeQueuedReader();
            renderPlaying(reader.engine);
            reader.flushFrames();
            act(() => { useReaderUIStore.setState({ followingAudio: false }); });

            await act(async () => { reader.resize(); });

            // Only the initial follow display and epub.js' own re-display.
            expect(reader.rendition.display.mock.calls.map(([cfi]) => cfi)).toEqual(['cfi-A', 'cfi-A']);
        });

        it('does not re-center on a resize once playback is stopped', async () => {
            const reader = makeQueuedReader();
            renderPlaying(reader.engine, 'stopped');

            await act(async () => { reader.resize(); });

            expect(reader.rendition.display).not.toHaveBeenCalled();
        });
    });

    describe('audio-follow ("navigation") mode: re-center vs leave-alone', () => {
        const makeRendition = () => ({
            display: vi.fn().mockResolvedValue(undefined),
            annotations: { add: vi.fn(), remove: vi.fn() },
            views: vi.fn().mockReturnValue([]),
        });

        const renderPlaying = (rendition: ReturnType<typeof makeRendition>, activeCfi = 'cfi-A') => {
            seedStore(useTTSPlaybackStore, {
                activeCfi,
                currentIndex: 0,
                status: 'playing',
                isPlaying: true,
                queue: makeTTSQueue(3),
            });
            return render(
                withEngine(makeEngineStub(rendition), <ReaderTTSController viewMode="scrolled" />)
            );
        };

        it('does NOT re-center (no display) when the user has scrolled away, but still highlights', () => {
            useReaderUIStore.setState({ followingAudio: false });
            const rendition = makeRendition();

            renderPlaying(rendition);

            // Scroll position is left untouched...
            expect(rendition.display).not.toHaveBeenCalled();
            // ...but the spoken sentence is still highlighted (for when the
            // user scrolls back, or taps re-center).
            expect(rendition.annotations.add).toHaveBeenCalledTimes(1);
        });

        it('snaps back to the current sentence when following is re-engaged (the re-center button)', () => {
            useReaderUIStore.setState({ followingAudio: false });
            const rendition = makeRendition();

            renderPlaying(rendition, 'cfi-A');
            expect(rendition.display).not.toHaveBeenCalled();

            act(() => { useReaderUIStore.setState({ followingAudio: true }); });

            expect(rendition.display).toHaveBeenCalledWith('cfi-A');
        });

        it('re-engages following automatically on a fresh playback (stopped → playing)', () => {
            useReaderUIStore.setState({ followingAudio: false });
            const rendition = makeRendition();
            seedStore(useTTSPlaybackStore, {
                activeCfi: 'cfi-A',
                currentIndex: 0,
                status: 'stopped',
                isPlaying: false,
                queue: makeTTSQueue(3),
            });
            render(
                withEngine(makeEngineStub(rendition), <ReaderTTSController viewMode="scrolled" />)
            );

            act(() => { useTTSPlaybackStore.setState({ status: 'playing', isPlaying: true }); });

            expect(useReaderUIStore.getState().followingAudio).toBe(true);
        });
    });

    describe('regression: larger text pushed the paused sentence off the page', () => {
        const nextFrame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
        const renderPaused = (followingAudio: boolean) => {
            useReaderUIStore.setState({ followingAudio });
            seedStore(useTTSPlaybackStore, { activeCfi: 'cfi-A', currentIndex: 0, status: 'paused', isPlaying: false, queue: makeTTSQueue(3) });
            const engine = makeEngineStub(mockRendition);
            render(withEngine(engine, <ReaderTTSController viewMode="paginated" />));
            mockRendition.display.mockClear();
        };
        const enlarge = () => act(() => usePreferencesStore.setState((s) => ({ fontSize: s.fontSize + 10 })));

        it('goes back to it once the new type is applied', async () => {
            renderPaused(true);
            enlarge();
            await nextFrame();
            expect(mockRendition.display).toHaveBeenCalledExactlyOnceWith('cfi-A');
        });

        it('leaves a reader who moved away where they are', async () => {
            renderPaused(false);
            enlarge();
            await nextFrame();
            expect(mockRendition.display).not.toHaveBeenCalled();
        });
    });

    describe('regression: overlapping global keyboard registries (keyboard-gating hotfix)', () => {
        it('ignores key auto-repeat for sentence jumps', () => {
            setup('playing', 5, 0);
            fireEvent.keyDown(window, { key: 'ArrowRight', repeat: true });
            expect(mockJumpTo).not.toHaveBeenCalled();
        });

        it('leaves Space to a focused interactive control instead of toggling playback', () => {
            setup('playing');
            const button = document.createElement('button');
            document.body.appendChild(button);
            button.focus();

            const notPrevented = fireEvent.keyDown(button, { key: ' ' });

            expect(mockPause).not.toHaveBeenCalled();
            expect(mockPlay).not.toHaveBeenCalled();
            // The button keeps its own Space activation (no preventDefault)
            expect(notPrevented).toBe(true);

            document.body.removeChild(button);
        });

        it('still toggles playback on Space when no interactive control is focused', () => {
            setup('playing');
            fireEvent.keyDown(document.body, { key: ' ' });
            expect(mockPause).toHaveBeenCalled();
        });

        it('does not stop playback on Escape while an overlay is open', () => {
            setup('playing');
            const dialog = document.createElement('div');
            dialog.setAttribute('role', 'dialog');
            dialog.setAttribute('data-state', 'open');
            document.body.appendChild(dialog);

            fireEvent.keyDown(window, { key: 'Escape' });
            expect(mockStop).not.toHaveBeenCalled();

            // Once the overlay is closed, Escape stops playback again
            document.body.removeChild(dialog);
            fireEvent.keyDown(window, { key: 'Escape' });
            expect(mockStop).toHaveBeenCalled();
        });

        it('does not stop playback on Escape while an overlay is closing (data-state="closed" ignored, popper open honored)', () => {
            setup('playing');
            const popperWrapper = document.createElement('div');
            popperWrapper.setAttribute('data-radix-popper-content-wrapper', '');
            const popperContent = document.createElement('div');
            popperContent.setAttribute('data-state', 'open');
            popperWrapper.appendChild(popperContent);
            document.body.appendChild(popperWrapper);

            fireEvent.keyDown(window, { key: 'Escape' });
            expect(mockStop).not.toHaveBeenCalled();

            // A closing (animating-out) overlay no longer owns Escape
            popperContent.setAttribute('data-state', 'closed');
            fireEvent.keyDown(window, { key: 'Escape' });
            expect(mockStop).toHaveBeenCalled();

            document.body.removeChild(popperWrapper);
        });
    });
    describe('regression: arrow keys defer to focused text inputs (D13 absorption)', () => {
        it('ignores arrow keys when an input is focused', () => {
            setup('playing', 5, 1);
            const input = document.createElement('input');
            document.body.appendChild(input);
            input.focus();

            fireEvent.keyDown(input, { key: 'ArrowLeft', bubbles: true });
            fireEvent.keyDown(input, { key: 'ArrowRight', bubbles: true });
            expect(mockJumpTo).not.toHaveBeenCalled();

            document.body.removeChild(input);
        });

        it('ignores arrow keys when a textarea is focused', () => {
            setup('playing', 5, 1);
            const textarea = document.createElement('textarea');
            document.body.appendChild(textarea);
            textarea.focus();

            fireEvent.keyDown(textarea, { key: 'ArrowLeft', bubbles: true });
            fireEvent.keyDown(textarea, { key: 'ArrowRight', bubbles: true });
            expect(mockJumpTo).not.toHaveBeenCalled();

            document.body.removeChild(textarea);
        });

        it('responds to arrow keys when no text input is focused', () => {
            setup('playing', 5, 1);
            document.body.focus();

            fireEvent.keyDown(document.body, { key: 'ArrowLeft', bubbles: true });
            expect(mockJumpTo).toHaveBeenCalledWith(0); // index - 1
        });
    });

    describe('regression: re-centering on the spoken sentence counted as a jump', () => {
        // Like EpubJsEngine: every display() marks a jump.
        const makeJumpMarkingEngine = () => {
            const listeners = new Set<(e: ReaderEngineEvent) => void>();
            const engine = {
                display: vi.fn(() => {
                    markNavigationJump();
                    return Promise.resolve();
                }),
                highlights: { add: vi.fn(), remove: vi.fn() },
                getContentViews: () => [],
                subscribe: (listener: (e: ReaderEngineEvent) => void) => {
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                },
            };
            const emitResized = () => listeners.forEach((listener) => listener({ type: 'resized' }));
            return { engine: engine as unknown as ReaderEngine, display: engine.display, emitResized };
        };

        beforeEach(() => {
            resetNavigationIntentForTests();
            Object.defineProperty(document, 'visibilityState', { value: 'visible', writable: true, configurable: true });
            seedStore(useTTSPlaybackStore, {
                activeCfi: 'cfi-A', currentIndex: 0, status: 'playing', isPlaying: true, queue: makeTTSQueue(3),
            });
        });

        it.each(['unlock', 'resize'] as const)('counts as reading after an %s while playing', async (trigger) => {
            const reader = makeJumpMarkingEngine();
            render(withEngine(reader.engine, <ReaderTTSController viewMode="paginated" />));
            reader.display.mockClear();

            await act(async () => {
                if (trigger === 'unlock') fireEvent(document, new Event('visibilitychange'));
                else reader.emitResized();
            });

            expect(reader.display).toHaveBeenCalledWith('cfi-A');
            expect(arrivedByJump()).toBe(false);
        });
    });
});
