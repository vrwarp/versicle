/**
 * `epubTheming` — the three rendition-facing entry points.
 *
 * epubThemingPure.test.ts owns the arithmetic and CSS-building helpers;
 * epubTheming.test.ts owns the characterization pins. This file
 * covers what neither reaches: what `registerBaseThemes` / `applyReaderTheme`
 * actually push into epub.js, and the per-section normalization
 * `injectContentExtras` performs on a real (jsdom) document — including the
 * rule that only a FLOW change reflows, since a spurious reflow per
 * settings tweak is what this contract exists to prevent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Contents, Rendition } from 'epubjs';
// @ts-expect-error — epubjs ships declarations only for its package barrel
import EpubThemes from 'epubjs/src/themes';
// @ts-expect-error — epubjs ships declarations only for its package barrel
import EpubContents from 'epubjs/src/contents';
import {
  applyNeutralPresentation,
  applyReaderTheme,
  injectContentExtras,
  registerBaseThemes,
  type ReaderThemeSpec,
} from './epubTheming';

const spec = (over: Partial<ReaderThemeSpec> = {}): ReaderThemeSpec => ({
  viewMode: 'paginated',
  currentTheme: 'light',
  customTheme: { bg: '#ffffff', fg: '#000000' },
  fontFamily: 'Georgia',
  fontSize: 100,
  lineHeight: 1.5,
  shouldForceFont: false,
  showPinyin: false,
  ...over,
});

interface ThemesSpy {
  registered: Array<[string, Record<string, unknown>]>;
  defaults: unknown[];
  selected: string[];
  fontSizes: string[];
  fonts: string[];
}

interface RenditionSpy {
  rendition: Rendition;
  themes: ThemesSpy;
  flows: string[];
  displayed: string[];
  contents: Contents[];
}

const makeRendition = (
  over: { location?: unknown; contents?: Contents[] } = {}
): RenditionSpy => {
  const themes: ThemesSpy = {
    registered: [],
    defaults: [],
    selected: [],
    fontSizes: [],
    fonts: [],
  };
  const flows: string[] = [];
  const displayed: string[] = [];
  const contents = over.contents ?? [];
  const rendition = {
    themes: {
      register: (name: string, rules: Record<string, unknown>) =>
        themes.registered.push([name, rules]),
      default: (rules: unknown) => themes.defaults.push(rules),
      select: (name: string) => themes.selected.push(name),
      fontSize: (size: string) => themes.fontSizes.push(size),
      font: (family: string) => themes.fonts.push(family),
    },
    location: over.location,
    flow: (mode: string) => flows.push(mode),
    display: (target: string) => displayed.push(target),
    getContents: () => contents,
  } as unknown as Rendition;
  return { rendition, themes, flows, displayed, contents };
};

/** The line-height rule `applyReaderTheme` published: on which elements, and what. */
const publishedLineHeightRule = (r: RenditionSpy): { selectors: string[]; value: string } => {
  for (const rules of r.themes.defaults) {
    if (typeof rules !== 'object' || rules === null) continue;
    for (const [selector, declarations] of Object.entries(
      rules as Record<string, Record<string, string>>
    )) {
      if (declarations && 'line-height' in declarations) {
        return {
          selectors: selector.split(',').map((one) => one.trim()),
          value: declarations['line-height'],
        };
      }
    }
  }
  throw new Error('applyReaderTheme published no line-height rule');
};

/**
 * Sections are real iframes at runtime; jsdom only builds a live
 * `styleSheets` collection for a document with a browsing context, so the
 * fixture uses one too rather than a detached `createHTMLDocument`.
 */
const frames: HTMLIFrameElement[] = [];
const makeContents = (html = '<p>Body</p>'): Contents => {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  frames.push(frame);
  const doc = frame.contentDocument as Document;
  doc.body.innerHTML = html;
  return { document: doc } as unknown as Contents;
};

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  while (frames.length) frames.pop()?.remove();
});

