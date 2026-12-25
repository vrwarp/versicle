/**
 * regression: jumpToEnd scrolled-mode resume behavior
 *
 * The end of the CFI range lands at the bottom of the screen. What scrolls is
 * the element epub.js puts around the (chapter-high) iframe: the first version
 * scrolled the iframe's own window, which never moves, and this suite tested a
 * copy of that code, so neither noticed that the jump did nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeReaderEngine } from '@domains/reader/engine/FakeReaderEngine';
import type { ContentView } from '@domains/reader/engine/ReaderEngine';
import { jumpToEnd } from './jumpToEnd';

const CFI = 'epubcfi(/6/2!/4/2/1:0)';

/** An object with nothing but a box: `getBoundingClientRect` is what the jump measures. */
const boxed = (top: number, bottom: number) => ({
  getBoundingClientRect: () => ({ top, bottom, height: bottom - top }) as DOMRect,
});

describe('regression: jumpToEnd scrolled-mode resume behavior', () => {
  let engine: FakeReaderEngine;
  /** The scrolling element: a 500px high screen whose top is at y=60. */
  let container: HTMLElement;

  beforeEach(async () => {
    engine = new FakeReaderEngine();
    await engine.display('chapter1.xhtml');
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      queueMicrotask(() => cb(0));
      return 0;
    });

    container = document.createElement('div');
    container.getBoundingClientRect = boxed(60, 560).getBoundingClientRect;
    container.scrollTop = 1000;
    vi.spyOn(engine, 'getOverlayContainer').mockReturnValue(container);
    // Scrolled down by 1000: the chapter's top is 1000px above the screen's.
    vi.spyOn(engine, 'getContentViews').mockReturnValue([
      { window: { frameElement: boxed(-940, 4060) } } as unknown as ContentView,
    ]);
    // display() left the passage's end at the top of the screen (1000px down the chapter).
    vi.spyOn(engine, 'getRenderedRange').mockReturnValue(boxed(1000, 1020) as unknown as Range);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('scrolls the element around the iframe so the end of the range is at the bottom', async () => {
    await jumpToEnd(() => engine, CFI);

    // -940 + 1020 = y 80, which has to go to y 560.
    expect(container.scrollTop).toBe(1000 + 80 - 560);
  });

  it('displays the target twice before measuring', async () => {
    const display = vi.spyOn(engine, 'display');
    await jumpToEnd(() => engine, CFI);

    expect(display.mock.calls).toEqual([[CFI], [CFI]]);
  });

  it.each([
    ['is not rendered', null],
    ['has no box', boxed(0, 0) as unknown as Range],
  ])('leaves the plain jump as it is when the range %s', async (_, range) => {
    vi.spyOn(engine, 'getRenderedRange').mockReturnValue(range);
    await jumpToEnd(() => engine, CFI);

    expect(container.scrollTop).toBe(1000);
  });

  it('is a no-op without an engine, and when the book closes on the way', async () => {
    await expect(jumpToEnd(() => null, CFI)).resolves.toBeUndefined();

    let asked = 0;
    await jumpToEnd(() => (asked++ === 0 ? engine : null), CFI);
    expect(container.scrollTop).toBe(1000);
  });

  it('reports a location the book cannot display to its caller', async () => {
    vi.spyOn(engine, 'display').mockRejectedValue(new Error('No Section Found'));
    await expect(jumpToEnd(() => engine, CFI)).rejects.toThrow('No Section Found');
  });
});
