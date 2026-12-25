/**
 * jumpToEnd — go back to a passage that was read (reading history) in the
 * scrolled layout: the END of the passage lands at the bottom of the screen,
 * so what is on screen is what was read. A plain display() puts the target at
 * the top, which shows everything after the passage instead.
 */
import type { ReaderEngine } from '@domains/reader/engine/ReaderEngine';

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * epub.js makes the book's iframe as tall as the chapter and scrolls the
 * element around it. The iframe's own window has nothing to scroll.
 */
function alignEndToBottom(engine: ReaderEngine, cfi: string): void {
  const container = engine.getOverlayContainer();
  const frame = engine.getContentViews()[0]?.window.frameElement;
  const end = engine.getRenderedRange(cfi)?.getBoundingClientRect();
  if (!container || !frame || !end) return;
  if (end.bottom === 0 && end.height === 0) return; // a range with no box says nothing about where it is
  container.scrollTop += frame.getBoundingClientRect().top + end.bottom - container.getBoundingClientRect().bottom;
}

/** The engine is asked for again after every wait: the book can be closed or changed meanwhile. */
export async function jumpToEnd(getEngine: () => ReaderEngine | null, cfi: string): Promise<void> {
  // Displayed twice, like the plain jump: the first can land before the
  // chapter has its final height.
  await getEngine()?.display(cfi);
  await nextFrame();
  await getEngine()?.display(cfi);
  await nextFrame();
  const engine = getEngine();
  if (engine) alignEndToBottom(engine, cfi);
}
