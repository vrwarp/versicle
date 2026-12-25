/**
 * `styleSampling` — the offscreen pass's base-style measurement.
 *
 * The sampler reads two things: resolved styles, through the chapter's
 * window, and (only for `line-height: normal`) a canvas 2D context. Both are
 * supplied explicitly, so every filter, fallback and tie-break in it can be
 * stated as an arithmetic fact.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  accumulateChapterStyles,
  calculateDominantStyle,
  createZeroDelayTick,
  fontStringOf,
  getCanvasLineHeight,
  getMeasureContext,
  MAX_SAMPLED_ELEMENTS,
  type StyleAccumulator,
} from './styleSampling';

/** A canvas 2D stand-in whose metrics are a pure function of the font size. */
const makeContext = (
  metricsFor: (font: string, text: string) => Partial<TextMetrics> = () => ({})
): CanvasRenderingContext2D & { fonts: string[] } => {
  const ctx = {
    font: '',
    fonts: [] as string[],
    measureText(text: string) {
      ctx.fonts.push(ctx.font);
      return {
        actualBoundingBoxAscent: 10,
        actualBoundingBoxDescent: 2,
        fontBoundingBoxAscent: 12,
        fontBoundingBoxDescent: 4,
        ...metricsFor(ctx.font, text),
      } as TextMetrics;
    },
  };
  return ctx as unknown as CanvasRenderingContext2D & { fonts: string[] };
};

const style = (over: Partial<CSSStyleDeclaration> = {}): CSSStyleDeclaration =>
  ({
    fontWeight: '400',
    fontSize: '16px',
    fontFamily: 'Times',
    lineHeight: 'normal',
    ...over,
  }) as CSSStyleDeclaration;

/** A document plus a window whose getComputedStyle resolves each element via `styleFor`. */
const makeChapter = (
  html: string,
  styleFor: (el: Element) => Partial<CSSStyleDeclaration> = () => ({})
): { doc: Document; win: Window } => {
  const doc = new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html');
  const win = {
    getComputedStyle: (el: Element) => style(styleFor(el)),
  } as unknown as Window;
  return { doc, win };
};

const body = (n: number, char = 'a'): string => char.repeat(n);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fontStringOf', () => {
  it('builds the canvas shorthand in weight/size/family order', () => {
    expect(fontStringOf(style({ fontWeight: '700', fontSize: '18px', fontFamily: 'Georgia' }))).toBe(
      '700 18px Georgia'
    );
  });
});

describe('getCanvasLineHeight', () => {
  it('trusts an explicit line-height and never touches the canvas', () => {
    const ctx = makeContext();

    expect(getCanvasLineHeight(style({ lineHeight: '24px' }), ctx)).toBe(24);
    expect(ctx.fonts).toEqual([]);
  });

  it("measures the font's bounding box when line-height is `normal`", () => {
    const ctx = makeContext(() => ({ fontBoundingBoxAscent: 15, fontBoundingBoxDescent: 5 }));

    expect(getCanvasLineHeight(style(), ctx)).toBe(20);
    expect(ctx.fonts).toEqual(['400 16px Times']);
  });

  it('reports 0 when the measuring context is unavailable', () => {
    expect(getCanvasLineHeight(style(), null)).toBe(0);
  });

  it('still reports an explicit line-height with no context at all', () => {
    expect(getCanvasLineHeight(style({ lineHeight: '30px' }), null)).toBe(30);
  });

  it('yields NaN for an unparseable explicit line-height (the caller substitutes)', () => {
    expect(getCanvasLineHeight(style({ lineHeight: 'inherit' }), makeContext())).toBeNaN();
  });
});

/** Resolves an element's style from a tag → overrides table (`html` is the root). */
const byTag =
  (table: Record<string, Partial<CSSStyleDeclaration>>) =>
  (el: Element): Partial<CSSStyleDeclaration> =>
    table[el.tagName.toLowerCase()] ?? {};

