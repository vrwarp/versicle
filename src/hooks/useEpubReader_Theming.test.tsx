/**
 * Theme-change reflow semantics.
 *
 * Calling `flow()` + `display(currentLoc)` on every input change would make
 * a theme/font tweak reflow the book and fire a spurious relocation event
 * (which feeds the session recorder). The reflow happens ONLY when the view
 * mode actually changed. This suite pins the hook-level behavior;
 * epubTheming.test.ts pins the module parameter.
 */
import React, { useEffect, useRef } from 'react';
import { render, waitFor, act } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import JSZip from 'jszip';
import ePub from 'epubjs';
import { bookContent } from '@data/repos/bookContent';
import { arrivedByJump, resetNavigationIntentForTests } from '@domains/reader/session/navigationIntent';
import { useEpubReader, type EpubReaderOptions } from './useEpubReader';
import { usePreferencesStore } from '@store/usePreferencesStore';
import { useBookStore } from '@store/useBookStore';
import type { BookMetadata } from '~types/book';

vi.mock('@data/repos/bookContent', () => ({
  bookContent: {
    getBookFile: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
    getLocations: vi.fn().mockResolvedValue(null),
    saveLocations: vi.fn().mockResolvedValue(undefined),
  },
}));

const slot = vi.hoisted(() => ({
  flow: null as ReturnType<typeof vi.fn> | null,
  display: null as ReturnType<typeof vi.fn> | null,
  select: null as ReturnType<typeof vi.fn> | null,
  /** The CSS rules the hook last handed the book. */
  rules: null as ReturnType<typeof vi.fn> | null,
  /** For each display of the book: whether the relocation it causes is a jump. */
  jumps: [] as boolean[],
}));

vi.mock('epubjs', () => ({
  default: vi.fn().mockImplementation(() => ({
    renderTo: vi.fn().mockImplementation((element: HTMLElement) => {
      const iframe = document.createElement('iframe');
      element.appendChild(iframe);
      slot.flow = vi.fn();
      slot.display = vi.fn(async () => {
        slot.jumps.push(arrivedByJump());
        resetNavigationIntentForTests();
      });
      slot.select = vi.fn();
      slot.rules = vi.fn();
      return {
        themes: {
          register: vi.fn(),
          select: slot.select,
          fontSize: vi.fn(),
          font: vi.fn(),
          default: slot.rules,
        },
        display: slot.display,
        on: vi.fn(),
        off: vi.fn(),
        hooks: { content: { register: vi.fn() } },
        spread: vi.fn(),
        flow: slot.flow,
        resize: vi.fn(),
        getRange: vi.fn(),
        getContents: vi.fn(() => []),
        location: { start: { cfi: 'epubcfi(/6/4!/4/2)' } },
      };
    }),
    loaded: { navigation: Promise.resolve({ toc: [] }) },
    ready: Promise.resolve(),
    destroy: vi.fn(),
    locations: {
      generate: vi.fn().mockResolvedValue(undefined),
      save: vi.fn(() => '[]'),
      load: vi.fn(),
      percentageFromCfi: vi.fn(),
      length: vi.fn(() => 0),
    },
    spine: { get: vi.fn(), hooks: { serialize: { register: vi.fn() } } },
  })),
}));

const CUSTOM_THEME = { bg: '#fff', fg: '#000' };

const TestHost: React.FC<{
  theme?: string;
  viewMode?: 'paginated' | 'scrolled';
  initialLocation?: string;
}> = ({ theme = 'light', viewMode = 'paginated', initialLocation }) => {
  const viewerRef = useRef<HTMLDivElement>(null);
  const options: EpubReaderOptions = {
    viewMode,
    currentTheme: theme,
    customTheme: CUSTOM_THEME,
    fontFamily: 'serif',
    fontSize: 100,
    lineHeight: 1.5,
    shouldForceFont: false,
    initialLocation,
  };
  useEpubReader('theming-book', viewerRef as unknown as React.RefObject<HTMLElement>, options);
  return <div ref={viewerRef} data-testid="viewer" />;
};