describe('registerBaseThemes', () => {
  it('registers exactly light, dark and sepia', () => {
    const r = makeRendition();

    registerBaseThemes(r.rendition);

    expect(r.themes.registered.map(([name]) => name)).toEqual(['light', 'dark', 'sepia']);
  });

  it('gives each theme a distinct body background and foreground', () => {
    const r = makeRendition();

    registerBaseThemes(r.rendition);

    const bodies = r.themes.registered.map(
      ([, rules]) => (rules as Record<string, Record<string, string>>).body
    );
    expect(bodies).toEqual([
      { background: '#ffffff !important', color: '#000000 !important' },
      { background: '#1a1a1a !important', color: '#f5f5f5 !important' },
      { background: '#f4ecd8 !important', color: '#5b4636 !important' },
    ]);
  });

  it('forces publisher text to inherit, so a theme is never fought by the book', () => {
    const r = makeRendition();

    registerBaseThemes(r.rendition);

    for (const [, rules] of r.themes.registered) {
      expect((rules as Record<string, Record<string, string>>)['p, div, span, h1, h2, h3, h4, h5, h6']).toEqual({
        color: 'inherit !important',
        background: 'transparent !important',
      });
    }
  });

  it('gives dark a legible link colour, not the default blue', () => {
    const r = makeRendition();

    registerBaseThemes(r.rendition);

    const links = r.themes.registered.map(
      ([, rules]) => (rules as Record<string, Record<string, string>>)['a:any-link'].color
    );
    expect(links).toEqual(['#0000ee !important', '#6ab0f3 !important', '#0000ee !important']);
  });
});

describe('regression: link colour must not paint destination anchors', () => {
  // `<a id="chap01"/>` in a text/html-parsed section becomes an open <a>
  // wrapping the rest of the chapter; a bare `a` rule turned it all link-blue.
  it('no registered theme styles a bare `a`', () => {
    const r = makeRendition();

    registerBaseThemes(r.rendition);
    applyReaderTheme(r.rendition, spec({ currentTheme: 'light' }), { flowModeChanged: false });

    expect(r.themes.registered).toHaveLength(4);
    for (const [, rules] of r.themes.registered) {
      expect(Object.keys(rules)).not.toContain('a');
      expect(Object.keys(rules)).toContain('a:any-link');
    }
  });
});