describe('accumulateChapterStyles — what is measured', () => {
  it('accumulates characters and line-height volume per size', () => {
    // Default fixture: 16px text, `normal` leading → the font box, 12 + 4.
    const { doc, win } = makeChapter(`<p>${body(60)}</p><p>${body(80)}</p>`);
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(acc.get(16)).toEqual({ charCount: 140, lineHeightVolume: 16 * 140 });
  });

  it('keeps sizes to two decimals: float noise folds, a real difference does not', () => {
    const { doc, win } = makeChapter(
      `<p>${body(60)}</p><div>${body(60)}</div><section>${body(60)}</section><li>${body(60)}</li>`,
      byTag({
        p: { fontSize: '16.001px' },
        div: { fontSize: '16.004px' },
        section: { fontSize: '13.3333px' },
        li: { fontSize: '13.5px' },
      })
    );
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect([...acc.keys()].sort()).toEqual([13.33, 13.5, 16]);
    expect(acc.get(16)?.charCount).toBe(120);
  });

  it('measures the TRIMMED text, so padding does not inflate the volume', () => {
    const { doc, win } = makeChapter(`<p>   ${body(60)}   </p>`);
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(acc.get(16)?.charCount).toBe(60);
  });

  it('ignores whitespace-only text nodes (source indentation)', () => {
    const { doc, win } = makeChapter(`\n  <div>\n    <p>${body(60)}</p>\n  </div>\n`);
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(acc.get(16)).toMatchObject({ charCount: 60 });
  });

  it('ACCUMULATES across chapters rather than resetting', () => {
    const acc: StyleAccumulator = new Map();
    const one = makeChapter(`<p>${body(60)}</p>`);
    const two = makeChapter(`<p>${body(70)}</p>`);

    accumulateChapterStyles(one.doc, one.win, acc, makeContext());
    accumulateChapterStyles(two.doc, two.win, acc, makeContext());

    expect(acc.get(16)).toMatchObject({ charCount: 130 });
  });

  it('resolves style through the CHAPTER window, not the host document', () => {
    const seen: Element[] = [];
    const doc = new DOMParser().parseFromString(
      `<html><body><p>${body(60)}</p></body></html>`,
      'text/html'
    );
    const win = {
      getComputedStyle: (el: Element) => {
        seen.push(el);
        return style();
      },
    } as unknown as Window;

    accumulateChapterStyles(doc, win, new Map(), makeContext());

    // The root (what sizes are recorded against), then the one text holder.
    expect(seen.map((el) => el.tagName)).toEqual(['HTML', 'P']);
  });

  it('reads no style for text that is not body text', () => {
    const seen: string[] = [];
    const { doc } = makeChapter(`<nav><ol><li>${body(40)}</li></ol></nav><p>${body(60)}</p>`);
    const win = {
      getComputedStyle: (el: Element) => {
        seen.push(el.tagName);
        return style();
      },
    } as unknown as Window;

    accumulateChapterStyles(doc, win, new Map(), makeContext());

    expect(seen).toEqual(['HTML', 'P']);
  });

  it('reads each element ONCE however many text nodes it holds', () => {
    const seen: string[] = [];
    const { doc } = makeChapter(`<p>${body(20)} <em>${body(20)}</em> ${body(20)}</p>`);
    const win = {
      getComputedStyle: (el: Element) => {
        seen.push(el.tagName);
        return style();
      },
    } as unknown as Window;
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    // <p> holds two of the three text nodes and is still resolved once.
    expect(seen).toEqual(['HTML', 'P', 'EM']);
    expect(acc.get(16)?.charCount).toBe(60);
  });

  it('skips an element whose size is zero or does not resolve', () => {
    const { doc, win } = makeChapter(
      `<p>${body(60)}</p><div>${body(60)}</div>`,
      byTag({ p: { fontSize: '0px' }, div: { fontSize: '' } })
    );
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(acc.size).toBe(0);
  });

  it('records nothing when the root size does not resolve', () => {
    // jsdom resolves no font size at all; a sample with no root to stand on
    // would be a guess, and "unmeasured" already has a safe meaning (no
    // normalization).
    const { doc, win } = makeChapter(`<p>${body(60)}</p>`, byTag({ html: { fontSize: '' } }));
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(acc.size).toBe(0);
  });

  it('returns immediately for a document with no body', () => {
    const doc = document.implementation.createDocument(null, 'package');
    const getComputedStyle = vi.fn(() => style());
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, { getComputedStyle } as unknown as Window, acc, makeContext());

    expect(acc.size).toBe(0);
    expect(getComputedStyle).not.toHaveBeenCalled();
  });
});

