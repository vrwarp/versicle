import { describe, it, expect } from 'vitest';
import { Sanitizer } from './Sanitizer';

describe('Sanitizer', () => {
  it('should remove standalone page numbers', () => {
    expect(Sanitizer.sanitize('Page 12')).toBe('');
    expect(Sanitizer.sanitize('pg 4')).toBe('');
    expect(Sanitizer.sanitize('15')).toBe('');
    expect(Sanitizer.sanitize('  23  ')).toBe('');
    expect(Sanitizer.sanitize('Not a page number')).toBe('Not a page number');
  });

  it('should replace URLs with domains', () => {
    // Basic test
    expect(Sanitizer.sanitize('Visit https://google.com for info')).toBe('Visit google.com for info');

    // Sentence-final period after a path is not part of the URL
    expect(Sanitizer.sanitize('You can find the sermons at https://old.thecrossing.website/sermons.')).toBe('You can find the sermons at old.thecrossing.website.');

    // Multiple URLs
    expect(Sanitizer.sanitize('Links: http://example.org/a and https://test.co.uk/b')).toBe('Links: example.org and test.co.uk');
  });

  it('should remove citations', () => {
    // Numeric
    expect(Sanitizer.sanitize('Here is a claim [1].')).toBe('Here is a claim.');
    expect(Sanitizer.sanitize('Multi citation [1, 2, 3]')).toBe('Multi citation');

    // Author-Year
    expect(Sanitizer.sanitize('According to (Smith, 2020), this is true.')).toBe('According to, this is true.');
    expect(Sanitizer.sanitize('End of sentence (Jones 2021:14).')).toBe('End of sentence.');
  });

  it('should handle visual separators', () => {
    expect(Sanitizer.sanitize('***')).toBe('');
    expect(Sanitizer.sanitize('---')).toBe('');
    expect(Sanitizer.sanitize('  ___  ')).toBe('');
    expect(Sanitizer.sanitize('This is *** not a separator')).toBe('This is *** not a separator');
  });

  it('should clean up extra spaces', () => {
    expect(Sanitizer.sanitize('Text with [1] removed citation')).toBe('Text with removed citation');
    expect(Sanitizer.sanitize('Text  with   multiple spaces')).toBe('Text with multiple spaces');
  });

  it('should handle complex mixed cases', () => {
    // The sanitizer is designed to work primarily on sentence/block level segments.
    // 1. Standalone page number -> empty
    expect(Sanitizer.sanitize('Page 42')).toBe('');

    // 2. Text with artifacts
    const input = 'See https://wikipedia.org for details [1].';
    expect(Sanitizer.sanitize(input)).toBe('See wikipedia.org for details.');
  });

  it('should preserve closing parenthesis when URL is inside parentheses', () => {
    const input = '(See https://example.com/path)';
    // Expect the closing parenthesis to remain
    expect(Sanitizer.sanitize(input)).toBe('(See example.com)');
  });

  it('should handle URLs ending in parentheses by keeping the domain', () => {
    // Valid URL ending in ')'
    // Since parentheses are balanced, the closing ')' is part of the URL and should be replaced.
    const input = 'Check https://en.wikipedia.org/wiki/Earth_(planet).';
    expect(Sanitizer.sanitize(input)).toBe('Check en.wikipedia.org.');
  });

  it('should handle complex parenthesized URLs', () => {
    // Unbalanced closing ')' outside the URL
    expect(Sanitizer.sanitize('(Check https://site.com/foo(bar))')).toBe('(Check site.com)');
  });
});

