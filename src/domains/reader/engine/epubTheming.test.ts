/**
 * epubTheming characterization: pins normalizeAbsoluteToRem and the
 * font-scale math.
 *
 * The expected values are the pipeline's arithmetic: CSS's own absolute-unit
 * ratios over a 16px rem, the named-size map, the 16px reference root the
 * font scale normalizes to, the pinyin 1.8 line-height floor, and the
 * forced-styles CSS gate (force-font OR non-light theme). The reflow test
 * pins that flow()/display() fire only when the caller reports a mode
 * change.
 */
import { describe, it, expect, vi } from 'vitest';
import type { Rendition } from 'epubjs';
import {
  normalizeAbsoluteToRem,
  normalizeFontFamily,
  computeFontScale,
  buildForcedStylesCss,
  applyReaderTheme,
  type ReaderThemeSpec,
} from './epubTheming';

const baseSpec: ReaderThemeSpec = {
  viewMode: 'paginated',
  currentTheme: 'light',
  customTheme: { bg: '#ffffff', fg: '#000000' },
  fontFamily: 'serif',
  fontSize: 100,
  lineHeight: 1.5,
  shouldForceFont: false,
  showPinyin: false,
};

describe('normalizeAbsoluteToRem (conversion table)', () => {
  it('converts absolute units at CSS scale: 16px = 12pt = 1pc = 1rem', () => {
    expect(normalizeAbsoluteToRem('16px')).toBe('1rem');
    expect(normalizeAbsoluteToRem('12pt')).toBe('1rem');
    expect(normalizeAbsoluteToRem('1pc')).toBe('1rem');
    expect(normalizeAbsoluteToRem('16pt')).toBe('1.33333rem');
    expect(normalizeAbsoluteToRem('8pt')).toBe('0.66667rem');
    expect(normalizeAbsoluteToRem('1in')).toBe('6rem');
    expect(normalizeAbsoluteToRem('1cm')).toBe('2.3622rem'); // 6 / 2.54, rounded to 5 places
    expect(normalizeAbsoluteToRem('1mm')).toBe('0.23622rem');
    expect(normalizeAbsoluteToRem('1q')).toBe('0.05906rem');
  });

  it('maps named sizes', () => {
    expect(normalizeAbsoluteToRem('medium')).toBe('1rem');
    expect(normalizeAbsoluteToRem('XX-Large')).toBe('2rem');
    expect(normalizeAbsoluteToRem('small')).toBe('0.8125rem');
  });

  it('rounds away float anomalies (5 decimal places)', () => {
    // 24px / 16 = 1.5 exactly; 11pt / 12 exercises the rounding path.
    expect(normalizeAbsoluteToRem('24px')).toBe('1.5rem');
    expect(normalizeAbsoluteToRem('11pt')).toBe('0.91667rem');
  });

  it('returns null for relative/unknown values (left untouched)', () => {
    expect(normalizeAbsoluteToRem('1.2em')).toBeNull();
    expect(normalizeAbsoluteToRem('120%')).toBeNull();
    expect(normalizeAbsoluteToRem('')).toBeNull();
    expect(normalizeAbsoluteToRem('calc(1pt + 2px)')).toBeNull();
  });
});

/**
 * The rewrite's whole job is to make absolute sizes follow the root; it must
 * not also MOVE them. The table used to put 16pt (not 12pt) at 1rem, so every
 * absolute size came out at 75% while keyword and inherited sizes — which
 * the same book mixes freely with them — stayed where they were.
 */
