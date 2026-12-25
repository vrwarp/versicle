/**
 * epubTheming — the reader's presentation pipeline (consumed by
 * useEpubReader).
 *
 * Owns everything that turns preference state into iframe CSS:
 *  - base theme registration (light/dark/sepia),
 *  - the settings effect body (`applyReaderTheme`): custom theme, highlight
 *    CSS from the ONE styles registry, font scale normalization against the
 *    book's measured base size, line height, flow mode, forced styles
 *    injection,
 *  - the per-content-load CSS normalization hook (`injectContentExtras`):
 *    absolute→rem CSSOM rewrite, static styles, the scrolled-mode spacer,
 *  - the NEUTRAL presentation (`applyNeutralPresentation`): the same book-CSS
 *    transforms at a 100% root, which is the state the import pass measures
 *    a book's base font size in.
 *
 * Font size has exactly ONE lever: the root (`html`) font-size percentage.
 * The absolute→rem rewrite exists so that lever reaches every size a book
 * declares, and nothing else in here may scale text — a second lever (the
 * old `themes.fontSize()` body override) applies the preference twice to
 * whatever inherits from body and not at all to what was rewritten to rem.
 *
 * `applyReaderTheme` reflows ONLY when the flow mode actually changed —
 * colors/typography-only updates do not call `flow()+display()`, so they do
 * not fire a relocation event per settings tweak (pinned by
 * epubTheming.test.ts).
 */
import type { Rendition, Contents } from 'epubjs';
import { internals } from './epubjsInternals';
import { displayExact } from './displayExact';
import { iframeHighlightThemeCss } from './highlightStyles';

/**
 * Static styles injected into every section document (e.g. note markers).
 * Currently empty.
 */
const STATIC_READER_STYLES = `
`;

/**
 * The root font size, in CSS px, that a book's base measurement is expressed
 * against — and, because the reader targets body text of exactly 1rem at a
 * 100% preference, also the size every book's body text is normalized TO.
 * (The reader never assumes the device's root really is 16px: the import
 * pass divides by the root it measured, and the scale it produces is a
 * percentage of whatever the displaying device's root is.)
 */
export const REFERENCE_ROOT_PX = 16;
/** Pinyin sits above the line it annotates and needs this much leading to fit. */
const PINYIN_MIN_LINE_HEIGHT = 1.8;

/**
 * Where the Line Height preference is published: `body`, for everything that
 * just inherits it, and the block containers running text sits in. A book
 * that gives one of those its own leading — a bulleted list set tighter than
 * the paragraphs around it, an index, paragraphs marked up as `<div>` —
 * would otherwise keep it, and the dial would do nothing there (the pinyin
 * floor included, which is the room the annotation needs).
 *
 * What is NOT here is as deliberate as what is; each of these is something
 * real books do:
 *  - headings — display type, whose leading the book sets on purpose;
 *  - inline elements — an inline box shorter than its line does not move
 *    the line, and books put `line-height: 0` on `<sup>`, `<sub>` and note
 *    references precisely so those cannot push lines apart;
 *  - drop caps and floated chapter numerals, which are `<span>`s sized with
 *    `line-height: 0`/`100%` and would grow if they followed the dial.
 * That is why this is a list of tags and not `*` (the forced-font block,
 * which IS `*`, flattens all of those by design).
 */
const LINE_HEIGHT_SELECTOR = 'body, p, div, li, dd, dt, blockquote, td, th';

/** Owner id of the injected forced-styles sheet (the root scale lives here). */
const FORCED_STYLE_ID = 'force-theme-style';
/** Owner id of the injected static-styles sheet. */
const STATIC_STYLE_ID = 'reader-static-styles';

/**
 * CSS absolute keyword sizes, in rem. These are the browser's own table at
 * the default root (medium = 16px), so the rewrite does not move them — it
 * only makes them follow the root.
 */
