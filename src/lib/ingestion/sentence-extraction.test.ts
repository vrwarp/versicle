import { describe, it, expect, vi } from 'vitest';
import { extractSentencesFromNode, extractSentencesFromNodeAsync, TTS_EXTRACTION_VERSION } from './sentence-extraction';
import { TextSegmenter, DEFAULT_SENTENCE_STARTERS } from '@lib/tts/TextSegmenter';
import type { CacheTtsPreparation } from '~types/cache';

describe('extractSentencesFromNode', () => {
  const mockCfiGenerator = (range: Range) => `cfi(${range.startOffset})`;

  it('should return empty array if no text content', () => {
    const div = document.createElement('div');
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);
    expect(result).toEqual([]);
  });

  it('should extract sentences from text nodes', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>Hello world. This is a test.</p>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(2);
    expect(result[0].text).toBe('Hello world.');
    expect(result[1].text).toBe('This is a test.');
  });

  it('should handle text without punctuation as a sentence', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>No punctuation</p>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(1);
    expect(result[0].text).toBe('No punctuation');
  });

  it('should treat newlines in block tags as spaces', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>First part\nSecond part.</p>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(1);
    expect(result[0].text).toBe('First part Second part.');
  });

  it('should treat <br> as sentence break', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>First line<br>Second line.</p>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(2);
    expect(result[0].text).toBe('First line');
    expect(result[1].text).toBe('Second line.');
  });

  it('should preserve newlines in <pre> tags', () => {
    const div = document.createElement('div');
    div.innerHTML = '<pre>Line 1\nLine 2</pre>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(2);
    expect(result[0].text).toBe('Line 1');
    expect(result[1].text).toBe('Line 2');
  });

  it('should preserve newlines in nested <pre> tags', () => {
    const div = document.createElement('div');
    div.innerHTML = '<pre><code>Line 1\nLine 2</code></pre>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(2);
    expect(result[0].text).toBe('Line 1');
    expect(result[1].text).toBe('Line 2');
  });

  it('should skip superscript numerical citations', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>This is a sentence.<sup>1</sup> This is another.<sup><a href="#fn1">2</a></sup></p>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(2);
    expect(result[0].text).toBe('This is a sentence.');
    expect(result[1].text).toBe('This is another.');
  });

  it('should skip anchor tags that look like citations', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>Some text with a citation <a href="#note">[3]</a> and another <a href="#note2">*</a>.</p>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(1);
    expect(result[0].text).toBe('Some text with a citation and another.');
  });

  it('should skip anchors linking to external endnote files (chapter 2 pattern)', () => {
    const div = document.createElement('div');
    // Chapter 2 pattern: <a href="Notes.xhtml#EndnoteN"><span class="_Endnote-Reference">N</span></a>
    // The <a> handler catches this via /notes/i href match
    div.innerHTML = '<p>They propel the platform.<span class="_Endnote-Reference"><a class="anchor" id="ref1"></a></span><a href="Notes.xhtml#Endnote41"><span class="_Endnote-Reference">8</span></a><span class="_Endnote-Reference"></span> More text follows.</p>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(2);
    expect(result[0].text).toBe('They propel the platform.');
    expect(result[1].text).toBe('More text follows.');
  });

  it('should skip doc-noteref anchors with external hrefs (chapter 3 pattern)', () => {
    const div = document.createElement('div');
    // Chapter 3 pattern: <sup><a href="16_notes.xhtml#chapter3-17" role="doc-noteref">17</a></sup>
    div.innerHTML = '<p>Focused on the top 1 percent in orbit.<sup><a href="16_notes.xhtml#chapter3-17" id="ch3_17" role="doc-noteref">17</a></sup> More realistically however.</p>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(2);
    expect(result[0].text).toBe('Focused on the top 1 percent in orbit.');
    expect(result[1].text).toBe('More realistically however.');
  });

  it('should skip consecutive citations at end of sentence', () => {
    const div = document.createElement('div');
    // Common pattern: two citations back to back
    div.innerHTML = '<p>A statement with two refs.<sup><a href="#fn1">49</a></sup><sup><a href="#fn2">50</a></sup> Next sentence.</p>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(2);
    expect(result[0].text).toBe('A statement with two refs.');
    expect(result[1].text).toBe('Next sentence.');
  });

  it('should not skip legitimate anchor tags', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>Click <a href="https://example.com">here</a> for more.</p>';
    const { sentences: result } = extractSentencesFromNode(div, mockCfiGenerator);

    expect(result).toHaveLength(1);
    expect(result[0].text).toBe('Click here for more.');
  });
});

