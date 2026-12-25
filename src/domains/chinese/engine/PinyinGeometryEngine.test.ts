/**
 * PinyinGeometryEngine unit suite: pinyin/glyph alignment and geometry over a
 * synthetic-glyph fixture — 10 px per UTF-16 code unit, geometry pinned as
 * exact offset arithmetic.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import {
  HAN_RE,
  collectNodePinyinPositions,
  ensurePinyin,
  findHanTextNodes,
  getPinyin,
  collectHanTextNodes,
  readingContextOf,
} from './PinyinGeometryEngine';

/** Synthetic glyph advance: 10px per UTF-16 CODE UNIT (range offsets are code units). */
const UNIT_PX = 10;
const IFRAME_OFFSET = { top: 100, left: 50 };

/**
 * jsdom has no layout; createRange is replaced with a synthetic range whose
 * rect derives from the recorded code-unit offsets, so the assertions pin
 * the exact offset arithmetic of the production loop.
 */
function makeFixtureDoc(text: string): { doc: Document; textNode: Text } {
  const doc = document.implementation.createHTMLDocument('fixture');
  const p = doc.createElement('p');
  p.textContent = text;
  doc.body.appendChild(p);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (doc as any).createRange = () => {
    let start = 0;
    let end = 0;
    return {
      setStart: (_node: Node, offset: number) => {
        start = offset;
      },
      setEnd: (_node: Node, offset: number) => {
        end = offset;
      },
      getBoundingClientRect: () => ({
        top: 0,
        left: start * UNIT_PX,
        right: end * UNIT_PX,
        bottom: 20,
        width: (end - start) * UNIT_PX,
        height: 20,
      }),
    };
  };

  return { doc, textNode: p.firstChild as Text };
}