const NAMED_SIZE_REM: Record<string, string> = {
  'xx-small': '0.5625rem',
  'x-small': '0.625rem',
  'small': '0.8125rem',
  'medium': '1rem',
  'large': '1.125rem',
  'x-large': '1.5rem',
  'xx-large': '2rem',
  'xxx-large': '3rem',
};

/**
 * CSS absolute length units, in rem — CSS's own ratios (96px = 72pt = 6pc =
 * 1in = 2.54cm) over a 16px rem.
 */
const ABSOLUTE_UNIT_REM: Record<string, number> = {
  'px': 1 / 16,
  'pt': 1 / 12,
  'pc': 1,
  'in': 6,
  'cm': 6 / 2.54,
  'mm': 0.6 / 2.54,
  'q': 0.15 / 2.54,
};

/**
 * Re-expresses an absolute CSS length (or absolute keyword size) in rem, so
 * that it follows the root font size the reader scales.
 *
 * The conversion is CSS's own, so the rewrite is an IDENTITY at the default
 * root: `16px`, `12pt` and `medium` all become `1rem`. That is load-bearing.
 * A book mixes absolute and relative sizes freely (`h1 { font-size: 24px }`
 * over body text that just inherits), and any other scale would resize the
 * absolute half against the relative half — the previous table put 16pt, not
 * 12pt, at 1rem, which shrank every absolute size to 75% while keyword and
 * inherited sizes stayed put.
 */
export const normalizeAbsoluteToRem = (cssValue: string): string | null => {
  if (!cssValue) return null;

  const lowerValue = cssValue.toLowerCase().trim();
  if (NAMED_SIZE_REM[lowerValue]) return NAMED_SIZE_REM[lowerValue];

  const match = lowerValue.match(/^([\d.]+)(pt|px|in|cm|mm|pc|q)$/);
  if (match) {
    const val = parseFloat(match[1]);
    const unit = match[2];
    if (!isNaN(val) && ABSOLUTE_UNIT_REM[unit]) {
      const remVal = val * ABSOLUTE_UNIT_REM[unit];
      // Round to 5 decimal places to avoid floating point anomalies like 1.5000000000000002rem
      return `${Math.round(remVal * 100000) / 100000}rem`;
    }
  }

  return null;
};

/**
 * Programmatically injects CSS into a document in a CSP-compliant way.
 * Prefers Adopted Stylesheets if supported, falling back to rule insertion.
 */
const safeInjectStyles = (doc: Document, css: string, styleId: string) => {
  // Tagged sheets: the styleId expando lets re-injection replace in place, the
  // css expando lets it leave a sheet that already says the same alone. Even an
  // identical rewrite makes the browser restyle and lay out the whole section.
  type VersicleSheet = CSSStyleSheet & { _versicle_id?: string; _versicle_css?: string };
  try {
    // 1. Try Adopted Stylesheets (Modern & CSP-friendly). The iframe doc may
    // predate the API, so the property stays optional (duck-typed, no
    // instanceof: cross-realm objects fail main-realm constructor checks).
    const adoptable = doc as Document & { adoptedStyleSheets?: VersicleSheet[] };
    if (adoptable.adoptedStyleSheets && typeof window.CSSStyleSheet !== 'undefined') {
      try {
        const sheets: VersicleSheet[] = [...(adoptable.adoptedStyleSheets || [])];
        const existingIndex = sheets.findIndex((s) => s._versicle_id === styleId);

        if (existingIndex !== -1) {
          const existing = sheets[existingIndex];
          if (existing._versicle_css === css) return;
          existing.replaceSync(css);
          existing._versicle_css = css;
          return;
        }

        const newSheet: VersicleSheet = new window.CSSStyleSheet();
        newSheet._versicle_id = styleId;
        newSheet.replaceSync(css);
        newSheet._versicle_css = css;
        adoptable.adoptedStyleSheets = [...sheets, newSheet];
        return;
      } catch {
        // Fallback to legacy injection
      }
    }

    // 2. Programmatic Rule Insertion (Bypasses most inline-style CSP filters)
    let style = doc.getElementById(styleId) as HTMLStyleElement;
    if (!style) {
      style = doc.createElement('style');
      style.id = styleId;
      doc.head.appendChild(style);
    }

    const sheet = style.sheet as VersicleSheet | null;
    if (sheet) {
      if (sheet._versicle_css === css) return;
      // Clear rules
      while (sheet.cssRules.length > 0) {
        sheet.deleteRule(0);
      }
      // Split into individual blocks
      const rules = css.split(/}\s*/).filter(r => r.trim()).map(r => r + '}');
      for (const rule of rules) {
        try {
          sheet.insertRule(rule, sheet.cssRules.length);
        } catch {
          // Skip rules that fail parsing in this browser
        }
      }
      sheet._versicle_css = css;
      return;
    }

    // 3. Desperate Fallback (Likely to fail CSP but works in legacy non-CSP envs)
    style.textContent = css;
  } catch {
    // Execution failure
  }
};

