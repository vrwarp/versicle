import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { TTSQueue } from './TTSQueue';

vi.mock('@app/tts/useAudioCommands', () => ({
    useAudioCommands: () => ({ jumpTo: vi.fn() }),
}));

const section = (name: string) =>
    [0, 1, 2].map((i) => ({ text: `${name} ${i}`, cfi: `${name}-${i}` }));

describe('TTSQueue', () => {
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;

    beforeEach(() => {
        Element.prototype.scrollIntoView = scrollIntoView;
        useTTSPlaybackStore.setState({ queue: section('one'), currentIndex: 0 });
    });

    afterEach(() => {
        Element.prototype.scrollIntoView = original;
        useTTSPlaybackStore.setState({ queue: [], currentIndex: 0 });
    });

    it('marks only the current sentence with aria-current', () => {
        render(<TTSQueue />);
        act(() => useTTSPlaybackStore.setState({ currentIndex: 1 }));
        expect(screen.getByTestId('tts-queue-item-1').getAttribute('aria-current')).toBe('true');
        expect(screen.getByTestId('tts-queue-item-0').hasAttribute('aria-current')).toBe(false);
    });

    describe('regression: follow-scroll across queue updates', () => {
        it('scrolls to the current sentence of a new section at the same index', () => {
            render(<TTSQueue />);
            scrollIntoView.mockClear();
            act(() => useTTSPlaybackStore.setState({ queue: section('two') }));
            expect(scrollIntoView).toHaveBeenCalledTimes(1);
        });

        it('leaves a scrolled-away list alone when only skip flags change', () => {
            render(<TTSQueue />);
            act(() => useTTSPlaybackStore.setState({ currentIndex: 1 }));
            // The user scrolls away: no item intersects the list any more.
            const list = screen.getByTestId('tts-queue-list');
            list.getBoundingClientRect = () => ({ top: 1000, bottom: 2000 }) as DOMRect;
            scrollIntoView.mockClear();
            act(() => useTTSPlaybackStore.setState({
                queue: section('one').map((item, i) => ({ ...item, isSkipped: i === 0 })),
            }));
            act(() => useTTSPlaybackStore.setState({ currentIndex: 2 }));
            expect(scrollIntoView).not.toHaveBeenCalled();
        });
    });
});