describe('regression: the absolute→rem rewrite is an identity at the default root', () => {
  const ROOT_PX = 16;
  const remToPx = (value: string | null) => parseFloat(String(value)) * ROOT_PX;

  it.each([
    ['16px', 16],
    ['20px', 20],
    ['12pt', 16],
    ['9pt', 12],
    ['1pc', 16],
    ['0.25in', 24],
    ['1cm', 37.795],
    ['10mm', 37.795],
    ['40q', 37.795],
  ])('%s still resolves to %spx', (input, px) => {
    expect(remToPx(normalizeAbsoluteToRem(input))).toBeCloseTo(px, 2);
  });

  it.each([
    ['xx-small', 9],
    ['x-small', 10],
    ['small', 13],
    ['medium', 16],
    ['large', 18],
    ['x-large', 24],
    ['xx-large', 32],
    ['xxx-large', 48],
  ])('the keyword %s still resolves to %spx', (keyword, px) => {
    expect(remToPx(normalizeAbsoluteToRem(keyword))).toBe(px);
  });

  it('keeps an absolute heading in proportion to keyword-sized body text', () => {
    // h1 { font-size: 32px } over p { font-size: medium } is a 2.0x heading.
    const h1 = remToPx(normalizeAbsoluteToRem('32px'));
    const p = remToPx(normalizeAbsoluteToRem('medium'));

    expect(h1 / p).toBe(2);
  });
});

describe('computeFontScale (normalization math)', () => {
  it('is a 1.0 multiplier without book baseline metadata', () => {
    const { finalFSScalePct, finalLH } = computeFontScale(baseSpec);
    expect(finalFSScalePct).toBe(100);
    expect(finalLH).toBeCloseTo(1.5, 10);
  });

  it('normalizes font scale against the book base size (20px book → 80%)', () => {
    const { finalFSScalePct } = computeFontScale({ ...baseSpec, baseFontSize: 20 });
    expect(finalFSScalePct).toBe(Math.round(100 * (16 / 20)));
  });

  it('applies the line-height preference as-is, whatever the book', () => {
    for (const baseFontSize of [undefined, 12, 16, 25.6]) {
      expect(computeFontScale({ ...baseSpec, lineHeight: 1.5, baseFontSize }).finalLH).toBe(1.5);
    }
  });

  it('enforces the pinyin minimum leading of 1.8', () => {
    const { finalLH } = computeFontScale({ ...baseSpec, showPinyin: true });
    expect(finalLH).toBe(1.8);
    const tall = computeFontScale({ ...baseSpec, showPinyin: true, lineHeight: 2.2 });
    expect(tall.finalLH).toBeCloseTo(2.2, 10);
  });
});

describe('buildForcedStylesCss (legacy CSS gate)', () => {
  it('always emits the html font-size scale', () => {
    const css = buildForcedStylesCss(baseSpec, 87);
    expect(css).toContain('font-size: 87% !important');
    // light theme without force-font: no color mapping
    expect(css).not.toContain('color:');
  });

  it('emits theme colors for dark even without force-font', () => {
    const css = buildForcedStylesCss({ ...baseSpec, currentTheme: 'dark' }, 100);
    expect(css).toContain('background: #1a1a1a !important');
    expect(css).toContain('color: #f5f5f5 !important');
    expect(css).toContain('color: #6ab0f3 !important'); // links
    expect(css).not.toContain('font-family'); // not forced
  });

  it('emits font-family/line-height only under shouldForceFont', () => {
    const css = buildForcedStylesCss(
      { ...baseSpec, shouldForceFont: true, fontFamily: 'OpenDyslexic', lineHeight: 1.7 },
      100,
    );
    expect(css).toContain('font-family: OpenDyslexic !important');
    expect(css).toContain('line-height: 1.7 !important');
    // light + forced font maps light colors
    expect(css).toContain('background: #ffffff !important');
  });

  it('uses the custom theme colors for the custom theme', () => {
    const css = buildForcedStylesCss(
      { ...baseSpec, currentTheme: 'custom', customTheme: { bg: '#111111', fg: '#eeeeee' } },
      100,
    );
    expect(css).toContain('background: #111111 !important');
    expect(css).toContain('color: #eeeeee !important');
  });
});