/**
 * Link colour applies to real hyperlinks only. A bare `a` selector also
 * matches destination anchors (`<a id="chap01"/>`), and epub.js parses
 * `.html` spine items as text/html — where a self-closed `<a/>` is an OPEN
 * tag that swallows the rest of the chapter. Every Project Gutenberg book
 * has those, so `a { color }` painted whole chapters link-blue.
 */
const LINK_SELECTOR = 'a:any-link';

/** The id epub.js gives the `<style>` it inserts a theme's rules into. */
const epubJsSheetId = (themeName: string): string => `epubjs-inserted-css-${themeName}`;

/**
 * Empties the sheets epub.js keeps for these themes in the sections on screen.
 * `addStylesheetRules` only ever appends, so without this every settings tweak
 * — each step of the font-size slider — leaves another full set of the same
 * rules to match in the section, until it is unloaded.
 */
function emptyThemeSheets(rendition: Rendition, themeNames: readonly string[]): void {
  for (const { document: doc } of internals(rendition).getContents()) {
    for (const name of themeNames) {
      const sheet = (doc?.getElementById(epubJsSheetId(name)) as HTMLStyleElement | null)?.sheet;
      while (sheet && sheet.cssRules.length > 0) sheet.deleteRule(sheet.cssRules.length - 1);
    }
  }
}

/** Registers the built-in light/dark/sepia themes. */
export function registerBaseThemes(rendition: Rendition): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const themes = rendition.themes as any;
  themes.register('light', {
    'body': { 'background': '#ffffff !important', 'color': '#000000 !important' },
    'p, div, span, h1, h2, h3, h4, h5, h6': { 'color': 'inherit !important', 'background': 'transparent !important' },
    [LINK_SELECTOR]: { 'color': '#0000ee !important' }
  });
  themes.register('dark', {
    'body': { 'background': '#1a1a1a !important', 'color': '#f5f5f5 !important' },
    'p, div, span, h1, h2, h3, h4, h5, h6': { 'color': 'inherit !important', 'background': 'transparent !important' },
    [LINK_SELECTOR]: { 'color': '#6ab0f3 !important' }
  });
  themes.register('sepia', {
    'body': { 'background': '#f4ecd8 !important', 'color': '#5b4636 !important' },
    'p, div, span, h1, h2, h3, h4, h5, h6': { 'color': 'inherit !important', 'background': 'transparent !important' },
    [LINK_SELECTOR]: { 'color': '#0000ee !important' }
  });
}

/**
 * Read-time fontFamily normalization: the pinyin font is named 'Versicle
 * Sans Narrow' (renamed from 'PT Sans Narrow' to stay off the OFL Reserved
 * Font Names). The synced `fontFamily` preference is free-form but no
 * shipped UI ever wrote the old family (VisualSettings only offers
 * serif/sans-serif/monospace), so this is deliberate belt-and-braces with NO
 * persisted migration. Applied at the two consumption points below;
 * idempotent.
 */