describe('applyReaderTheme — what reaches epub.js', () => {
  it('registers the custom theme from the spec colours and selects the active one', () => {
    const r = makeRendition();

    applyReaderTheme(r.rendition, spec({ currentTheme: 'sepia', customTheme: { bg: '#111', fg: '#eee' } }), {
      flowModeChanged: false,
    });

    const [name, rules] = r.themes.registered[0];
    expect(name).toBe('custom');
    expect((rules as Record<string, Record<string, string>>).body).toEqual({
      background: '#111 !important',
      color: '#eee !important',
    });
    expect(r.themes.selected).toEqual(['sepia']);
  });

  it('falls back to white-on-black-on-blue when the custom colours are missing', () => {
    const r = makeRendition();

    applyReaderTheme(
      r.rendition,
      spec({ customTheme: undefined as unknown as ReaderThemeSpec['customTheme'] }),
      { flowModeChanged: false }
    );

    const rules = r.themes.registered[0][1] as Record<string, Record<string, string>>;
    expect(rules.body).toEqual({
      background: '#ffffff !important',
      color: '#000000 !important',
    });
    // The link fallback is the built-in blue, NOT the body foreground default.
    expect(rules['a:any-link']).toEqual({ color: '#0000ee !important' });
  });

  it('uses the custom FOREGROUND for links when one is set', () => {
    const r = makeRendition();

    applyReaderTheme(r.rendition, spec({ customTheme: { bg: '#000', fg: '#abcdef' } }), {
      flowModeChanged: false,
    });

    const rules = r.themes.registered[0][1] as Record<string, Record<string, string>>;
    expect(rules['a:any-link']).toEqual({ color: '#abcdef !important' });
  });

  it('pushes the NORMALIZED font family', () => {
    const r = makeRendition();

    applyReaderTheme(r.rendition, spec({ fontSize: 125, fontFamily: 'PT Sans Narrow' }), {
      flowModeChanged: false,
    });

    expect(r.themes.fonts).toEqual(['Versicle Sans Narrow']);
  });

  it('publishes the computed line height to both p and body', () => {
    const r = makeRendition();

    applyReaderTheme(r.rendition, spec({ lineHeight: 1.75 }), { flowModeChanged: false });

    const rule = publishedLineHeightRule(r);
    expect(rule.value).toBe('1.75 !important');
    expect(rule.selectors).toEqual(expect.arrayContaining(['p', 'body']));
  });

  it('does NOT reflow when only colours or typography changed (D5)', () => {
    const r = makeRendition({ location: { start: { cfi: 'epubcfi(here)' } } });

    applyReaderTheme(r.rendition, spec(), { flowModeChanged: false });

    expect(r.flows).toEqual([]);
    expect(r.displayed).toEqual([]);
  });

  it('reflows and restores the position when the flow mode changed', () => {
    const r = makeRendition({ location: { start: { cfi: 'epubcfi(here)' } } });

    applyReaderTheme(r.rendition, spec({ viewMode: 'scrolled' }), { flowModeChanged: true });

    expect(r.flows).toEqual(['scrolled-doc']);
    expect(r.displayed).toEqual(['epubcfi(here)']);
  });

  it('maps paginated mode to the paginated flow', () => {
    const r = makeRendition({ location: { start: { cfi: 'x' } } });

    applyReaderTheme(r.rendition, spec({ viewMode: 'paginated' }), { flowModeChanged: true });

    expect(r.flows).toEqual(['paginated']);
  });

  it('reflows without a restore when there is no location yet', () => {
    const r = makeRendition({ location: undefined });

    applyReaderTheme(r.rendition, spec({ viewMode: 'scrolled' }), { flowModeChanged: true });

    expect(r.flows).toEqual(['scrolled-doc']);
    expect(r.displayed).toEqual([]);
  });

  it('injects the forced styles into every live section immediately', () => {
    const one = makeContents();
    const two = makeContents();
    const r = makeRendition({ contents: [one, two] });

    applyReaderTheme(r.rendition, spec({ shouldForceFont: true }), { flowModeChanged: false });

    for (const contents of [one, two]) {
      expect(contents.document.getElementById('force-theme-style')).not.toBeNull();
    }
  });

  it('skips a content view whose document is gone', () => {
    const r = makeRendition({ contents: [{ document: null } as unknown as Contents] });

    expect(() =>
      applyReaderTheme(r.rendition, spec(), { flowModeChanged: false })
    ).not.toThrow();
  });

  it('returns a re-applier the content hook can call on each section load', () => {
    const contents = makeContents();
    const r = makeRendition({ contents: [contents] });

    const reapply = applyReaderTheme(r.rendition, spec(), { flowModeChanged: false });
    contents.document.getElementById('force-theme-style')?.remove();
    reapply();

    expect(contents.document.getElementById('force-theme-style')).not.toBeNull();
  });
});

/**
 * The size preference used to reach the page twice: once as the root scale
 * in the forced styles, and again through `themes.fontSize()`, which writes
 * an inline `font-size` on <body>. Text inheriting from body got both (120%
 * rendered at 144%), text the rem rewrite had touched got one (120%), and
 * the inline style also overrode the book's own body size — which the base
 * measurement had counted.
 */