describe('regression: theme change does not reflow (D5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    slot.flow = null;
    useBookStore.setState({ books: {} });
    usePreferencesStore.setState({
      showPinyin: false,
      forceTraditionalChinese: false,
      pinyinSize: 100,
    });
  });

  const boot = async () => {
    const view = render(<TestHost />);
    // The settings effect ran at least once post-ready.
    await waitFor(() => expect(slot.select).toHaveBeenCalled());
    return view;
  };

  it('initial application never reflows (renderTo already has the mode)', async () => {
    await boot();
    expect(slot.flow).not.toHaveBeenCalled();
  });

  it('a new start location for the open book does not re-apply the theme', async () => {
    const { rerender } = await boot();
    slot.select!.mockClear();

    rerender(<TestHost initialLocation="epubcfi(/6/8!/4/2)" />);
    expect(slot.select).not.toHaveBeenCalled();

    rerender(<TestHost initialLocation="epubcfi(/6/8!/4/2)" theme="dark" />);
    expect(slot.select).toHaveBeenCalled();
  });

  it('initial theme application re-displays to correct potential layout shifts', async () => {
    await boot();
    // 1st call: initial book display (startLocation)
    // 2nd call: post-theming re-scroll
    expect(slot.display).toHaveBeenCalledTimes(2);
    // Verified it re-displays the current location (which defaults to book location in mock)
    expect(slot.display).toHaveBeenLastCalledWith('epubcfi(/6/4!/4/2)');
  });

  // The reading list gives a finish date to whoever reads into the last pages.
  // Opening a note there, or the place another device was at, is not that.
  it('regression: opening a book counts as a jump, not as reading up to there', async () => {
    slot.jumps = [];
    await boot();
    await waitFor(() => expect(slot.jumps).toEqual([true, true]));
  });

  it('a theme-only change re-themes without flow()/display()', async () => {
    const view = await boot();
    slot.display!.mockClear();

    view.rerender(<TestHost theme="dark" />);

    await waitFor(() => expect(slot.select).toHaveBeenCalledWith('dark'));
    expect(slot.flow).not.toHaveBeenCalled();
    expect(slot.display).not.toHaveBeenCalled();
  });

  it('a view-mode change reflows and restores the location', async () => {
    const view = await boot();
    slot.display!.mockClear();

    view.rerender(<TestHost viewMode="scrolled" />);

    await waitFor(() => expect(slot.flow).toHaveBeenCalledWith('scrolled-doc'));
    expect(slot.display).toHaveBeenCalledWith('epubcfi(/6/4!/4/2)');
  });
});

/**
 * The app hands this hook a LIVE library projection: `useBook` returns a new
 * object on every progress write (every page turn, every TTS sentence), and
 * an unconditional `setMetadata` in the metadata effect would commit a
 * SECOND full render pass of the host (the whole reader tree, none of which is
 * memoized) for fields the hook never reads.
 */
describe('regression: a progress-only metadata change does not re-render the reader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    slot.flow = null;
    useBookStore.setState({ books: {} });
    usePreferencesStore.setState({
      showPinyin: false,
      forceTraditionalChinese: false,
      pinyinSize: 100,
    });
  });

  const BASE_METADATA: BookMetadata = {
    id: 'metadata-book',
    title: 'Metadata Book',
    author: 'Author',
    addedAt: 0,
    baseFontSize: 16,
    baseLineHeight: 24,
    progress: 0.1,
    currentCfi: 'epubcfi(/6/4!/4/2)',
  };

  // Commit counter, bumped from a dep-less effect (one run per commit) so the
  // test can assert how many render passes one prop change costs.
  let commits = 0;

  const MetadataHost: React.FC<{ metadata: BookMetadata }> = ({ metadata }) => {
    const viewerRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
      commits += 1;
    });
    const options: EpubReaderOptions = {
      viewMode: 'paginated',
      currentTheme: 'light',
      customTheme: { bg: '#fff', fg: '#000' },
      fontFamily: 'serif',
      fontSize: 100,
      lineHeight: 1.5,
      shouldForceFont: false,
      metadata,
    };
    useEpubReader('metadata-book', viewerRef as unknown as React.RefObject<HTMLElement>, options);
    return <div ref={viewerRef} data-testid="viewer" />;
  };

  /** Let the async load pipeline finish committing before counting. */
  const settle = async () => {
    let previous = -1;
    for (let i = 0; i < 20 && previous !== commits; i += 1) {
      previous = commits;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  };

  it('commits once for a re-render whose consumed metadata fields are unchanged', async () => {
    commits = 0;
    const view = render(<MetadataHost metadata={BASE_METADATA} />);
    await waitFor(() => expect(slot.select).toHaveBeenCalled());
    await settle();

    const before = commits;

    // A progress write: a NEW object, same theme-relevant fields.
    // (baseLineHeight is not one of them: the reader does not normalize
    // leading against the book, so it rides along here as a no-op too.)
    view.rerender(
      <MetadataHost
        metadata={{
          ...BASE_METADATA,
          progress: 0.2,
          currentCfi: 'epubcfi(/6/6!/4/2)',
          baseLineHeight: 30,
        }}
      />,
    );
    await settle();

    // Exactly the caller's own render — no extra commit from setMetadata.
    expect(commits).toBe(before + 1);
  });

  it('still commits when a consumed metadata field changes', async () => {
    commits = 0;
    const view = render(<MetadataHost metadata={BASE_METADATA} />);
    await waitFor(() => expect(slot.select).toHaveBeenCalled());
    await settle();

    const before = commits;

    view.rerender(<MetadataHost metadata={{ ...BASE_METADATA, baseFontSize: 20 }} />);
    await settle();

    expect(commits).toBeGreaterThan(before + 1);
  });
});

