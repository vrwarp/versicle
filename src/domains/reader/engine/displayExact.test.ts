import { describe, it, expect, vi } from 'vitest';
import type { Rendition } from 'epubjs';
import { displayExact } from './displayExact';

const PAGE_2_END = 'epubcfi(/6/8!/4/20/5:356)';
const PAGE_3_START = 'epubcfi(/6/8!/4/20/5:357)';
const PAGE_3_END = 'epubcfi(/6/8!/4/24/1:523)';

const fakeRendition = (shownEnd: string | undefined, flow = 'paginated') => {
  const rendition = {
    settings: { flow },
    display: vi.fn(async () => undefined),
    next: vi.fn(async () => undefined),
    currentLocation: vi.fn(() => (shownEnd ? { start: { cfi: 'x' }, end: { cfi: shownEnd } } : undefined)),
  };
  return rendition as unknown as Rendition & typeof rendition;
};

describe('regression: a saved position opens on the page that contains it', () => {
  it('turns forward once when the page shown ends before the position', async () => {
    const r = fakeRendition(PAGE_2_END);
    await displayExact(r, PAGE_3_START);
    expect(r.display).toHaveBeenCalledWith(PAGE_3_START);
    expect(r.next).toHaveBeenCalledTimes(1);
  });

  it('stays put when the position is on the page shown', async () => {
    const r = fakeRendition(PAGE_3_END);
    await displayExact(r, PAGE_3_START);
    expect(r.next).not.toHaveBeenCalled();
  });

  it('stays put when the page shown ends exactly at the position', async () => {
    const r = fakeRendition(PAGE_2_END);
    await displayExact(r, PAGE_2_END);
    expect(r.next).not.toHaveBeenCalled();
  });

  it('stays put when there is no position, or none that can be read, or none to compare it with', async () => {
    const start = fakeRendition(PAGE_2_END);
    await displayExact(start);
    expect(start.display).toHaveBeenCalledWith(undefined);
    expect(start.currentLocation).not.toHaveBeenCalled();

    const link = fakeRendition(PAGE_2_END);
    await displayExact(link, 'chapter3.xhtml');
    expect(link.currentLocation).not.toHaveBeenCalled();

    const broken = fakeRendition(PAGE_2_END);
    await displayExact(broken, 'epubcfi(');
    expect(broken.next).not.toHaveBeenCalled();

    const measuring = fakeRendition(undefined);
    measuring.currentLocation.mockReturnValue({ start: { cfi: 'x' } } as never);
    await expect(displayExact(measuring, PAGE_3_START)).resolves.toBeUndefined();
    measuring.currentLocation.mockImplementation(() => {
      throw new Error('the view is gone');
    });
    await expect(displayExact(measuring, PAGE_3_START)).resolves.toBeUndefined();
    expect(measuring.next).not.toHaveBeenCalled();
  });

  it('leaves chapter links, scrolled layouts and unmeasurable pages alone', async () => {
    const href = fakeRendition(PAGE_2_END);
    await displayExact(href, 'chapter3.xhtml');
    expect(href.next).not.toHaveBeenCalled();

    const scrolled = fakeRendition(PAGE_2_END, 'scrolled-doc');
    await displayExact(scrolled, PAGE_3_START);
    expect(scrolled.next).not.toHaveBeenCalled();

    const unknown = fakeRendition(undefined);
    await displayExact(unknown, PAGE_3_START);
    expect(unknown.next).not.toHaveBeenCalled();
  });
});