describe('regression: the root scale is the only font-size lever', () => {
  it('never pushes the size through themes.fontSize()', () => {
    const r = makeRendition();

    applyReaderTheme(r.rendition, spec({ fontSize: 125 }), { flowModeChanged: false });

    expect(r.themes.fontSizes).toEqual([]);
  });

  it('carries the whole preference in the root rule of the forced styles', () => {
    const contents = makeContents();
    const r = makeRendition({ contents: [contents] });

    applyReaderTheme(r.rendition, spec({ fontSize: 125, baseFontSize: 20 }), {
      flowModeChanged: false,
    });

    const sheet = (contents.document.getElementById('force-theme-style') as HTMLStyleElement).sheet;
    const root = [...(sheet?.cssRules ?? [])].find(
      (rule) => (rule as CSSStyleRule).selectorText === 'html'
    ) as CSSStyleRule;
    // 125% of the 16px target over a 20px book.
    expect(root.style.getPropertyValue('font-size')).toBe('100%');
    expect(root.style.getPropertyPriority('font-size')).toBe('important');
  });

  it('leaves no inline font-size on the section body', () => {
    const contents = makeContents();
    const r = makeRendition({ contents: [contents] });

    applyReaderTheme(r.rendition, spec({ fontSize: 150 }), { flowModeChanged: false });

    expect(contents.document.body.style.fontSize).toBe('');
  });
});

/**
 * The import pass measures a book's base font size in this state, so it has
 * to be the reader's own handling of book CSS and nothing else.
 */
describe('applyNeutralPresentation — the state the base size is measured in', () => {
  const rootRule = (doc: Document): CSSStyleRule => {
    const sheet = (doc.getElementById('force-theme-style') as HTMLStyleElement).sheet;
    return sheet?.cssRules[0] as CSSStyleRule;
  };

  it('pins the root at 100% over whatever root size the book declares', () => {
    const { document: doc } = makeContents('<style>html { font-size: 62.5%; }</style><p>x</p>');

    applyNeutralPresentation(doc);

    const rule = rootRule(doc);
    expect(rule.selectorText).toBe('html');
    expect(rule.style.getPropertyValue('font-size')).toBe('100%');
    expect(rule.style.getPropertyPriority('font-size')).toBe('important');
  });

  it('applies the SAME absolute→rem rewrite the reader does, sheet and inline', () => {
    const html =
      '<style>p { font-size: 12pt; line-height: 18pt; }</style>' +
      '<p id="t" style="font-size: 20px">x</p>';
    const measured = makeContents(html).document;
    const displayed = makeContents(html);

    applyNeutralPresentation(measured);
    injectContentExtras(displayed, { viewMode: 'paginated', reapplyForcedStyles: () => undefined });

    const ruleOf = (doc: Document) => (doc.styleSheets[0].cssRules[0] as CSSStyleRule).style;
    expect(ruleOf(measured).fontSize).toBe('1rem');
    expect(ruleOf(measured).fontSize).toBe(ruleOf(displayed.document).fontSize);
    expect(ruleOf(measured).lineHeight).toBe(ruleOf(displayed.document).lineHeight);
    expect((measured.getElementById('t') as HTMLElement).style.fontSize).toBe('1.25rem');
    expect((measured.getElementById('t') as HTMLElement).style.fontSize).toBe(
      (displayed.document.getElementById('t') as HTMLElement).style.fontSize
    );
  });

  it('injects the scale under the id the reader re-uses, so the two cannot coexist', () => {
    const contents = makeContents();
    const r = makeRendition({ contents: [contents] });

    applyNeutralPresentation(contents.document);
    applyReaderTheme(r.rendition, spec({ fontSize: 130 }), { flowModeChanged: false });

    expect(contents.document.querySelectorAll('#force-theme-style')).toHaveLength(1);
    expect(rootRule(contents.document).style.getPropertyValue('font-size')).toBe('130%');
  });

  it('adds nothing the reader would not: no static styles, no spacer', () => {
    const { document: doc } = makeContents();

    applyNeutralPresentation(doc);

    expect(doc.getElementById('reader-static-styles')).toBeNull();
    expect(doc.getElementById('reader-bottom-spacer')).toBeNull();
  });
});

/**
 * The published line height used to be the preference times `1.35 / the
 * book's own leading ratio` — as though it scaled the book's leading. It is
 * published `!important`, so it REPLACES that leading, and the factor was
 * simply the difference between books, upside down: measured in the real
 * app at one 1.8 setting, a book set on generous 28px lines rendered at
 * 1.48 and a book with no leading declared at 2.43.
 */
