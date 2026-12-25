/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * AudioPill suite — absorbs (rule 8) the active/compact assertions of the
 * deleted ui/CompassPill.test.tsx and ui/CompassPill_Accessibility.test.tsx.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AudioPill } from './AudioPill';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { registerReaderCommands } from '@domains/reader/ui/ReaderCommands';
import { setActiveReaderEngine } from '@domains/reader/engine/activeEngineRegistry';
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';

// Mock the ephemeral playback store (the component's only TTS store read)
vi.mock('@store/useTTSPlaybackStore', () => ({
    useTTSPlaybackStore: vi.fn()
}));

// Mock the command facade (engine commands live on the TtsController facade, not the store)
const { mockJumpTo, mockPlay, mockPause, mockSkipNext, mockSkipPrevious } = vi.hoisted(() => ({
    mockJumpTo: vi.fn(),
    mockPlay: vi.fn(),
    mockPause: vi.fn(),
    mockSkipNext: vi.fn(() => Promise.resolve(true)),
    mockSkipPrevious: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@app/tts/useAudioCommands', () => ({
    useAudioCommands: () => ({
        jumpTo: mockJumpTo,
        play: mockPlay,
        pause: mockPause,
        skipToNextSection: mockSkipNext,
        skipToPreviousSection: mockSkipPrevious,
    }),
}));

// Mock useReaderUIStore with selector support
const { mockSetFollowingAudio, readerUIState } = vi.hoisted(() => ({
    mockSetFollowingAudio: vi.fn(),
    readerUIState: { followingAudio: true, currentBookId: 'book-1' as string | null },
}));
vi.mock('@store/useReaderUIStore', () => ({
    useReaderUIStore: (selector: any) => {
        const state = {
            currentBookId: readerUIState.currentBookId,
            currentSectionTitle: 'Test Chapter',
            toc: [],
            compass: { mode: 'idle' },
            followingAudio: readerUIState.followingAudio,
            setFollowingAudio: mockSetFollowingAudio,
        };
        return selector ? selector(state) : state;
    }
}));

vi.mock('@store/useBookStore', () => ({
    useBookStore: (selector: any) => selector({ books: { zh: { bookId: 'zh', title: '红楼梦', language: 'zh' } } }),
}));

// Mock useSectionDuration
vi.mock('@hooks/useSectionDuration', () => ({
    useSectionDuration: () => ({
        timeRemaining: 5.5, // 5m 30s
        progress: 50
    })
}));

/**
 * Installs a fake ReaderCommands object in the registry — the stand-in for
 * the reader shell's ReaderCommandsProvider (the pill is mounted OUTSIDE
 * the reader tree, so it consumes the registry, not the context).
 */
function registerFakeCommands() {
    const commands = {
        jumpTo: vi.fn(),
        jumpToEnd: vi.fn(),
        nextPage: vi.fn(),
        prevPage: vi.fn(),
        nextChapter: vi.fn(),
        prevChapter: vi.fn(),
        playFromSelection: vi.fn(),
        refineSelection: vi.fn(() => null),
    };
    const unregister = registerReaderCommands(commands);
    return { commands, unregister };
}

const playbackState = (overrides: Record<string, unknown> = {}) => ({
    isPlaying: false,
    status: 'stopped',
    queue: [{ title: 'Item 1' }],
    currentIndex: 0,
    ...overrides,
});

