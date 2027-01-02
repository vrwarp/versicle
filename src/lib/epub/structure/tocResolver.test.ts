import { describe, it, expect, vi } from 'vitest';
import EpubNavigation from 'epubjs/es/navigation';
import type { NavigationItem } from '~types/book';
import { PackageIndex } from './packageIndex';
import type { PackageModel } from './packageModel';
import { hrefsAsWritten, resolveToc, resolveTocHref, scoreToc, tocEquals } from './tocResolver';

function model(spine: string[], extra: string[] = [], opfDir = 'OEBPS/'): PackageModel {
  const manifest = [...spine, ...extra].map((href, i) => ({
    id: `m${i}`,
    href,
    mediaType: 'application/xhtml+xml',
    properties: [] as string[],
  }));
  return { opfPath: `${opfDir}content.opf`, opfDir, manifest, spine, guide: [] };
}

describe('resolveTocHref', () => {
  const index = new PackageIndex(
    model(['Text/CH1.xhtml', 'Text/Ch3.xhtml', 'Text/Chapter%20One.xhtml', 'Text/don%27t.xhtml'], ['Text/toc.xhtml']),
  );
  const raw = { index, tocPath: 'Text/toc.xhtml', order: 'raw' as const };

  it('T1: resolves nav-relative hrefs from a nav in a subfolder', () => {
    expect(resolveTocHref('../Text/CH1.xhtml', raw)).toBe('Text/CH1.xhtml');
    expect(resolveTocHref('CH1.xhtml#p2', raw)).toBe('Text/CH1.xhtml#p2');
  });

  it('T2: matches percent-encoding in either direction', () => {
    expect(resolveTocHref('Chapter One.xhtml', raw)).toBe('Text/Chapter%20One.xhtml');
    expect(resolveTocHref("don't.xhtml#a", raw)).toBe('Text/don%27t.xhtml#a');
  });

  it('T3: matches a case mismatch only when unambiguous', () => {
    expect(resolveTocHref('CH3.xhtml', raw)).toBe('Text/Ch3.xhtml');
    const ambiguous = new PackageIndex(model(['a/X.xhtml', 'a/x.xhtml']));
    expect(resolveTocHref('a/X.XHTML', { index: ambiguous, order: 'raw' })).toBeNull();
  });

  it('regression: a file named by two manifest items is still one file', () => {
    const twice = new PackageIndex(model(['b%20c.xhtml', 'd.xhtml'], ['b%20c.xhtml']));
    expect(resolveTocHref('b c.xhtml', { index: twice, order: 'raw' })).toBe('b%20c.xhtml');
    expect(resolveTocHref('B%20C.xhtml#x', { index: twice, order: 'raw' })).toBe('b%20c.xhtml#x');
  });

  it('T4: accepts ./, zip-root and OPF-folder-prefixed spellings', () => {
    expect(resolveTocHref('./CH1.xhtml', raw)).toBe('Text/CH1.xhtml');
    expect(resolveTocHref('/OEBPS/Text/CH1.xhtml', raw)).toBe('Text/CH1.xhtml');
    expect(resolveTocHref('OEBPS\\Text\\CH1.xhtml', { index, order: 'raw' })).toBe('Text/CH1.xhtml');
  });

  it('T5: a manifest item outside the spine, or a missing file, does not resolve', () => {
    expect(resolveTocHref('toc.xhtml', raw)).toBeNull();
    expect(resolveTocHref('missing.xhtml', raw)).toBeNull();
  });

  it('falls back to a unique basename as the last rung', () => {
    expect(resolveTocHref('elsewhere/Ch3.xhtml', { index, order: 'raw' })).toBe('Text/Ch3.xhtml');
  });

  it('stored order prefers the href as written (idempotence anchor)', () => {
    const tricky = new PackageIndex(model(['CH1.xhtml', 'Text/CH1.xhtml'], ['Text/toc.xhtml']));
    // Raw nav semantics: relative to Text/toc.xhtml.
    expect(resolveTocHref('CH1.xhtml', { index: tricky, tocPath: 'Text/toc.xhtml', order: 'raw' })).toBe(
      'Text/CH1.xhtml',
    );
    // Already-resolved TOC: the value IS the spine href.
    expect(resolveTocHref('CH1.xhtml', { index: tricky, tocPath: 'Text/toc.xhtml', order: 'stored' })).toBe(
      'CH1.xhtml',
    );
  });
});