describe('regression: the line-height preference is what the page gets', () => {
  const publishedLineHeight = (over: Partial<ReaderThemeSpec>): string => {
    const r = makeRendition();
    applyReaderTheme(r.rendition, spec(over), { flowModeChanged: false });
    return publishedLineHeightRule(r).value;
  };

  it.each([12, 16, 20, 25.6])('is the same for a %spx book as for any other', (baseFontSize) => {
    expect(publishedLineHeight({ lineHeight: 1.8, baseFontSize })).toBe('1.8 !important');
  });

  it('agrees with the forced-font block, which always published it as-is', () => {
    const contents = makeContents();
    const r = makeRendition({ contents: [contents] });

    applyReaderTheme(r.rendition, spec({ lineHeight: 1.6, shouldForceFont: true, baseFontSize: 20 }), {
      flowModeChanged: false,
    });

    const published = publishedLineHeightRule(r).value;
    const sheet = (contents.document.getElementById('force-theme-style') as HTMLStyleElement).sheet;
    const forced = [...(sheet?.cssRules ?? [])]
      .map((rule) => (rule as CSSStyleRule).style.getPropertyValue('line-height'))
      .find(Boolean);
    expect(published).toBe('1.6 !important');
    expect(forced).toBe('1.6');
  });

  it('still lifts a tight preference to the pinyin floor', () => {
    expect(publishedLineHeight({ lineHeight: 1.2, showPinyin: true })).toBe('1.8 !important');
  });
});

/**
 * The preference used to be published on `p` and `body` only, so any other
 * element the book had given its own leading kept it: a bulleted list sat at
 * the book's 1.2 between paragraphs at the dial's 1.5, an index at 1.4, and
 * a book whose paragraphs are `<div>`s ignored the dial altogether. Pinyin's
 * floor went the same way, and that one is room the annotation needs.
 *
 * The cascade itself is pinned in the real reader by
 * verification/test_journey_font_normalization.spec.ts; these pin WHICH
 * elements are claimed, because the exclusions matter as much.
 */
describe('regression: the line-height preference reaches every block of running text', () => {
  const selectorsFor = (over: Partial<ReaderThemeSpec> = {}): string[] => {
    const r = makeRendition();
    applyReaderTheme(r.rendition, spec(over), { flowModeChanged: false });
    return publishedLineHeightRule(r).selectors;
  };

  it.each(['p', 'div', 'li', 'dd', 'dt', 'blockquote', 'td', 'th'])(
    'claims <%s>, whatever leading the book gave it',
    (tag) => {
      expect(selectorsFor()).toContain(tag);
    }
  );

  it('still claims body, which everything else inherits from', () => {
    expect(selectorsFor()).toContain('body');
  });

  it.each(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])(
    'leaves the heading <%s> on the leading the book chose',
    (tag) => {
      expect(selectorsFor()).not.toContain(tag);
    }
  );

  /*
   * Books zero the line height of superscripts and note references so they
   * cannot push lines apart, and size drop caps and floated chapter numerals
   * with it. All of those are inline elements; claiming them undoes it.
   */
  it.each(['span', 'a', 'sup', 'sub', 'em', 'i', 'b', 'small'])(
    'leaves the inline <%s> alone',
    (tag) => {
      expect(selectorsFor()).not.toContain(tag);
    }
  );

  it('is a list of tags — never the universal selector', () => {
    const selectors = selectorsFor();

    expect(selectors.some((one) => one.includes('*'))).toBe(false);
    expect(selectors.every((one) => /^[a-z]+$/.test(one))).toBe(true);
  });

  it('claims the same elements when pinyin lifts the value to its floor', () => {
    const r = makeRendition();

    applyReaderTheme(r.rendition, spec({ lineHeight: 1.2, showPinyin: true }), {
      flowModeChanged: false,
    });

    const rule = publishedLineHeightRule(r);
    expect(rule.value).toBe('1.8 !important');
    expect(rule.selectors).toEqual(selectorsFor());
  });
});

