import { describe, it, expect, vi } from 'vitest';
import { isPlaceholderTitle, resolveLanguage, resolveTitleAndAuthor } from './copyrightPage';
import { parseMarkup } from './markup';
import { PackageIndex } from './packageIndex';
import { parsePackageDocument } from './packageModel';

const xhtml = (body: string) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>x</title></head>
<body>${body}</body>
</html>`;

/** A package of `pages` (in spine order) with the given metadata, and the reads it caused. */
function book(metadata: string, pages: Record<string, string> = {}, extra: { ncx?: string; guide?: string } = {}) {
  const names = Object.keys(pages);
  const opf = `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${metadata}</metadata>
    <manifest>${names.map((n, i) => `<item id="p${i}" href="${n}" media-type="application/xhtml+xml"/>`).join('')}
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>
    <spine toc="ncx">${names.map((_, i) => `<itemref idref="p${i}"/>`).join('')}</spine>${extra.guide ?? ''}</package>`;
  const reads: string[] = [];
  const index = new PackageIndex(parsePackageDocument(parseMarkup(opf), 'content.opf'));
  const readText = async (path: string) => {
    reads.push(path);
    return path === 'toc.ncx' ? extra.ncx : pages[path] && xhtml(pages[path]);
  };
  return { index, readText, reads };
}
const p = (...texts: string[]) => texts.map((t) => `<p>${t}</p>`).join('');
const TITLE = '<dc:title>The Tide</dc:title>';
const PUBLISHER = '<dc:creator>Lantern Press</dc:creator><dc:publisher>Lantern Press</dc:publisher>';

const authorOf = async (metadata: string, pages: Record<string, string>) => (await resolveTitleAndAuthor(book(metadata, pages))).author;
/** What a package without any metadata gets from a page of these lines. */
const fromPage = (...lines: string[]) => resolveTitleAndAuthor(book('', { 'copy.xhtml': p(...lines) }));
/** Who a title page of these lines says the book is by, below its title. */
const byTitlePage = (...lines: string[]) => authorOf(TITLE, { 'title.xhtml': p('The Tide', ...lines) });

/** A whole copyright page, as page-layout programs export it. */
const COPYRIGHT_PAGE = `
  <div>
    <p class="copyright"><span class="i">Harbor Lights: Coastal Signals and Their Keepers</span></p>
    <p class="copyright">Copyright © 1984, 1994, 2008 by Ada Bell Marsh</p>
    <p class="copyright">Published by Lantern<br/>1300 Harbor Street<br/>Port Quill, Illinois 60000</p>
    <p class="copyright">Quotations marked TT are from the Tide Tables®, copyright © 2001 by Lantern, a publishing ministry of Harbor Publishers.</p>
    <p class="copyright">Library of Congress Cataloging-in-Publication Data</p>
    <p class="copyright">Marsh, Ada Bell.</p>
    <p class="copyright"> Harbor lights : coastal signals and their keepers / Ada Bell Marsh.—3rd ed.</p>
    <p class="copyright">  p. cm.</p>
    <p class="copyright"> ISBN 978-0-0000-0000-0 (tpb)</p>
  </div>`;

describe('isPlaceholderTitle', () => {
  it.each(['', '   ', 'Untitled', 'The Tide.501159.int', 'Book_Interior_v3', 'chapter01.xhtml', 'Mybook.indd'])(
    'flags %j',
    (t) => expect(isPlaceholderTitle(t)).toBe(true),
  );

  it.each(['The Tide', 'Mr. Smith Goes to Washington', 'Catch-22', 'The 4-Hour Workweek'])('keeps %j', (t) =>
    expect(isPlaceholderTitle(t)).toBe(false),
  );

  it('flags a missing title', () => expect(isPlaceholderTitle(undefined)).toBe(true));
});

describe('resolveTitleAndAuthor — which pages are read', () => {
  const FOUND = { title: 'Harbor Lights: Coastal Signals and Their Keepers', author: 'Ada Bell Marsh' };
  const JUNK = '<dc:title>Junk.123456.int</dc:title>';
  const pages = {
    'title.xhtml': p('The Book', 'a novel'),
    'body.xhtml': p('A character says copyright is theft.'),
    'copy.xhtml': COPYRIGHT_PAGE,
  };

  it('finds the notice among the first documents', async () => {
    expect(await resolveTitleAndAuthor(book(JUNK, pages))).toEqual(FOUND);
  });

  it('starts with a declared copyright page (guide, or a contents label)', async () => {
    const guided = book(JUNK, pages, { guide: '<guide><reference type="copyright-page" href="copy.xhtml"/></guide>' });
    expect(await resolveTitleAndAuthor(guided)).toEqual(FOUND);
    expect(guided.reads[0]).toBe('copy.xhtml');

    const listed = book(JUNK, pages);
    expect(await resolveTitleAndAuthor({ ...listed, toc: [{ id: '1', href: 'copy.xhtml', label: 'Copyright' }] })).toEqual(FOUND);
    expect(listed.reads[0]).toBe('copy.xhtml');
  });

  it('keeps the file name when no page says more', async () => {
    const found = await resolveTitleAndAuthor(book(JUNK, { ...pages, 'copy.xhtml': p('Dedication') }));
    expect(found).toEqual({ title: 'Junk.123456.int', author: undefined });
  });

  it('opens no page when the package says it all', async () => {
    const source = book(`${TITLE}<dc:creator>Marsh, Ada</dc:creator><dc:rights>© 2015 by Ada B. Marsh</dc:rights>`, {
      'copy.xhtml': p('Copyright © 2015 by Bo Quill'),
    });
    expect(await resolveTitleAndAuthor(source)).toEqual({ title: 'The Tide', author: 'Ada Marsh' });
    expect(source.reads).toEqual([]);
  });

  it('completes a cut-off title from the NCX', async () => {
    const source = book('<dc:title>Neap (Harbor Light</dc:title><dc:creator>Ada Marsh</dc:creator>', {}, {
      ncx: '<ncx><docTitle><text>Neap (Harbor Light Novella 1)</text></docTitle></ncx>',
    });
    expect((await resolveTitleAndAuthor(source)).title).toBe('Neap (Harbor Light Novella 1)');
    expect(source.reads).toEqual(['toc.ncx']);
  });
});

describe('resolveTitleAndAuthor — the copyright notice', () => {
  it.each(['9780000000002.pdf', 'tide interior final.pdf', 'book.epub'])('regression: replaces the file name "%s"', async (title) => {
    const metadata = `<dc:title>${title}</dc:title><dc:creator>Ada Marsh</dc:creator>`;
    const { title: found } = await resolveTitleAndAuthor(book(metadata, { 'copy.xhtml': p('The Tide', 'Copyright © 2015 by Ada Marsh') }));
    expect(found).toBe('The Tide');
    expect((await resolveTitleAndAuthor(book(metadata))).title).toBe(title.replace(/\.\w+$/, ''));
  });

  it.each([
    'Copyright der deutschsprachigen Ausgabe © 2015 by Lantern Verlag, München',
    'Copyright für die deutsche Übersetzung © 2015 Lantern Verlag',
    'Copyright in the Introduction © Lantern Press, 2015',
  ])('regression: what the notice covers is not its holder: %s', async (line) => {
    expect((await fromPage(line)).author).toBeUndefined();
  });

  it('takes a personal holder, and the line above the notice as the title', async () => {
    expect(await fromPage('The Long Road', 'Copyright © 2015, 2019 by Jane Q. Public. All rights reserved.')).toEqual({
      title: 'The Long Road',
      author: 'Jane Q. Public',
    });
  });

  it.each([
    ['Copyright © 2015 by Ada Q. Marsh. Published by Lantern Press.', 'Ada Q. Marsh'],
    ['Text copyright © 2015, 2019 by ADA MARSH', 'Ada Marsh'],
    ['Cover art copyright © 2015 by Cy Reed. Copyright © 2015 by Ada Marsh', 'Ada Marsh'],
    ['Copyright © 2015 by Ada B. House', 'Ada B. House'],
    ['Copyright © 2015 by Ada London', 'Ada London'],
    ['Copyright © 2015 by Ada Marsh; Bo Quill', 'Ada Marsh and Bo Quill'],
    ['Copyright © 2015 by Ada Marsh; maps by Cy Reed', 'Ada Marsh'],
    ['Copyright © 2008 Lantern Harbor House LLC', undefined],
    ['© 2008 Lantern', undefined],
    ['Copyright © 2001 The Estate of John Marsh', undefined],
    ['Copyright © 1950, 1978 by A. B. Marsh Pte. Ltd.', undefined],
    ['Illustrations copyright © 2015 by Cy Reed', undefined],
    ['Cover and text design copyright © 2015 by Cy Reed', undefined],
    ['Scripture text copyright © 2015 by Cy Reed', undefined],
    ['Text and illustrations copyright © 2015 by Ada Marsh', 'Ada Marsh'],
    ['Story and art copyright © 2015 by Ada Marsh', 'Ada Marsh'],
    ['Text, illustrations, and design © 2015 Ada Marsh', 'Ada Marsh'],
  ])('%s', async (line, author) => {
    expect((await fromPage(line)).author).toBe(author);
  });

  it.each([
    'Ada Marsh, Port Quill, Illinois', 'Ada Marsh, Bo Quill', 'Marsh, Ada', 'Ada Marsh and the Tide Collective', 'The Rev. Ada Marsh',
    'Marsh Photography', 'Marsh, Quill, and Stone', 'Lantern, Grand Rapids, Michigan', 'Lantern, Colorado Springs',
  ])('regression: "%s" is neither split, turned around nor dropped', async (holder) => {
    expect((await fromPage(`Copyright © 2015 by ${holder}`)).author).toBe(holder);
    // A certain name found elsewhere, or a declared publisher, comes first.
    const pages = { 'copy.xhtml': p(`Copyright © 2015 by ${holder}`), 'title.xhtml': p('The Tide', 'by Cy Reed') };
    expect(await authorOf(TITLE, pages)).toBe('Cy Reed');
    expect(await authorOf(TITLE + PUBLISHER, { 'copy.xhtml': pages['copy.xhtml'] })).toBe('Lantern Press');
  });

  it('skips a bare "Copyright" heading, and takes no page heading for the title', async () => {
    expect(await fromPage('Copyright', '© 2020 John Marsh')).toEqual({ author: 'John Marsh' });
    expect(await fromPage('About the Author', '© 2015 Lantern Press')).toEqual({});
    expect(await fromPage('Dedication', 'For my parents')).toEqual({});
  });

  it('regression: takes the notice of the book itself, not of its cover', async () => {
    const found = await fromPage('Cover image: Harbor © Reed/Stock', 'Copyright © 2015 by Ada Marsh. All rights reserved.');
    expect(found.author).toBe('Ada Marsh');
  });

  it('reads the holder out of dc:rights too, and only a person', async () => {
    const rights = (text: string) => authorOf(`${TITLE}<dc:rights>${text}</dc:rights>`, {});
    expect(await rights('Copyright © 2015 by Ada Marsh. All rights reserved.')).toBe('Ada Marsh');
    expect(await rights('Copyright © 2015 Lantern Press')).toBeUndefined();
    expect(await rights('Ada Marsh')).toBeUndefined();
  });
});

describe('resolveTitleAndAuthor — the catalog block', () => {
  const cip = (...block: string[]) => fromPage('Copyright © 2010 Lantern Press', 'Library of Congress Cataloging-in-Publication Data', ...block);

  it('falls back to the main entry when the statement names no author', async () => {
    expect(await cip('Doe, Jane, 1949-', 'A book : a subtitle / edited by Somebody Else.')).toEqual({ title: 'A book: a subtitle', author: 'Jane Doe' });
  });

  it('reads the labeled form, authors before editors', async () => {
    expect((await cip('Names: Marsh, Ada, 1970– author. | Quill, Bo, editor.', 'Title: The tide : its causes.')).author).toBe('Ada Marsh');
    expect((await cip('Names: Marsh, Ada, 1970- author. | Quill, Bo, 1981 May 2- author.')).author).toBe('Ada Marsh and Bo Quill');
    expect((await cip('Names: Quill, Bo, editor.', 'Title: The tide : its causes.')).author).toBe('Bo Quill');
    expect((await cip('Names: Marsh, Ada B. (Ada Bell), author.')).author).toBe('Ada B. Marsh');
  });

  it('follows a statement wrapped onto the next line', async () => {
    expect(await cip('Marsh, Ada B.', 'The tide : its causes / Ada B.', 'Marsh ; foreword by Bo Quill. - 2nd ed.')).toEqual({
      title: 'The tide: its causes',
      author: 'Ada B. Marsh',
    });
  });

  it('leaves out the full stop after a name', async () => {
    expect((await cip('The tide : its causes / Ada Orr.')).author).toBe('Ada Orr');
    expect((await cip('The tide : its causes / Ada Um.')).author).toBe('Ada Um');
    expect((await cip('The tide : its causes / Ada Marsh, Jr.')).author).toBe('Ada Marsh Jr.');
  });

  it.each([
    ['Homer ; translated by Ada Marsh.', 'Homer'],
    ['by Homer.', 'Homer'],
    ['Ada Marsh, PhD.', 'Ada Marsh, PhD'],
    ['Ada Marsh, Ph.D.', 'Ada Marsh, Ph.D.'],
    ['Ada Marsh, Bo Quill, Cy Reed.', 'Ada Marsh, Bo Quill, Cy Reed'],
    ['Ada Marsh ... [et al.].', 'Ada Marsh'],
    ['Ada Marsh, with a foreword by Bo Quill.', 'Ada Marsh, with a foreword by Bo Quill'],
    ['translated by Ada Marsh.', undefined],
    ['Lantern Press.', undefined],
  ])('regression: shows a statement it cannot read with certainty as written: %s', async (statement, author) => {
    expect((await cip(`The tide : its causes / ${statement}`)).author).toBe(author);
  });

  it('regression: comes before the copyright holder, who may be the translator', async () => {
    const block = ['Copyright © 2010 by Cy Reed', 'Library of Congress Cataloging-in-Publication Data', 'The tide : its causes / Homer ; translated by Cy Reed.'];
    expect((await fromPage(...block)).author).toBe('Homer');
    // A declared publisher gives way to a certain name only.
    expect(await authorOf(TITLE + PUBLISHER, { 'copy.xhtml': p(...block) })).toBe('Lantern Press');
  });

  it('regression: reads an entry with a compound surname, or a city for a surname', async () => {
    expect((await cip('Names: Marsh Quill, Ada Bell, 1950-2001, author.')).author).toBe('Ada Bell Marsh Quill');
    expect((await cip('Marsh Quill, Ada Bell, Jr.', 'The tide : its causes.')).author).toBe('Ada Bell Marsh Quill Jr.');
    expect((await cip('York, Bo, 1950-')).author).toBe('Bo York');
  });

  it('regression: the writer of a foreword is no author', async () => {
    const title = 'Title: The tide : a story of the coast';
    expect((await cip('Names: Marsh, Ada, 1970- author. | Quill, Bo, writer of foreword.', title)).author).toBe('Ada Marsh');
    expect((await cip('Names: Quill, Bo, writer of introduction. | Reed, Cy, translator.', title)).author).toBeUndefined();
  });
});

describe('resolveTitleAndAuthor — the cover and the title page', () => {
  it.each([
    ['The Tide by Ada Marsh', 'Ada Marsh'],
    ['Cover: The Tide by A. B. Marsh', 'A. B. Marsh'],
    ['The Tide, by Ada Marsh, illustrated by Cy Reed', 'Ada Marsh'],
    ['Book Title, The Tide, Subtitle, Its Causes, Author, Ada Marsh, Imprint, Lantern', 'Ada Marsh'],
    ['The Tide: a novel by Ada Marsh', 'Ada Marsh'],
    ['cover', undefined],
    ['Cover design by Bo Quill', undefined],
    ['Illustration by Bo Quill', undefined],
    ['Map by Bo Quill', undefined],
    ['The Tide, cover by Bo Quill', undefined],
    ['The Tide, translated by Bo Quill', undefined],
    ['Praise for The Tide by Bo Quill', undefined],
    ['A lighthouse by the sea', undefined],
    ['The Tide by New York Times Bestselling Author Ada Marsh', undefined],
  ])('the alt text "%s"', async (alt, author) => {
    expect(await authorOf(TITLE, { 'cover.xhtml': `<img src="c.jpg" alt="${alt}"/>` })).toBe(author);
  });

  it('regression: whoever drew a picture does not replace the holder of the copyright, or the publisher', async () => {
    const pages = {
      'cover.xhtml': '<img src="c.jpg" alt="Cover design by Bo Quill"/>',
      'title.xhtml': p('The Tide', 'Ada Marsh'),
      'copy.xhtml': p('The Tide', 'Copyright © 2015 by Ada Marsh'),
      'plate.xhtml': '<img src="p.jpg" alt="Illustration by Bo Quill"/>',
    };
    expect(await authorOf(TITLE, pages)).toBe('Ada Marsh');
    expect(await authorOf(TITLE + PUBLISHER, pages)).toBe('Lantern Press');
  });

  it('knows the title in an alt text when only the copyright page has it', async () => {
    const pages = { 'cover.xhtml': '<img src="c.jpg" alt="The Tide by Ada Marsh"/>', 'copy.xhtml': p('The Tide', 'Copyright © 2015 Lantern Press') };
    expect(await authorOf('<dc:title>tide_interior.indd</dc:title>', pages)).toBe('Ada Marsh');
  });

  it.each(['Based on the novel', 'With commentary', 'Music', 'Poems selected'])(
    'regression: a "by" below "%s" does not outweigh the holder on the same page',
    async (line) => {
      const pages = { 'title.xhtml': p('The Tide', line, 'by Bo Quill', 'Ada Marsh'), 'copy.xhtml': p('Copyright © 2015 by Ada Marsh') };
      expect(await authorOf(TITLE, pages)).toBe('Ada Marsh');
      expect(await authorOf(TITLE, { ...pages, 'title.xhtml': p('The Tide', 'by Bo Quill') })).toBe('Bo Quill');
    },
  );

  it('credits whom a byline names, not the lines below it', async () => {
    expect(await byTitlePage('by Ada Marsh')).toBe('Ada Marsh');
    expect(await byTitlePage('A Novel', 'by', 'ADA MARSH', 'Colorado Springs')).toBe('Ada Marsh');
    expect(await byTitlePage('Edited by', 'Bo Quill', 'Colorado Springs')).toBe('Bo Quill');
    expect(await byTitlePage('Bo Quill', 'Cy Reed', 'Editors', 'Colorado Springs')).toBe('Bo Quill and Cy Reed');
    expect(await byTitlePage('Editors:', 'Bo Quill', 'Cy Reed')).toBe('Bo Quill and Cy Reed');
  });

  it('reads editors from a page of their own', async () => {
    const pages = { 'eds.xhtml': p('Editors', 'Ada Marsh', 'Bo Quill Jr.', 'Cy Reed'), 'title.xhtml': p('The Tide') };
    expect(await authorOf(TITLE, pages)).toBe('Ada Marsh, Bo Quill Jr., and Cy Reed');
  });

  it('does not credit illustrators, series editors or blurbs for the book', async () => {
    for (const lines of [['Illustrated', 'by Cy Reed'], ['Foreword by Cy Reed'], ['Bo Quill', 'Series Editor'], ['How the Coast Was Won']]) {
      expect(await byTitlePage(...lines)).toBeUndefined();
    }
  });

  it('replaces a publisher given as the creator by the person the pages credit', async () => {
    expect(await authorOf(TITLE + PUBLISHER, { 'title.xhtml': p('The Tide', 'by Ada Marsh') })).toBe('Ada Marsh');
    expect(await authorOf(TITLE + PUBLISHER, { 'cover.xhtml': '<img src="c.jpg" alt="The Tide by Ada Marsh"/>' })).toBe('Ada Marsh');
  });

  it('regression: a title such as "The Art of Lanterns" before the notice does not make it about the art', async () => {
    const pages = { 'copy.xhtml': p('The Art of Lanterns copyright © 2015 by Ada Marsh', 'All rights reserved.') };
    expect(await authorOf('<dc:title>The Art of Lanterns</dc:title>', pages)).toBe('Ada Marsh');
    expect(await authorOf(TITLE, { 'copy.xhtml': p('Jacket art copyright © 2015 by Ada Marsh') })).toBeUndefined();
    // Nor when the two spell the title differently, or one says more.
    for (const [title, line] of [
      ['The Art of Lanterns: A Novel', 'THE ART OF LANTERNS Copyright © 2015 by Ada Marsh'],
      ['Introduction to Tides', 'Introduction to Tides, Third Edition © 2015 by Ada Marsh'],
      ['The Keeper\u2019s Map', "The Keeper's Map © 2015 by Ada Marsh"],
      ['Tides: An Introduction', 'Tides: An Introduction © 2015 by Ada Marsh'],
    ]) {
      expect(await authorOf(`<dc:title>${title}</dc:title>`, { 'copy.xhtml': p(line) }), line).toBe('Ada Marsh');
    }
    expect(await authorOf('<dc:title>The Art of Lanterns</dc:title>', { 'copy.xhtml': p('The Art of Lanterns cover art © 2015 by Cy Reed') })).toBeUndefined();
    expect(await authorOf('<dc:title>Tides: A Novel</dc:title>', { 'copy.xhtml': p('Tides: A Novel introduction © 2015 by Cy Reed') })).toBeUndefined();
  });

  it('regression: the byline stands when the copyright belongs to an imprint named like a person', async () => {
    const imprint = '<dc:publisher>Harper Quill</dc:publisher>';
    const pages = {
      'title.xhtml': p('The Tide', 'by Ada Marsh', 'Harper Quill'),
      'copy.xhtml': p('Copyright © 2015 Harper Quill', 'All rights reserved.'),
    };
    expect(await authorOf(TITLE + imprint, pages)).toBe('Ada Marsh');
    // Declared as the creator too, it may be an author who publishes their own books.
    expect(await authorOf(`${TITLE}<dc:creator>Harper Quill</dc:creator>${imprint}`, pages)).toBe('Harper Quill');
  });

  it('keeps the publisher when only the copyright notice names someone, or nobody does', async () => {
    for (const holder of ['Lantern Press', 'Harper Quill']) {
      expect(await authorOf(TITLE + PUBLISHER, { 'copy.xhtml': p(`Copyright © 2015 by ${holder}`) })).toBe('Lantern Press');
    }
  });

  describe('regression: a line that names nobody', () => {
    it.each([
      'Grand Rapids, Michigan', 'Nashville, Tennessee', 'Carol Stream, IL', 'Colorado Springs', 'Large Print', 'Student Workbook',
      'Leader Guide', 'New Testament', 'First Corinthians', 'Uncorrected Proof', 'Bestselling Author', 'Vintage Classics', 'Harbor Perennial',
    ])('"%s" does not replace the publisher', async (line) => {
      const pages = { 'title.xhtml': p('The Tide', 'Lantern Press', line), 'copy.xhtml': p(`Copyright © 2015 Lantern Press, ${line}`) };
      expect(await authorOf(TITLE + PUBLISHER, pages)).toBe('Lantern Press');
      expect(await authorOf(TITLE, pages)).toBeUndefined();
    });

    it.each<[string, Record<string, string>]>([
      ['a subtitle the cover repeats', {
        'cover.xhtml': '<img src="c.jpg" alt="The Tide: Finding Hope"/>',
        'title.xhtml': p('The Tide', 'Finding Hope', 'Lantern Press'),
      }],
      ['an award after "by"', { 'title.xhtml': p('The Tide', 'by', 'New York Times Bestselling Author', 'Ada Marsh') }],
      ['a publisher below "Published" and "by"', { 'title.xhtml': p('The Tide', 'Ada Marsh', 'Published', 'by', 'Harper Quill') }],
    ])('%s', async (_, pages) => {
      expect(await authorOf(TITLE + PUBLISHER, pages)).toBe('Lantern Press');
      expect(await authorOf(TITLE, pages)).toBeUndefined();
    });
  });
});

describe('resolveTitleAndAuthor — a declared creator the copyright notice contradicts', () => {
  const RIGHTS = '<dc:rights>Copyright © 2015 by Ada Marsh</dc:rights>';
  const declared = `${TITLE}<dc:creator>Bo Quill</dc:creator>${RIGHTS}`;
  const CATALOG = ['Copyright © 2015 by Ada Marsh', 'Library of Congress Cataloging-in-Publication Data', 'Names: Marsh, Ada, 1970- author.'];

  it('is corrected when the catalog and the title page name the holder, and nothing the creator', async () => {
    expect(await authorOf(declared, { 'title.xhtml': p('The Tide', 'Ada Marsh'), 'copy.xhtml': p(...CATALOG) })).toBe('Ada Marsh');
  });

  it('stands when only one of the two names the holder', async () => {
    expect(await authorOf(declared, {})).toBe('Bo Quill');
    expect(await authorOf(declared, { 'title.xhtml': p('The Tide', 'by Ada Marsh'), 'copy.xhtml': p(CATALOG[0]) })).toBe('Bo Quill');
    expect(await authorOf(declared, { 'title.xhtml': p('The Tide'), 'copy.xhtml': p(...CATALOG) })).toBe('Bo Quill');
  });

  describe('regression: stands when anything in the book names it, whoever else is credited', () => {
    /** All the evidence there can be for the holder. */
    const holder = { 'half.xhtml': p('The Tide', 'by Ada Marsh'), 'copy.xhtml': p(...CATALOG) };
    it.each<[string, Record<string, string>]>([
      ['a bare name', { 'title.xhtml': p('The Tide', 'Bo Quill') }],
      ['a byline', { 'title.xhtml': p('The Tide', 'by Bo Quill') }],
      ['a title page that words the title differently', { 'title.xhtml': p('Tides and Harbors', 'Bo Quill') }],
      ['a name inside a line', { 'title.xhtml': p('The Tide', 'A Harbor Mystery by Bo Quill') }],
      ['a name set on two lines', { 'title.xhtml': p('The Tide', 'BO', 'QUILL') }],
      ['a list of his other books', { 'also.xhtml': p('Also by Bo Quill', 'The Ebb') }],
      ['the legal text', { 'legal.xhtml': p('The right of Bo Quill to be identified as the author of this work has been asserted.') }],
      ['the cover, without "by"', { 'cover.xhtml': '<img src="c.jpg" alt="Cover: The Tide - Bo Quill"/>' }],
      ['a series credit', { 'title.xhtml': p('The Tide', 'Bo Quill', 'Series Editor') }],
    ])('%s', async (_, pages) => {
      expect(await authorOf(declared, { ...pages, ...holder })).toBe('Bo Quill');
    });

    it('its surname in the title', async () => {
      for (const title of ['The Essential Quill', "Quill's Tide"]) {
        const pages = { 'title.xhtml': p(title, 'A Modern Abridgment', 'by Ada Marsh'), 'copy.xhtml': p(...CATALOG) };
        expect(await authorOf(`<dc:title>${title}</dc:title><dc:creator>Bo Quill</dc:creator>${RIGHTS}`, pages)).toBe('Bo Quill');
      }
    });

    it('its name in a script without spaces', async () => {
      const pages = { 'title.xhtml': p('The Tide', 'Ada Marsh', '作者林小雨著'), 'copy.xhtml': p(...CATALOG) };
      expect(await authorOf(`${TITLE}<dc:creator>林小雨</dc:creator>${RIGHTS}`, pages)).toBe('林小雨');
    });
  });

  it.each<[string, Record<string, string>]>([
    ['a title page that names only the editor', { 'title.xhtml': p('The Tide', 'Edited by Ada Marsh') }],
    ['a title page that is a picture', { 'title.xhtml': '<img src="t.jpg" alt="Title page"/>', 'copy.xhtml': p(...CATALOG) }],
    ['an editor in the catalog', { 'title.xhtml': p('The Tide', 'Edited by Ada Marsh'), 'copy.xhtml': p(...CATALOG.slice(0, 2), 'Names: Marsh, Ada, editor.') }],
  ])('regression: "Edited by" and the rights prove nothing against it: %s', async (_, pages) => {
    expect(await authorOf(declared, pages)).toBe('Bo Quill');
  });

  it('regression: stands without a look at the pages when its role says author', async () => {
    const stated = declared.replace('<dc:creator>', '<dc:creator xmlns:opf="http://www.idpf.org/2007/opf" opf:role="aut">');
    const source = book(stated, { 'title.xhtml': p('The Tide', 'by Ada Marsh'), 'copy.xhtml': p(...CATALOG) });
    expect((await resolveTitleAndAuthor(source)).author).toBe('Bo Quill');
    expect(source.reads).toEqual([]);
  });
});

describe('resolveTitleAndAuthor — a creator that may be a sort form or two names', () => {
  const declared = (name: string) => `${TITLE}<dc:creator>${name}</dc:creator>`;

  it('is turned around when a page shows it that way', async () => {
    const shown = { 'title.xhtml': p('The Tide', 'Bo Ellis Quill') };
    expect(await authorOf(declared('Quill, Bo Ellis'), shown)).toBe('Bo Ellis Quill');
    expect(await authorOf(declared('Quill Marsh, Bo'), { 'title.xhtml': p('The Tide', 'BO QUILL MARSH') })).toBe('Bo Quill Marsh');
  });

  it.each(['Homer, John Roe', 'Voltaire, Ada Marsh'])('regression: "%s" is a classic and its translator', async (name) => {
    const pages = { 'title.xhtml': p('The Tide', name.split(', ')[0], 'Translated by', name.split(', ')[1]) };
    expect(await authorOf(declared(name), pages)).toBe(name);
    expect(await authorOf(declared(name), {})).toBe(name);
  });
});

describe('regression: hostile pages are read in no time', () => {
  it.each<[string, string]>([
    ['spaces and marks', `Copyright © 2015 ${', :;'.repeat(10_000)}x`],
    ['parentheses', `Copyright © 2015 by ${'('.repeat(30_000)}`],
    ['years', `Copyright © ${'2015, '.repeat(8_000)}x`],
    ['initials', `Copyright © 2015 by ${'A. '.repeat(15_000)}`],
    ['conjunctions', `The tide / ${'Ada and '.repeat(8_000)}`],
  ])('%s', async (_, line) => {
    const alt = line.replace(/"/g, '');
    const pages = { 'cover.xhtml': `<img src="c.jpg" alt="Book Title, ${alt} by ${alt}"/>`, 'copy.xhtml': p(line, 'Library of Congress Cataloging-in-Publication Data', line, `Names: ${line}`) };
    const started = performance.now();
    await resolveTitleAndAuthor(book(`${TITLE}<dc:rights>${line}</dc:rights>`, pages));
    expect(performance.now() - started).toBeLessThan(1_500);
  });
});

describe('regression: whole chapters among the pages at the front', () => {
  it('does not fold the lines of a chapter to see whether it is a title page', async () => {
    const line = 'The Tide came in over the flats.';
    const source = book('<dc:title>The Tide</dc:title>', { 'title.xhtml': p('The Tide') + p('by Jane Doe'), 'ch1.xhtml': p(line).repeat(400) });
    const normalize = vi.spyOn(String.prototype, 'normalize');
    try {
      expect(await resolveTitleAndAuthor(source)).toEqual({ title: 'The Tide', author: 'Jane Doe' });
      expect(normalize.mock.contexts.filter((text) => String(text) === line).length).toBe(0);
    } finally {
      normalize.mockRestore();
    }
  });
});

describe('resolveLanguage', () => {
  const ENGLISH = p('The boat was in the harbor and the men who had come with it were not at all sure that they would leave. '.repeat(20));
  const pages = { 'half.xhtml': p('The Tide'), 'a.xhtml': ENGLISH, 'b.xhtml': p('Part Two'), 'c.xhtml': ENGLISH };
  const resolve = (declared: string | undefined, files: Record<string, string> = pages) => resolveLanguage(book('', files), declared);

  it('decides from the text when nothing usable is declared', async () => {
    expect(await resolve(undefined)).toBe('en');
    expect(await resolve('und')).toBe('en');
    expect(await resolve('UND')).toBe('en');
    expect(await resolve(' ')).toBe('en');
    expect(await resolve('und', { 'a.xhtml': p('x') })).toBeUndefined();
  });

  it('overrules a declaration the text plainly contradicts, and nothing less', async () => {
    expect(await resolve('fr-FR')).toBe('en');
    expect(await resolve('en-GB')).toBe('en-GB');
    expect(await resolve('eng')).toBe('eng');
    // Languages it knows nothing about are taken at their word.
    expect(await resolve('cy')).toBe('cy');
    expect(await resolve('fr', { 'a.xhtml': p('Trop court.') })).toBe('fr');
  });

  it('finds the text of a long file behind styles and pictures that outweigh it', async () => {
    const head = `<style>${'.der{und:nicht} '.repeat(20_000)}</style><img src="data:image/png;base64,${'A'.repeat(300_000)}"/>`;
    expect(await resolve('fr', { 'a.xhtml': head + ENGLISH.repeat(40) })).toBe('en');
  });

  it('regression: a course in another script stays in the language it teaches in', async () => {
    const course = (kana: number) =>
      p(`The boat was in the harbor and the men who had come with it were not at all sure that they would leave. ${'しおがみちてきた '.repeat(kana)}`.repeat(20));
    for (const kana of [2, 4, 6, 12]) expect(await resolve('en', { 'a.xhtml': course(kana) })).toBe('en');
    const japanese = p('その日、潮は二度満ちて、港の人々はどうすればよいのか分からなかった。The end. '.repeat(60));
    expect(await resolve('en', { 'a.xhtml': japanese })).toBe('ja');
  });
});

describe('regression: the Chinese imprint page names the book and its author', () => {
  const REST = ['中国版本图书馆CIP数据核字（2012）第123456号', '责任编辑：王小明', '出版发行：作家出版社', '开本：880×1230 1/32', '字数：120千', 'ISBN 978-7-0000-0000-0', '定价：28.00元', '版权所有 侵权必究'];

  it.each([
    ['活着 / 余华著. —北京：作家出版社，2012.8', '活着', '余华'],
    ['老人与海 / （美）海明威（Hemingway, E.）著；吴劳译. — 上海：上海译文出版社，2011', '老人与海', '海明威'],
    ['百年孤独/(哥伦)加西亚·马尔克斯著;范晔译.--海口:南海出版公司,2011.6', '百年孤独', '加西亚·马尔克斯'],
    ['了不起的盖茨比 = The Great Gatsby / （美）F.S.菲茨杰拉德著 ; 某某译. —北京：某出版社', '了不起的盖茨比', 'F.S.菲茨杰拉德'],
    ['人类简史 : 从动物到上帝 / （以）赫拉利著 ; 林俊宏译. —北京：中信出版社', '人类简史：从动物到上帝', '赫拉利'],
    ['两地书 ／ 鲁迅，许广平著． — 北京：人民文学出版社', '两地书', '鲁迅、许广平'],
  ])('its catalog entry: %s', async (entry, title, author) => {
    expect(await fromPage('图书在版编目（CIP）数据', entry, ...REST)).toEqual({ title, author });
  });

  it('a catalog entry wrapped over two lines, in Traditional characters, or on the line of its heading', async () => {
    expect(await fromPage('图书在版编目(CIP)数据', '红楼梦 / （清）曹雪芹著；', '（清）高鹗续. —北京：人民文学出版社', ...REST)).toEqual({ title: '红楼梦', author: '曹雪芹' });
    expect(await fromPage('圖書在版編目（CIP）資料', '傾城之戀 / 張愛玲著. -- 初版. -- 臺北市：皇冠, 2010')).toEqual({ title: '傾城之戀', author: '張愛玲' });
    expect(await fromPage('图书在版编目（CIP）数据 活着 / 余华著. —北京：作家出版社')).toEqual({ title: '活着', author: '余华' });
  });

  it.each([
    [['书　名：活着', '作　者：余　华']],
    [['书名 《活着》', '作者 余华 著']],
    [['【书名】活着', '【作者】余华']],
  ])('its labelled fields: %j', async (lines) => {
    expect(await fromPage('版权信息', ...lines, '译者：某某', ...REST)).toEqual({ title: '活着', author: '余华' });
  });

  it('the forms used in Taiwan', async () => {
    const page = ['書　　名／傾城之戀', '作　　者／張愛玲', '譯　　者／某某某', '出 版 者／皇冠文化出版有限公司', '初版一刷／2010年8月', '國際書碼／978-957-0000-00-0', '定　　價／250元'];
    expect(await fromPage(...page)).toEqual({ title: '傾城之戀', author: '張愛玲' });
  });

  it('credits no translator, organization or editor of the publisher as the author', async () => {
    expect((await fromPage('书名：圣经故事', '译者：范晔', ...REST)).author).toBeUndefined();
    expect((await fromPage('书名：新华字典', '编者：商务印书馆编辑部', ...REST)).author).toBeUndefined();
    expect((await fromPage('书名：唐诗选', '主编：王力', ...REST)).author).toBe('王力');
  });

  it('while a chapter that mentions a price or an author is no imprint', async () => {
    expect(await fromPage('作者：余华', '这本书定价很高。')).toEqual({ title: undefined, author: undefined });
  });
});

describe('regression: a copyright notice in a Chinese book', () => {
  it.each(['© 版权所有 侵权必究', 'Copyright © 2012 版權所有　翻印必究', '© 2015 保留一切权利', '© 2015 著作權所有'])(
    'its legal phrase is nobody: %s',
    async (notice) => expect(await authorOf(TITLE, { 'copy.xhtml': p('前言', '正文', notice) })).toBeUndefined(),
  );

  it('the phrase is no part of the name in front of it', async () => {
    expect(await authorOf(TITLE, { 'copy.xhtml': p('© 2012 余华 版权所有 侵权必究') })).toBe('余华');
    expect(await authorOf(TITLE, { 'copy.xhtml': p('© 2012 張愛玲。版權所有，翻印必究') })).toBe('張愛玲');
  });

  it.each(['© 2012 读客文化', '© 2012 磨铁图书', '© 2012 新經典圖書工作室'])('an imprint is no author: %s', async (notice) => {
    expect(await authorOf(TITLE, { 'copy.xhtml': p(notice) })).toBeUndefined();
  });

  it.each(['版权信息', '版权页', '版權頁', '版权声明', '目录'])('the heading %s is not the title', async (heading) => {
    expect((await fromPage(heading, 'Copyright © 2012 余华')).title).toBeUndefined();
    expect((await fromPage('活着', 'Copyright © 2012 余华')).title).toBe('活着');
  });
});

describe('regression: the language of a Chinese book', () => {
  const resolve = (files: Record<string, string>, declared?: string) => resolveLanguage(book('', files), declared);
  const TEXT = '那天夜里潮水涨了两次，港口的人都不知道该怎么办才好。';

  it('is known from chapters of a few hundred characters, which hold as much text as a thousand letters', async () => {
    const short = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`${i}.xhtml`, p(TEXT.repeat(18))]));
    expect(await resolve(short)).toBe('zh');
    expect(await resolve(short, 'en')).toBe('zh');
  });

  it('is known when every character is written as a numeric reference', async () => {
    const hex = Array.from(TEXT.repeat(50), (c) => `&#x${c.codePointAt(0)!.toString(16)};`).join('');
    const decimal = Array.from(TEXT.repeat(50), (c) => `&#${c.codePointAt(0)};`).join('');
    expect(await resolve({ 'a.xhtml': p(hex) }, 'en')).toBe('zh');
    expect(await resolve({ 'a.xhtml': p(decimal) }, 'en')).toBe('zh');
  });
});