/**
 * A chapter longer than the cap is sampled, not truncated. Truncating read
 * only the START of a chapter — and the start of a book that ships as one
 * file is its title page, copyright notice and table of contents.
 */
describe('accumulateChapterStyles — chapters over the read cap', () => {
  /** `count` single-text elements; `tagAt` picks each one's tag (and so its style). */
  const longChapter = (count: number, tagAt: (i: number) => string, chars = 10) =>
    Array.from({ length: count }, (_, i) => `<${tagAt(i)}>${body(chars)}</${tagAt(i)}>`).join('');

  const countingWindow = (table: Record<string, Partial<CSSStyleDeclaration>> = {}) => {
    let reads = 0;
    const win = {
      getComputedStyle: (el: Element) => {
        reads += 1;
        return style(table[el.tagName.toLowerCase()] ?? {});
      },
    } as unknown as Window;
    return { win, reads: () => reads };
  };

  it('reads a chapter at or under the cap in full', () => {
    const { doc } = makeChapter(longChapter(MAX_SAMPLED_ELEMENTS, () => 'p'));
    const { win, reads } = countingWindow();
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(reads()).toBe(MAX_SAMPLED_ELEMENTS + 1); // + the root
    expect(acc.get(16)?.charCount).toBe(MAX_SAMPLED_ELEMENTS * 10);
  });

  it('never reads more than the cap, however long the chapter', () => {
    const { doc } = makeChapter(longChapter(MAX_SAMPLED_ELEMENTS * 7 + 3, () => 'p'));
    const { win, reads } = countingWindow();

    accumulateChapterStyles(doc, win, new Map(), makeContext());

    expect(reads()).toBeLessThanOrEqual(MAX_SAMPLED_ELEMENTS + 1);
    expect(reads()).toBeGreaterThan(MAX_SAMPLED_ELEMENTS * 0.8);
  });

  it('weighs a sampled chapter as much as it would have weighed read in full', () => {
    const count = MAX_SAMPLED_ELEMENTS * 4;
    const { doc } = makeChapter(longChapter(count, () => 'p'));
    const { win } = countingWindow();
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    // Every element holds the same 10 characters, so the estimate is exact.
    expect(acc.get(16)).toEqual({ charCount: count * 10, lineHeightVolume: count * 10 * 16 });
  });

  it('spans the whole chapter: front matter at the start does not decide the size', () => {
    // The first cap's worth of elements is 12px front matter; body text at
    // 16px runs for five times as long after it.
    const count = MAX_SAMPLED_ELEMENTS * 6;
    const { doc } = makeChapter(longChapter(count, (i) => (i < MAX_SAMPLED_ELEMENTS ? 'div' : 'p')));
    const { win } = countingWindow({ div: { fontSize: '12px' } });
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(calculateDominantStyle(acc)?.fontSize).toBe(16);
    // …and in proportion, not merely ahead: a sixth of the text is front matter.
    const share = (acc.get(12)?.charCount ?? 0) / (count * 10);
    expect(share).toBeGreaterThan(1 / 6 - 0.02);
    expect(share).toBeLessThan(1 / 6 + 0.02);
  });

  it.each([2, 3, 4, 5, 8])(
    'does not fall in step with markup that repeats every %s elements',
    (period) => {
      // One long 16px speech (p) after every `period - 1` short 12px cues
      // (div). A fixed position per block would, for some of these periods,
      // land on cues only — or speeches only — and report a one-sided book.
      const count = MAX_SAMPLED_ELEMENTS * period * 2;
      const { doc } = makeChapter(
        longChapter(count, (i) => (i % period === period - 1 ? 'p' : 'div'))
      );
      const { win } = countingWindow({ div: { fontSize: '12px' } });
      const acc: StyleAccumulator = new Map();

      accumulateChapterStyles(doc, win, acc, makeContext());

      const speechShare = (acc.get(16)?.charCount ?? 0) / (count * 10);
      expect(speechShare).toBeGreaterThan(1 / period - 0.05);
      expect(speechShare).toBeLessThan(1 / period + 0.05);
    }
  );
});

