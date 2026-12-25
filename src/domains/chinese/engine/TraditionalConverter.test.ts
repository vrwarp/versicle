/**
 * TraditionalConverter unit suite: the `_originalText` round-trip semantics
 * + the CH-7 length guard.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  __resetOpenCCForTests,
  __setOpenCCForTests,
  applyDisplayScript,
  ensureOpenCC,
  getPinyinSourceText,
  toTraditional,
  traditionalGuardRecorder,
} from './TraditionalConverter';

const makeTextNode = (text: string): Text => {
  const doc = document.implementation.createHTMLDocument('fixture');
  const p = doc.createElement('p');
  p.textContent = text;
  doc.body.appendChild(p);
  return p.firstChild as Text;
};

describe('TraditionalConverter', () => {
  beforeEach(() => {
    __resetOpenCCForTests();
  });

  it('round-trips the text node via the _originalText cache (characterization heritage)', async () => {
    await ensureOpenCC();
    const text = '这是一本测试用的中文书';
    const node = makeTextNode(text);

    // Toggle ON: in-place nodeValue mutation to traditional.
    const displayed = applyDisplayScript(node, true);
    expect(displayed).toBe('這是一本測試用的中文書');
    expect(node.nodeValue).toBe('這是一本測試用的中文書');

    // Toggle OFF: restored byte-for-byte from _originalText.
    const restored = applyDisplayScript(node, false);
    expect(restored).toBe(text);
    expect(node.nodeValue).toBe(text);
  });

  it('toTraditional throws before ensureOpenCC (no implicit loads inside the DOM loop)', () => {
    expect(() => toTraditional('汉')).toThrow(/ensureOpenCC/);
  });

  it('CH-7 guard: a length-changing conversion skips the node and records a diagnostics event', () => {
    // Stub converter violating the single-char invariant.
    __setOpenCCForTests((text) => `${text}!`);
    const text = '汉字';
    const node = makeTextNode(text);
    const eventsBefore = traditionalGuardRecorder.export().length;

    const displayed = applyDisplayScript(node, true);

    // Node untouched — a length change would desync every code-unit offset
    // computed against the displayed text (ranges, CFIs, pinyin geometry).
    expect(displayed).toBe(text);
    expect(node.nodeValue).toBe(text);

    const events = traditionalGuardRecorder.export();
    expect(events.length).toBe(eventsBefore + 1);
    expect(events[events.length - 1].ev).toBe('traditional-length-mismatch');
    expect(events[events.length - 1].d).toMatchObject({
      originalLength: 2,
      translatedLength: 3,
    });
  });

  it('CH-7 guard: after a violation the node still restores to the original on toggle-off', () => {
    __setOpenCCForTests((text) => text.replace('汉', '漢漢'));
    const text = '汉字';
    const node = makeTextNode(text);

    applyDisplayScript(node, true);
    expect(node.nodeValue).toBe(text);
    const restored = applyDisplayScript(node, false);
    expect(restored).toBe(text);
    expect(node.nodeValue).toBe(text);
  });

  describe('regression: books that are already Traditional', () => {
    const makeNodes = (lang: string, ...paragraphs: string[]): Text[] => {
      const doc = document.implementation.createHTMLDocument('fixture');
      doc.documentElement.lang = lang;
      return paragraphs.map((text) => {
        const p = doc.createElement('p');
        p.textContent = text;
        doc.body.appendChild(p);
        return p.firstChild as Text;
      });
    };

    it('leaves surnames and Hong Kong forms alone when the preference is on', async () => {
      await ensureOpenCC();
      const texts = ['余先生', '他看着窗外，聽見皇后說話', '范先生在裏面等了很久'];
      const nodes = makeNodes('zh', ...texts);
      expect(nodes.map((node) => applyDisplayScript(node, true))).toEqual(texts);
      expect(nodes.map((node) => node.nodeValue)).toEqual(texts);
    });

    it('trusts a Traditional lang tag when the text has no evidence of its own', async () => {
      await ensureOpenCC();
      const [node] = makeNodes('zh-Hant-TW', '余先生');
      expect(applyDisplayScript(node, true)).toBe('余先生');
    });

    it('still converts Simplified books, and a Simplified quote in a Traditional one', async () => {
      await ensureOpenCC();
      const [title, body] = makeNodes('zh', '皇后在里面', '她们说话的时候，乾隆来了');
      expect(applyDisplayScript(title, true)).toBe('皇后在裡面');
      expect(applyDisplayScript(body, true)).toBe('她們說話的時候，乾隆來了');

      const [, quote] = makeNodes('zh', '這本書記錄了許多歷史資料與傳說故事', '这个问题');
      expect(applyDisplayScript(quote, true)).toBe('這個問題');
    });
  });

  describe('regression: one rare character whose forms differ in code units', () => {
    it('converts the rest of the node for display', async () => {
      await ensureOpenCC();
      // 𩾌 (astral) displays as 鱇 (BMP): only that glyph stays as it was.
      const node = makeTextNode('他们说这条𩾌鱼很贵');
      expect(applyDisplayScript(node, true)).toBe('他們說這條𩾌魚很貴');
    });

    it('simplifies the rest of the pinyin source', async () => {
      await ensureOpenCC();
      const node = makeTextNode('音樂廳裡有鮟鱇魚');
      const source = getPinyinSourceText(node);
      expect(source).toHaveLength(8);
      expect(source.startsWith('音乐厅里有')).toBe(true);
    });
  });

  it('regression: text replaced after a pass is not overwritten by the stale original', async () => {
    await ensureOpenCC();
    const node = makeTextNode('这是第一页');
    expect(applyDisplayScript(node, true)).toBe('這是第一頁');

    node.nodeValue = '这是第二页';
    expect(getPinyinSourceText(node)).toBe('这是第二页');
    expect(applyDisplayScript(node, true)).toBe('這是第二頁');
    expect(applyDisplayScript(node, false)).toBe('这是第二页');
  });

  it.each([
    ['会议，于总部召开', '會議，於總部召開'],
    ['，于总统府举行', '，於總統府舉行'],
    ['，于某次会上提出', '，於某次會上提出'],
    ['于某方面而言', '於某方面而言'],
    ['课余华尔兹练习', '課餘華爾茲練習'],
  ])('regression: a preposition or 课余 is not taken for a surname: %s', async (simplified, traditional) => {
    await ensureOpenCC();
    expect(toTraditional(simplified)).toBe(traditional);
  });

  it.each([
    ['范先生和余老师来了', '范先生和余老師來了'],
    ['他姓于，叫于小姐。于经理说：“范总！”', '他姓于，叫于小姐。于經理說：“范總！”'],
    ['老范说：郁太太找老余。', '老范說：郁太太找老余。'],
    ['他属于某种人；于某种程度上，养老范围很大', '他屬於某種人；於某種程度上，養老範圍很大'],
    ['我喜欢读余华的小说', '我喜歡讀余華的小說'],
    // The merged words keep their conversion.
    ['其余先生由于老师', '其餘先生由於老師'],
    ['模范老师，业余老师', '模範老師，業餘老師'],
    ['对于老师，关于小姐', '對於老師，關於小姐'],
    ['老百姓于是云集', '老百姓於是雲集'],
    ['多余的，忧郁的', '多餘的，憂鬱的'],
  ])('regression: surnames that merge with another word: %s', async (simplified, traditional) => {
    await ensureOpenCC();
    expect(toTraditional(simplified)).toBe(traditional);
  });

  it.each([
    ['妳祇是在等甚麼？', '你只是在等什么？'],
    ['砲彈衹有一枚', '炮弹只有一枚'],
    ['天神地祇，祇園精舍', '天神地祇，祇园精舍'],
  ])('regression: pinyin source normalizes spellings tw→cn keeps: %s', async (text, source) => {
    await ensureOpenCC();
    expect(getPinyinSourceText(makeTextNode(text))).toBe(source);
  });

  it.each([
    ['<span>皇</span>后说她的头<b>发</b>长了', '皇后說她的頭髮長了'],
    ['<a><em>下</em></a><i>面</i>吃<strong>面</strong>包', '下面吃麵包'],
    // A line break or a new block ends the word.
    ['皇<br>后来他走了', '皇後來他走了'],
  ])('regression: words split by inline markup keep their phrase: %s', async (html, expected) => {
    await ensureOpenCC();
    const doc = document.implementation.createHTMLDocument('fixture');
    const p = doc.createElement('p');
    p.innerHTML = html;
    doc.body.appendChild(p);
    const walker = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) applyDisplayScript(walker.currentNode as Text, true);
    expect(p.textContent).toBe(expected);
  });

  it.each([
    ['衣服还没干。', '衣服還沒乾。'],
    ['她的头发还没有干', '她的頭髮還沒有乾'],
    ['子丑寅卯', '子丑寅卯'],
    ['衣服干洗，头发干活', '衣服乾洗，頭髮幹活'],
  ])('regression: 干 ending a clause and the branch 丑: %s', async (simplified, traditional) => {
    await ensureOpenCC();
    expect(toTraditional(simplified)).toBe(traditional);
  });

  it.each([
    ['桌上有面包，没有面条', '桌上有麵包，沒有麵條'],
    ['里面有面包含了字', '裡面有面包含了字'],
    ['好几只鸡，她头发干了，衣服还没干透', '好幾隻雞，她頭髮乾了，衣服還沒乾透'],
    ['他只有一件衣服，干了三年活', '他只有一件衣服，幹了三年活'],
  ])('regression: words the phrase table segments wrongly: %s', async (simplified, traditional) => {
    await ensureOpenCC();
    expect(toTraditional(simplified)).toBe(traditional);
  });

  describe('regression: OpenCC runs once per node, not once per page turn', () => {
    it('reuses both conversions across passes and reconverts when the converter changes', () => {
      const toTw = vi.fn((text: string) => text.replace('汉', '漢'));
      const toCn = vi.fn((text: string) => text);
      __setOpenCCForTests(toTw, toCn);
      const node = makeTextNode('汉字');

      const pass = () => {
        expect(getPinyinSourceText(node)).toBe('汉字');
        expect(applyDisplayScript(node, true)).toBe('漢字');
      };
      // The first pass also weighs which script the document is written in.
      pass();
      toTw.mockClear();
      toCn.mockClear();
      pass();
      pass();
      expect(toTw).not.toHaveBeenCalled();
      expect(toCn).not.toHaveBeenCalled();

      __setOpenCCForTests((text) => text.replace('字', '号'));
      expect(applyDisplayScript(node, true)).toBe('汉号');
    });
  });
});