describe('regression: raised and lowered numbers that are part of the text are spoken', () => {
  const spoken = (html: string): string => {
    const div = document.createElement('div');
    div.innerHTML = html;
    document.body.appendChild(div);
    try {
      return extractSentencesFromNode(div, () => 'cfi').sentences.map((s) => s.text).join(' ');
    } finally {
      div.remove();
    }
  };

  it('says an exponent after a number as a power, not as digits joined to it', () => {
    expect(spoken('<p>About 10<sup>6</sup> cells were counted.</p>')).toContain('10 to the 6 cells');
    expect(spoken('<p>It weighed 5 x 10<sup>3</sup> grams.</p>')).toContain('5 x 10 cubed grams');
    expect(spoken('<p>One chance in 10<sup>77</sup>.</p>')).toContain('10 to the 77.');
    expect(spoken('<p>A rate of 10<sup>−6</sup> per second.</p>')).toContain('10 to the minus 6 per');
  });

  it('keeps subscripts, and says unit exponents', () => {
    const text = spoken('<p>H<sub>2</sub>O covers 40 m<sup>2</sup> of the floor.</p>');
    expect(text).toContain('H2O');
    expect(text).toContain('40 m squared of');
  });

  it('skips a note number after a year', () => {
    const text = spoken('<p>He was born in 1776<sup>12</sup> and died young.</p>');
    expect(text).toContain('born in 1776 and died');
  });

  it('words powers for the book language', () => {
    const zh = (html: string) => {
      const div = document.createElement('div');
      div.innerHTML = html;
      return extractSentencesFromNode(div, () => 'cfi', { locale: 'zh-TW' }).sentences.map((s) => s.text).join('');
    };
    expect(zh('<p>大約有10<sup>77</sup>個。</p>')).toContain('10的77次方個');
    expect(zh('<p>面積是40 m<sup>2</sup>。</p>')).toContain('m的平方');
  });

  it('still measures the sentence against the PRINTED text (highlight and play-from-here)', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>About 10<sup>6</sup> cells were counted. Then we left.</p>';
    document.body.appendChild(div);
    const ranges: string[] = [];
    const { sentences } = extractSentencesFromNode(div, (range) => {
      ranges.push(range.toString());
      return `cfi-${ranges.length}`;
    });
    div.remove();

    expect(sentences[0].text).toBe('About 10 to the 6 cells were counted.');
    expect(ranges[0].trim()).toBe('About 106 cells were counted.');
    expect(ranges[1].trim()).toBe('Then we left.');
  });

  it('still drops a footnote marker after a word, after punctuation, or when it is a link', () => {
    expect(spoken('<p>This is a sentence.<sup>1</sup> This is another.</p>')).not.toMatch(/\d/);
    expect(spoken('<p>A claim worth checking<sup>12</sup> was made here.</p>')).not.toMatch(/\d/);
    expect(spoken('<p>It grew to 10<sup><a href="#fn3">3</a></sup> by then.</p>')).toContain('10 by then');
  });
});

describe('regression: ruby annotations are not read after the characters they annotate', () => {
  it('skips <rt> and <rp>', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p><ruby>漢<rp>(</rp><rt>hàn</rt><rp>)</rp>字<rp>(</rp><rt>zì</rt><rp>)</rp></ruby>很有意思。</p>';
    document.body.appendChild(div);
    const text = extractSentencesFromNode(div, () => 'cfi').sentences.map((s) => s.text).join('');
    div.remove();

    expect(text).toContain('漢字很有意思');
    expect(text).not.toMatch(/hàn|zì|\(/);
  });
});

describe('citation marker leading flag', () => {
  // Any non-empty CFI string marks the citation as captured (so the marker object is built).
  const cfiGen = (range: Range) => `cfi(${range.startOffset})`;

  const markersFrom = (html: string) => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.innerHTML = html;
    const { citationMarkers } = extractSentencesFromNode(div, cfiGen);
    document.body.removeChild(div);
    return citationMarkers;
  };

  it('flags a footnote entry that opens with its reference anchor as leading', () => {
    // <span> isn't a computed superscript in jsdom, so the inner <a href="#..."> is the marker.
    const markers = markersFrom(
      '<div class="footnote"><p><span class="ref"><a href="#fnref_1">1</a></span> Note body text here.</p></div>'
    );
    expect(markers).toHaveLength(1);
    expect(markers[0].leading).toBe(true);
  });

  it('does not flag an in-text citation that follows prose', () => {
    const markers = markersFrom(
      '<p>Some running prose here.<sup><a href="#fn_1">1</a></sup> And it continues.</p>'
    );
    expect(markers).toHaveLength(1);
    expect(markers[0].leading).toBe(false);
  });

  it('does not flag a trailing citation at the end of a paragraph', () => {
    const markers = markersFrom(
      '<p>A sentence that ends with a note.<sup><a href="#fn_2">2</a></sup></p>'
    );
    expect(markers).toHaveLength(1);
    expect(markers[0].leading).toBe(false);
  });

  it('treats leading whitespace before the marker as still leading', () => {
    const markers = markersFrom(
      '<div class="endnote"><p>\n   <sup><a href="#en_1">1</a></sup> Endnote prose.</p></div>'
    );
    expect(markers).toHaveLength(1);
    expect(markers[0].leading).toBe(true);
  });

  it('does not flag a marker preceded by a non-whitespace inline element', () => {
    const markers = markersFrom(
      '<p><span class="label">Note</span><sup><a href="#fn_3">3</a></sup> body.</p>'
    );
    expect(markers).toHaveLength(1);
    expect(markers[0].leading).toBe(false);
  });
});