export function normalizeFontFamily(fontFamily: string): string {
  return fontFamily.replace(/PT Sans Narrow/g, 'Versicle Sans Narrow');
}

/** The full presentation input. */
export interface ReaderThemeSpec {
  viewMode: 'paginated' | 'scrolled';
  currentTheme: string;
  customTheme: { bg: string; fg: string };
  fontFamily: string;
  /** Font size percentage (user preference, pre-normalization). */
  fontSize: number;
  /** Line height, as a multiple of the font size (user preference, applied as-is). */
  lineHeight: number;
  shouldForceFont: boolean;
  /** Pinyin minimum-leading flag (line-height floor 1.8). */
  showPinyin: boolean;
  /**
   * The book's body-text size as the import pass measured it: CSS px in the
   * neutral presentation, at a {@link REFERENCE_ROOT_PX} root (normalization
   * input).
   */
  baseFontSize?: number;
}

/**
 * The font-scale + line-height math — exported for the unit suite.
 *
 * The scale is the root percentage that lands the book's body text on
 * `fontSize`% of 1rem: a book measured at 20px gets 80% at a 100%
 * preference, one measured at 12.8px gets 125%. It is kept to two decimals
 * rather than a whole percent — a whole percent is up to half a percent of
 * error, which at the scales small base sizes need is a visibly different
 * size for two books at the same setting.
 *
 * The line height is the preference itself. It needs no normalization
 * against the book: it is published as a unitless `!important` value on
 * running text ({@link LINE_HEIGHT_SELECTOR}), which REPLACES the book's
 * own leading rather than scaling it, and a unitless line height is a
 * multiple of the font size — which the scale above has already made the
 * same for every book. (It used to be multiplied by `1.35 / the book's own
 * leading ratio`, as if it compounded with the book's leading. It does not,
 * so that factor was the whole difference between books — and inverted: a
 * book set generously at 1.8 came out at 0.75x the preference, a tightly
 * set one at more than 1x.)
 */
export function computeFontScale(spec: ReaderThemeSpec): {
  finalFSScalePct: number;
  finalLH: number;
} {
  // Without a measurement the book is taken to be at the reference already,
  // i.e. a 1.0 multiplier.
  const bookBasePx = spec.baseFontSize || REFERENCE_ROOT_PX;
  const fsNormalizationFactor = REFERENCE_ROOT_PX / bookBasePx;
  const finalFSScalePct = Math.round(spec.fontSize * fsNormalizationFactor * 100) / 100;

  const finalLH = spec.showPinyin
    ? Math.max(spec.lineHeight, PINYIN_MIN_LINE_HEIGHT)
    : spec.lineHeight;

  return { finalFSScalePct, finalLH };
}

/**
 * The root scale rule — the reader's single font-size lever. `!important`
 * because it must also REPLACE whatever root size the book declares for
 * itself (`html { font-size: 62.5% }` is a common one): the neutral
 * presentation the base size was measured in replaced it too.
 */
const rootFontScaleCss = (pct: number): string => `
            html {
              font-size: ${pct}% !important;
            }
          `;

/**
 * Builds the forced-styles CSS block (font scaling always; color/font
 * mapping when forced or in non-light themes) — exported for the unit
 * suite.
 */