describe('regression: legacy fontFamily read-time normalization (Phase 8 §I, RC-16)', () => {
  // The pinyin font stays off the OFL Reserved Font Names ('PT Sans Narrow'
  // is the old name). No shipped UI ever wrote the old family into the
  // synced preference, so there is NO persisted migration — only this
  // read-time mapping at the theming consumers (belt-and-braces;
  // idempotent).
  it('maps the legacy family to Versicle Sans Narrow', () => {
    expect(normalizeFontFamily('PT Sans Narrow')).toBe('Versicle Sans Narrow');
    expect(normalizeFontFamily("'PT Sans Narrow', sans-serif")).toBe(
      "'Versicle Sans Narrow', sans-serif",
    );
    // Idempotent + pass-through for everything else.
    expect(normalizeFontFamily('Versicle Sans Narrow')).toBe('Versicle Sans Narrow');
    expect(normalizeFontFamily('serif')).toBe('serif');
  });

  it('buildForcedStylesCss never emits the reserved name', () => {
    const css = buildForcedStylesCss(
      { ...baseSpec, shouldForceFont: true, fontFamily: 'PT Sans Narrow' },
      100,
    );
    expect(css).toContain('font-family: Versicle Sans Narrow !important');
    expect(css).not.toContain('PT Sans');
  });
});

describe('applyReaderTheme reflow semantics (D5)', () => {
  const makeRendition = () => {
    const themes = {
      register: vi.fn(),
      select: vi.fn(),
      fontSize: vi.fn(),
      font: vi.fn(),
      default: vi.fn(),
    };
    const rendition = {
      themes,
      flow: vi.fn(),
      display: vi.fn(),
      getContents: vi.fn(() => []),
      location: { start: { cfi: 'epubcfi(/6/4!/4/2)' } },
    } as unknown as Rendition;
    return { rendition, themes };
  };

  it('does NOT reflow or re-display on a colors/typography-only update', () => {
    const { rendition, themes } = makeRendition();
    applyReaderTheme(rendition, baseSpec, { flowModeChanged: false });

    expect(rendition.flow).not.toHaveBeenCalled();
    expect(rendition.display).not.toHaveBeenCalled();
    // …but the presentation itself was applied.
    expect(themes.select).toHaveBeenCalledWith('light');
    expect(themes.font).toHaveBeenCalledWith('serif');
    // The size travels in the forced styles' root rule, never through here.
    expect(themes.fontSize).not.toHaveBeenCalled();
  });

  it('reflows and restores the location when the mode changed', () => {
    const { rendition } = makeRendition();
    applyReaderTheme(rendition, { ...baseSpec, viewMode: 'scrolled' }, { flowModeChanged: true });

    expect(rendition.flow).toHaveBeenCalledWith('scrolled-doc');
    expect(rendition.display).toHaveBeenCalledWith('epubcfi(/6/4!/4/2)');
  });

  it('returns the forced-styles applier for content-hook re-application', () => {
    const { rendition } = makeRendition();
    const doc = document.implementation.createHTMLDocument('s');
    (rendition.getContents as ReturnType<typeof vi.fn>).mockReturnValue([{ document: doc }]);

    const reapply = applyReaderTheme(rendition, baseSpec, { flowModeChanged: false });
    reapply();

    expect(doc.getElementById('force-theme-style')).not.toBeNull();
  });
});

describe('regression: forced font keeps the pinyin line-height floor', () => {
  it('publishes the floored line height, not the raw preference', () => {
    const css = buildForcedStylesCss(
      { ...baseSpec, shouldForceFont: true, showPinyin: true, lineHeight: 1.2 },
      100,
    );
    expect(css).toContain('line-height: 1.8 !important');
    expect(css).not.toContain('line-height: 1.2 !important');
  });
});

describe('regression: a deselected theme stylesheet does not keep painting the section', () => {
  it('removes the sheets of every theme but the current one', () => {
    const doc = document.implementation.createHTMLDocument();
    for (const name of ['light', 'dark', 'default']) {
      const style = doc.createElement('style');
      style.id = `epubjs-inserted-css-${name}`;
      doc.head.appendChild(style);
    }
    const themes = { register: vi.fn(), default: vi.fn(), select: vi.fn(), font: vi.fn() };
    const rendition = {
      themes,
      getContents: vi.fn(() => [{ document: doc }]),
    } as unknown as Rendition;

    applyReaderTheme(rendition, baseSpec, { flowModeChanged: false });

    expect(doc.getElementById('epubjs-inserted-css-dark')).toBeNull();
    expect(doc.getElementById('epubjs-inserted-css-light')).not.toBeNull();
    expect(doc.getElementById('epubjs-inserted-css-default')).not.toBeNull();
  });
});