describe('regression: note labels the first detector read aloud or left unlinked', () => {
  const extract = (html: string, css = '') => {
    const root = document.createElement('div');
    root.innerHTML = `<style>${css}</style>${html}`;
    document.body.appendChild(root);
    const { sentences, citationMarkers } = extractSentencesFromNode(root, () => 'cfi');
    root.remove();
    return {
      text: sentences.map((s) => s.text).join(' '),
      markers: citationMarkers.map(({ markerText, leading, targetHref }) => ({ markerText, leading, targetHref })),
    };
  };

  it('links that spell out the file name are the two ends of a note when they carry the same label', () => {
    const { text, markers } = extract(
      '<p>The bell rang twice.<sup><a id="d1" href="ch3.xhtml#d2">1</a></sup></p>' +
      '<p><a id="d2" href="ch3.xhtml#d1">1</a> Harbor Records, 12.</p>');
    expect(text).toBe('The bell rang twice. Harbor Records, 12.');
    expect(markers).toEqual([
      { markerText: '1', leading: false, targetHref: 'ch3.xhtml#d2' },
      { markerText: '1', leading: true, targetHref: 'ch3.xhtml#d1' },
    ]);
  });

  it('a note may write its number differently from the reference: "1." for [1], ids on names or empty anchors', () => {
    const { text, markers } = extract(
      '<p>The bell rang twice.<a name="r1"></a><a href="#n%201">[1]</a></p>' +
      '<p id="n 1"><a href="#r1">1.</a> Harbor Records, 12.</p>');
    expect(text).toBe('The bell rang twice. Harbor Records, 12.');
    expect(markers.map((m) => m.markerText)).toEqual(['[1]', '1.']);
  });

  it('bracketed letters are notes when linked to each other', () => {
    const { text, markers } = extract(
      '<p>They came by <a id="a1" href="#b1">[a]</a>the north road.</p><p><a id="b1" href="#a1">[a]</a> Or old road.</p>');
    expect(text).toBe('They came by the north road. Or old road.');
    expect(markers).toHaveLength(2);
  });

  it('references into another file count when the id names a note, the link is a symbol, or it is raised', () => {
    const { text, markers } = extract(
      '<p>One<a href="app.xhtml#NFIN1">1</a> two<a href="app.xhtml#fn_2">2</a> three<a href="x.xhtml#z3">‡</a> four<a class="r" href="x.xhtml#z4">4</a>.</p>',
      '.r { vertical-align: super }');
    expect(text).toBe('One two three four.');
    expect(markers).toHaveLength(4);
  });

  it('ids name the note with the part of the book it belongs to, in either direction', () => {
    for (const id of ['rch1fn1', 'fm1en1', 'bm1en2', 'cap3fn4', 'rconfn7', 'eNote9', 'ch2-note-3', 'NFIN4', 'c4fn1b', 'c06-nts31', 'nota12', 'fnref12', 'note-ref-12']) {
      const { text, markers } = extract(`<p><a href="book_2.xhtml#${id}">1</a> Harbor Records, 12.</p>`);
      expect(text, id).toBe('Harbor Records, 12.');
      expect(markers, id).toHaveLength(1);
    }
    for (const id of ['_x0nf79', 'dest_Lamps_8s7Nf9', 'kitchen12', 'page_85']) {
      expect(extract(`<p>Lamps, <a href="book_2.xhtml#${id}">1</a></p>`).markers, id).toEqual([]);
    }
  });

  it('a note after a numbered place is still a note', () => {
    const { text, markers } = extract(
      '<p>He left in chapter 3,<a href="#fn4">4</a> and by verse 7 <a href="#fn5">5</a> was gone.</p>');
    expect(text).toBe('He left in chapter 3, and by verse 7 was gone.');
    expect(markers).toHaveLength(2);
    expect(extract('<p>So it is in this chapter <a href="#fn4">4</a> and he said no <a href="#fn7">7</a>, ein Teil <a href="#fn8">8</a>.</p>').text)
      .toBe('So it is in this chapter and he said no, ein Teil.');
  });

  it('a note after a colon is not the verse of a chapter', () => {
    const byId = extract(
      '<p>He put it this way in 1559:<a href="ch3.xhtml#footnote_b9a54f8c" id="footnote_ref_b9a54f8c">5</a></p>' +
      '<p>Two readings are possible in James 2:<a href="ch3.xhtml#footnote_c3ab281b">43</a></p>');
    expect(byId.text).toBe('He put it this way in 1559: Two readings are possible in James 2:');
    expect(byId.markers.map((m) => m.markerText)).toEqual(['5', '43']);
    const byBackLink = extract(
      '<p>He put it this way in 1559:<a href="#d5" id="r5">5</a></p><p id="d5"><a href="#r5">5</a> Harbor Records, 12.</p>');
    expect(byBackLink.text).toBe('He put it this way in 1559: Harbor Records, 12.');
  });

  it('a verse in another file is not the note this file has under the same id', () => {
    const html = '<p><sup id="v3">3</sup> The lamp. <sup id="v20">20</sup> The oil.</p>' +
      '<p>Compare Luke 6:<a href="luke06.xhtml#v20">20</a>, <a href="luke06.xhtml#v22">22</a> and Rom. 8:<a href="rom08.xhtml#v3">3</a>, here 9:<a href="#v3">3</a>.</p>';
    const read = extractSentencesFromNode(
      new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body, () => 'epubcfi(/1)', { sectionHref: 'Text/acts09.xhtml' });
    expect(read.sentences.map((s) => s.text).join(' ')).toContain('Compare Luke 6:20, 22 and Rom. 8:3, here 9:3.');
  });

  it('a note that links back is one after any word, and so is a number after the end of a sentence', () => {
    const note = '<p id="n4"><a href="#r4">4</a> Harbor Records, 12.</p>';
    for (const [html, spoken] of [
      ['He wrote an earlier article <a id="r4" href="#n4">4</a> and left.', 'He wrote an earlier article and left.'],
      ['It took several days. <a id="r4" href="#n4">(4)</a> Then it left.', 'It took several days. Then it left.'],
      ['He knew the rules. <a href="#x4">4</a> Then he left.', 'He knew the rules. Then he left.'],
      ['He sold many books <a href="#_edn4">4</a> and left.', 'He sold many books and left.'],
      ['He sold many books <a role="doc-biblioref" href="#x4">4</a> and left.', 'He sold many books and left.'],
      ['He sold many books <a class="up" href="#x4">4</a> and left.', 'He sold many books and left.'],
      ['It is in chap. <a href="#x4">4</a> and in article <a href="#x5">5</a>.', 'It is in chap. 4 and in article 5.'],
      ['See note <a id="r4" href="#n4">4</a> above.', 'See note 4 above.'],
    ]) {
      expect(extract(`<p>${html}</p>${note}`, '.up { vertical-align: 0.5em; font-size: 8px } p { font-size: 16px }').text, html)
        .toBe(`${spoken} Harbor Records, 12.`);
    }
  });

  it('a year that links to its source is read out, a numbered source is not', () => {
    const year = (n: number) => `<a role="doc-biblioref" href="#CR${n}">${n}</a>`;
    expect(extract(`<p>Hale (${year(1931)}) and Lowe (${year(1940)}, p. 12) agree.</p>`).text)
      .toBe('Hale (1931) and Lowe (1940, p. 12) agree.');
    for (const label of ['5', '[5]', '5.', '112']) {
      expect(extract(`<p>From then on it was lit <a role="doc-biblioref" href="#CR5">${label}</a> and kept.</p>`).text, label)
        .toBe('From then on it was lit and kept.');
    }
  });

  it('the number of an exercise is read out, though its answer links back to it', () => {
    for (const name of ['Exercise', 'Question', 'Problem']) {
      const { text } = extract(`<p>${name} <a id="q4" href="#a4">4</a>. Who lit the lamp?</p><p><a id="a4" href="#q4">4</a>. The keeper.</p>`);
      expect(text).toContain(`${name} 4. Who lit the lamp?`);
    }
  });

  it('a link to a note keeps its number where the sentence speaks of the note', () => {
    for (const html of [
      '<p>See notes <a href="#fn12">12</a> and <a href="#fn14">14</a>, or footnote <a href="#fn15">15</a>.</p>',
      '<p>As said in n. <a href="notes.xhtml#fn3">3</a> and endnotes <a href="notes.xhtml#fn5">5</a>–<a href="notes.xhtml#fn7">7</a>.</p>',
    ]) {
      const { text, markers } = extract(html);
      expect(markers, html).toEqual([]);
      expect(text).toBe(html.replace(/<[^>]+>/g, ''));
    }
  });

  it('a number glued to the sentence is a note, however the link is written', () => {
    const glued = extract(
      '<p>“Which lamp went out first, and why did nobody row over?”<a href="part_16.html#a7b1">1</a></p>' +
      '<p>The people who keep the lamps are moderate on most issues<a href="part_16.html#b2"><b>2</b></a> (as we saw).</p>');
    expect(glued.text).toBe('“Which lamp went out first, and why did nobody row over?” The people who keep the lamps are moderate on most issues (as we saw).');
    expect(glued.markers.map((m) => m.markerText)).toEqual(['1', '2']);
    expect(extract('<p>It ranged from 35 percent in 1990 to 43 percent.<a href="ch9.xhtml#x5">5</a> They agreed.</p>').text)
      .toBe('It ranged from 35 percent in 1990 to 43 percent. They agreed.');
    expect(extract('<p>He left the town.<a href="ch9.xhtml#x12">12</a> Then he came back.</p>').text).toBe('He left the town. Then he came back.');
    for (const html of [
      '<p>Lamps on the north wall and the lamps along the inner harbor, 12,<a href="ch2.xhtml#d4">85</a>,<a href="ch2.xhtml#d9">91</a></p>',
      '<p>The Harbor<a href="ch1.xhtml#p1x">12</a></p>',
      '<p>Harbors of the north, 78, 103; in winter, 111; and the keepers of their lamps,<a href="ch9.xhtml#z127">127</a></p>',
      '<p>And so it was written long ago by the man who kept the books, John 3:<a href="john.xhtml#d316">16</a>.</p>',
      '<p>The keeper wrote about this at some length in his second book, vv.<a href="john.xhtml#d316">16</a>.</p>',
    ]) {
      expect(extract(html).markers, html).toEqual([]);
    }
  });

  it('a superscript inside a link reports where the link goes', () => {
    expect(extract('<p>Text.<a href="app.xhtml#z1"><sup>1</sup></a></p>').markers[0].targetHref).toBe('app.xhtml#z1');
  });

  it('keeps every other linked or unlinked number spoken', () => {
    const spoken = [
      '<p>See chapter <a href="ch4.xhtml#c4">4</a> and John 3:<a href="john.xhtml#v3016">16</a>.</p>',
      '<p><a href="#s1">1.</a> Setting out</p><h2 id="s1">1. Setting out</h2>',
      '<p>1. Wash the rice.</p><p>He [a] said so in 1024.</p>',
      '<p>Tides, <a href="ch2.xhtml#page_85">85</a>, <a href="ch2.xhtml#page_91">91</a>, <a href="ch2.xhtml#idx_en2pQ">92</a></p>',
    ];
    const inPage = [
      '<p>Harbors, <a href="ch3.xhtml#index_dest_Harbors_x0nf79">27</a>; <a href="ch4.xhtml#index_dest_Lamps_8s7Nf9">131</a></p>',
      '<p>See chapter <a href="#c4">4</a> and note <a href="#n9">9</a>.</p>',
      '<p>As set out in paragraph <a href="#p20">20</a>, article <a href="#a4">4</a>, canons <a href="#k7">7</a>–<a href="#k9">9</a> and §<a href="#s5">5</a> below.</p>',
      '<p>So also verses <a href="#v27004009">9</a>, <a href="#v27004017">17</a> (cf. <a href="notes.xhtml#page_312">312</a>).</p>',
      '<h2 id="c7"><a href="toc.xhtml#x7">7</a> The Lamp</h2><p>As he argued in <a href="ch3.xhtml#c7">7</a> above.</p>',
      '<p>See <a id="t1" href="ch3.xhtml#y1">1944</a>.</p><h2 id="y1"><a href="ch3.xhtml#t1">1944</a> The Siege</h2>',
      // Every number of a list, in whatever language the place is named.
      '<p>See chapters <a href="#c3">3</a> and <a href="#c4">4</a>, or sections <a href="#s3">3</a>–<a href="#s5">5</a>.</p>',
      '<p>Ames, John, <a href="book_Notes.xhtml#gi_index_dest_Ames_John_Wmdc7E">175</a>, <a href="book_Notes.xhtml#gi_index_dest_Ames_John_zKnFTW">180</a></p>',
      '<p>See Rule <a href="#c4">4</a>, Day <a href="#c5">5</a>, Book <a href="#c6">6</a>, § <a href="#c7">7</a> and hoofdstuk <a href="#c8">8</a>.</p>',
      `<p>So too in verses ${Array.from({ length: 14 }, (_, i) => `<a href="#d${i}">${i + 21}</a>`).join(', ')}.</p>`,
      '<p>See chapter <i><a href="#c4">4</a></i> and Matt. 5:<a href="#d3">3</a>, <a href="#d4">4</a>.</p>',
      '<p>So too (see notes on vv. <a href="studynotes.xhtml#a7">7</a>, <a href="studynotes.xhtml#a13">13</a>).</p>',
      '<p>Siehe Kapitel <a href="#c4">4</a>, voir chapitre <a href="#c5">5</a>, y el capítulo <a href="#c6">6</a>.</p>',
      '<p>Смотри главу <a href="#c4">4</a>.</p><p>见第<a href="#c5">5</a>章。</p>',
      '<p>As in Psalm <a href="#p23">23</a>, Problem <a href="#q7">7</a> and equation (<a href="#e3">3</a>), turn to <a href="#s47">47</a>.</p>',
    ];
    for (const html of [...spoken, ...inPage]) {
      const plain = html.replace(/<\/(p|h2)>/g, ' ').replace(/<[^>]+>/g, '').trim();
      const { text, markers } = extract(html);
      expect(markers, html).toEqual([]);
      expect(text.replace(/\s+/g, ' ')).toBe(plain.replace(/\s+/g, ' ').normalize('NFKD'));
    }
  });
});