describe('AudioPill', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        readerUIState.followingAudio = true;
        readerUIState.currentBookId = 'book-1';
        vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
            selector ? selector(playbackState()) : playbackState()) as any);
    });

    describe('chapter nav: pure audio transport (rework Phase 1)', () => {
        it('disables the arrows when there is no audio session', () => {
            const { commands, unregister } = registerFakeCommands();
            try {
                render(<AudioPill />); // default playbackState: status 'stopped'

                const prev = screen.getByRole('button', { name: 'Previous chapter' });
                const next = screen.getByRole('button', { name: 'Next chapter' });
                expect(prev).toBeDisabled();
                expect(next).toBeDisabled();

                // Page turning is not one of the pill's jobs — it lives on the
                // reading surface (PageTurnRails + the Arrow-key shortcuts).
                fireEvent.click(prev);
                fireEvent.click(next);
                expect(commands.prevChapter).not.toHaveBeenCalled();
                expect(commands.nextChapter).not.toHaveBeenCalled();
            } finally {
                unregister();
            }
        });

        it('routes through the registry when audio is active', () => {
            vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
                selector(playbackState({ isPlaying: true, status: 'playing', currentIndex: 5 }))) as any);

            const { commands, unregister } = registerFakeCommands();
            try {
                render(<AudioPill />);

                fireEvent.click(screen.getByRole('button', { name: 'Previous chapter' }));
                fireEvent.click(screen.getByRole('button', { name: 'Next chapter' }));

                expect(commands.prevChapter).toHaveBeenCalledTimes(1);
                expect(commands.nextChapter).toHaveBeenCalledTimes(1);
                // The TTS-aware routing lives inside the reader command, not the
                // pill — the pill never reaches for the engine directly.
                expect(mockJumpTo).not.toHaveBeenCalled();
            } finally {
                unregister();
            }
        });

        it('nav arrows skip the audio directly when no reader is open (empty registry)', () => {
            // Audio outlives the reader: over the library the arrows are
            // enabled, so with no reader registered they must still work.
            vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
                selector(playbackState({ isPlaying: true, status: 'playing' }))) as any);

            render(<AudioPill />);
            expect(() =>
                fireEvent.click(screen.getByRole('button', { name: 'Next chapter' })),
            ).not.toThrow();
            expect(mockSkipNext).toHaveBeenCalledTimes(1);
            expect(mockSkipPrevious).not.toHaveBeenCalled();

            fireEvent.click(screen.getByRole('button', { name: 'Previous chapter' }));
            expect(mockSkipPrevious).toHaveBeenCalledTimes(1);
        });
    });

    it('shows the playback indicator (play vs pause icon) in active mode', () => {
        const { rerender } = render(<AudioPill />);

        expect(screen.getByTestId('active-play-icon')).toBeInTheDocument();
        expect(screen.queryByTestId('active-pause-icon')).not.toBeInTheDocument();

        vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
            selector(playbackState({ isPlaying: true }))) as any);
        rerender(<AudioPill />);

        expect(screen.getByTestId('active-pause-icon')).toBeInTheDocument();
        expect(screen.queryByTestId('active-play-icon')).not.toBeInTheDocument();
    });

    it('offers Play again once the book has finished', () => {
        vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
            selector(playbackState({ isPlaying: true, status: 'completed' }))) as any);
        render(<AudioPill />);

        fireEvent.click(screen.getByRole('button', { name: /^Play / }));
        expect(mockPlay).toHaveBeenCalled();
        expect(mockPause).not.toHaveBeenCalled();
    });

    it('nav arrows carry one stable meaning ("chapter"), enabled only with audio', () => {
        // Idle: present but disabled — the arrows are audio transport and there
        // is no audio session to skip through. The name never flips to "page"
        // under the user (page turns live on the reading surface).
        const { rerender } = render(<AudioPill />);

        expect(screen.getByRole('button', { name: 'Previous chapter' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Next chapter' })).toBeDisabled();

        // Audio active: same names, now enabled.
        vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
            selector(playbackState({ isPlaying: true, status: 'playing' }))) as any);
        rerender(<AudioPill />);

        expect(screen.getByRole('button', { name: 'Previous chapter' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Next chapter' })).toBeEnabled();
    });

    it('active mode: aria-label is descriptive (section + time remaining)', () => {
        render(<AudioPill title="My Book" subtitle="Chapter 1" />);

        const toggleButton = screen.getByTestId('compass-active-toggle');
        expect(toggleButton).toHaveAttribute('aria-label', expect.stringContaining('Play Chapter 1'));
        expect(toggleButton).toHaveAttribute('aria-label', expect.stringContaining('5 minutes 30 seconds remaining'));
    });

    it('active mode: aria-label changes on loading', () => {
        vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
            selector(playbackState({ status: 'loading', queue: [] }))) as any);

        render(<AudioPill />);
        expect(screen.getByTestId('compass-active-toggle')).toHaveAttribute('aria-label', 'Loading...');
    });

    it('renders compact mode and toggles play', () => {
        render(<AudioPill compact title="Compact Book" />);

        expect(screen.getByTestId('compass-pill-compact')).toBeInTheDocument();
        const playButton = screen.getByLabelText('Play Compact Book');
        fireEvent.click(playButton);
        expect(mockPlay).toHaveBeenCalled();
    });

    it('pauses when playing in compact mode', () => {
        vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
            selector(playbackState({ isPlaying: true }))) as any);

        render(<AudioPill compact title="Compact Book" />);
        fireEvent.click(screen.getByLabelText('Pause Compact Book'));
        expect(mockPause).toHaveBeenCalled();
    });

    describe('regression: the pill names the chapter being read, not the one on screen', () => {
        const showing = (startCfi: string) =>
            setActiveReaderEngine({ currentLocation: () => ({ startCfi }) } as unknown as ReaderEngine);
        const reading = playbackState({
            status: 'playing',
            isPlaying: true,
            queue: [{ title: 'Chapter V', cfi: 'epubcfi(/6/14[ch5]!/4/2,/1:0,/1:20)' }],
        });
        const label = () => screen.getByTestId('compass-active-toggle').getAttribute('aria-label');

        beforeEach(() => {
            vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) => selector(reading)) as any);
        });
        afterEach(() => setActiveReaderEngine(null));

        it('while the user looks at another chapter', () => {
            readerUIState.followingAudio = false;
            showing('epubcfi(/6/8!/4/2/1:0)');
            render(<AudioPill subtitle="Chapter II" />);
            expect(label()).toMatch(/^Pause Chapter V,/);
        });

        it('and keeps the contents label within the chapter being read', () => {
            readerUIState.followingAudio = false;
            showing('epubcfi(/6/14!/4/96/1:0)');
            render(<AudioPill subtitle="V. Advice from a Caterpillar" />);
            expect(label()).toMatch(/^Pause V\. Advice from a Caterpillar,/);
        });
    });

    describe('audio-follow re-center button', () => {
        it('is hidden while following the audio', () => {
            readerUIState.followingAudio = true;
            vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
                selector(playbackState({ status: 'playing', isPlaying: true }))) as any);

            render(<AudioPill />);
            expect(screen.queryByTestId('audio-recenter-button')).not.toBeInTheDocument();
        });

        it('is hidden when audio is stopped, even if not following', () => {
            readerUIState.followingAudio = false;
            vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
                selector(playbackState({ status: 'stopped' }))) as any);

            render(<AudioPill />);
            expect(screen.queryByTestId('audio-recenter-button')).not.toBeInTheDocument();
        });

        it('appears once the user has scrolled away during playback', () => {
            readerUIState.followingAudio = false;
            vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
                selector(playbackState({ status: 'playing', isPlaying: true }))) as any);

            render(<AudioPill />);
            expect(screen.getByTestId('audio-recenter-button')).toBeInTheDocument();
        });

        it('re-engages following when clicked', () => {
            readerUIState.followingAudio = false;
            vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
                selector(playbackState({ status: 'playing', isPlaying: true }))) as any);

            render(<AudioPill />);
            fireEvent.click(screen.getByTestId('audio-recenter-button'));
            expect(mockSetFollowingAudio).toHaveBeenCalledWith(true);
        });

        it('also surfaces in compact (immersive) mode', () => {
            readerUIState.followingAudio = false;
            vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
                selector(playbackState({ status: 'playing', isPlaying: true }))) as any);

            render(<AudioPill compact />);
            expect(screen.getByTestId('audio-recenter-button')).toBeInTheDocument();
        });
    });

    it('regression: shows the chapter title in Traditional when Traditional is forced', async () => {
        vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) => selector({
            isPlaying: false, status: 'stopped', queue: [], currentIndex: 0,
        })) as any);
        readerUIState.currentBookId = 'zh';
        usePreferencesStore.setState({ forceTraditionalChinese: true });
        render(<AudioPill title="红楼梦" subtitle="贾宝玉初试云雨情" />);
        expect(await screen.findByText('賈寶玉初試雲雨情')).toBeInTheDocument();
        expect(screen.getByText('賈寶玉初試雲雨情')).toHaveAttribute('lang', 'zh-Hant');
        readerUIState.currentBookId = 'book-1';
        usePreferencesStore.setState({ forceTraditionalChinese: false });
    });

    describe('regression: the pill only offers what it can do', () => {
        const mockPlayback = (overrides: Record<string, unknown>) =>
            vi.mocked(useTTSPlaybackStore).mockImplementation(((selector: any) =>
                selector(playbackState(overrides))) as any);

        it('keeps chapter skipping when audio plays with no book open', () => {
            readerUIState.currentBookId = null;
            mockPlayback({ isPlaying: true, status: 'playing' });
            render(<AudioPill />);
            // Audio outlives the reader; without its commands the arrows skip the audio itself.
            expect(screen.getByRole('button', { name: 'Previous chapter' })).toBeEnabled();
            expect(screen.getByRole('button', { name: 'Next chapter' })).toBeEnabled();
        });

        it('shows book progress instead of "0:00 remaining" before sentences load', () => {
            mockPlayback({ queue: [] });
            render(<AudioPill subtitle="Chapter 1" progress={42} />);
            expect(screen.getByText('42% read')).toBeInTheDocument();
            expect(screen.queryByText(/remaining/)).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Play Chapter 1, 42% read' })).toBeInTheDocument();
        });

        it('moves keyboard focus to the play toggle when the re-center chip goes away', () => {
            readerUIState.followingAudio = false;
            mockPlayback({ isPlaying: true, status: 'playing' });
            render(<AudioPill />);
            fireEvent.click(screen.getByTestId('audio-recenter-button'), { detail: 0 });
            expect(screen.getByTestId('compass-active-toggle')).toHaveFocus();
        });
    });
});
