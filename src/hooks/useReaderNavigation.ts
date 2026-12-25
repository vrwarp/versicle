import { useEffect, useRef } from 'react';
import { breakAudioFollowOnUserScroll } from './useAudioFollowDetach';

interface UseReaderNavigationProps {
    readerViewMode: 'paginated' | 'scrolled';
    scrollWrapperRef: React.RefObject<HTMLDivElement | null>;
    viewerRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * Reader-area wheel + touch navigation (scrolled mode).
 *
 * Keyboard page-turns are not handled here: they are
 * `useReaderPageTurnShortcuts` registrations on the KeyboardShortcutService
 * (src/app/shortcuts/), where scope stacking arbitrates between handlers;
 * the engine's iframe keydown stream feeds the same service via
 * `useReaderEngineKeyBridge`.
 */
export function useReaderNavigation({
    readerViewMode,
    scrollWrapperRef,
    viewerRef
}: UseReaderNavigationProps) {
    const touchStartRef = useRef<{ x: number; y: number } | null>(null);

    // Wheel and Touch events for scrolled mode. Bound in that mode only: the
    // wheel and touchmove listeners are non-passive, and while one is bound the
    // browser waits for the main thread on every gesture over the reader.
    useEffect(() => {
        if (readerViewMode !== 'scrolled') return;
        const wrapper = scrollWrapperRef.current;
        if (!wrapper) return;

        const handleWheel = (e: WheelEvent) => {
            const epubContainer = viewerRef.current?.firstElementChild as HTMLElement;
            if (epubContainer) {
                breakAudioFollowOnUserScroll();
                epubContainer.scrollBy({ top: e.deltaY, left: e.deltaX });
                if (e.cancelable) e.preventDefault();
            }
        };

        const handleTouchStart = (e: TouchEvent) => {
            touchStartRef.current = { y: e.touches[0].clientY, x: e.touches[0].clientX };
        };

        const handleTouchMove = (e: TouchEvent) => {
            if (!touchStartRef.current) return;
            const deltaY = touchStartRef.current.y - e.touches[0].clientY;
            const deltaX = touchStartRef.current.x - e.touches[0].clientX;

            const epubContainer = viewerRef.current?.firstElementChild as HTMLElement;
            if (epubContainer) {
                breakAudioFollowOnUserScroll();
                epubContainer.scrollBy({ top: deltaY, left: deltaX });
                if (e.cancelable) e.preventDefault();
            }

            touchStartRef.current = { y: e.touches[0].clientY, x: e.touches[0].clientX };
        };

        const handleTouchEnd = () => {
            touchStartRef.current = null;
        };

        wrapper.addEventListener('wheel', handleWheel, { passive: false });
        wrapper.addEventListener('touchstart', handleTouchStart, { passive: true });
        wrapper.addEventListener('touchmove', handleTouchMove, { passive: false });
        wrapper.addEventListener('touchend', handleTouchEnd, { passive: true });

        return () => {
            touchStartRef.current = null;
            wrapper.removeEventListener('wheel', handleWheel);
            wrapper.removeEventListener('touchstart', handleTouchStart);
            wrapper.removeEventListener('touchmove', handleTouchMove);
            wrapper.removeEventListener('touchend', handleTouchEnd);
        };
    }, [readerViewMode, scrollWrapperRef, viewerRef]);
}