describe('regression: NFKD normalization corrupted sentence CFI ranges for non-ASCII text', () => {
  // Segmentation offsets must be computed against the RAW text, since they are mapped
  // onto the raw (un-normalized) DOM text nodes. Computed against NFKD-normalized text,
  // every decomposable character (NFC é, ligature ﬁ, …) before a sentence start would
  // shift the Range — and therefore the persisted CFI — to the right by the cumulative
  // length drift. Ranges must cover the exact raw characters; only the outbound
  // sentence text is normalized.
  const extractWithRanges = (html: string) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    const ranges: string[] = [];
    const cfiGenerator = (range: Range) => {
      ranges.push(range.toString());
      return `cfi(${ranges.length})`;
    };
    const { sentences } = extractSentencesFromNode(div, cfiGenerator);
    return { sentences, ranges };
  };

  it('ranges cover the exact raw characters when precomposed accents precede a sentence', () => {
    const { sentences, ranges } = extractWithRanges('<p>Le café est bon. Voilà le chat. Fin.</p>');

    // Under NFKD "café"/"Voilà" each lengthen, so offsets computed against normalized
    // text would start the second and third ranges 1 and 2 characters too far right.
    expect(ranges).toEqual(['Le café est bon. ', 'Voilà le chat. ', 'Fin.']);
    expect(sentences).toHaveLength(3);
    expect(sentences[2].text).toBe('Fin.');
  });

  it('ranges cover the exact raw characters with combining-mark accents (e + U+0301)', () => {
    const { sentences, ranges } = extractWithRanges('<p>Le cafe\u0301 est bon. Fin.</p>');

    expect(ranges).toEqual(['Le cafe\u0301 est bon. ', 'Fin.']);
    expect(sentences).toHaveLength(2);
    expect(sentences[1].text).toBe('Fin.');
  });

  it('ranges stay correct when the accented text spans multiple text nodes', () => {
    // A drifted end offset would overrun the last text node and the final
    // sentence would be silently dropped (no CFI could be generated).
    const { sentences, ranges } = extractWithRanges('<p>Le caf<em>é</em> est bon. Fin.</p>');

    expect(ranges).toEqual(['Le café est bon. ', 'Fin.']);
    expect(sentences).toHaveLength(2);
    expect(sentences[1].text).toBe('Fin.');
  });

  it('ranges cover the exact raw characters across ligatures (ﬁ)', () => {
    const { sentences, ranges } = extractWithRanges('<p>The ﬁrst rule. The second rule.</p>');

    expect(ranges).toEqual(['The ﬁrst rule. ', 'The second rule.']);
    expect(sentences).toHaveLength(2);
    // Outbound sentence text is still NFKD-normalized: the ligature decomposes.
    expect(sentences[0].text).toBe('The first rule.');
    expect(sentences[1].text).toBe('The second rule.');
  });

  it('ranges cover the exact raw characters for CJK text', () => {
    const { sentences, ranges } = extractWithRanges('<p>你好。世界！这是一个测试？</p>');

    expect(ranges).toEqual(['你好。', '世界！', '这是一个测试？']);
    // Fullwidth punctuation belongs to Chinese text and is not decomposed.
    expect(sentences.map(s => s.text)).toEqual(ranges);
  });
});

