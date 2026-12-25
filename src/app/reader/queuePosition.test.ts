import { describe, it, expect, vi } from 'vitest';
import { lastItemStartingBy } from './queuePosition';

/** One paragraph per item; the CFI is the paragraph's index. */
function chapter(size: number) {
  const body = document.createElement('div');
  body.innerHTML = Array.from({ length: size }, (_, i) => `<p>Sentence ${i}</p>`).join('');
  const at = (index: number, offset = 0): Range => {
    const range = document.createRange();
    range.setStart(body.children[index].firstChild!, offset);
    return range;
  };
  return { at, rangeOf: vi.fn((cfi: string) => (cfi === 'elsewhere' ? null : at(Number(cfi)))) };
}

describe('lastItemStartingBy', () => {
  it('finds the item a position falls in, stepping over unplaced items', () => {
    const { at, rangeOf } = chapter(12);
    // Every subset of placed items gives the linear answer at every position.
    for (let mask = 0; mask < 64; mask++) {
      const items = Array.from({ length: 6 }, (_, i) =>
        mask & (1 << i) ? { cfi: String(i * 2 + 1) } : { cfi: i % 2 ? null : 'elsewhere' },
      );
      for (let position = 0; position < 12; position++) {
        let expected = -1;
        items.forEach((item, i) => {
          if (mask & (1 << i) && Number(item.cfi) <= position) expected = i;
        });
        expect(lastItemStartingBy(items, at(position, 3), rangeOf)).toBe(expected);
      }
    }
  });

  it('returns -1 for an empty queue and for another chapter', () => {
    const { at, rangeOf } = chapter(1);
    expect(lastItemStartingBy([], at(0), rangeOf)).toBe(-1);
    expect(lastItemStartingBy([{ cfi: 'elsewhere' }, { cfi: 'elsewhere' }], at(0), rangeOf)).toBe(-1);
  });

  it('resolves a logarithmic number of items in a long chapter', () => {
    const { at, rangeOf } = chapter(2000);
    const items = Array.from({ length: 2000 }, (_, i) => ({ cfi: String(i) }));
    expect(lastItemStartingBy(items, at(1900, 2), rangeOf)).toBe(1900);
    expect(rangeOf.mock.calls.length).toBeLessThanOrEqual(11);
  });
});
