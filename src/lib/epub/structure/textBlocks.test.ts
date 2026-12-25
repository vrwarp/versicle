import { describe, expect, it, vi } from 'vitest';
import { MAX_BLOCK_TEXT, cleanText, collectTextBlocks, computedStyleReader } from './textBlocks';

const parse = (html: string) => new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html');
const read = (html: string, fragment?: string) => {
  const doc = parse(html);
  return collectTextBlocks(doc.body, { from: fragment ? doc.getElementById(fragment) : null });
};
const texts = (html: string, fragment?: string) => read(html, fragment).map((b) => b.text);

describe('collectTextBlocks', () => {
  it('lists leaf blocks in reading order, wrappers and loose text included', () => {
    expect(texts('<div><section><h1>One</h1><p>Two</p></section>Three <em>and a half</em><div>Four</div></div>')).toEqual([
      'One',
      'Two',
      'Three and a half',
      'Four',
    ]);
  });

  it('keeps a forced line break and separates a number fused with a word', () => {
    expect(texts('<h1>CHAPTER 7<br/>The Road</h1><h2><span>7</span><span>The Road</span></h2>')).toEqual([
      'CHAPTER 7\nThe Road',
      '7 The Road',
    ]);
  });

  it('keeps a digit and what belongs to it together', () => {
    expect(
      texts(
        '<h1>The 20<sup>th</sup> Century</h1><h1>The 1<small>st</small> Day</h1><h1><b>3</b>D Printing</h1><p>H<sub>2</sub>O</p><p>21<span>ST</span> OF MAY</p>',
      ),
    ).toEqual(['The 20th Century', 'The 1st Day', '3D Printing', 'H2O', '21ST OF MAY']);
  });

  it('tells an exponent from a note reference', () => {
    expect(texts('<h1>E = mc<sup>2</sup></h1><h1>The Road<sup>2</sup></h1><h1>E = mc<sup><a href="#n2">2</a></sup></h1>')).toEqual([
      'E = mc2',
      'The Road',
      'E = mc',
    ]);
  });

  it('skips the number of a printed page, but not a page that holds only a number', () => {
    expect(
      texts(
        '<p class="page">123</p><span class="pagebreak">xii</span><h1><span epub:type="pagebreak" id="p7">7</span>The Road</h1><div role="doc-pagebreak">8</div>',
      ),
    ).toEqual(['The Road']);
    expect(texts('<div class="page"><h1>7</h1></div><p class="page">The Road</p>')).toEqual(['7', 'The Road']);
  });

  it('skips note references, scripts and hidden elements', () => {
    expect(texts('<p>The Road<sup>12</sup></p><script>x()</script><p hidden>no</p><p>End<a href="#n">3</a></p>')).toEqual([
      'The Road',
      'End',
    ]);
  });

  it('puts a drop cap drawn as a picture back into its word', () => {
    expect(texts('<p><img alt="T"/>he road ran on.</p>')).toEqual(['The road ran on.']);
  });

  it('reports the alt text of a picture-only block', () => {
    expect(read('<div><img alt="Chapter 7"/></div>')[0]).toMatchObject({ text: '', image: 'Chapter 7' });
  });

  it('describes a block by its own classes and those of a thin wrapper, not of the page', () => {
    const long = 'word '.repeat(60);
    const blocks = read(`<div class="page"><div class="chapter-title"><p class="Big">Road</p></div><p>${long}</p></div>`);
    expect(blocks[0].hint.split(' ')).toEqual(expect.arrayContaining(['big', 'chapter-title']));
    expect(blocks[0].hint).not.toContain('page');
  });

  it('caps the text of a block but reports its full length', () => {
    const [block] = read(`<p>${'x'.repeat(MAX_BLOCK_TEXT + 50)}</p>`);
    expect(block.text).toHaveLength(MAX_BLOCK_TEXT);
    expect(block.length).toBe(MAX_BLOCK_TEXT + 50);
  });

  describe('from a fragment', () => {
    it('starts at the block the anchor is in', () => {
      expect(texts('<p>Before</p><h2><a id="s2"></a>Two</h2><p>After</p>', 's2')).toEqual(['Two', 'After']);
      expect(texts('<p>Before</p><section id="s2"><h2>Two</h2></section><p>After</p>', 's2')).toEqual(['Two', 'After']);
    });

    it('starts after a paragraph the anchor merely closes', () => {
      const html = '<p>The last words of the section before it.<a id="s2"></a></p><h2>Two</h2>';
      expect(texts(html, 's2')).toEqual(['Two']);
    });
  });
});

describe('computedStyleReader', () => {
  it('reads styles from a rendered document only', () => {
    expect(computedStyleReader(parse('<p>x</p>'))).toBeUndefined();
    const el = document.createElement('p');
    el.style.cssText = 'font-size: 24px; font-weight: 700; text-align: center';
    document.body.append(el);
    expect(computedStyleReader(document)?.(el)).toEqual({ size: 24, bold: true, centered: true, block: expect.any(Boolean) });
    el.remove();
  });
});