describe('extraction v3 — raw at rest (5c-PR4; phase5-tts-strangler.md §5c.1)', () => {
  // The version constant bumps ONLY with this comparison suite green: on the
  // composed-accent / ligature / CJK fixtures (the NFKD regression family
  // above), the v3 output must carry CFIs IDENTICAL to what the v2
  // pipeline persisted (v2 = raw extraction + an ingest-time refineSegments
  // pass with empty abbreviations). Refinement is a no-op on these fixtures,
  // so any drift here would be a real CFI regression from the format change.
  const extractBoth = (html: string) => {
    const run = () => {
      const div = document.createElement('div');
      div.innerHTML = html;
      let n = 0;
      const cfiGenerator = (range: Range) => `cfi(${range.toString()}|${++n})`;
      return extractSentencesFromNode(div, cfiGenerator).sentences;
    };
    const v3 = run();
    // The v2 tail: ingest-time refinement with empty abbreviations/alwaysMerge
    // and the default starters.
    const v2 = TextSegmenter.refineSegments(run(), [], [], DEFAULT_SENTENCE_STARTERS);
    return { v2, v3 };
  };

  it('pins the version constant (rows written from here on are unrefined)', () => {
    // v4: exponents/subscripts spoken, ruby annotations skipped. v5: powers worded.
    // v6: hidden text, page numbers and TeX copies left out.
    // v7: Chinese punctuation, line joins and note marks.
    expect(TTS_EXTRACTION_VERSION).toBe(7);
  });

  it.each([
    ['composed accents (NFC é)', '<p>Le café est bon. Voilà le chat. Fin.</p>'],
    ['combining marks (e + U+0301)', '<p>Le cafe\u0301 est bon. Fin.</p>'],
    ['ligature (ﬁ)', '<p>The ﬁrst rule. The second rule.</p>'],
    ['CJK', '<p>你好。世界！这是一个测试？</p>'],
  ])('v3 CFIs match the v2 pipeline on %s', (_label, html) => {
    const { v2, v3 } = extractBoth(html);
    expect(v3.map(sn => sn.cfi)).toEqual(v2.map(sn => sn.cfi));
    expect(v3.map(sn => sn.text)).toEqual(v2.map(sn => sn.text));
  });

  it('stores UNREFINED sentences: an abbreviation split is preserved at rest', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>He met Mr. Smith yesterday.</p>';
    let n = 0;
    const { sentences } = extractSentencesFromNode(div, () => `cfi(${++n})`);
    // Intl.Segmenter splits after "Mr." — v2 baked the merge into the row;
    // v3 keeps the raw split (playback refines against CURRENT settings).
    expect(sentences.length).toBeGreaterThanOrEqual(2);
    expect(sentences[0].text.endsWith('Mr.')).toBe(true);
    // Each raw sentence carries its own source index (the skip-mask currency).
    sentences.forEach((sn, i) => expect(sn.sourceIndices).toEqual([i]));
  });

  it('old rows are retained: the read path serves any extractionVersion (graft rule)', () => {
    // The read path never filters rows on extractionVersion (the re-ingestion
    // wave upgrades them in place — src/domains/library/reingest.ts). Pin the
    // rule at the type level: the row schema keeps the field optional, so v1
    // (absent) / v2 / v3 rows all remain valid reads.
    const v1Row = { id: 'b-s', bookId: 'b', sectionId: 's', sentences: [] } as CacheTtsPreparation;
    const v3Row = { ...v1Row, extractionVersion: TTS_EXTRACTION_VERSION } as CacheTtsPreparation;
    expect(v1Row.extractionVersion).toBeUndefined();
    expect(v3Row.extractionVersion).toBe(7);
  });
});

