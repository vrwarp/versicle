import { describe, it, expect } from 'vitest';
import type { Rendition } from 'epubjs';
import { installUnspacedTextMapping, splitUnspacedText } from './unspacedTextMapping';

const textNode = (text: string) => {
  const p = document.createElement('p');
  p.textContent = text;
  return p.firstChild as Text;
};
const pieces = (ranges: Range[]) => ranges.map((r) => r.toString());

describe('regression: a page of unspaced text starts at its first character, not its paragraph', () => {
  it('gives every CJK character its own range, so a page start can fall inside a paragraph', () => {
    expect(pieces(splitUnspacedText(textNode('你好，世界')))).toEqual(['你', '好', '，', '世', '界']);
  });

  it('keeps runs of other text whole and skips whitespace', () => {
    expect(pieces(splitUnspacedText(textNode('第 12 章 Hello世界')))).toEqual(['第', '12', '章', 'Hello', '世', '界']);
  });

  it('keeps a character outside the basic plane in one piece', () => {
    expect(pieces(splitUnspacedText(textNode('𠮷野家')))).toEqual(['𠮷', '野', '家']);
  });

  describe('installUnspacedTextMapping', () => {
    class FakeMapping {
      calls = 0;
      splitTextNodeIntoRanges(node: Node): Range[] {
        this.calls += 1;
        const range = document.createRange();
        range.selectNodeContents(node);
        return [range];
      }
    }
    const rendition = (mapping: unknown) => ({ manager: { mapping } }) as unknown as Rendition;

    it('patches the mapper once, for CJK text only', () => {
      const mapping = new FakeMapping();
      installUnspacedTextMapping(rendition(mapping));
      installUnspacedTextMapping(rendition(mapping)); // every render calls it

      expect(pieces(mapping.splitTextNodeIntoRanges(textNode('你好')))).toEqual(['你', '好']);
      expect(mapping.calls).toBe(0);

      // Spaced text is cut exactly as before (by the original).
      expect(pieces(mapping.splitTextNodeIntoRanges(textNode('Hello world')))).toEqual(['Hello world']);
      expect(mapping.calls).toBe(1);
      // A mapper created later (layout change) is covered too.
      expect(pieces(new FakeMapping().splitTextNodeIntoRanges(textNode('世界')))).toEqual(['世', '界']);
    });

    it('does nothing before the mapper exists', () => {
      expect(() => installUnspacedTextMapping({} as Rendition)).not.toThrow();
      expect(() => installUnspacedTextMapping(rendition(undefined))).not.toThrow();
    });
  });
});

describe('regression: bopomofo and rare Han are unspaced text too', () => {
  it('cuts a run of bopomofo character by character', () => {
    expect(pieces(splitUnspacedText(textNode('ㄅㄆㄇ')))).toEqual(['ㄅ', 'ㄆ', 'ㄇ']);
  });

  it('takes over a text node made only of characters outside the basic plane', () => {
    class WholeNodeMapping {
      splitTextNodeIntoRanges(node: Node): Range[] {
        const range = document.createRange();
        range.selectNodeContents(node);
        return [range];
      }
    }
    const mapping = new WholeNodeMapping();
    installUnspacedTextMapping({ manager: { mapping } } as unknown as Rendition);
    expect(pieces(mapping.splitTextNodeIntoRanges(textNode('𠮷𠀋')))).toEqual(['𠮷', '𠀋']);
  });
});