describe('regression: a book opens in the reader without its navigation document', () => {
  const OPTIONS: EpubReaderOptions = {
    viewMode: 'paginated',
    currentTheme: 'light',
    customTheme: { bg: '#fff', fg: '#000' },
    fontFamily: 'serif',
    fontSize: 100,
    lineHeight: 1.5,
    shouldForceFont: false,
  };

  /** The real epub.js book over `files`; only drawing it on screen is left to the mock. */
  const useRealBook = async (files: Record<string, string>) => {
    const { default: realEPub } = await vi.importActual<typeof import('epubjs')>('epubjs');
    const zip = new JSZip();
    for (const [name, text] of Object.entries(files)) zip.file(name, text);
    vi.mocked(bookContent.getBookFile).mockResolvedValueOnce(await zip.generateAsync({ type: 'arraybuffer' }));
    const { renderTo } = ePub('');
    vi.mocked(ePub).mockImplementationOnce((data) => {
      const book = realEPub(data as ArrayBuffer);
      vi.spyOn(book, 'renderTo').mockImplementation(renderTo);
      vi.spyOn(book.locations, 'generate').mockResolvedValue([]);
      return book;
    });
  };

  const container =
    '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>' +
    '<rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
  const opf =
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Tide</dc:title></metadata>' +
    '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
    '<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>';

  const Host: React.FC<{ onState: (state: { isReady: boolean; isLoading: boolean; error: string | null }) => void }> = ({ onState }) => {
    const viewerRef = useRef<HTMLDivElement>(null);
    const { isReady, isLoading, error } = useEpubReader('tide', viewerRef as unknown as React.RefObject<HTMLElement>, OPTIONS);
    useEffect(() => onState({ isReady, isLoading, error }));
    return <div ref={viewerRef} />;
  };

  it('shows the first page', async () => {
    await useRealBook({ 'META-INF/container.xml': container, 'content.opf': opf, 'a.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Ebb.</p></body></html>' });
    const onState = vi.fn();
    render(<Host onState={onState} />);
    await waitFor(() => expect(onState).toHaveBeenLastCalledWith({ isReady: true, isLoading: false, error: null }));
  });

  it('says so when the book cannot be opened at all', async () => {
    await useRealBook({ 'META-INF/container.xml': container });
    const onState = vi.fn();
    render(<Host onState={onState} />);
    await waitFor(() =>
      expect(onState).toHaveBeenLastCalledWith({ isReady: false, isLoading: false, error: expect.stringContaining('could not be opened') }),
    );
  });
});

describe('regression: the room for pinyin is made only in Chinese books', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBookStore.setState({ books: {} });
    usePreferencesStore.setState({ showPinyin: true, forceTraditionalChinese: false, pinyinSize: 100 });
  });

  const Host: React.FC<{ language: string }> = ({ language }) => {
    const viewerRef = useRef<HTMLDivElement>(null);
    useEpubReader('leading-book', viewerRef as unknown as React.RefObject<HTMLElement>, {
      viewMode: 'paginated',
      currentTheme: 'light',
      customTheme: { bg: '#fff', fg: '#000' },
      fontFamily: 'serif',
      fontSize: 100,
      lineHeight: 1.5,
      shouldForceFont: false,
      metadata: { id: 'leading-book', title: 'T', author: 'A', addedAt: 0, language },
    });
    return <div ref={viewerRef} />;
  };

  it.each([
    ['en', '1.5'],
    ['zh', '1.8'],
    ['zh-TW', '1.8'],
  ])('a %s book with pinyin switched on gets leading %s', async (language, leading) => {
    render(<Host language={language} />);
    await waitFor(() => expect(slot.select).toHaveBeenCalled());
    const css = JSON.stringify(slot.rules!.mock.calls);
    expect(css).toContain(`"line-height":"${leading} !important"`);
  });
});