/**
 * extractSentencesFromNode is one unbroken synchronous pass over a whole
 * chapter — traverse + Intl.Segmenter + sanitize + createRange + a CFI per
 * sentence — so yielding only BETWEEN chapters would let a single-XHTML book
 * block the main thread for the entire book.
 */
describe('regression: extraction yields inside a large chapter', () => {
  const buildChapter = (paragraphs: number): HTMLElement => {
    const div = document.createElement('div');
    div.innerHTML = Array.from(
      { length: paragraphs },
      (_, i) => `<p>Sentence number ${i} of the chapter. And a second one, number ${i}.</p>`,
    ).join('');
    return div;
  };

  const cfiGen = () => {
    let n = 0;
    return () => `cfi(${++n})`;
  };

  it('fires the injected yield and produces output identical to the sync pass', async () => {
    const paragraphs = 2500; // ≈5000 sentences
    const sync = extractSentencesFromNode(buildChapter(paragraphs), cfiGen());

    let yields = 0;
    const async = await extractSentencesFromNodeAsync(
      buildChapter(paragraphs),
      cfiGen(),
      {},
      {
        shouldYield: () => true,
        yieldFn: async () => {
          yields += 1;
        },
      },
    );

    expect(yields).toBeGreaterThanOrEqual(1);
    expect(async.sentences).toEqual(sync.sentences);
    expect(async.citationMarkers).toEqual(sync.citationMarkers);
  });

  it('never yields when the budget says there is time', async () => {
    let yields = 0;
    const result = await extractSentencesFromNodeAsync(
      buildChapter(10),
      cfiGen(),
      {},
      {
        shouldYield: () => false,
        yieldFn: async () => {
          yields += 1;
        },
      },
    );

    expect(yields).toBe(0);
    expect(result.sentences).toHaveLength(20);
  });

  it('matches the sync pass on citation markers and nested inline structure', async () => {
    const html = `
      <p>Body text with a marker<sup><a href="#n1">1</a></sup> inside.</p>
      <blockquote><p>Quoted line.<br>After the break.</p></blockquote>
      <ul><li>Item one.</li><li>Item two<span>(2)</span> here.</li></ul>
      <pre>literal
      lines</pre>`;
    const build = () => {
      const div = document.createElement('div');
      div.innerHTML = html;
      return div;
    };

    const sync = extractSentencesFromNode(build(), cfiGen());
    const async = await extractSentencesFromNodeAsync(build(), cfiGen(), {}, {
      shouldYield: () => true,
      yieldFn: () => Promise.resolve(),
    });

    expect(async.sentences).toEqual(sync.sentences);
    expect(async.citationMarkers).toEqual(sync.citationMarkers);
  });

  it('defaults to a macrotask hop when no yield function is supplied', async () => {
    const result = await extractSentencesFromNodeAsync(buildChapter(3), cfiGen(), {}, {
      shouldYield: () => true,
    });
    expect(result.sentences).toHaveLength(6);
  });
});

/** The spoken sentences of a Chinese page. */
function chineseTexts(html: string, locale = 'zh'): string[] {
  const div = document.createElement('div');
  div.innerHTML = html;
  return extractSentencesFromNode(div, () => 'cfi', { locale }).sentences.map((s) => s.text);
}

describe('regression: source line breaks inside Chinese text', () => {
  it('joins words the file breaks across lines', () => {
    expect(chineseTexts('<p>我们都喜欢中\n    国的茶。</p>')).toEqual(['我们都喜欢中国的茶。']);
    expect(chineseTexts('<p>我們都喜歡中\r\n國的茶，\n也喜歡𠮷\n野家。</p>', 'zh-Hant')[0]).toMatch(/^我們都喜歡中國的茶.也喜歡𠮷野家。$/);
  });

  it('keeps the space next to Latin text and in English', () => {
    expect(chineseTexts('<p>我在学习\nPython 语言。</p>')).toEqual(['我在学习 Python 语言。']);
    expect(chineseTexts('<p>First part\nSecond part.</p>', 'en')).toEqual(['First part Second part.']);
  });

  it('drops invisible characters between ideographs', () => {
    expect(chineseTexts('<p>中\u200b国\ufeff人。</p>')).toEqual(['中国人。']);
  });
});