describe('injectContentExtras — per-section normalization', () => {
  const reapply = () => undefined;

  it('does nothing when the section has no document', () => {
    expect(() =>
      injectContentExtras({ document: null } as unknown as Contents, {
        viewMode: 'paginated',
        reapplyForcedStyles: reapply,
      })
    ).not.toThrow();
  });

  it('rewrites absolute INLINE font sizes and line heights to rem', () => {
    // 1px = 1/16rem → 24px = 1.5rem, 32px = 2rem.
    const contents = makeContents('<p id="t" style="font-size: 24px; line-height: 32px">x</p>');

    injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: reapply });

    const el = contents.document.getElementById('t') as HTMLElement;
    expect(el.style.fontSize).toBe('1.5rem');
    expect(el.style.lineHeight).toBe('2rem');
  });

  it('leaves a relative inline unit alone', () => {
    const contents = makeContents('<p id="t" style="font-size: 1.2em">x</p>');

    injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: reapply });

    expect((contents.document.getElementById('t') as HTMLElement).style.fontSize).toBe('1.2em');
  });

  it('rewrites absolute units inside the section STYLESHEET too', () => {
    const contents = makeContents('<style>p { font-size: 32px; line-height: 48px; }</style><p>x</p>');

    injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: reapply });

    const rule = (contents.document.styleSheets[0].cssRules[0] as CSSStyleRule).style;
    expect(rule.fontSize).toBe('2rem');
    expect(rule.lineHeight).toBe('3rem');
  });

  it('descends into grouped rules (media queries)', () => {
    const contents = makeContents(
      '<style>@media screen { p { font-size: 32px; } }</style><p>x</p>'
    );

    injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: reapply });

    const media = contents.document.styleSheets[0].cssRules[0] as CSSMediaRule;
    expect((media.cssRules[0] as CSSStyleRule).style.fontSize).toBe('2rem');
  });

  it('re-applies the forced styles for the newly loaded section', () => {
    const reapplySpy = vi.fn();
    const contents = makeContents();

    injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: reapplySpy });

    expect(reapplySpy).toHaveBeenCalledTimes(1);
  });

  it('injects the static reader styles', () => {
    const contents = makeContents();

    injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: reapply });

    expect(contents.document.getElementById('reader-static-styles')).not.toBeNull();
  });

  it('adds a bottom spacer in SCROLLED mode only, exactly once', () => {
    const contents = makeContents();

    injectContentExtras(contents, { viewMode: 'scrolled', reapplyForcedStyles: reapply });
    injectContentExtras(contents, { viewMode: 'scrolled', reapplyForcedStyles: reapply });

    const spacers = contents.document.querySelectorAll('#reader-bottom-spacer');
    expect(spacers).toHaveLength(1);
    const spacer = spacers[0] as HTMLElement;
    expect(spacer.style.height).toBe('150px');
    expect(spacer.style.clear).toBe('both');
  });

  it('adds no spacer in paginated mode', () => {
    const contents = makeContents();

    injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: reapply });

    expect(contents.document.getElementById('reader-bottom-spacer')).toBeNull();
  });

  /**
   * Watch a parsed rule for font-size writes. The normalization pass is the
   * only thing that would write one, so a zero count proves the sheet was
   * skipped — observable even for `reader-static-styles`, whose rules the
   * static injection later replaces wholesale.
   */
  const watchFontSizeWrites = (sheet: CSSStyleSheet): string[] => {
    const writes: string[] = [];
    const style = (sheet.cssRules[0] as CSSStyleRule).style;
    const initial = style.fontSize;
    Object.defineProperty(style, 'fontSize', {
      get: () => initial,
      set: (v: string) => writes.push(v),
      configurable: true,
    });
    return writes;
  };

  const tagOwner = (contents: Contents, id: string): CSSStyleSheet => {
    const sheet = contents.document.styleSheets[0];
    // jsdom leaves `ownerNode` unset on parsed sheets; a browser links it to
    // the <style> element, which is how the skip list recognizes our own.
    Object.defineProperty(sheet, 'ownerNode', {
      value: contents.document.querySelector('style'),
      configurable: true,
    });
    (sheet.ownerNode as Element).id = id;
    return sheet;
  };

  it.each(['force-theme-style', 'reader-static-styles'])(
    'skips OUR OWN injected sheet #%s — its rules are already normalized',
    (id) => {
      const contents = makeContents(
        '<style>p { font-size: 32px; }</style><p style="font-size: 32px">x</p>'
      );
      const writes = watchFontSizeWrites(tagOwner(contents, id));

      injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: reapply });

      expect(writes).toEqual([]);
      // …while the section's own inline style right beside it IS rewritten.
      expect((contents.document.querySelector('p[style]') as HTMLElement).style.fontSize).toBe(
        '2rem'
      );
    }
  );

  it('rewrites a sheet whose owner element carries a DIFFERENT id', () => {
    const contents = makeContents('<style>p { font-size: 32px; }</style><p>x</p>');
    const writes = watchFontSizeWrites(tagOwner(contents, 'publisher-styles'));

    injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: reapply });

    expect(writes).toEqual(['2rem']);
  });

  it('rewrites a publisher sheet that has no owner element at all', () => {
    const contents = makeContents('<style>p { font-size: 32px; }</style><p>x</p>');

    injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: reapply });

    expect((contents.document.styleSheets[0].cssRules[0] as CSSStyleRule).style.fontSize).toBe(
      '2rem'
    );
  });
});

