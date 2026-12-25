import { describe, it, expect, vi } from 'vitest';
import { playEarconOscillators } from './earcons';

function fakeContext(state: AudioContextState) {
    const param = () => ({
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
    });
    const resume = vi.fn(() => Promise.resolve());
    const ctx = {
        state,
        currentTime: 0,
        destination: {},
        resume,
        createOscillator: () => ({ type: 'sine', frequency: param(), connect: vi.fn(), start: vi.fn(), stop: vi.fn() }),
        createGain: () => ({ gain: param(), connect: vi.fn() }),
    } as unknown as AudioContext;
    return { ctx, resume };
}

describe('playEarconOscillators', () => {
    describe('regression: earcons stay silent after a phone call', () => {
        it('resumes a context iOS left interrupted', () => {
            const { ctx, resume } = fakeContext('interrupted');
            playEarconOscillators(ctx, 'bookmark_captured');
            expect(resume).toHaveBeenCalledTimes(1);
        });

        it('leaves a running context alone', () => {
            const { ctx, resume } = fakeContext('running');
            playEarconOscillators(ctx, 'bookmark_failed');
            expect(resume).not.toHaveBeenCalled();
        });
    });
});