describe('resolveToc', () => {
  const index = new PackageIndex(model(['Text/a.xhtml', 'Text/b.xhtml', 'Text/c.xhtml'], ['Text/nav.xhtml']));
  const ctx = { index, tocPath: 'Text/nav.xhtml', order: 'raw' as const };

  const raw: NavigationItem[] = [
    {
      id: 'group',
      href: '',
      label: 'Part One',
      subitems: [
        { id: 'a', href: 'a.xhtml', label: 'A' },
        { id: 'b', href: 'b.xhtml', label: 'B', subitems: [{ id: 'b2', href: '#s2', label: 'B.2' }] },
      ],
    },
    { id: 'gone', href: 'gone.xhtml', label: 'Gone' },
    { id: 'c', href: 'c.xhtml', label: 'C' },
  ];

  it('rewrites hrefs, resolves fragment-only and grouping entries, flags the rest', () => {
    const out = resolveToc(raw, ctx);
    expect(out[0].href).toBe('Text/a.xhtml'); // T9: group takes first child
    expect(out[0].unresolved).toBeUndefined();
    expect(out[0].subitems?.[1].subitems?.[0].href).toBe('Text/b.xhtml#s2'); // T6
    expect(out[1]).toMatchObject({ href: 'gone.xhtml', unresolved: true });
    expect(out[2].href).toBe('Text/c.xhtml');
  });

  it('does not mutate its input', () => {
    const snapshot = JSON.stringify(raw);
    resolveToc(raw, ctx);
    expect(JSON.stringify(raw)).toBe(snapshot);
  });

  it('is idempotent in stored order (the reader self-heal relies on this)', () => {
    const once = resolveToc(raw, ctx);
    const twice = resolveToc(once, { ...ctx, order: 'stored' });
    expect(tocEquals(once, twice)).toBe(true);
  });

  it('clears a stale unresolved flag once the href resolves', () => {
    const out = resolveToc([{ id: 'a', href: 'Text/a.xhtml', label: 'A', unresolved: true }], {
      index,
      order: 'stored',
    });
    expect(out[0].unresolved).toBeUndefined();
  });

  it('scores resolve rate and distinct targets', () => {
    const score = scoreToc(resolveToc(raw, ctx));
    expect(score).toMatchObject({ total: 6, resolved: 5, distinctTargets: 3 });
  });
});

describe('regression: labels with a stray or missing space', () => {
  const index = new PackageIndex(model(['a.xhtml', 'b.xhtml', 'c.xhtml', 'd.xhtml']));
  const tidy = (labels: string[]) => {
    const items = labels.map((label, i): NavigationItem => ({ id: `${i}`, href: `${'abcd'[i]}.xhtml`, label }));
    return resolveToc(items, { index, order: 'raw' });
  };
  const labelsOf = (items: NavigationItem[]) => items.map((i) => i.label);

  it('separates chapter numbers fused with their titles', () => {
    expect(labelsOf(tidy(['Contents', '1Salt', '2Sand', '3Stone']))).toEqual(['Contents', '1 Salt', '2 Sand', '3 Stone']);
  });

  it('leaves a single fused number alone: it may be part of the title', () => {
    expect(labelsOf(tidy(['3D Printing', 'Salt', 'Sand', 'Stone']))).toEqual(['3D Printing', 'Salt', 'Sand', 'Stone']);
  });

  it('spaces the colon after a number and drops one that opens the label', () => {
    expect(labelsOf(tidy(['Appendix 1:Tables', ': The Shore', 'Genesis 1:1', 'At 10:30']))).toEqual([
      'Appendix 1: Tables',
      'The Shore',
      'Genesis 1:1',
      'At 10:30',
    ]);
  });

  it('leaves ordinals in capitals alone', () => {
    expect(labelsOf(tidy(['1ST DAY', '2ND DAY', '3RD DAY', '4TH DAY']))).toEqual(['1ST DAY', '2ND DAY', '3RD DAY', '4TH DAY']);
  });

  it('drops the page number of a printed contents list, but no number of the title', () => {
    expect(labelsOf(tidy(['Rain ..... 12', 'Snow . . . . . xii', 'Sun……7', 'Area 51']))).toEqual(['Rain', 'Snow', 'Sun', 'Area 51']);
    expect(labelsOf(tidy(['And Then ... 1984', '..... 12', 'Wait....']))).toEqual(['And Then ... 1984', '..... 12', 'Wait....']);
  });

  it('is idempotent', () => {
    const once = tidy(['1Salt', '2Sand', '3Stone', 'Rain ..... 12']);
    expect(tocEquals(once, resolveToc(once, { index, order: 'stored' }))).toBe(true);
  });
});