describe('regression: exponents after characters that normalization lengthens', () => {
  it('says the power in its own place', () => {
    expect(chineseTexts('<p>这个嘛……大约有10<sup>6</sup>个细胞。</p>')[0]).toMatch(/大约有10的6次方个细胞。$/);
  });
});

describe('regression: note references as Chinese books set them', () => {
  it.each(['①', '㉑', '〔1〕', '［12］', '【三】', '（1）', '注1', '[注1]', '註二', '１'])('does not read the raised %s', (label) => {
    expect(chineseTexts(`<p>他去了北京<sup>${label}</sup>和上海。</p>`)).toEqual(['他去了北京和上海。']);
    expect(chineseTexts(`<p>他去了北京<a href="notes.xhtml#n1"><sup>${label}</sup></a>和上海。</p>`)).toEqual(['他去了北京和上海。']);
  });

  it('does not read a linked label on the line, and records it as a marker', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>他去了北京<a href="#zhu1">①</a>。</p>';
    const { sentences, citationMarkers } = extractSentencesFromNode(div, () => 'cfi', { locale: 'zh' });
    expect(sentences.map((s) => s.text)).toEqual(['他去了北京。']);
    expect(citationMarkers).toMatchObject([{ markerText: '①', numeric: true, targetHref: '#zhu1' }]);
  });

  it('keeps list numbers and headings on the line', () => {
    expect(chineseTexts('<p><span>①</span>苹果</p><p><a href="#s1">（一）</a>总论</p>')[1]).toContain('总论');
    expect(chineseTexts('<p><span>①</span>苹果</p>')[0]).toMatch(/^.苹果$/);
    expect(chineseTexts('<p><a href="#s1">（一）</a>总论</p>')[0]).toMatch(/一.总论$/);
    expect(chineseTexts('<p>前文<sup>一</sup>后文</p>')).toEqual(['前文一后文']);
  });
});

describe('regression: linked numbers a Chinese sentence needs', () => {
  it.each([
    ['如图<a href="#t3">3</a>所示。', '如图3所示。'],
    ['數據見表<a href="#b2">2</a>。', '數據見表2。'],
    ['见图1、<a href="#t2">2</a>。', '见图1、2。'],
    ['参见第3、<a href="#c4">4</a>章。', '参见第3、4章。'],
    ['见注<a href="#z5">5</a>。', '见注5。'],
  ])('reads %s', (html, text) => {
    expect(chineseTexts(`<p>${html}</p>`).map((s) => s.normalize('NFKC'))).toEqual([text.normalize('NFKC')]);
  });

  it.each(['问题', '方式', '文章', '发表', '意见', '情节', '比例'])('drops the note number after %s', (word) => {
    expect(chineseTexts(`<p>他们讨论了这个${word}<a href="#x3">3</a>。</p>`)).toEqual([`他们讨论了这个${word}。`]);
  });

  it('still drops a reference to a note', () => {
    expect(chineseTexts('<p>他展开地图<a href="#fn3">3</a>。</p>')).toEqual(['他展开地图。']);
    expect(chineseTexts('<p>他去了北京<a href="#x3">3</a>。</p>')).toEqual(['他去了北京。']);
  });
});

describe('regression: fullwidth punctuation in Chinese sentences', () => {
  it('stays as printed', () => {
    const text = '他说：“你好，世界（中国）……真的吗？！”';
    expect(chineseTexts(`<p>${text}</p>`)).toEqual([text]);
    expect(chineseTexts('<p>面積約10²平方米；很大！</p>', 'zh-TW')).toEqual(['面積約10²平方米；很大！']);
  });

  it('stays in a sentence with a web address', () => {
    expect(chineseTexts('<p>请访问https://www.example.com/a/b，谢谢！</p>')).toEqual(['请访问example.com，谢谢！']);
  });

  it('still makes letters, digits and spaces plain, and removes citations', () => {
    expect(chineseTexts('<p>\u3000\u3000第１章\u3000ＡＢＣ</p>')).toEqual(['第1章 ABC']);
    expect(chineseTexts('<p>研究表明（Smith, 2020）如此［3］。</p>')).toEqual(['研究表明如此。']);
    expect(chineseTexts('<p>Wait… ﬁne，ok</p>', 'en')).toEqual(['Wait... fine,ok']);
  });
});

describe('regression: Chinese page furniture', () => {
  it('joins a short title set wide with spaces', () => {
    expect(chineseTexts('<h1>目\u3000录</h1><h1>後 \u3000 記</h1>')).toEqual(['目录', '後記']);
    expect(chineseTexts('<h1>第一章\u3000开端</h1>')).toEqual(['第一章 开端']);
  });

  it('does not queue lines that hold only marks', () => {
    expect(chineseTexts('<p>他走了。</p><p>＊\u3000＊\u3000＊</p><p>※</p><p>……</p><p>◆◆◆</p><p>天亮了。<br>。</p>')).toEqual(['他走了。', '天亮了。']);
    expect(chineseTexts('<p>第二天</p><p>1</p>', 'zh')).toContain('第二天');
  });

  it('skips a ruby text container', () => {
    expect(chineseTexts('<p><ruby>漢<rt>ㄏㄢˋ</rt><rtc>hàn</rtc></ruby>字很美。</p>', 'zh-TW')).toEqual(['漢字很美。']);
  });

  it('says a negative power in the script of the book', () => {
    expect(chineseTexts('<p>約10<sup>-6</sup>米。</p>', 'zh-Hant')).toEqual(['約10的負6次方米。']);
    expect(chineseTexts('<p>约10<sup>-6</sup>米。</p>', 'zh-CN')).toEqual(['约10的负6次方米。']);
  });
});