describe('PinyinGeometryEngine (characterization heritage: P6 entry gate)', () => {
  beforeAll(async () => {
    await ensurePinyin();
  });

  it('BMP text: one position per Han char, pinyin aligned, geometry = rect + iframe offsets', () => {
    const text = '你好世界';
    const { doc, textNode } = makeFixtureDoc(text);

    const positions = collectNodePinyinPositions(doc, textNode, IFRAME_OFFSET);
    expect(positions.length).toBe(4);
    const expectedPinyin = getPinyin(text);

    positions.forEach((pos, i) => {
      expect(pos.char).toBe(text[i]);
      expect(pos.pinyin).toBe(expectedPinyin[i]);
      // top = rect.top(0) + iframe.offsetTop; left = rect.left +
      // iframe.offsetLeft + rect.width / 2 (character center).
      expect(pos.top).toBe(IFRAME_OFFSET.top);
      expect(pos.left).toBe(i * UNIT_PX + IFRAME_OFFSET.left + UNIT_PX / 2);
      expect(pos.width).toBe(UNIT_PX);
      expect(pos.height).toBe(20);
    });
  });

  it('CH-1 fixed: astral Han keeps per-code-point pinyin at code-unit geometry', () => {
    const text = '\u{20000}中文好'; // code units: [D840, DC00, 中, 文, 好]
    const { doc, textNode } = makeFixtureDoc(text);

    const positions = collectNodePinyinPositions(doc, textNode, IFRAME_OFFSET);
    // 𠀀 is \p{Script=Han} but has no dictionary reading, so it is not
    // annotated; the characters after it keep their own readings.
    expect(positions.length).toBe(3);
    const p = getPinyin(text); // per CODE POINT: [𠀀, zhōng, wén, hǎo]

    const expected = [
      { char: '中', pinyin: p[1], unitStart: 2, unitLen: 1 },
      { char: '文', pinyin: p[2], unitStart: 3, unitLen: 1 },
      { char: '好', pinyin: p[3], unitStart: 4, unitLen: 1 },
    ];
    expected.forEach((exp, i) => {
      expect(positions[i].char).toBe(exp.char);
      expect(positions[i].pinyin).toBe(exp.pinyin);
      expect(positions[i].width).toBe(exp.unitLen * UNIT_PX);
      expect(positions[i].left).toBe(
        exp.unitStart * UNIT_PX + IFRAME_OFFSET.left + (exp.unitLen * UNIT_PX) / 2,
      );
    });
  });

  it('CH-1 fixed: an emoji neither starves nor shifts the Han chars after it', () => {
    const text = '考\u{1F600}试'; // code units: [考, D83D, DE00, 试]
    const { doc, textNode } = makeFixtureDoc(text);

    const positions = collectNodePinyinPositions(doc, textNode, IFRAME_OFFSET);
    expect(positions.length).toBe(2);
    const p = getPinyin(text); // per CODE POINT: [kǎo, 😀, shì]
    expect(positions[0].char).toBe('考');
    expect(positions[0].pinyin).toBe(p[0]);
    expect(positions[0].left).toBe(0 * UNIT_PX + IFRAME_OFFSET.left + UNIT_PX / 2);
    expect(positions[1].char).toBe('试');
    expect(positions[1].pinyin).toBe(p[2]);
    expect(positions[1].left).toBe(3 * UNIT_PX + IFRAME_OFFSET.left + UNIT_PX / 2);
  });

  it('HAN_RE covers Ext-B astral Han and rejects emoji/Latin', () => {
    expect(HAN_RE.test('\u{20000}')).toBe(true);
    expect(HAN_RE.test('中')).toBe(true);
    expect(HAN_RE.test('\u{1F600}')).toBe(false);
    expect(HAN_RE.test('a')).toBe(false);
  });

  it('reads pinyin from the source text but geometry from the displayed glyphs', () => {
    // Displayed Traditional 樂器, pinyin source Simplified 乐器 (1:1 aligned).
    const { doc, textNode } = makeFixtureDoc('樂器');
    const positions = collectNodePinyinPositions(doc, textNode, IFRAME_OFFSET, '乐器');

    expect(positions.map((p) => p.char)).toEqual(['樂', '器']); // displayed glyphs
    expect(positions.map((p) => p.pinyin)).toEqual(getPinyin('乐器')); // source readings
    expect(positions[0].pinyin).toBe('yuè'); // not lè (the Traditional-direct bug)
  });

  it('falls back to the displayed text when the source code-point count differs', () => {
    // A mismatched source must never misalign readings against the rects.
    const { doc, textNode } = makeFixtureDoc('樂');
    const positions = collectNodePinyinPositions(doc, textNode, IFRAME_OFFSET, '乐器');

    expect(positions).toHaveLength(1);
    expect(positions[0].char).toBe('樂');
    expect(positions[0].pinyin).toBe(getPinyin('樂')[0]); // computed from displayed
  });

  it('findHanTextNodes finds astral-only nodes and skips ruby annotations', () => {
    const doc = document.implementation.createHTMLDocument('fixture');
    doc.body.innerHTML =
      '<p id="astral"></p><p id="latin">hello</p><ruby>汉<rt>hàn</rt></ruby>';
    // Ext-B-only content — invisible to a BMP-block-only test.
    doc.getElementById('astral')!.textContent = '\u{20000}\u{20001}';

    const nodes = findHanTextNodes(doc);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].textContent).toBe('\u{20000}\u{20001}');
  });

  describe('regression: ruby annotations in XHTML section documents', () => {
    it('skips <rt>/<ruby> text when tagName is lower-case (XML-parsed document)', () => {
      const doc = new DOMParser().parseFromString(
        '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>汉字</p>' +
          '<ruby>汉<rt>hàn</rt></ruby></body></html>',
        'application/xhtml+xml',
      );
      expect(doc.querySelector('rt')!.tagName).toBe('rt'); // the premise

      const nodes = findHanTextNodes(doc);
      expect(nodes.map((n) => n.textContent)).toEqual(['汉字']);
    });
  });

  describe('regression: which text nodes are prose to annotate', () => {
    const bodyDoc = (html: string): Document => {
      const doc = document.implementation.createHTMLDocument('fixture');
      doc.body.innerHTML = html;
      return doc;
    };

    it('skips ruby content nested below the ruby element', () => {
      const doc = bodyDoc(
        '<p><ruby><rb>漢</rb><rt>ㄏㄢˋ</rt></ruby><ruby><span>字</span><rt><span>注</span></rt></ruby>好</p>',
      );
      expect(findHanTextNodes(doc).map((n) => n.nodeValue)).toEqual(['好']);
    });

    it('leaves style, script and textarea text alone', () => {
      const doc = bodyDoc(
        '<style>p { font-family: "宋体"; }</style><script type="text/x">"书"</script>' +
          '<textarea>书</textarea><p>书</p>',
      );
      expect(findHanTextNodes(doc).map((n) => n.parentElement?.localName)).toEqual(['p']);
    });

    it('walks an SVG section, which has no body', () => {
      const doc = new DOMParser().parseFromString(
        '<svg xmlns="http://www.w3.org/2000/svg"><text>封面</text></svg>',
        'image/svg+xml',
      );
      expect(findHanTextNodes(doc).map((n) => n.nodeValue)).toEqual(['封面']);
    });
  });

  describe('regression: Han the dictionary does not read directly', () => {
    const annotated = (text: string): string[] => {
      const { doc, textNode } = makeFixtureDoc(text);
      return collectNodePinyinPositions(doc, textNode, IFRAME_OFFSET).map((p) => p.char + p.pinyin);
    };

    it('reads Kangxi radicals and compatibility ideographs as their unified character', () => {
      // PDF-converted books carry U+2F08, U+2F2F, U+2F8F for 人, 工, 行.
      expect(annotated('\u2f08\u2f2f\u94f6\u2f8f')).toEqual([
        '\u2f08rén',
        '\u2f2fgōng',
        '银yín',
        '\u2f8fháng',
      ]);
      expect(annotated('\uf9fa')).toEqual(['\uf9fazhuàng']);
    });

    it('draws nothing over a character with no known reading', () => {
      expect(annotated('𠮷野家')).toEqual(['野yě', '家jiā']);
    });
  });

  describe('regression: a word interrupted by characters nobody sees', () => {
    it('reads across a zero-width space, a soft hyphen and a variation selector', () => {
      expect(getPinyin('银\u200b行')).toEqual(['yín', '', 'háng']);
      expect(getPinyin('银\u00ad行')).toEqual(['yín', '', 'háng']);
      expect(getPinyin('重\u{e0100}庆')).toEqual(['chóng', '', 'qìng']);
    });

    it('reads across a line the source file wraps, and keeps glyphs aligned', () => {
      const { doc, textNode } = makeFixtureDoc('去银\n  行吧');
      const positions = collectNodePinyinPositions(doc, textNode, IFRAME_OFFSET);
      expect(positions.map((p) => p.char + p.pinyin)).toEqual(['去qù', '银yín', '行háng', '吧ba']);
      expect(positions[2].left).toBe(5 * UNIT_PX + IFRAME_OFFSET.left + UNIT_PX / 2);
    });

    it('still splits at a space the author typed', () => {
      expect(getPinyin('银 行')[2]).toBe(getPinyin('行')[0]);
    });
  });
});