export function buildForcedStylesCss(spec: ReaderThemeSpec, finalFSScalePct: number): string {
  const isDarkOrSepia = spec.currentTheme === 'dark' || spec.currentTheme === 'sepia' || spec.currentTheme === 'custom';

  // The scaling part MUST always apply for normalization to work
  let css = rootFontScaleCss(finalFSScalePct);

  // Only add the "Force Font" and "Theme Colors" mapping if requested or in non-light themes
  if (spec.shouldForceFont || isDarkOrSepia) {
    let bg, fg, linkColor;
    switch (spec.currentTheme) {
      case 'dark':
        bg = '#1a1a1a'; fg = '#f5f5f5'; linkColor = '#6ab0f3';
        break;
      case 'sepia':
        bg = '#f4ecd8'; fg = '#5b4636'; linkColor = '#0000ee';
        break;
      case 'custom':
        bg = spec.customTheme?.bg || '#ffffff'; fg = spec.customTheme?.fg || '#000000'; linkColor = spec.customTheme?.fg || '#000000';
        break;
      default: // light + forced font
        bg = '#ffffff'; fg = '#000000'; linkColor = '#0000ee';
    }

    const fontCss = spec.shouldForceFont ? `
                font-family: ${normalizeFontFamily(spec.fontFamily)} !important;
                line-height: ${computeFontScale(spec).finalLH} !important;
                text-align: left !important;
            ` : '';

    css += `
              html body *, html body p, html body div, html body span, html body h1, html body h2, html body h3, html body h4, html body h5, html body h6 {
                ${fontCss}
                color: ${fg} !important;
                background-color: transparent !important;
                -webkit-touch-callout: none !important;
              }
              html, body {
                background: ${bg} !important;
              }
              a, a * {
                color: ${linkColor} !important;
                text-decoration: none !important;
              }
              a:any-link:hover, a:any-link:hover * {
                text-decoration: underline !important;
              }
            `;
  }

  return css;
}

const THEME_NAMES = ['light', 'dark', 'sepia', 'custom'];

/**
 * epub.js never removes the stylesheet of a theme that was deselected, and
 * its rules are not scoped to the theme. Re-selecting an earlier theme
 * appends to that theme's original (earlier) sheet, so the later sheet kept
 * winning: dark -> light left the open chapter dark. Drop the others.
 */
function removeStaleThemeSheets(rendition: Rendition, current: string): void {
  internals(rendition).getContents().forEach((content) => {
    THEME_NAMES.filter((name) => name !== current).forEach((name) => {
      content.document?.getElementById(`epubjs-inserted-css-${name}`)?.remove();
    });
  });
}

/**
 * Applies the whole presentation spec to a live rendition — the body of the
 * reader's settings effect. `flow()` (plus the location-restoring
 * `display()`) runs ONLY when the flow mode actually changed, passed in by
 * the caller who tracks the previous mode. Returns the forced-styles applier
 * so the content hook can re-run it on section load (the caller keeps it in
 * `applyStylesRef`).
 */
export function applyReaderTheme(
  rendition: Rendition,
  spec: ReaderThemeSpec,
  opts: { flowModeChanged: boolean },
): () => void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const themes = rendition.themes as any;

  themes.register('custom', {
    'body': { 'background': `${spec.customTheme?.bg || '#ffffff'} !important`, 'color': `${spec.customTheme?.fg || '#000000'} !important` },
    'p, div, span, h1, h2, h3, h4, h5, h6': { 'color': 'inherit !important', 'background': 'transparent !important' },
    [LINK_SELECTOR]: { 'color': `${spec.customTheme?.fg || '#0000ee'} !important` }
  });

  // epub.js puts these two back below, in the same task.
  emptyThemeSheets(rendition, ['default', spec.currentTheme]);

  // Highlight theme rules from the ONE styles registry (highlightStyles.ts).
  themes.default(iframeHighlightThemeCss(spec.currentTheme));

  themes.select(spec.currentTheme);
  removeStaleThemeSheets(rendition, spec.currentTheme);

  const { finalFSScalePct, finalLH } = computeFontScale(spec);

  themes.default({
    [LINE_HEIGHT_SELECTOR]: {
      'line-height': `${finalLH} !important`,
    },
  });

  // Flow — only when the mode actually changed (a colors/typography update
  // must not reflow + re-display, which would fire a spurious relocation per
  // settings tweak).
  if (opts.flowModeChanged) {
    // Capture current location before changing flow to prevent reset
    const currentLoc = (rendition.location as typeof rendition.location | undefined)?.start?.cfi;

    rendition.flow(spec.viewMode === 'scrolled' ? 'scrolled-doc' : 'paginated');

    // Restore location if available
    if (currentLoc) {
      void displayExact(rendition, currentLoc).catch(() => {
        // Torn down mid-switch: nothing to restore.
      });
    }
  }

  // Forced Styles
  const applyStyles = () => {
    const css = buildForcedStylesCss(spec, finalFSScalePct);

    // Apply to all active contents
    internals(rendition).getContents().forEach((content) => {
      const doc = content.document;
      if (doc) {
        safeInjectStyles(doc, css, FORCED_STYLE_ID);
      }
    });
  };

  applyStyles();

  // Set the theme font family. The font SIZE is deliberately not pushed
  // through `themes.fontSize()`: that writes an inline `font-size` on <body>,
  // which (a) overrides the book's own body size — a size the base
  // measurement included — and (b) multiplies with the root scale below, so
  // a 120% preference rendered body-inherited text at 144% and rem-rewritten
  // text at 120%. The root scale in the forced styles is the only lever.
  //
  // Last, because epub.js reads a computed style back after writing the
  // override: every rule written after it would cost the section a second
  // full style recalculation.
  themes.font(normalizeFontFamily(spec.fontFamily));

  return applyStyles;
}

