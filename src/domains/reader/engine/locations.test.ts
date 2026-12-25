/**
 * The CFI↔percentage registry: loaded from IDB when present, generated in
 * the background otherwise. The `isCurrent()` guards are the interesting
 * part — without them a book closed mid-generate would persist a registry
 * belonging to a book the user had already left.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { CHARS_PER_LOCATION, type SectionLengths } from './progressEstimate';

const getLocations = vi.fn();
const saveLocations = vi.fn();
const getBookStructure = vi.fn();
const measured: string[] = [];

vi.mock('@data/repos/bookContent', () => ({
  bookContent: {
    getLocations: (...args: unknown[]) => getLocations(...args),
    saveLocations: (...args: unknown[]) => saveLocations(...args),
    getBookStructure: (...args: unknown[]) => getBookStructure(...args),
  },
}));

vi.mock('@lib/perf', () => ({
  measureSince: (label: string) => measured.push(label),
}));

const { initializeLocations: initialize } = await import('./locations');
type Deps = Parameters<typeof initialize>[0];
const initializeLocations = (deps: Omit<Deps, 'onGenerating'> & Partial<Deps>) =>
  initialize({ onGenerating: () => undefined, ...deps });

/** A Book stub exposing just the locations surface the module touches. */
const makeBook = (generateResult: Promise<unknown> = Promise.resolve()) => {
  const load = vi.fn();
  const generate = vi.fn(() => generateResult);
  const save = vi.fn(() => 'generated-registry');

  return {
    book: { locations: { load, generate, save } } as never,
    load,
    generate,
    save,
  };
};