describe('regression: an invisible node between the halves of a word', () => {
  it('reads on across a span holding only a zero-width space', () => {
    const doc = document.implementation.createHTMLDocument('fixture');
    doc.body.innerHTML = '<p><span>银</span><span>\u200b</span><span>行</span></p>';
    const [first, second] = collectHanTextNodes(doc);
    expect(readingContextOf(second, (node) => node.nodeValue ?? '').before).toBe('银');
    expect(readingContextOf(first, (node) => node.nodeValue ?? '').after).toBe('行');
  });


  describe('regression: page-turn remeasures', () => {
    it('re-read rects only: no per-character Han test until the text changes', () => {
      const { doc, textNode } = makeFixtureDoc('a汉\u{20000}字');
      const first = collectNodePinyinPositions(doc, textNode, IFRAME_OFFSET);
      const hanTest = vi.spyOn(HAN_RE, 'test');
      try {
        const moved = collectNodePinyinPositions(doc, textNode, { top: 0, left: 0 });
        expect(hanTest).not.toHaveBeenCalled();
        expect(moved.map((p) => p.left)).toEqual(first.map((p) => p.left - IFRAME_OFFSET.left));

        textNode.nodeValue = '你好';
        const changed = collectNodePinyinPositions(doc, textNode, IFRAME_OFFSET);
        expect(changed.map((p) => p.char)).toEqual(['你', '好']);
      } finally {
        hanTest.mockRestore();
      }
    });
  });
});