describe('accumulateChapterStyles — line height', () => {
  it('takes an explicit line height as resolved, never touching the canvas', () => {
    const { doc, win } = makeChapter(`<p>${body(50)}</p>`, byTag({ p: { lineHeight: '28px' } }));
    const acc: StyleAccumulator = new Map();
    const ctx = makeContext();

    accumulateChapterStyles(doc, win, acc, ctx);

    expect(acc.get(16)).toEqual({ charCount: 50, lineHeightVolume: 28 * 50 });
    expect(ctx.fonts).toEqual([]);
  });

  it('asks the canvas for `normal` once per FONT, not once per element', () => {
    const { doc, win } = makeChapter(
      `<p>${body(50)}</p><p>${body(50)}</p><p>${body(50)}</p><h2>${body(20)}</h2><h2>${body(20)}</h2>`,
      byTag({ h2: { fontSize: '24px', fontWeight: '700' } })
    );
    const acc: StyleAccumulator = new Map();
    const ctx = makeContext((font) =>
      font.startsWith('700') ? { fontBoundingBoxAscent: 22, fontBoundingBoxDescent: 6 } : {}
    );

    accumulateChapterStyles(doc, win, acc, ctx);

    expect(ctx.fonts).toEqual(['400 16px Times', '700 24px Times']);
    // …and every element still gets its own font's answer.
    expect(acc.get(16)).toEqual({ charCount: 150, lineHeightVolume: 16 * 150 });
    expect(acc.get(24)).toEqual({ charCount: 40, lineHeightVolume: 28 * 40 });
  });

  it('substitutes 1.2x when the resolved line height is unparseable', () => {
    const { doc, win } = makeChapter(
      `<p>${body(50)}</p>`,
      byTag({ p: { fontSize: '20px', lineHeight: 'inherit' } })
    );
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(acc.get(20)?.lineHeightVolume).toBeCloseTo(24 * 50);
  });

  it('substitutes 1.2x for `normal` when there is no canvas to ask the font', () => {
    const { doc, win } = makeChapter(`<p>${body(50)}</p>`, byTag({ p: { fontSize: '20px' } }));
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, null);

    // A missing canvas costs the font-box lookup and nothing else: the SIZE
    // does not come from the canvas, so the book is still measured.
    expect(acc.get(20)).toEqual({ charCount: 50, lineHeightVolume: 24 * 50 });
  });
});

/**
 * The detector used to take, for each `<p>` (or one of three publisher
 * `<div>` classes) of 50+ characters, the canvas INK height of that
 * paragraph's own text in the paragraph's own font. Each block below is a
 * way that disagreed with what the reader then scaled — measured in the
 * real app on books that differ in nothing but how they declare one size.
 */
