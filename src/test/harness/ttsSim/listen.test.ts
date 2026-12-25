/**
 * Listening transcripts: realistic chapters, and what the listener hears of
 * them. Read each expectation aloud; that is what it is for.
 */
import { describe, expect, it } from 'vitest';
import { listenTo } from './listen';

describe('what a chapter sounds like', () => {
    it('reads a novel opening with a drop cap split over spans', async () => {
        expect(await listenTo(
            `<h1>I</h1><p><span class="drop">I</span><span class="caps">T WAS</span> a dark night. The rain fell.</p>
             <p><span class="drop">“W</span>ell,” he said.</p>`,
            { css: '.drop { float: left; font-size: 3em } .caps { font-size: .8em }' },
        )).toEqual(['I', 'IT WAS a dark night.', 'The rain fell.', '“Well,” he said.']);
    });

    it('reads dialogue as whole lines, with the short sentences joined as in a new install', async () => {
        expect(await listenTo(
            `<h2>Chapter One</h2><p>“Did she say ‘Go home!’ to you?” asked Tom. “She did,” said Ann.</p>
             <p>“But I—”</p><p>“No!” he cried. ‘I won’t.’</p>`,
            { minSentenceLength: 36 },
        )).toEqual([
            'Chapter One. “Did she say ‘Go home!’',
            'to you?” asked Tom. “She did,” said Ann. “But I—” “No!” he cried. ‘I won’t.’',
        ]);
    });

    it('leaves out footnote markers and labels, and reads the notes', async () => {
        expect(await listenTo(
            `<p>The king died.<sup><a href="#fn1" id="r1">1</a></sup> His son<a href="#fn2" epub:type="noteref">*</a> ruled.</p>
             <section epub:type="footnotes"><h2>Notes</h2><ol><li id="fn1"><p><a href="#r1">1</a>. See Smith, <i>Kings</i>, page 12.</p></li></ol></section>`,
        )).toEqual(['The king died.', 'His son ruled.', 'Notes', 'See Smith, Kings, page 12.']);
    });

    it('does not end a sentence at an abbreviation or an initial', async () => {
        expect(await listenTo('<p>Mr. J. R. R. Tolkien met Dr. Smith at St. Mary’s. She left at 6 a.m. The cat slept.</p>'))
            .toEqual(['Mr. J R R Tolkien met Dr. Smith at St. Mary’s.', 'She left at 6 a.m.', 'The cat slept.']);
    });

    it('keeps dates, times and money whole', async () => {
        expect(await listenTo('<p>On 3.5.1998 at 10:30 a.m. it cost $1,234.56 or £3.50. It rose 3.5%. Version 2.0 shipped.</p>'))
            .toEqual(['On 3.5.1998 at 10:30 a.m. it cost $1,234.56 or £3.50.', 'It rose 3.5%.', 'Version 2.0 shipped.']);
    });

    it('reads a poem line by line, however the lines are broken', async () => {
        expect(await listenTo(
            `<p>Shall I compare thee<br/>to a summer’s day?</p><div><span class="line">Rough winds do shake</span><span class="line">the darling buds</span></div>`,
            { css: '.line { display: block }' },
        )).toEqual(['Shall I compare thee', 'to a summer’s day?', 'Rough winds do shake', 'the darling buds']);
    });

    it('reads lists, table cells and captions one by one', async () => {
        expect(await listenTo(
            `<ul><li>Apples</li><li>Pears<ul><li>Green ones</li></ul></li></ul><dl><dt>Cat</dt><dd>An animal.</dd></dl>
             <table><caption>Growth</caption><tr><th>Year</th><th>Rate</th></tr><tr><td>First</td><td>5%</td></tr></table>
             <p>Text before</p><figure><img src="a.png" alt=""/><figcaption>A cat.</figcaption></figure><p>after it.</p>`,
        )).toEqual(['Apples', 'Pears', 'Green ones', 'Cat', 'An animal.', 'Growth', 'Year', 'Rate', 'First', '5%', 'Text before', 'A cat.', 'after it.']);
    });

    it('keeps a word whole across inline markup', async () => {
        expect(await listenTo('<p>That is un<em>believ</em>able. <b>W</b>hat? H<sub>2</sub>O and 10<sup>6</sup>. The 1<sup>st</sup> of May.</p>'))
            .toEqual(['That is unbelievable.', 'What?', 'H2O and 10 to the 6.', 'The 1st of May.']);
    });

    it('reads Chinese without the ruby readings', async () => {
        expect(await listenTo(
            '<h1>第一章</h1><p><ruby>漢<rp>(</rp><rt>hàn</rt><rp>)</rp>字<rt>zì</rt></ruby>很難。然後他走了。</p>', { language: 'zh' },
        )).toEqual(['第一章', '漢字很難。', '然後他走了。']);
    });

    it('leaves out verse numbers', async () => {
        const heard = await listenTo(
            '<h2>Genesis</h2><p><sup>1</sup>In the beginning God created. <sup>2</sup>And the earth was dark. <span class="v">3</span>And God said, Let there be light.</p>',
            { css: '.v { vertical-align: super; font-size: .6em }' },
        );
        expect(heard).toEqual(['Genesis', 'In the beginning God created.', 'And the earth was dark.', 'And God said, Let there be light.']);
    });

    it.each(['* * *', '***', '⁂', '•', '—'])('passes over the scene break %s', async (ornament) => {
        expect(await listenTo(`<p>He slept.</p><p>${ornament}</p><p>He woke.</p>`, { minSentenceLength: 36 })).toEqual(['He slept. He woke.']);
    });
});

describe('regression: web addresses with a query', () => {
    const chapter = '<p>Watch https://www.youtube.com/watch?v=dQw4&amp;t=5. Then go on. Have you seen www.example.com? It is good.</p>';

    it('says the site and nothing of the query', async () => {
        expect(await listenTo(chapter)).toEqual(['Watch youtube.com.', 'Then go on.', 'Have you seen www.example.com?', 'It is good.']);
    });

    it('keeps the address in one piece when addresses are read out', async () => {
        expect((await listenTo(chapter, { skipUrls: false }))[0]).toBe('Watch https://www.youtube.com/watch?v=dQw4&t=5.');
    });
});

describe('regression: ornaments and return arrows', () => {
    it.each(['~ ~ ~', '◆', '❦', '★ ★ ★', '───'])('does not name the scene break %s', async (ornament) => {
        expect(await listenTo(`<p>He slept.</p><p>${ornament}</p><p>He woke.</p>`, { minSentenceLength: 36 })).toEqual(['He slept. He woke.']);
    });

    it('does not name the arrow that leads from a note back to the text', async () => {
        expect(await listenTo('<ol><li>See Smith. <a href="#r1">↩\ufe0e</a></li><li>And <i>Jones</i>.<a href="#r2">↩</a> <a href="#r3">↩</a></li></ol><p>Press ↩ to go on.</p>', { minSentenceLength: 36 }))
            .toEqual(['See Smith. And Jones. Press ↩ to go on.']);
    });
});
