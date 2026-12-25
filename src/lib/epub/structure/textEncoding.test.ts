/** What a Chinese book is made of, in the encodings the platform reads but cannot write. */
import { describe, expect, it } from 'vitest';
import { decodeEntryNames, decodeText } from './textEncoding';

const SIMPLIFIED = '海边的灯塔亮了一夜。他说，这个地方我们来过。';
const TRADITIONAL = '海邊的燈塔亮了一夜。他說，這個地方我們來過。';
const GBK = 'baa3b1dfb5c4b5c6cbfec1c1c1cbd2bbd2b9a1a3cbfbcbb5a3acd5e2b8f6b5d8b7bdced2c3c7c0b4b9fda1a3';
const BIG5 = 'aefcc3e4aababf4fb6f0ab47a446a440a95da143a54cbba1a141b36fadd3a661a4e8a7daadcca8d3b94ca143';
const TRADITIONAL_IN_GBK = 'baa3df85b5c49ff4cbfec1c1c1cbd2bbd2b9a1a3cbfbd566a3acdf408280b5d8b7bdced2828381eddf5ea1a3'.repeat(3);

/** `markup` with the hex bytes `body` in place of its `#`. */
function file(markup: string, body: string): Uint8Array {
  const [before, after = []] = markup.split('#').map((part) => Array.from(new TextEncoder().encode(part)));
  return new Uint8Array([...before, ...(body.match(/../g) ?? []).map((byte) => parseInt(byte, 16)), ...after]);
}

describe('regression: Chinese text that is not in the encoding it declares', () => {
  it.each([
    ['no declaration', '<p>#</p>'],
    ['a UTF-8 declaration', '<?xml version="1.0" encoding="utf-8"?><p>#</p>'],
    ['declarations that contradict each other', '<?xml version="1.0" encoding="UTF-8"?><meta charset="gb2312"/><p>#</p>'],
    ['a declaration after a long head', `<style>${'p { margin: 0 }'.repeat(200)}</style><meta charset="gbk"/><p>#</p>`],
    ['a name only Windows knows', '<?xml version="1.0" encoding="cp936"?><p>#</p>'],
    ['the other Chinese encoding', '<?xml version="1.0" encoding="big5"?><p>#</p>'],
  ])('GBK under %s', (_, markup) => {
    expect(decodeText(file(markup, GBK))).toBe(markup.replace('#', SIMPLIFIED));
  });

  it.each(['<p>#</p>', '<?xml version="1.0" encoding="UTF-8"?><p>#</p>', '<meta charset="gb2312"/><p>#</p>'])('Big5 in %s', (markup) => {
    expect(decodeText(file(markup, BIG5))).toBe(markup.replace('#', TRADITIONAL));
  });

  it('traditional characters in GBK', () => {
    expect(decodeText(file('<p>#</p>', TRADITIONAL_IN_GBK))).toBe(`<p>${TRADITIONAL.repeat(3)}</p>`);
  });

  it('a page of nothing but a chapter heading', () => {
    expect(decodeText(file('<h1>#</h1>', 'b5dad2bbd5c2'))).toBe('<h1>第一章</h1>');
    expect(decodeText(file('<h1>#</h1>', 'b2c4a440b3b9'))).toBe('<h1>第一章</h1>');
  });

  it('leaves other languages as they were', () => {
    const french = file('<p>#</p>', '4c92e974e92c2064e96ae02070617373e92e2093436166e99420e02063f474e92c20666f72ea742c206e61ef766574e92e');
    expect(decodeText(french)).toBe(new TextDecoder().decode(french));
    const korean = file('<p>#</p>', 'b9d9b4e5b0a1c0c720b5eeb4ebb4c220b9e3bbf5b5b5b7cf20c4d1c1ae20c0d6befab4d92e20b1d7b4c220bfecb8aeb0a120c0ccb0f7bfa120bfc220c0fbc0cc20c0d6b4d9b0ed20b8bbc7dfb4d92e20c6c4b5b520bcd2b8aeb0a120b8d6b8aebcad20b5e9b7c1bfd4b0ed20bec6b9abb5b520b4ebb4e4c7cfc1f620becabed2b4d92e');
    expect(decodeText(korean)).toBe(new TextDecoder().decode(korean));
    const declared = file('<meta charset="euc-jp"/><p>#</p>', 'c5f4c2e6a4ceb8f7');
    expect(decodeText(declared)).toBe('<meta charset="euc-jp"/><p>灯台の光</p>');
  });
});

describe('regression: a heading in GBK whose bytes are also sound UTF-8', () => {
  it('reads as it is declared', () => {
    const markup = '<?xml version="1.0" encoding="gb2312"?><h1>#</h1>';
    expect(decodeText(file(markup, 'c4bfc2bc'))).toBe(markup.replace('#', '目录'));
  });

  it('is told from UTF-8 under an old declaration', () => {
    for (const words of ['目录', 'Café à côté', 'Привет', '«Été» où']) {
      const text = `<meta charset="gbk"/><p>${words}</p>`;
      expect(decodeText(new TextEncoder().encode(text))).toBe(text);
    }
  });
});

describe('regression: a GBK archive with a name whose bytes are also sound UTF-8', () => {
  const name = (body: string) => file('OEBPS/#.xhtml', body);

  it('reads the contents page under the name the manifest gives it', () => {
    expect(decodeEntryNames([name('b5dad2bbd5c2'), name('c4bfc2bc')])).toEqual([
      'OEBPS/第一章.xhtml',
      'OEBPS/目录.xhtml',
    ]);
  });

  it('keeps an accented UTF-8 name in such an archive', () => {
    expect(decodeEntryNames([name('b5dad2bbd5c2'), name('c3a9')])[1]).toBe('OEBPS/é.xhtml');
  });
});