describe('regression: the base size is the size the text is actually set at', () => {
  it('is the resolved CSS size — the text itself has no say', () => {
    // Ink height made the SAME 16px read as 13 (no descenders), 16, 17
    // (Chinese) or 18 (an accented capital) depending on the glyphs present.
    const { doc, win } = makeChapter(
      '<p>a moose came across a meadow to see us once in summer, we were sure</p>' +
        '<p>Éva Ångström jumped quickly (very quickly) over the lazy dog, by golly</p>' +
        '<p>春天来了，万物复苏，田野里的油菜花开得金黄一片，蜜蜂在花丛中忙碌地飞来飞去，远处的山峦笼罩在晨雾之中。</p>'
    );
    const acc: StyleAccumulator = new Map();
    // A canvas that WOULD report a different ink box per text, as a real one does.
    const ctx = makeContext((_font, text) => ({
      actualBoundingBoxAscent: 8 + (text.length % 7),
      actualBoundingBoxDescent: text.length % 5,
    }));

    accumulateChapterStyles(doc, win, acc, ctx);

    expect([...acc.keys()]).toEqual([16]);
  });

  it('is taken where the text IS, not from the paragraph around it', () => {
    // Converted books leave <p> at the default and size a <span> inside.
    const { doc, win } = makeChapter(
      `<p><span>${body(60)}</span></p>`,
      byTag({ p: { fontSize: '16px' }, span: { fontSize: '12px' } })
    );
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect([...acc.keys()]).toEqual([12]);
  });

  it.each(['div', 'li', 'blockquote', 'td', 'section'])(
    'samples text held by <%s> — a book need not have a single <p>',
    (tag) => {
      const wrap = tag === 'td' ? ['<table><tr><td>', '</td></tr></table>'] : [`<${tag}>`, `</${tag}>`];
      const { doc, win } = makeChapter(
        `${wrap[0]}${body(60)}${wrap[1]}`,
        byTag({ [tag]: { fontSize: '20px' } })
      );
      const acc: StyleAccumulator = new Map();

      accumulateChapterStyles(doc, win, acc, makeContext());

      expect(acc.get(20)?.charCount).toBe(60);
    }
  );

  it('has no minimum length — verse and dialogue are body text too', () => {
    // Every line here is under the old 50-character floor, which left such a
    // book unmeasured and therefore un-normalized.
    const { doc, win } = makeChapter(
      '<p>Shall I compare thee</p><p>to a summer’s day?</p><p>“No,” he said.</p>',
      byTag({ p: { fontSize: '14px' } })
    );
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(acc.get(14)?.charCount).toBe(52);
  });

  it('is recorded against the document root, not in device pixels', () => {
    // A device whose default font is 20px resolves the same book 25% larger
    // across the board; it is still a book at the reference size.
    const { doc, win } = makeChapter(
      `<p>${body(60)}</p><h1>${body(10)}</h1>`,
      byTag({ html: { fontSize: '20px' }, p: { fontSize: '20px', lineHeight: '30px' }, h1: { fontSize: '40px' } })
    );
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(acc.get(16)).toEqual({ charCount: 60, lineHeightVolume: 24 * 60 });
    expect(acc.get(32)?.charCount).toBe(10);
  });
});

describe('accumulateChapterStyles — text that is never body text', () => {
  it.each(['aside', 'nav', 'footer'])('skips prose anywhere inside <%s>', (tag) => {
    const { doc, win } = makeChapter(
      `<${tag}><p>${body(60)}</p><div><ol><li>${body(60)}</li></ol></div></${tag}>`
    );
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(acc.size).toBe(0);
  });

  it('keeps prose inside ordinary containers', () => {
    const { doc, win } = makeChapter(`<section><p>${body(60)}</p></section>`);
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    expect(acc.get(16)?.charCount).toBe(60);
  });

  it('skips ruby annotations, which would otherwise outweigh the text they annotate', () => {
    // Three base characters carrying 14 letters of reading: by volume the
    // annotation size wins unless it is excluded.
    const { doc, win } = makeChapter(
      '<p><ruby>春<rp>(</rp><rt>chūn</rt><rp>)</rp></ruby>' +
        '<ruby>天<rp>(</rp><rt>tiān</rt><rp>)</rp></ruby>' +
        '<ruby>来<rp>(</rp><rt>láilái</rt><rp>)</rp></ruby></p>',
      byTag({ rt: { fontSize: '8px' }, rp: { fontSize: '8px' } })
    );
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc, makeContext());

    // Three Han characters, each worth four letters.
    expect([...acc.entries()]).toEqual([[16, { charCount: 12, lineHeightVolume: 192 }]]);
  });
});