describe('cleanText', () => {
  it('drops invisible characters and stray spaces, not line breaks', () => {
    expect(cleanText('  The\u00ad \u200bRoad \n\n goes  on\ufeff ')).toBe('The Road\ngoes on');
  });
});

describe('regression: raised letters belong to their word', () => {
  it.each([
    ['Le XIX<sup>e</sup> siècle', 'Le XIXe siècle'],
    ['2<sup>e</sup> partie', '2e partie'],
    ['N<sup>o</sup> 10, rue du Moulin', 'No 10, rue du Moulin'],
    ['1.<sup>a</sup> parte', '1.a parte'],
    ['Old M<sup>c</sup>Donald', 'Old McDonald'],
  ])('%s', (html, text) => {
    expect(texts(`<h1>${html}</h1>`)).toEqual([text]);
  });

  it('unless they link to a note', () => {
    expect(texts('<h1>The Road<sup><a href="#a">a</a></sup></h1><h1>The Mill<a href="#b"><sup>b</sup></a></h1>')).toEqual([
      'The Road',
      'The Mill',
    ]);
  });
});

describe('regression: what a class says about a block and what it says about the page', () => {
  it('keeps a block’s own classes apart from ids and from wrappers with other text in them', () => {
    const [opening, line] = read('<div class="chapter-head"><p class="epi">All roads lead home.</p><h2 id="title-9" class="num">9</h2></div>');
    expect(opening).toMatchObject({ classes: 'epi', hint: 'epi chapter-head' });
    expect(line).toMatchObject({ classes: 'num', hint: 'num title-9 chapter-head' });
  });

  it('counts a wrapper of its own, and the element all its text is in', () => {
    const [line] = read('<div class="Chapter-Title">\n  <p class="c"><span class="big">The\n      Road</span></p>\n</div>');
    expect(line.classes.split(' ').sort()).toEqual(['big', 'c', 'chapter-title']);
  });
});

describe('regression: Chinese headings', () => {
  it('separates a chapter number from a title in an element of its own', () => {
    expect(texts('<h1><span>第一章</span><span>風起</span></h1><h1><b>第12回</b>林黛玉</h1><h1><span>卷三</span><span>列传</span></h1>')).toEqual([
      '第一章 風起',
      '第12回 林黛玉',
      '卷三 列传',
    ]);
    expect(texts('<p>他读到<span>第三章</span>就睡了</p><h1><span>第一</span><span>章</span></h1>')).toEqual(['他读到第三章就睡了', '第一章']);
  });

  it('drops a note mark from a title', () => {
    expect(texts('<h1>总论<sup>①</sup></h1><h1>緒論<sup>〔1〕</sup></h1><h1>楔子<a href="#n1">［1］</a></h1><h1>自序<sup>注1</sup></h1>')).toEqual([
      '总论',
      '緒論',
      '楔子',
      '自序',
    ]);
    expect(texts('<p><a href="#c1">（一）</a>总论</p>')).toEqual(['（一）总论']);
  });

  it('joins a title the file breaks across lines, but keeps the gap after a chapter number', () => {
    expect(texts('<h1>\n  红楼\n    梦</h1><h1>第一章\n    开端</h1><h1>学习\nPython</h1>')).toEqual(['红楼梦', '第一章 开端', '学习 Python']);
  });

  it('keeps the gap after a lecture or episode number', () => {
    expect(texts('<h1><span>第一讲</span><span>引言</span></h1><h1>第12話\n重逢</h1>')).toEqual(['第一讲 引言', '第12話 重逢']);
  });

  it('leaves out a ruby text container', () => {
    expect(texts('<h1><ruby>漢<rt>ㄏㄢˋ</rt><rtc>hàn</rtc></ruby>字</h1>')).toEqual(['漢字']);
  });
});

describe('regression: the wrappers the blocks of a chapter share', () => {
  /** How often the text of `selector` is read while the blocks are collected. */
  const readsOf = (selector: string, html: string) => {
    const doc = parse(html);
    const shared = doc.querySelector(selector)!;
    const text = shared.textContent;
    const read = vi.fn(() => text);
    Object.defineProperty(shared, 'textContent', { get: read });
    return { blocks: collectTextBlocks(doc.body), read };
  };

  it('reads the text of a chapter wrapper once, not once per block', () => {
    const { blocks, read } = readsOf('.chapter', `<div class="chapter">${'<p>The boat was in the harbor.</p>'.repeat(60)}</div>`);
    expect(blocks).toHaveLength(40);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('looks for the text element of a container once, not once per loose line', () => {
    const { blocks, read } = readsOf('.chapter', `<div class="chapter">${'The boat was in.<p>The harbor.</p>'.repeat(20)}</div>`);
    expect(blocks).toHaveLength(40);
    expect(read.mock.calls.length).toBeLessThanOrEqual(2);
  });
});
