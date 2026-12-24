import { describe, it, expect } from 'vitest';
import { oncePerFile } from './readingOrder';

describe('oncePerFile', () => {
  it('keeps the first entry of a file listed twice, and the order of the rest', () => {
    const [a, b, again, c] = [{ href: 'a.xhtml' }, { href: 'b.xhtml' }, { href: 'a.xhtml' }, { href: 'c.xhtml' }];
    const kept = oncePerFile([a, b, again, c]);
    expect(kept).toEqual([a, b, c]);
    expect(kept[0]).toBe(a);
  });

  it('prefers the entry in the main flow over an earlier one outside it', () => {
    const extra = { href: 'a.xhtml', linear: false };
    const chapter = { href: 'a.xhtml', linear: true };
    expect(oncePerFile([extra, { href: 'b.xhtml', linear: true }, chapter])).toEqual([{ href: 'b.xhtml', linear: true }, chapter]);
    expect(oncePerFile([extra, { ...extra }])).toHaveLength(1);
  });

  it('leaves out entries that name no file', () => {
    expect(oncePerFile([{ href: 'a.xhtml' }, {}, { href: 'b.xhtml' }, { href: '' }])).toEqual([{ href: 'a.xhtml' }, { href: 'b.xhtml' }]);
  });

  it('leaves a sound reading order alone', () => {
    const entries = [{ href: 'a.xhtml' }, { href: 'b.xhtml', linear: false }, { href: 'c.xhtml' }];
    expect(oncePerFile(entries)).toEqual(entries);
  });
});