describe('regression: a Chinese title page credits the author behind the name', () => {
  const byline = (...lines: string[]) => authorOf('<dc:title>老人与海</dc:title>', { 'title.xhtml': p('老人与海', ...lines) });

  it.each([
    [['[美] 海明威 著', '吴劳 译'], '海明威'],
    [['（美）欧内斯特·海明威著'], '欧内斯特·海明威'],
    [['作者：余华'], '余华'],
    [['作　　者／余　華', '出 版 者／某某出版社'], '余華'],
    [['鲁迅　许广平　著'], '鲁迅、许广平'],
    [['余华◎著'], '余华'],
    [['余华', '著'], '余华'],
  ])('%j', async (lines, author) => expect(await byline(...lines)).toBe(author));

  it('names no translator, publisher or unmarked line', async () => {
    expect(await byline('吴劳 译', '上海译文出版社')).toBeUndefined();
    expect(await byline('中篇小说', '名家名著')).toBeUndefined();
    expect(await byline('某某出版社编著')).toBeUndefined();
    expect(await byline('作者 简介', '作者：不详')).toBeUndefined();
    expect(await byline('作者：余华，浙江海盐人，当代作家')).toBe('余华');
  });

  it('is found through the contents, however far back it stands', async () => {
    const pages = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${i}.xhtml`, p('正文')]));
    pages['15.xhtml'] = p('书名：活着', '作者：余华', '字数：120千', '定价：28.00元');
    for (const label of ['版权页', '版權頁', '版权信息', '扉页']) {
      const { index, readText } = book('', pages);
      expect((await resolveTitleAndAuthor({ index, readText, toc: [{ id: '1', href: '15.xhtml', label }] })).author).toBe('余华');
    }
  });
});

describe('regression: whom a Chinese copyright notice names', () => {
  const holder = (...lines: string[]) => authorOf('<dc:title>活着</dc:title>', { 'copy.xhtml': p('前言', ...lines) });

  it.each([['©余华，2012'], ['© 余华 2012'], ['Copyright © 余华, 2012 版权所有'], ['© 2012 余华著'], ['文字版权 © 2012 余华'], ['文字及插图 © 2012 余华']])(
    'the author, wherever the year stands: %s',
    async (notice) => expect(await holder(notice)).toBe('余华'),
  );

  it.each([['封面设计 © 2012 王小明'], ['中文译文 © 2012 范晔'], ['譯文 © 2012 范曄'], ['插图 © 2012 王小明']])('not whoever did something else: %s', async (notice) => {
    expect(await holder(notice)).toBeUndefined();
    expect(await holder(notice, '© 2012 余华')).toBe('余华');
  });
});

describe('regression: the alt text of a Chinese cover credits the author', () => {
  const cover = (alt: string) => authorOf('<dc:title>活着</dc:title>', { 'cover.xhtml': `<img src="c.jpg" alt="${alt}"/>` });

  it.each(['《活着》 余华 著', '活着 余华著', '活着（余华 著）封面', '活着 作者：余华'])('%s', async (alt) => expect(await cover(alt)).toBe('余华'));

  it('an English byline still counts', async () => expect(await cover('活着 by Yu Hua')).toBe('Yu Hua'));

  it.each(['活着 封面', '活着', '兄弟 余华 著', '活着 王小明 译', '活着 王小明 绘'])('but not %s', async (alt) => expect(await cover(alt)).toBeUndefined());
});

describe('regression: placeholder titles of Chinese tools', () => {
  it.each(['未命名', '未命名-1', '無標題', '无标题文档', '新建文本文档', '未知书名', '活着.TXT', '书名'])('flags %s', (t) => expect(isPlaceholderTitle(t)).toBe(true));
  it.each(['活着', '未命名的爱', '书名的故事', '无标题故事集'])('keeps %s', (t) => expect(isPlaceholderTitle(t)).toBe(false));
});

describe('regression: a Chinese name that ends like a role', () => {
  it.each(['张译', '王绘'])('keeps %s whole', async (name) => {
    const page = p('书名：门道', `作者：${name}`, '定价：39元', '版次：2020年1月', 'ISBN 978-7-02-000000-0');
    expect((await resolveTitleAndAuthor(book('<dc:title>门道</dc:title>', { 'copy.xhtml': page }))).author).toBe(name);
  });
});