describe('regression: the source notation of an equation was read aloud', () => {
  it('speaks the equation but not its annotations', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>Let <math><semantics><mi>x</mi>'
      + '<annotation encoding="application/x-tex">\\mathbf{x}</annotation>'
      + '</semantics></math> be given.</p>';
    const { sentences } = extractSentencesFromNode(div, () => 'cfi');
    expect(sentences.map(s => s.text)).toEqual(['Let x be given.']);
  });
});

describe('regression: neighbouring block elements were glued into one word', () => {
  it.each([
    ['center', '<center>Chapter One</center><center>The Road</center>', ['Chapter One', 'The Road']],
    ['summary', '<details><summary>Hint</summary>Look closer</details>After', ['Hint', 'Look closer', 'After']],
    ['legend', '<fieldset><legend>Quiz</legend>Name a river</fieldset>After', ['Quiz', 'Name a river', 'After']],
  ])('separates the text of <%s> from what follows', (_tag, html, expected) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    const { sentences } = extractSentencesFromNode(div, () => 'cfi');
    expect(sentences.map(s => s.text)).toEqual(expected);
  });
});

describe('regression: invisible typesetting characters reached the voice', () => {
  const extract = (html: string) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    const cfiGenerator = (range: Range) => range.toString();
    return extractSentencesFromNode(div, cfiGenerator).sentences;
  };

  it('drops soft hyphens and zero-width breaks from the text but not from the range', () => {
    const [first, second] = extract('<p>Gan\u00addalf came\u200b.\u2060 He left.</p>');
    expect(first.text).toBe('Gandalf came.');
    expect(first.cfi).toContain('Gan\u00addalf came\u200b.');
    expect(second.cfi).toBe('He left.');
  });

  it('makes no sentence of a spacer paragraph', () => {
    expect(extract('<p>One.</p><p>\u200b</p><p>\u00ad</p><p>Two.</p>').map(s => s.text)).toEqual(['One.', 'Two.']);
  });

  it('keeps the joiners that spelling and emoji depend on', () => {
    expect(extract('<p>می\u200cخواهم 👩\u200d🚀</p>')[0].text).toBe('می\u200cخواهم 👩\u200d🚀');
  });
});

describe('regression: text the page hides was read aloud', () => {
  const extract = (html: string) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    document.body.appendChild(div);
    try {
      return extractSentencesFromNode(div, () => 'cfi').sentences.map(s => s.text);
    } finally {
      div.remove();
    }
  };

  it('skips an element with the hidden attribute, such as the landmarks of a contents page', () => {
    expect(extract('<nav><ol><li>Chapter 1</li></ol></nav><nav hidden=""><ol><li>Start of Content</li></ol></nav>'))
      .toEqual(['Chapter 1']);
  });

  it('reads an element that the book shows in spite of the attribute', () => {
    expect(extract('<p hidden="" style="display: block">Shown after all.</p>')).toEqual(['Shown after all.']);
  });

  it('skips an element that a stylesheet hides', () => {
    expect(extract('<p>Yes<span style="display: none">secret</span> no.</p>')).toEqual(['Yes no.']);
  });

  it('reads a chapter whose own root is hidden while it is prepared', () => {
    const div = document.createElement('div');
    div.style.display = 'none';
    div.innerHTML = '<p>Still a chapter.</p>';
    expect(extractSentencesFromNode(div, () => 'cfi').sentences.map(x => x.text)).toEqual(['Still a chapter.']);
  });
});

describe('regression: printed page numbers were read in the middle of a sentence', () => {
  const extract = (html: string) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    return extractSentencesFromNode(div, () => 'cfi').sentences.map(s => s.text);
  };

  it.each([
    ['epub:type', '<span epub:type="pagebreak" id="p112">112</span>'],
    ['role', '<span role="doc-pagebreak">Page xii</span>'],
    ['brackets', '<a epub:type="pagebreak" id="p7">[p. 7]</a>'],
  ])('skips a number marked as a page break by %s', (_label, marker) => {
    expect(extract(`<p>She opened the ${marker}door and left.</p>`)).toEqual(['She opened the door and left.']);
  });

  it('reads anything else inside such an element, and unmarked numbers', () => {
    expect(extract('<div epub:type="pagebreak">A whole page of text.</div><p>It was <span>112</span> feet.</p>'))
      .toEqual(['A whole page of text.', 'It was 112 feet.']);
  });
});

describe('regression: heading lines set as block spans were read as one word', () => {
  const extract = (html: string) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    document.body.appendChild(div);
    try {
      return extractSentencesFromNode(div, () => 'cfi').sentences.map(s => s.text);
    } finally {
      div.remove();
    }
  };

  it('separates a number and a title on lines of their own', () => {
    expect(extract('<h1><span style="display: block">Seven</span><span style="display: block">The Road</span></h1>'))
      .toEqual(['Seven', 'The Road']);
  });

  it('keeps a floated drop cap and inline spans in their word', () => {
    expect(extract('<p><span style="display: block; float: left">T</span>he <span>r</span>oad.</p>')).toEqual(['The road.']);
  });
});

describe('regression: every page link of an index paid for a backtracking sentence match', () => {
  it('tests for an ended sentence only where the text has a sentence ending', () => {
    const root = document.createElement('div');
    root.innerHTML = Array.from({ length: 20 }, (_, i) =>
      `<p>Harbors and lamps, description of, <a href="ch3.xhtml#x${i}">${i + 27}</a></p>`).join('');
    const test = vi.spyOn(RegExp.prototype, 'test');
    try {
      const { sentences } = extractSentencesFromNode(root, () => 'cfi');
      const backtracking = test.mock.contexts.filter((re) => (re as RegExp).source.includes('.*\\s\\S*'));
      expect(backtracking).toHaveLength(0);
      expect(sentences[0].text).toBe('Harbors and lamps, description of, 27');
    } finally {
      test.mockRestore();
    }
  });
});