describe('calculateDominantStyle', () => {
  it('returns null for an empty accumulator', () => {
    expect(calculateDominantStyle(new Map())).toBeNull();
  });

  it('picks the size carrying the most CHARACTERS', () => {
    const acc: StyleAccumulator = new Map([
      [12, { charCount: 500, lineHeightVolume: 500 * 14 }],
      [16, { charCount: 4000, lineHeightVolume: 4000 * 20 }],
      [32, { charCount: 90, lineHeightVolume: 90 * 40 }],
    ]);

    expect(calculateDominantStyle(acc)?.fontSize).toBe(16);
  });

  it('reports the character-weighted MEAN line height at the dominant size', () => {
    // 3000 characters set on 24px, 1000 on 28px.
    const acc: StyleAccumulator = new Map([
      [16, { charCount: 4000, lineHeightVolume: 3000 * 24 + 1000 * 28 }],
    ]);

    expect(calculateDominantStyle(acc)).toEqual({ fontSize: 16, lineHeight: 25 });
  });

  it('keeps the FIRST size on a volume tie (insertion order wins)', () => {
    const acc: StyleAccumulator = new Map([
      [14, { charCount: 1000, lineHeightVolume: 20000 }],
      [18, { charCount: 1000, lineHeightVolume: 30000 }],
    ]);

    expect(calculateDominantStyle(acc)?.fontSize).toBe(14);
  });
});

describe('createZeroDelayTick', () => {
  it('runs queued callbacks as macrotasks, in order, with a timestamp', async () => {
    const scheduler = createZeroDelayTick();
    const order: number[] = [];
    const times: number[] = [];

    scheduler.tick((t) => {
      order.push(1);
      times.push(t);
    });
    scheduler.tick(() => order.push(2));

    expect(order).toEqual([]); // never synchronous
    await new Promise((r) => setTimeout(r, 10));

    expect(order).toEqual([1, 2]);
    expect(times[0]).toBeGreaterThan(0);
    scheduler.dispose();
  });

  it('stops delivering once disposed', async () => {
    const scheduler = createZeroDelayTick();
    const ran: number[] = [];

    scheduler.tick(() => ran.push(1));
    scheduler.dispose();
    await new Promise((r) => setTimeout(r, 10));

    expect(ran).toEqual([]);
  });
});

describe('getMeasureContext', () => {
  it('allocates ONE canvas for the whole pass and reuses it', () => {
    const first = getMeasureContext(); // warms the module cache
    const createElement = vi.spyOn(document, 'createElement');

    const second = getMeasureContext();
    const third = getMeasureContext();

    expect(createElement).not.toHaveBeenCalled();
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it('is the default measuring surface for the sampler', () => {
    // jsdom has no 2D context, so the default resolves to null — which now
    // costs only the `normal` line-height lookup (the same arm as an
    // explicit null), not the measurement.
    const { doc, win } = makeChapter(`<p>${body(60)}</p>`);
    const acc: StyleAccumulator = new Map();

    accumulateChapterStyles(doc, win, acc);

    expect(getMeasureContext()).toBeNull();
    expect(acc.get(16)).toEqual({ charCount: 60, lineHeightVolume: 16 * 1.2 * 60 });
  });
});

describe('regression: a bilingual book is sized by its Chinese body', () => {
  const dominantSize = (chinese: string, gloss: string) => {
    const { doc, win } = makeChapter(
      `<p>${chinese}</p><div>${gloss}</div>`,
      byTag({ p: { fontSize: '18px' }, div: { fontSize: '12px' } })
    );
    const acc: StyleAccumulator = new Map();
    accumulateChapterStyles(doc, win, acc, makeContext());
    return calculateDominantStyle(acc)?.fontSize;
  };

  it('not by the small translation or pinyin line under each paragraph', () => {
    expect(dominantSize('他昨天坐火车去了北京。', 'He took the train to Beijing yesterday.')).toBe(18);
    expect(dominantSize('他昨天坐火车去了北京。', 'Tā zuótiān zuò huǒchē qù le Běijīng.')).toBe(18);
  });

  it('and an English book is still sized by its English', () => {
    expect(dominantSize('論語', 'The Analects, known in Chinese under the title above, is a collection.')).toBe(12);
  });
});