const CJK_LETTER_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
/** How much of a section is read to tell what it is written in. */
const SCRIPT_SAMPLE_LENGTH = 4000;

/** Whether most letters of a section are Chinese or Japanese ones, whatever language it declares. */
function isCjkSection(doc: Document): boolean {
  const sample = (doc.body?.textContent ?? '').slice(0, SCRIPT_SAMPLE_LENGTH);
  const letters = sample.match(/\p{L}/gu)?.length ?? 0;
  return (sample.match(CJK_LETTER_RE)?.length ?? 0) * 2 > letters;
}

/**
 * epub.js turns a book whose PAGES run right to left into right-to-left TEXT
 * (`direction: rtl` on the root, which the columns need). Chinese set
 * horizontally in such a book — the copyright page of a Taiwanese novel —
 * then has its full stops at the wrong end of the line. The columns belong to
 * <body>, so its children can go back to left-to-right; `:where` lets any
 * rule of the book's own win.
 */
const CJK_DIRECTION_STYLES = `
body > :where(:not([dir])) {
  direction: ltr;
}
`;

/**
 * Rewrites every absolute font-size / line-height a section declares — in
 * its stylesheets and in inline `style` attributes — to rem (see
 * {@link normalizeAbsoluteToRem}), so the root scale reaches them.
 *
 * Chinese and Japanese sections get the same for text-indent: a paragraph
 * there opens with an indent of exactly two characters, which Word exports
 * as a length (`21pt` over 10.5pt text) that stops being two characters as
 * soon as the text is scaled and it is not.
 */