describe('regression: Chinese text in a book whose pages run right to left', () => {
  const directionRules = (html: string, rootDirection: string) => {
    const contents = makeContents(html);
    contents.document.documentElement.style.direction = rootDirection;
    injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: () => undefined });
    return Array.from(contents.document.styleSheets)
      .flatMap((sheet) => Array.from(sheet.cssRules))
      .filter((rule) => (rule as CSSStyleRule).style?.direction === 'ltr').length;
  };

  it('reads left to right again, keeping its punctuation at the end of the line', () => {
    expect(directionRules('<p>版權所有。翻印必究。</p>', 'rtl')).toBe(1);
  });

  it('leaves Arabic text, and books that page left to right, alone', () => {
    expect(directionRules('<p>جميع الحقوق محفوظة</p>', 'rtl')).toBe(0);
    expect(directionRules('<p>版权所有。</p>', '')).toBe(0);
  });
});

describe('regression: a two-character indent set as a length follows the text size', () => {
  const normalized = (text: string) => {
    const contents = makeContents(
      `<style>p { font-size: 10.5pt; text-indent: 21pt; }</style><p id="t" style="text-indent: 32px">${text}</p>`,
    );
    injectContentExtras(contents, { viewMode: 'paginated', reapplyForcedStyles: () => undefined });
    const rule = (contents.document.styleSheets[0].cssRules[0] as CSSStyleRule).style;
    return {
      sheet: rule.textIndent,
      inline: (contents.document.getElementById('t') as HTMLElement).style.textIndent,
    };
  };

  it('rewrites it to rem in a Chinese section', () => {
    expect(normalized('从前有座山，山里有座庙。'.repeat(5))).toEqual({ sheet: '1.75rem', inline: '2rem' });
  });

  it('leaves the indents of an English section as they were', () => {
    expect(normalized('Once upon a time')).toEqual({ sheet: '21pt', inline: '32px' });
  });
});

describe('regression: the scrolled-mode space after a vertical chapter', () => {
  it('is 150px wide, not a blank page', () => {
    const contents = makeContents('<p>天地玄黃</p>');
    const win = contents.document.defaultView as Window;
    vi.spyOn(win, 'getComputedStyle').mockReturnValue({ writingMode: 'vertical-rl' } as CSSStyleDeclaration);

    injectContentExtras(contents, { viewMode: 'scrolled', reapplyForcedStyles: () => undefined });

    const spacer = contents.document.getElementById('reader-bottom-spacer') as HTMLElement;
    expect([spacer.style.width, spacer.style.height]).toEqual(['150px', '100%']);
  });
});