describe('regression: a URL followed by Chinese text with no space', () => {
  it('keeps the character right after the URL', () => {
    expect(Sanitizer.sanitize('见https://example.com/abc。然后继续')).toBe('见example.com。然后继续');
    expect(Sanitizer.sanitize('访问https://example.com，后面还有')).toBe('访问example.com，后面还有');
    expect(Sanitizer.sanitize('打開https://www.example.com/abc然後點擊')).toBe('打開example.com然後點擊');
    expect(Sanitizer.sanitize('网址（https://example.com/a）在此')).toBe('网址（example.com）在此');
    expect(Sanitizer.sanitize('“https://example.com/a”很有用')).toBe('“example.com”很有用');
  });

  it('does not split a rare Han character into half a surrogate pair', () => {
    expect(Sanitizer.sanitize('见https://example.com/a𠮷野家')).toBe('见example.com𠮷野家');
  });
});

describe('regression: note numbers in Chinese brackets', () => {
  it.each([
    ['他来了［1］。', '他来了。'],
    ['他来了【12】，然后走了。', '他来了，然后走了。'],
    ['魯迅説〔３〕：好。', '魯迅説：好。'],
    ['研究表明[1-3]，结果如此。', '研究表明，结果如此。'],
    ['研究表明[1，2]和[3、4]都对。', '研究表明和都对。'],
    ['见正文〔注1〕。', '见正文。'],
    ['見正文［註二］。', '見正文。'],
  ])('%s', (input, expected) => {
    expect(Sanitizer.sanitize(input)).toBe(expected);
  });

  it('does not leave doubled or orphaned punctuation', () => {
    expect(Sanitizer.sanitize('他来了。[1]。')).toBe('他来了。');
    expect(Sanitizer.sanitize('他来了 [1]，走了。')).toBe('他来了，走了。');
    expect(Sanitizer.sanitize('［1］。')).toBe('');
  });

  it('keeps bracketed content that is not a note number', () => {
    for (const text of [
      '国发〔2023〕12号文件', '国发[2023]12号文件', '國發［2023］第１２號', '（1）首先', '【人名】张三', '[美]海明威著',
      '【注意】小心', '〔注音〕如下', '《1984》很好看', '2023年',
    ]) {
      expect(Sanitizer.sanitize(text)).toBe(text);
    }
  });

  it('leaves the same shapes alone in English text', () => {
    expect(Sanitizer.sanitize('Values in [1-3] are valid.')).toBe('Values in [1-3] are valid.');
  });
});

describe('regression: separators in Chinese typesetting', () => {
  it.each(['＊＊＊', '＊　＊　＊', '————', '——', '……', '………………', '◆◆◆', '◇ ◇ ◇', '〇〇〇', '※※※', '　　★★★　'])('drops %s', (text) => {
    expect(Sanitizer.sanitize(text)).toBe('');
  });

  it('keeps the same characters inside a sentence', () => {
    for (const text of ['二〇〇〇年', '他说……', '〇〇〇先生', '——他走了']) {
      expect(Sanitizer.sanitize(text)).toBe(text);
    }
  });
});

describe('regression: page numbers in Chinese books', () => {
  it.each(['第12页', '第 １２ 頁', '第十二页', '第3页/共120页', '第3頁，共120頁', '－ 12 －', '— 12 —', '·12·', '・１２・', '１２'])('drops %s', (text) => {
    expect(Sanitizer.sanitize(text)).toBe('');
  });

  it('keeps headings, dates and sentences that mention a page', () => {
    for (const text of ['十二', '第十二章', '2023年', '见第12页', '第12页说明', '12个', '第12页。他说']) {
      expect(Sanitizer.sanitize(text)).toBe(text);
    }
  });
});

describe('regression: circled and superscript note numbers in Chinese text', () => {
  it.each([
    ['他来了①。', '他来了。'],
    ['他来了。②', '他来了。'],
    ['“好的。”③', '“好的。”'],
    ['孔子曰⑫：學而時習之。', '孔子曰：學而時習之。'],
    ['他来了¹²，走了。', '他来了，走了。'],
    ['他来了。³', '他来了。'],
  ])('%s', (input, expected) => {
    expect(Sanitizer.sanitize(input)).toBe(expected);
  });

  it('keeps list numbers, references to a figure, and units', () => {
    for (const text of [
      '①首先，②其次', '包括：①苹果；②香蕉', '答案选①。', '结果如图②，很好', '①和②。', '面积五平方米²。', '体积是三立方厘米³',
    ]) {
      expect(Sanitizer.sanitize(text)).toBe(text);
    }
  });
});