function normalizeContentCss(doc: Document): void {
  const cjk = isCjkSection(doc);
  const normalizeIndent = (style: CSSStyleDeclaration) => {
    const indent = cjk && style.textIndent ? normalizeAbsoluteToRem(style.textIndent) : null;
    if (indent) style.setProperty('text-indent', indent, style.getPropertyPriority('text-indent'));
  };

  // Stylesheets
  try {
    // Duck-typed (NOT instanceof): the rules come from the epub IFRAME's
    // realm, so main-realm constructor checks would always be false.
    const processRule = (rule: CSSRule) => {
      const styled = rule as CSSRule & { style?: CSSStyleDeclaration };
      if (styled && styled.style) {
        if (styled.style.fontSize) {
          const newFontSize = normalizeAbsoluteToRem(styled.style.fontSize);
          if (newFontSize) styled.style.fontSize = newFontSize;
        }
        if (styled.style.lineHeight) {
          const newLineHeight = normalizeAbsoluteToRem(styled.style.lineHeight);
          if (newLineHeight) styled.style.lineHeight = newLineHeight;
        }
        normalizeIndent(styled.style);
      }
      const grouped = rule as CSSRule & { cssRules?: CSSRuleList };
      if (grouped && grouped.cssRules) {
        for (let i = 0; i < grouped.cssRules.length; i++) {
          processRule(grouped.cssRules[i]);
        }
      }
    };

    for (let i = 0; i < doc.styleSheets.length; i++) {
      const sheet = doc.styleSheets[i];
      // Skip dynamic injected themes
      if (sheet.ownerNode && 'id' in sheet.ownerNode && ((sheet.ownerNode as Element).id === FORCED_STYLE_ID || (sheet.ownerNode as Element).id === STATIC_STYLE_ID)) continue;

      try {
        for (let j = 0; j < sheet.cssRules.length; j++) {
          processRule(sheet.cssRules[j]);
        }
      } catch {
        // Ignore CORS errors on cross-origin stylesheets if they happen
      }
    }
  } catch {
    // General catch
  }

  // Inline styles
  try {
    const styledElements = doc.querySelectorAll<HTMLElement>('[style]');
    styledElements.forEach((el) => {
      if (el.style.fontSize) {
        const newFontSize = normalizeAbsoluteToRem(el.style.fontSize);
        if (newFontSize) el.style.fontSize = newFontSize;
      }
      if (el.style.lineHeight) {
        const newLineHeight = normalizeAbsoluteToRem(el.style.lineHeight);
        if (newLineHeight) el.style.lineHeight = newLineHeight;
      }
      normalizeIndent(el.style);
    });
  } catch {
    // Ignore query conflicts
  }
}

/**
 * Puts a section document into the reader's NEUTRAL presentation: the book's
 * CSS exactly as the live reader transforms it, at a 100% root.
 *
 * This is the state a book's base font size has to be measured in, and the
 * import pass calls it for that. Measuring the untransformed document
 * instead measures a page the reader never shows — the book's own root size
 * is still in effect there and the reader replaces it — and every such
 * difference comes out as a book rendered at the wrong size. Building the
 * state from the reader's own two transforms, rather than describing them a
 * second time, is what keeps the measurement and the display from drifting
 * apart again.
 */
export function applyNeutralPresentation(doc: Document): void {
  normalizeContentCss(doc);
  safeInjectStyles(doc, rootFontScaleCss(100), FORCED_STYLE_ID);
}

/** Blank space under every section in the scrolled layout: its last lines can scroll clear of the audio pill. */
export const BOTTOM_SPACER_PX = 150;

/**
 * Per-content-load CSS normalization: absolute→rem rewrite of stylesheet +
 * inline styles, forced styles re-application, static styles, and the
 * scrolled-mode spacer.
 */
export function injectContentExtras(
  contents: Contents,
  opts: {
    viewMode: 'paginated' | 'scrolled';
    /** Re-applies the forced styles (the value applyReaderTheme returned). */
    reapplyForcedStyles: () => void;
  },
): void {
  const doc = contents.document;
  if (!doc) return;

  normalizeContentCss(doc);

  // Re-apply forced styles on content load
  opts.reapplyForcedStyles();

  // Inject static styles (e.g. note markers)
  const direction = doc.documentElement.style.direction === 'rtl' && isCjkSection(doc) ? CJK_DIRECTION_STYLES : '';
  safeInjectStyles(doc, STATIC_READER_STYLES + direction, STATIC_STYLE_ID);

  // Inject empty div for scrolling space
  const spacerId = 'reader-bottom-spacer';
  if (opts.viewMode === 'scrolled' && !doc.getElementById(spacerId)) {
    const spacer = doc.createElement('div');
    spacer.id = spacerId;
    // The space goes where the text continues: below, or in vertical writing
    // to the side, where a 100% width would be a blank page.
    const vertical = (doc.defaultView?.getComputedStyle(doc.documentElement).writingMode || '').startsWith('vertical');
    spacer.style.height = vertical ? '100%' : `${BOTTOM_SPACER_PX}px`;
    spacer.style.width = vertical ? `${BOTTOM_SPACER_PX}px` : '100%';
    spacer.style.clear = 'both'; // Ensure it sits below floated content
    doc.body.appendChild(spacer);
  }
}
