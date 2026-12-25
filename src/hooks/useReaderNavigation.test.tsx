import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useReaderNavigation } from './useReaderNavigation';

describe('useReaderNavigation', () => {
  const setup = (readerViewMode: 'paginated' | 'scrolled') => {
    const wrapper = document.createElement('div');
    const viewer = document.createElement('div');
    const container = document.createElement('div');
    const scrollBy = vi.fn();
    container.scrollBy = scrollBy;
    viewer.appendChild(container);
    const bound = vi.spyOn(wrapper, 'addEventListener');
    const view = renderHook(
      (props: { mode: 'paginated' | 'scrolled' }) =>
        useReaderNavigation({
          readerViewMode: props.mode,
          scrollWrapperRef: { current: wrapper },
          viewerRef: { current: viewer },
        }),
      { initialProps: { mode: readerViewMode } },
    );
    const wheel = () => {
      const event = new WheelEvent('wheel', { deltaY: 40, cancelable: true });
      wrapper.dispatchEvent(event);
      return event;
    };
    return { ...view, bound, scrollBy, wheel };
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('scrolls the book when the wheel turns over the margin in scrolled mode', () => {
    const { scrollBy, wheel } = setup('scrolled');
    expect(wheel().defaultPrevented).toBe(true);
    expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 40 }));
  });

  describe('regression: paginated mode binds no blocking gesture listeners', () => {
    it('binds them on entering scrolled mode and drops them on leaving it', () => {
      const { bound, rerender, scrollBy, wheel } = setup('paginated');
      expect(bound).not.toHaveBeenCalled();

      rerender({ mode: 'scrolled' });
      wheel();
      expect(scrollBy).toHaveBeenCalledTimes(1);

      rerender({ mode: 'paginated' });
      expect(wheel().defaultPrevented).toBe(false);
      expect(scrollBy).toHaveBeenCalledTimes(1);
    });
  });
});