describe('regression: Chinese author-year citations', () => {
  it.each([
    ['这是事实（鲁迅，1921）。', '这是事实。'],
    ['這是事實。（魯迅，1921）。', '這是事實。'],
    ['美学研究（李泽厚、刘纲纪，1984：23-25）认为如此。', '美学研究认为如此。'],
    ['结果一致(张三等, 2019；李四, 2020a)。', '结果一致。'],
    ['据研究（Smith，2020），结果一致。', '据研究，结果一致。'],
    ['（参见钱穆 1994）', ''],
  ])('%s', (input, expected) => {
    expect(Sanitizer.sanitize(input)).toBe(expected);
  });

  it('keeps places, publishers, eras and plain dates', () => {
    for (const text of [
      '他出生（绍兴，1881）后', '出版（商务印书馆，1980）了', '会议（武汉，1938）上', '（康熙，1700）', '（1921年）', '（杭州，2016）峰会',
      '（李白，字太白）', '（公元1921年）', '系统（Windows 2000）很旧',
    ]) {
      expect(Sanitizer.sanitize(text)).toBe(text);
    }
  });
});

describe('regression: a season, term or white paper with a year is not a citation', () => {
    it.each(['夏季，2019', '任期 2019', '白皮书，2019', '白皮書，2019'])('keeps （%s）', (inside) => {
        const text = `报告已经发布（${inside}）。`;
        expect(Sanitizer.sanitize(text)).toBe(text);
    });
});

describe('regression: a circled number that answers or lists is read', () => {
    it.each(['正确的只有①。', '这些措施包括②。', '横线上应填③。'])('keeps %s', (text) => {
        expect(Sanitizer.sanitize(text)).toBe(text);
    });
});

describe('regression: parenthesised dates are prose, not citations', () => {
  it.each([
    'He came home (June 1944) to an empty house.',
    'The war ended (in Europe) in spring (May 1945).',
    'She left the city (In April 1945) for good.',
    'They married (Summer 1920) in Rome.',
    'The treaty (Paris, February 1763) held.',
    'It was reprinted (Since 1984) every year.',
  ])('keeps every word of "%s"', (text) => {
    expect(Sanitizer.sanitize(text)).toBe(text);
  });

  it('still removes author-year citations', () => {
    expect(Sanitizer.sanitize('It is known (Mayer, 2020) to work.')).toBe('It is known to work.');
    expect(Sanitizer.sanitize('It is known (Marchand 1999) to work.')).toBe('It is known to work.');
    expect(Sanitizer.sanitize('It is known (Smith and Jones, 2020).')).toBe('It is known.');
  });
});

describe('regression: a leading decimal point keeps its space', () => {
  it.each([
    'It was .5 inches wide.',
    'He drew a .45 caliber pistol.',
    'Written for the .NET runtime.',
  ])('leaves "%s" unchanged', (text) => {
    expect(Sanitizer.sanitize(text)).toBe(text);
  });
});

describe('regression: brackets around a removed citation go with it', () => {
  it('leaves no empty brackets behind', () => {
    expect(Sanitizer.sanitize('This is known ([1]) today.')).toBe('This is known today.');
    expect(Sanitizer.sanitize('This is known ([1], [2]).')).toBe('This is known.');
  });

  it('keeps empty brackets the author wrote', () => {
    expect(Sanitizer.sanitize('Call main() first.')).toBe('Call main() first.');
    expect(Sanitizer.sanitize('Call main() first [1].')).toBe('Call main() first.');
  });
});