/** The REAL epub.js themes over one real section. */
const makeThemed = () => {
  const { document: doc } = makeContents();
  const contents = [Object.assign(Object.create(EpubContents.prototype), { document: doc, window: doc.defaultView, content: doc.body })];
  const rendition = {
    getContents: () => contents,
    hooks: { content: { register: () => {} } },
    flow: () => {},
    themes: undefined as unknown,
  };
  rendition.themes = new EpubThemes(rendition);
  const sheet = (name: string) =>
    Array.from((doc.getElementById(`epubjs-inserted-css-${name}`) as HTMLStyleElement).sheet!.cssRules).map((r) => r.cssText);
  return { rendition: rendition as unknown as Rendition, sheet, doc };
};

describe('regression: each settings tweak left another copy of the theme rules in the section', () => {
  it('keeps one set of rules, with the last values, however often the size changes', () => {
    const { rendition, sheet } = makeThemed();
    registerBaseThemes(rendition);
    applyReaderTheme(rendition, spec({ lineHeight: 1.4 }), { flowModeChanged: false });
    const once = [sheet('default').length, sheet('light').length];

    for (let fontSize = 101; fontSize <= 120; fontSize++) {
      applyReaderTheme(rendition, spec({ fontSize, lineHeight: 1.6 }), { flowModeChanged: false });
    }

    expect([sheet('default').length, sheet('light').length]).toEqual(once);
    expect(sheet('default').filter((rule) => rule.includes('line-height: 1.6'))).toHaveLength(1);
    expect(sheet('default').join('')).not.toContain('line-height: 1.4');
  });

  it('shows the last custom colours only', () => {
    const { rendition, sheet } = makeThemed();
    const custom = (bg: string) => spec({ currentTheme: 'custom', customTheme: { bg, fg: '#010203' } });
    applyReaderTheme(rendition, custom('#111111'), { flowModeChanged: false });
    const once = sheet('custom').length;
    applyReaderTheme(rendition, custom('#222222'), { flowModeChanged: false });

    expect(sheet('custom')).toHaveLength(once);
    expect(sheet('custom')[0]).toMatch(/#222222|rgb\(34, 34, 34\)/);
  });
});

describe('regression: a settings tweak restyled the section twice', () => {
  it('writes every rule before epub.js reads a computed style back', () => {
    const { rendition, doc } = makeThemed();
    registerBaseThemes(rendition);
    applyReaderTheme(rendition, spec(), { flowModeChanged: false });

    const log: string[] = [];
    const view = doc.defaultView!;
    const compute = view.getComputedStyle.bind(view);
    vi.spyOn(view, 'getComputedStyle').mockImplementation((...args) => {
      log.push('read');
      return compute(...args);
    });
    for (const style of doc.querySelectorAll('style')) {
      const insert = style.sheet!.insertRule.bind(style.sheet);
      style.sheet!.insertRule = (...args) => {
        log.push('write');
        return insert(...args);
      };
    }

    applyReaderTheme(rendition, spec({ fontSize: 140, fontFamily: 'Arial' }), { flowModeChanged: false });

    expect(log).toContain('write');
    expect(log.indexOf('read')).toBe(log.length - 1);
    expect(doc.body.style.fontFamily).toBe('Arial');
  });
});

describe('regression: forced styles were rewritten into sections that already had them', () => {
  it('touches the sheet only when the CSS differs', () => {
    const contents = makeContents();
    const r = makeRendition({ contents: [contents] });
    const reapply = applyReaderTheme(r.rendition, spec({ currentTheme: 'dark' }), { flowModeChanged: false });
    const sheet = (contents.document.getElementById('force-theme-style') as HTMLStyleElement).sheet!;
    const remove = vi.spyOn(sheet, 'deleteRule');
    const insert = vi.spyOn(sheet, 'insertRule');

    reapply(); // another section loaded
    applyReaderTheme(r.rendition, spec({ currentTheme: 'dark', lineHeight: 1.9 }), { flowModeChanged: false });
    expect(remove).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();

    applyReaderTheme(r.rendition, spec({ currentTheme: 'dark', fontSize: 130 }), { flowModeChanged: false });
    expect(insert).toHaveBeenCalled();
    expect(sheet.cssRules[0].cssText).toContain('130%');
  });
});
