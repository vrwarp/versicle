/**
 * ChineseContentProcessor suite: the invalidation matrix — per-section
 * position maps, multi-section merge, event-driven recompute
 * (contentRendered / contentDestroyed / relocated / resized / prefs refresh)
 * and the per-run cancellation token.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type {
  ContentView,
  ReaderEngine,
  ReaderEngineEvent,
} from '@domains/reader/engine/ReaderEngine';
import type { PinyinPosition } from '@domains/chinese/types';
import { ChineseContentProcessor, type ChineseReadingPrefs } from './ChineseContentProcessor';
import { ensurePinyin, getPinyin } from './PinyinGeometryEngine';
import { ensureOpenCC } from './TraditionalConverter';

const UNIT_PX = 10;

interface FixtureView extends ContentView {
  textNode: Text;
  setIframeOffset(offset: { top: number; left: number }): void;
}

/** A ContentView over a real jsdom doc with synthetic range geometry. */
function makeView(sectionHref: string, text: string, offset = { top: 0, left: 0 }): FixtureView {
  const doc = document.implementation.createHTMLDocument(sectionHref);
  const p = doc.createElement('p');
  p.textContent = text;
  doc.body.appendChild(p);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (doc as any).createRange = () => {
    let start = 0;
    let end = 0;
    return {
      setStart: (_node: Node, o: number) => {
        start = o;
      },
      setEnd: (_node: Node, o: number) => {
        end = o;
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

  const frameElement = { offsetTop: offset.top, offsetLeft: offset.left };
  return {
    sectionHref,
    document: doc,
    window: { frameElement, getSelection: () => null } as unknown as Window,
    iframeOffset: { ...offset },
    cfiFromRange: () => 'epubcfi(/6/2!/4/2)',
    textNode: p.firstChild as Text,
    setIframeOffset: (next) => {
      frameElement.offsetTop = next.top;
      frameElement.offsetLeft = next.left;
    },
  };
}

/** Minimal engine stub: the two surfaces the processor consumes. */
class StubEngine {
  private listeners = new Set<(e: ReaderEngineEvent) => void>();
  views: ContentView[] = [];

  subscribe(listener: (e: ReaderEngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getContentViews(): ContentView[] {
    return [...this.views];
  }

  emit(event: ReaderEngineEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  asEngine(): ReaderEngine {
    return this as unknown as ReaderEngine;
  }
}

/**
 * Drain the processor's async pass. Turn-based rather than a fixed delay:
 * the pass yields to the MACROTASK queue between time-sliced slices, and on
 * a loaded machine even a two-character fixture node can exceed the slice
 * budget — a fixed 5ms sleep then lands before the pass finishes (a real
 * flake seen under parallel load). Draining N turns is both faster and
 * robust; the awaited module loads resolve as microtasks in turn 1.
 */
const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
};

describe('ChineseContentProcessor (CH-2 matrix)', () => {
  let prefs: ChineseReadingPrefs;
  let positions: PinyinPosition[];
  let onPositions: ReturnType<typeof vi.fn>;

  const hooks = () => ({
    getPrefs: () => ({ ...prefs }),
    onPositions: onPositions as unknown as (p: PinyinPosition[]) => void,
  });

  beforeAll(async () => {
    await ensurePinyin();
    await ensureOpenCC();
  });

  beforeEach(() => {
    prefs = { forceTraditionalChinese: false, showPinyin: true };
    positions = [];
    onPositions = vi.fn((p: PinyinPosition[]) => {
      positions = p;
    });
  });

  it('processes views already rendered at start (registration after first section render)', async () => {
    const engine = new StubEngine();
    engine.views = [makeView('ch1.xhtml', '你好')];
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();
    await settle();

    expect(positions.map((p) => p.char)).toEqual(['你', '好']);
    expect(positions.map((p) => p.pinyin)).toEqual(getPinyin('你好'));
    processor.dispose();
  });

  it('merges positions across sections and keys them per section (scrolled-mode stacking)', async () => {
    const engine = new StubEngine();
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();

    engine.emit({ type: 'contentRendered', view: makeView('ch1.xhtml', '你好', { top: 0, left: 0 }) });
    await settle();
    engine.emit({ type: 'contentRendered', view: makeView('ch2.xhtml', '世界', { top: 500, left: 0 }) });
    await settle();

    expect(positions).toHaveLength(4);
    expect(positions.map((p) => p.char)).toEqual(['你', '好', '世', '界']);
    // Each section contributes its OWN iframe offsets.
    expect(positions[0].top).toBe(0);
    expect(positions[2].top).toBe(500);
    processor.dispose();
  });

  it('contentDestroyed invalidates exactly that section', async () => {
    const engine = new StubEngine();
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();

    engine.emit({ type: 'contentRendered', view: makeView('ch1.xhtml', '你好') });
    engine.emit({ type: 'contentRendered', view: makeView('ch2.xhtml', '世界') });
    await settle();
    expect(positions).toHaveLength(4);

    engine.emit({ type: 'contentDestroyed', sectionHref: 'ch1.xhtml' });
    expect(positions.map((p) => p.char)).toEqual(['世', '界']);
    processor.dispose();
  });

  it('re-measures on resized with FRESH iframe offsets (coalesced)', async () => {
    const engine = new StubEngine();
    const view = makeView('ch1.xhtml', '你好', { top: 100, left: 0 });
    engine.views = [view];
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();
    await settle();
    expect(positions[0].top).toBe(100);

    // Layout shifts (neighbor section grew): offsets change under the view.
    view.setIframeOffset({ top: 350, left: 0 });
    engine.emit({ type: 'resized' });
    engine.emit({ type: 'resized' }); // burst — coalesced into one pass
    await settle();

    expect(positions[0].top).toBe(350);
    processor.dispose();
  });

  it('re-measures on relocated (paginated page turns shift rects)', async () => {
    const engine = new StubEngine();
    const view = makeView('ch1.xhtml', '你好');
    engine.views = [view];
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();
    await settle();
    const callsBefore = onPositions.mock.calls.length;

    view.setIframeOffset({ top: 0, left: -700 });
    engine.emit({
      type: 'relocated',
      location: {
        startCfi: 'epubcfi(/6/2!/4/2)',
        endCfi: 'epubcfi(/6/2!/4/4)',
        sectionHref: 'ch1.xhtml',
        percentage: 0.5,
        atStart: false,
        atEnd: false,
      },
    });
    await settle();

    expect(onPositions.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(positions[0].left).toBe(-700 + 0 * UNIT_PX + UNIT_PX / 2);
    processor.dispose();
  });

  it('refresh() applies preference changes: traditional round-trip + pinyin toggle', async () => {
    const engine = new StubEngine();
    const view = makeView('ch1.xhtml', '这是一本测试用的中文书');
    engine.views = [view];
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();
    await settle();
    expect(view.textNode.nodeValue).toBe('这是一本测试用的中文书');
    expect(positions.length).toBeGreaterThan(0);

    prefs = { forceTraditionalChinese: true, showPinyin: true };
    processor.refresh();
    await settle();
    expect(view.textNode.nodeValue).toBe('這是一本測試用的中文書');

    // Pinyin off: positions empty; the display script still applies.
    prefs = { forceTraditionalChinese: true, showPinyin: false };
    processor.refresh();
    await settle();
    expect(positions).toEqual([]);
    expect(view.textNode.nodeValue).toBe('這是一本測試用的中文書');

    // Back to simplified: byte-for-byte restore via _originalText.
    prefs = { forceTraditionalChinese: false, showPinyin: true };
    processor.refresh();
    await settle();
    expect(view.textNode.nodeValue).toBe('这是一本测试用的中文书');
    processor.dispose();
  });

  it('Traditional mode reads pinyin from the Simplified source (間→jiān, not jiàn)', async () => {
    // 時間 is NOT in the polyphonic override set, so this isolates the
    // source-text fix: the correction comes purely from feeding pinyin-pro the
    // Simplified original instead of the displayed Traditional glyphs.
    const engine = new StubEngine();
    const view = makeView('ch1.xhtml', '时间'); // Simplified book text (shí jiān)
    engine.views = [view];
    prefs = { forceTraditionalChinese: true, showPinyin: true };
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();
    await settle();

    // Glyphs are displayed Traditional…
    expect(view.textNode.nodeValue).toBe('時間');
    // …but the reading is computed from the Simplified original 时间 → jiān.
    const jian = positions.find((p) => p.char === '間');
    expect(jian).toBeDefined();
    expect(jian!.pinyin).toBe('jiān');
    // Guard against silent regression: the Traditional-direct path
    // (running pinyin-pro on the displayed 時間) annotates 間 as jiàn.
    expect(getPinyin('時間')[1]).toBe('jiàn');
    processor.dispose();
  });

  it('Traditional-NATIVE book reads via tw→cn, even with no force-Traditional', async () => {
    // The book is already Traditional and shown as-is. The pinyin source is
    // normalized to Simplified (時間 → 时间) so pinyin-pro reads it correctly.
    const engine = new StubEngine();
    const view = makeView('ch1.xhtml', '時間'); // Traditional-native text
    engine.views = [view];
    prefs = { forceTraditionalChinese: false, showPinyin: true };
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();
    await settle();

    expect(view.textNode.nodeValue).toBe('時間'); // displayed unchanged
    const jian = positions.find((p) => p.char === '間');
    expect(jian).toBeDefined();
    expect(jian!.pinyin).toBe('jiān'); // via Simplified source 时间
    expect(getPinyin('時間')[1]).toBe('jiàn'); // the Traditional-direct bug
    processor.dispose();
  });

  it('a superseded run abandons its writes (per-run cancellation token)', async () => {
    const engine = new StubEngine();
    const view = makeView('ch1.xhtml', '你好');
    engine.views = [view];
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();
    await settle();

    onPositions.mockClear();
    // Move the geometry so the runs below produce CHANGED positions (an
    // unchanged pass deliberately never emits — see the no-op pin below).
    view.setIframeOffset({ top: 42, left: 0 });
    processor.refresh(); // run A — superseded immediately…
    processor.refresh(); // …by run B
    await settle();

    // Exactly ONE emission lands: run A hit the stale-token check after its
    // first await and dropped its write.
    expect(onPositions).toHaveBeenCalledTimes(1);
    expect(positions[0].top).toBe(42);
    processor.dispose();
  });

  it('a no-op remeasure (unchanged geometry) does not emit (jank guard)', async () => {
    const engine = new StubEngine();
    const view = makeView('ch1.xhtml', '你好');
    engine.views = [view];
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();
    await settle();
    expect(positions).toHaveLength(2);

    onPositions.mockClear();
    // Page turns / scroll-settle relocations re-measure but the in-iframe
    // rects (and offsets here) are unchanged — the overlay must not be
    // re-rendered for identical output.
    engine.emit({
      type: 'relocated',
      location: {
        startCfi: 'epubcfi(/6/2!/4/2)',
        endCfi: 'epubcfi(/6/2!/4/4)',
        sectionHref: 'ch1.xhtml',
        percentage: 0.25,
        atStart: false,
        atEnd: false,
      },
    });
    await settle();
    engine.emit({ type: 'resized' });
    await settle();

    expect(onPositions).not.toHaveBeenCalled();
    processor.dispose();
  });

  it('drops a view whose iframe left the DOM (missed contentDestroyed)', async () => {
    const engine = new StubEngine();
    const view = makeView('ch1.xhtml', '你好');
    engine.views = [view];
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();
    await settle();
    expect(positions).toHaveLength(2);

    // Simulate epub.js destroying the section without the engine relaying it:
    // the iframe element is disconnected from the parent document.
    (view.window.frameElement as unknown as { isConnected: boolean }).isConnected = false;
    onPositions.mockClear();
    processor.refresh();
    await settle();

    expect(positions).toEqual([]);
    expect(onPositions).toHaveBeenCalledTimes(1);
    // …and the dead view is gone for good: another refresh has nothing to do.
    onPositions.mockClear();
    processor.refresh();
    await settle();
    expect(onPositions).not.toHaveBeenCalled();
    processor.dispose();
  });

  it('dispose() unsubscribes and stops in-flight passes from emitting', async () => {
    const engine = new StubEngine();
    engine.views = [makeView('ch1.xhtml', '你好')];
    const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
    processor.start();
    expect(engine.listenerCount).toBe(1);

    onPositions.mockClear();
    processor.refresh();
    processor.dispose(); // before the async pass lands
    await settle();

    expect(engine.listenerCount).toBe(0);
    expect(onPositions).not.toHaveBeenCalled();
  });

  describe('regression: Traditional display over ruby and embedded styles', () => {
    it('converts ruby base text without annotating it, and keeps font names', async () => {
      const engine = new StubEngine();
      const view = makeView('ch1.xhtml', '书');
      const block = view.document.createElement('div');
      block.innerHTML =
        '<style>p { font-family: "华文宋体"; }</style><ruby>汉<rt>hàn</rt></ruby>';
      view.document.body.appendChild(block);
      engine.views = [view];
      prefs = { forceTraditionalChinese: true, showPinyin: true };
      const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
      processor.start();
      await settle();

      expect(block.querySelector('ruby')!.textContent).toBe('漢hàn');
      expect(block.querySelector('style')!.textContent).toContain('华文宋体');
      expect(positions.map((p) => p.char)).toEqual(['書']);
      processor.dispose();
    });
  });

  describe('regression: a word split by inline markup', () => {
    const readingsOf = async (html: string): Promise<string[]> => {
      const engine = new StubEngine();
      const view = makeView('ch1.xhtml', '');
      view.document.body.innerHTML = html;
      engine.views = [view];
      const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
      processor.start();
      await settle();
      processor.dispose();
      return positions.map((p) => p.pinyin);
    };

    it('reads the word whole across emphasis, a drop cap and per-character spans', async () => {
      expect(await readingsOf('<p>去<em>银</em>行</p>')).toEqual(['qù', 'yín', 'háng']);
      expect(await readingsOf('<p><span class="cap">重</span>庆</p>')).toEqual(['chóng', 'qìng']);
      expect(
        await readingsOf('<p><span>音</span><span>乐</span><span>会</span></p>'),
      ).toEqual(['yīn', 'yuè', 'huì']);
    });

    it('reads a word on past a character the publisher set in ruby', async () => {
      expect(await readingsOf('<p><ruby>银<rt>yín</rt></ruby>行</p>')).toEqual(['háng']);
      expect(
        await readingsOf('<p><ruby><rb>音</rb><rp>(</rp><rt>ㄧㄣ</rt><rp>)</rp></ruby>乐</p>'),
      ).toEqual(['yuè']);
    });

    it('does not join text across blocks, line breaks or punctuation', async () => {
      const alone = getPinyin('行')[0];
      expect(alone).not.toBe('háng');
      for (const html of ['<p>银</p><p>行</p>', '<p>银<br>行</p>', '<p>银<em>,</em>行</p>']) {
        expect(await readingsOf(html)).toEqual(['yín', alone]);
      }
    });
  });

  describe('regression: a whole book in one section', () => {
    it('annotates a section of more characters than a call takes arguments', async () => {
      const sentences = 33_000;
      const engine = new StubEngine();
      const view = makeView('book.xhtml', '今天很好。'.repeat(sentences));
      engine.views = [view];
      const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
      processor.start();
      await vi.waitFor(() => expect(positions.length).toBe(sentences * 4), { timeout: 20_000 });
      processor.dispose();
    }, 30_000);
  });

  describe('regression: page turns with pinyin and Traditional off', () => {
    it('do not walk the chapter again until a preference needs it', async () => {
      prefs = { forceTraditionalChinese: false, showPinyin: false };
      const engine = new StubEngine();
      const view = makeView('ch1.xhtml', '你好');
      engine.views = [view];
      const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
      const walk = vi.spyOn(view.document.body, 'firstChild', 'get');
      processor.start();
      await settle();
      expect(walk).toHaveBeenCalledTimes(1);

      for (let turn = 0; turn < 3; turn++) {
        engine.emit({ type: 'resized' });
        await settle();
      }
      expect(walk).toHaveBeenCalledTimes(1);

      prefs.showPinyin = true;
      processor.refresh();
      await settle();
      expect(positions).toHaveLength(2);

      prefs.showPinyin = false;
      processor.refresh();
      await settle();
      expect(positions).toEqual([]);
      processor.dispose();
    });

    it('do not walk a converted chapter again while pinyin stays off', async () => {
      prefs = { forceTraditionalChinese: true, showPinyin: false };
      const engine = new StubEngine();
      const view = makeView('ch1.xhtml', '你好');
      engine.views = [view];
      const processor = new ChineseContentProcessor(engine.asEngine(), hooks());
      const walk = vi.spyOn(view.document.body, 'firstChild', 'get');
      processor.start();
      await vi.waitFor(() => expect(walk).toHaveBeenCalledTimes(1));
      await settle();

      engine.emit({ type: 'resized' });
      await settle();
      expect(walk).toHaveBeenCalledTimes(1);

      prefs.forceTraditionalChinese = false;
      processor.refresh();
      await settle();
      expect(walk).toHaveBeenCalledTimes(2);
      processor.dispose();
    });
  });
});
