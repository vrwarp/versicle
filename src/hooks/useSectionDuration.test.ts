/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useSectionDuration } from './useSectionDuration';
import { useTTSPlaybackStore } from '@store/useTTSPlaybackStore';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useBookStore } from '@store/useBookStore';

vi.mock('@store/useTTSPlaybackStore');
vi.mock('@store/useTTSSettingsStore', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useTTSSettingsStore: vi.fn(),
}));
vi.mock('@store/useReaderUIStore');
vi.mock('@store/useBookStore');

describe('useSectionDuration', () => {
    let mockState: any;
    let mockReaderUIState: any;
    let mockBookState: any;

    beforeEach(() => {
        mockState = {
            queue: [],
            currentIndex: 0,
            rate: 1.0
        };
        (useTTSPlaybackStore as any).mockImplementation((selector: any) => selector(mockState));
        // The hook derives rate via selectActiveRate(settings); feed it a profile.
        (useTTSSettingsStore as any).mockImplementation((selector: any) => selector({
            get activeLanguage() { return 'en'; },
            get profiles() { return { en: { voiceId: null, rate: mockState.rate, minSentenceLength: 36 } }; },
        }));

        mockReaderUIState = {
            currentBookId: 'test-book-id'
        };
        (useReaderUIStore as any).mockImplementation((selector: any) => selector(mockReaderUIState));

        mockBookState = {
            books: {
                'test-book-id': {}
            }
        };
        (useBookStore as any).mockImplementation((selector: any) => selector(mockBookState));
    });

    it('should return 0 if queue is empty', () => {
        mockState.queue = [];
        const { result } = renderHook(() => useSectionDuration());
        expect(result.current).toEqual({ timeRemaining: 0, progress: 0 });
    });

    it('should calculate time remaining', () => {
         // Queue with 900 chars (1 min at 1.0 rate)
         const text = 'a'.repeat(900);
         mockState.queue = [{ text }];
         mockState.currentIndex = 0;

         const { result } = renderHook(() => useSectionDuration());
         expect(result.current.timeRemaining).toBeCloseTo(1.0);
         expect(result.current.progress).toBe(0);
    });

    it('should handle progress correctly', () => {
         mockState.queue = [{ text: 'a' }, { text: 'b' }];
         mockState.currentIndex = 1;

         const { result } = renderHook(() => useSectionDuration());
         expect(result.current.progress).toBe(50);
    });

    it('should use 300 CPM for Chinese text in a zh book', () => {
         mockBookState.books['test-book-id'].language = 'zh';
         // 300 chars should take 1 min
         const text = '你'.repeat(300);
         mockState.queue = [{ text }];
         mockState.currentIndex = 0;

         const { result } = renderHook(() => useSectionDuration());
         expect(result.current.timeRemaining).toBeCloseTo(1.0);
    });

    it('JIT Fallback: should use 300 CPM if language is undefined and queue has CJK', () => {
         mockBookState.books['test-book-id'].language = undefined;
         // 300 CJK chars should take 1 min
         const text = '你好'.repeat(150); // 300 chars
         mockState.queue = [{ text }];
         mockState.currentIndex = 0;

         const { result } = renderHook(() => useSectionDuration());
         expect(result.current.timeRemaining).toBeCloseTo(1.0);
    });

    it('Default Behavior: should use 900 CPM if language is undefined and queue is Latin', () => {
         mockBookState.books['test-book-id'].language = undefined;
         // 900 Latin chars should take 1 min
         const text = 'Hello world'.repeat(81) + 'Hellowo'; // 900 chars approx
         mockState.queue = [{ text: text.substring(0, 900) }];
         mockState.currentIndex = 0;

         const { result } = renderHook(() => useSectionDuration());
         expect(result.current.timeRemaining).toBeCloseTo(1.0);
    });

    describe('regression: sentences content skipping leaves out take no time', () => {
        it('counts only the items that will be spoken', () => {
             // 900 spoken characters (1 min) around a masked 9000-character table.
             mockState.queue = [
                 { text: 'a'.repeat(450) },
                 { text: 'b'.repeat(9000), isSkipped: true },
                 { text: 'c'.repeat(450) },
             ];
             mockState.currentIndex = 0;

             const { result } = renderHook(() => useSectionDuration());
             expect(result.current.timeRemaining).toBeCloseTo(1.0);
        });

        it('leaves half the time once the first half is spoken', () => {
             mockState.queue = [
                 { text: 'a'.repeat(450) },
                 { text: 'b'.repeat(9000), isSkipped: true },
                 { text: 'c'.repeat(450) },
             ];
             mockState.currentIndex = 1;

             const { result } = renderHook(() => useSectionDuration());
             expect(result.current.timeRemaining).toBeCloseTo(0.5);
        });
    });

    it('Rate Scaling: rate 2.0 should halve the time remaining', () => {
         mockBookState.books['test-book-id'].language = 'zh';
         const text = '你'.repeat(300); // 1 min at 1.0 rate
         mockState.queue = [{ text }];
         mockState.currentIndex = 0;
         mockState.rate = 2.0;

         const { result } = renderHook(() => useSectionDuration());
         expect(result.current.timeRemaining).toBeCloseTo(0.5);
    });

    describe('regression: the estimate follows the text, not the language tag', () => {
        it('times a Chinese book tagged en at the Chinese rate', () => {
            mockBookState.books['test-book-id'].language = 'en';
            mockState.queue = [{ text: '你'.repeat(900) }];
            const { result } = renderHook(() => useSectionDuration());
            expect(result.current.timeRemaining).toBeCloseTo(3);
        });

        it('times English passages in a Chinese book at the English rate', () => {
            mockBookState.books['test-book-id'].language = 'zh';
            mockState.queue = [{ text: '你'.repeat(300) }, { text: 'a'.repeat(900) }];
            const { result } = renderHook(() => useSectionDuration());
            expect(result.current.timeRemaining).toBeCloseTo(2);
        });

        it('times an untagged Chinese section that opens with a Latin title', () => {
            mockState.queue = [{ text: 'Chapter 1' }, { text: '你'.repeat(3000) }];
            const { result } = renderHook(() => useSectionDuration());
            expect(result.current.timeRemaining).toBeCloseTo(10.01);
        });
    });
});