beforeEach(() => {
  getLocations.mockReset();
  saveLocations.mockReset();
  saveLocations.mockResolvedValue(undefined);
  getBookStructure.mockReset();
  getBookStructure.mockResolvedValue(undefined);
  measured.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('initializeLocations with a saved registry', () => {
  it('loads it and reports ready without generating', async () => {
    getLocations.mockResolvedValue({ locations: 'saved-registry' });

    const { book, load, generate } = makeBook();
    const onReady = vi.fn();

    await initializeLocations({ book, bookId: 'b1', isCurrent: () => true, onReady });

    expect(load).toHaveBeenCalledWith('saved-registry');
    expect(generate).not.toHaveBeenCalled();
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(saveLocations).not.toHaveBeenCalled();
  });

  it('does nothing once the book is no longer current', async () => {
    getLocations.mockResolvedValue({ locations: 'saved-registry' });

    const { book, load, generate } = makeBook();
    const onReady = vi.fn();

    await initializeLocations({ book, bookId: 'b1', isCurrent: () => false, onReady });

    expect(load).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
  });
});

describe('initializeLocations without a saved registry', () => {
  it('generates at 1000-character granularity and persists the result', async () => {
    getLocations.mockResolvedValue(null);

    const { book, generate, save } = makeBook();
    const onReady = vi.fn();

    await initializeLocations({ book, bookId: 'b1', isCurrent: () => true, onReady });
    await vi.waitFor(() => { expect(onReady).toHaveBeenCalled(); });

    expect(generate).toHaveBeenCalledWith(1000);
    expect(save).toHaveBeenCalled();
    expect(saveLocations).toHaveBeenCalledWith('b1', 'generated-registry');
  });

  /*
   * epub.js sleeps `pause` ms between sections; the default of 100 makes a
   * long book take many seconds before percentages work at all.
   */
  it('shortens the inter-section pause from the epub.js default', async () => {
    getLocations.mockResolvedValue(null);

    const { book } = makeBook();

    await initializeLocations({ book, bookId: 'b1', isCurrent: () => true, onReady: vi.fn() });

    expect((book as unknown as { locations: { pause: number } }).locations.pause).toBe(10);
  });

  it('resolves before generation finishes — it must not block first paint', async () => {
    getLocations.mockResolvedValue(null);

    let releaseGenerate: () => void = () => {};
    const pending = new Promise<void>((resolve) => { releaseGenerate = resolve; });
    const { book, save } = makeBook(pending);
    const onReady = vi.fn();

    await initializeLocations({ book, bookId: 'b1', isCurrent: () => true, onReady });

    expect(save).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();

    releaseGenerate();
    await vi.waitFor(() => { expect(onReady).toHaveBeenCalled(); });
  });

  /*
   * The two post-generate guards are separate: one before persisting, one
   * before reporting ready. Losing either lets a closed book write.
   */
  it('does not persist when the book was closed during generation', async () => {
    getLocations.mockResolvedValue(null);

    let releaseGenerate: () => void = () => {};
    const pending = new Promise<void>((resolve) => { releaseGenerate = resolve; });
    const { book, save } = makeBook(pending);
    const onReady = vi.fn();
    let current = true;

    await initializeLocations({ book, bookId: 'b1', isCurrent: () => current, onReady });

    current = false;
    releaseGenerate();
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    expect(save).not.toHaveBeenCalled();
    expect(saveLocations).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
  });

  describe('regression: a failed save does not leave the book at 0%', () => {
    it('reports ready before persisting, so percentages work even when storage is full', async () => {
      getLocations.mockResolvedValue(null);
      const calls: string[] = [];
      saveLocations.mockImplementation(async () => {
        calls.push('save');
        throw new Error('QuotaExceededError');
      });
      const { book } = makeBook();
      const onReady = vi.fn(() => calls.push('ready'));

      await initializeLocations({ book, bookId: 'b1', isCurrent: () => true, onReady });
      await vi.waitFor(() => { expect(calls).toContain('save'); });

      expect(calls).toEqual(['ready', 'save']);
      expect(onReady).toHaveBeenCalledTimes(1);
    });
  });

  /* A generation failure must be logged, never left as an unhandled rejection. */
  it('swallows a generation failure without rejecting', async () => {
    getLocations.mockResolvedValue(null);

    const { book } = makeBook(Promise.reject(new Error('generate blew up')));
    const onReady = vi.fn();

    await expect(
      initializeLocations({ book, bookId: 'b1', isCurrent: () => true, onReady }),
    ).resolves.toBeUndefined();

    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(onReady).not.toHaveBeenCalled();
  });
});

describe('regression: progress can be estimated while the registry is generated', () => {
  const structure = { bookId: 'b1', toc: [], spineItems: [{ id: 'a.xhtml', characterCount: 1200, index: 0 }, { id: 'b.xhtml', characterCount: 0, index: 1 }] };

  it('hands over the stored section lengths before generation starts', async () => {
    getLocations.mockResolvedValue(undefined);
    getBookStructure.mockResolvedValue(structure);
    const { book, generate } = makeBook(new Promise(() => {}));
    const onGenerating = vi.fn(() => { expect(generate).not.toHaveBeenCalled(); });

    await initializeLocations({ book, bookId: 'b1', isCurrent: () => true, onReady: vi.fn(), onGenerating });

    expect(onGenerating).toHaveBeenCalledExactlyOnceWith(new Map([['a.xhtml', 1200], ['b.xhtml', 0]]));
    expect(generate).toHaveBeenCalled();
  });

  it.each([
    ['not stored', () => getBookStructure.mockResolvedValue(undefined)],
    ['not readable', () => getBookStructure.mockRejectedValue(new Error('storage'))],
  ])('generates all the same when they are %s', async (_, given) => {
    given();
    getLocations.mockResolvedValue(undefined);
    const { book } = makeBook();
    const onGenerating = vi.fn();
    const onReady = vi.fn();

    await initializeLocations({ book, bookId: 'b1', isCurrent: () => true, onReady, onGenerating });

    expect(onGenerating).toHaveBeenCalledExactlyOnceWith(new Map());
    await vi.waitFor(() => { expect(onReady).toHaveBeenCalled(); });
  });

  it('does not ask for an estimate when a registry is saved, or the book was closed', async () => {
    const onGenerating = vi.fn();
    getLocations.mockResolvedValue({ locations: 'saved-registry' });
    await initializeLocations({ book: makeBook().book, bookId: 'b1', isCurrent: () => true, onReady: vi.fn(), onGenerating });
    getLocations.mockResolvedValue(undefined);
    await initializeLocations({ book: makeBook().book, bookId: 'b1', isCurrent: () => false, onReady: vi.fn(), onGenerating });
    expect(onGenerating).not.toHaveBeenCalled();
  });
});

describe('initializeLocations — instrumentation', () => {
  const deps = (book: never) => ({
    book,
    bookId: 'book-1',
    isCurrent: () => true,
    onReady: () => undefined,
  });

  it('times the LOAD path under its own label', async () => {
    getLocations.mockResolvedValue({ locations: 'saved-registry' });
    const { book } = makeBook();

    await initializeLocations(deps(book));

    expect(measured).toEqual(['reader:locations-load']);
  });

  it('times the GENERATE path under a distinct label', async () => {
    getLocations.mockResolvedValue(undefined);
    const { book } = makeBook();

    await initializeLocations(deps(book));
    await new Promise((r) => setTimeout(r, 0));

    expect(measured).toEqual(['reader:locations-generate']);
  });

  it('names the module when a generation failure is logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getLocations.mockResolvedValue(undefined);
    const { book } = makeBook(Promise.reject(new Error('epubjs exploded')));

    await initializeLocations(deps(book));
    await new Promise((r) => setTimeout(r, 0));

    const line = warn.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
    expect(line).toContain('[reader-locations]');
    expect(line).toContain('Location generation failed');
  });
});

describe('regression: a Chinese book has locations of the size of a page', () => {
  const open = async (language: string) => {
    getLocations.mockResolvedValue(null);
    getBookStructure.mockResolvedValue({ spineItems: [{ id: 'c1.xhtml', characterCount: 1200, index: 0 }] });
    const { book, generate } = makeBook();
    Object.assign(book, { packaging: { metadata: { language } } });
    const onGenerating = vi.fn();
    await initializeLocations({ book, bookId: 'b1', isCurrent: () => true, onGenerating, onReady: vi.fn() });
    const lengths = onGenerating.mock.calls[0][0] as SectionLengths;
    return { generate, lengths };
  };

  it.each(['zh', 'zh-CN', 'zh-Hant-TW', 'zh_HK', 'chi'])('%s: 400 characters, and an estimate that agrees', async (language) => {
    const { generate, lengths } = await open(language);
    expect(generate).toHaveBeenCalledWith(400);
    // 1200 characters fill three locations.
    expect(lengths.get('c1.xhtml')! / CHARS_PER_LOCATION).toBe(3);
  });

  it.each(['en', 'fr-FR', ''])('%j: 1000 as before', async (language) => {
    const { generate, lengths } = await open(language);
    expect(generate).toHaveBeenCalledWith(1000);
    expect(lengths.get('c1.xhtml')).toBe(1200);
  });
});