describe('regression: labels from a hostile file', () => {
  const index = new PackageIndex(model(['a.xhtml']));
  it.each([
    ['dots', '.'.repeat(100_000)],
    ['spaced dots', '. '.repeat(50_000)],
    ['ellipses', '…'.repeat(100_000)],
    ['spaces', `Rain${' '.repeat(100_000)}x`],
    ['separators', ': '.repeat(50_000)],
    ['letters', 'a'.repeat(100_000)],
  ])('cleans %s in linear time', (_, label) => {
    const started = performance.now();
    resolveToc([{ id: 'a', href: 'a.xhtml', label }], { index, order: 'raw' });
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('regression: slips in Chinese labels', () => {
  const labelOf = (label: string) =>
    resolveToc([{ id: '1', href: 'a.xhtml', label }], { index: new PackageIndex(model(['a.xhtml'])) })[0].label;

  it.each([
    ['第一章 雨夜⋯⋯⋯⋯12', '第一章 雨夜'],
    ['第一章 雨夜……１２', '第一章 雨夜'],
    ['雨夜・・・・・・7', '雨夜'],
    ['雨夜……（12）', '雨夜'],
    ['：插曲', '插曲'],
    ['、雨夜', '雨夜'],
    ['然後……', '然後……'],
    ['第一章：雨夜', '第一章：雨夜'],
  ])('%j reads %j', (label, tidy) => {
    expect(labelOf(label)).toBe(tidy);
  });
});

describe('regression: many sections in one file', () => {
  it('looks a file up once, not once per section', () => {
    const index = new PackageIndex(model(['Text/ch1.xhtml', 'Text/ch2.xhtml']));
    const find = vi.spyOn(index, 'find');
    const sections = Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, href: `CH${1 + (i % 2)}.xhtml#s${i}`, label: `${i}` }));
    const lost = Array.from({ length: 50 }, (_, i) => ({ id: `l${i}`, href: `gone.xhtml#l${i}`, label: `${i}` }));
    const context = { index, tocPath: 'Text/toc.xhtml', order: 'raw' as const };
    const toc = resolveToc([...sections, ...lost], context);
    const total = find.mock.calls.length;
    expect(toc.map(({ href }) => href)).toEqual([...sections, ...lost].map(({ href }) => resolveTocHref(href, context) ?? href));
    expect(toc[49]).toMatchObject({ href: 'Text/ch2.xhtml#s49' });
    // At most two readings of a path at four strengths, for three files.
    expect(total).toBeLessThanOrEqual(24);
  });
});

describe('regression: epub.js hands over TOC hrefs already joined to the folder of the nav document', () => {
  const navOf = (hrefs: string[]) =>
    new DOMParser().parseFromString(
      `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>${hrefs
        .map((href) => `<li><a href="${href}">${href}</a></li>`)
        .join('')}</ol></nav></body></html>`,
      'application/xhtml+xml',
    );
  const parsedByEpubJs = (hrefs: string[], path: string) => new EpubNavigation(navOf(hrefs), path).toc as NavigationItem[];

  it.each(['nav.xhtml', 'text/nav.xhtml', 'a/b/nav.xhtml'])('gives back what %s says', (path) => {
    const hrefs = ['ch1.xhtml', 'ch%201.xhtml#p2', '../front/ch1.xhtml', '../../ch1.xhtml', 'text/ch1.xhtml', '#here', '/OEBPS/x.xhtml', 'https://example.com/a'];
    const items = hrefsAsWritten(parsedByEpubJs(hrefs, path), path);
    expect(items.map((item) => item.href)).toEqual(hrefs);
    expect(items.map((item) => item.id)).toEqual(hrefs);
  });

  it('keeps apart files of one name in nested folders of one name', () => {
    const index = new PackageIndex(model(['ch1.xhtml', 'text/ch1.xhtml', 'text/text/ch1.xhtml']));
    const toc = parsedByEpubJs(['../ch1.xhtml', 'ch1.xhtml', 'text/ch1.xhtml'], 'text/nav.xhtml');
    const resolved = resolveToc(hrefsAsWritten(toc, 'text/nav.xhtml'), { index, tocPath: 'text/nav.xhtml', order: 'raw' });
    expect(resolved.map((item) => item.href)).toEqual(['ch1.xhtml', 'text/ch1.xhtml', 'text/text/ch1.xhtml']);
  });

  it('still reads links that were relative to the package after all', () => {
    const index = new PackageIndex(model(['text/ch1.xhtml', 'old/ch1.xhtml']));
    const toc = parsedByEpubJs(['text/ch1.xhtml'], 'text/nav.xhtml');
    const resolved = resolveToc(hrefsAsWritten(toc, 'text/nav.xhtml'), { index, tocPath: 'text/nav.xhtml', order: 'raw' });
    expect(resolved.map((item) => item.href)).toEqual(['text/ch1.xhtml']);
  });
});
