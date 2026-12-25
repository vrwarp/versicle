import { describe, it, expect, vi } from 'vitest';
import { CoverSearch, chooseCover, isPlausibleCoverSize, type CoverCandidate, type CoverPick } from './coverResolver';
import { readBookStructure, resolveStructureCover } from './bookStructure';
import { PackageIndex } from './packageIndex';
import type { PackageModel } from './packageModel';

describe('isPlausibleCoverSize', () => {
  it.each([
    [300, 450, true],
    [600, 600, true],
    [32, 32, false], // icon
    [400, 100, false], // logo strip
    [500, 400, false], // landscape plate
    [100, 900, false], // too narrow
  ])('%ix%i → %s', (w, h, ok) => {
    expect(isPlausibleCoverSize(w, h)).toBe(ok);
  });
});

const model = (over: Partial<PackageModel>): PackageModel => ({
  opfPath: 'content.opf',
  opfDir: '',
  manifest: [],
  spine: [],
  guide: [],
  ...over,
});

const TYPES: Record<string, string> = {
  xhtml: 'application/xhtml+xml', css: 'text/css', jpg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml',
};
const PROSE = 'The clerk copied the last of the ledgers by hand. '.repeat(20);

/**
 * A package from a file listing: documents by content, images by `''`. Spine
 * order is listing order; ids are counters unless `ids` names them.
 */
function book(files: Record<string, string>, over: Partial<PackageModel> = {}, ids: Record<string, string> = {}) {
  const hrefs = Object.keys(files);
  const index = new PackageIndex(
    model({
      manifest: hrefs.map((href, i) => ({
        id: ids[href] ?? `x${i}`,
        href,
        mediaType: TYPES[href.split('.').pop() ?? ''] ?? '',
        properties: [],
      })),
      spine: hrefs.filter((href) => href.endsWith('.xhtml')),
      ...over,
    }),
  );
  const reads: string[] = [];
  const port = {
    readText: async (path: string) => {
      reads.push(path);
      return files[path] || undefined;
    },
  };
  return { index, port, reads };
}

const page = (body: string, head = '', bodyAttributes = '') =>
  `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xmlns:xlink="http://www.w3.org/1999/xlink"><head>${head}</head><body ${bodyAttributes}>${body}</body></html>`;

const search = (b: ReturnType<typeof book>) => new CoverSearch(b.index, b.port);
const describeAll = (list: CoverCandidate[]) => list.map((c) => `${c.reason}: ${c.href}`);
/** What a search turns up before it has to resort to guesses. */
const found = async (b: ReturnType<typeof book>) => {
  const s = search(b);
  return describeAll([...(await s.declared()), ...(await s.referenced()), ...(await s.openingCover()), ...(await s.conventional()), ...(await s.coverPages())]);
};
const guessed = async (b: ReturnType<typeof book>) => {
  const s = search(b);
  return describeAll([...(await s.likelyNames()), ...(await s.behindText()), ...(await s.unused())]);
};

/**
 * Whole books, resolved as an import does. Images are given by size; a
 * declared cover is named by `declared`. Spine order is listing order, minus
 * the documents in `outside`.
 */
interface BookOptions {
  title?: string;
  identifier?: string;
  declared?: string;
  /** The document `<guide>` calls the cover. */
  guide?: string;
  outside?: string[];
  /** Files whose text cannot be read. */
  unreadable?: string[];
}

async function coverOf(files: Record<string, string | [number, number]>, options: BookOptions = {}): Promise<string | null> {
  const { title = 'The Tide Table', identifier = 'x', declared, guide, outside = [], unreadable = [] } = options;
  const escape = (text: string) => text.replace(/&/g, '&amp;');
  const names = Object.keys(files);
  const item = (name: string, i: number) =>
    `<item id="x${i}" href="${escape(name)}" media-type="${TYPES[name.split('.').pop()!]}"${name === declared ? ' properties="cover-image"' : ''}/>`;
  const opf = `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:identifier>${identifier}</dc:identifier></metadata>
    <manifest>${names.map(item).join('')}</manifest>
    <spine>${names.map((name, i) => (name.endsWith('.xhtml') && !outside.includes(name) ? `<itemref idref="x${i}"/>` : '')).join('')}</spine>${guide ? `<guide><reference type="cover" href="${guide}"/></guide>` : ''}</package>`;
  const archive = {
    readText: async (path: string) => {
      const file = path === 'content.opf' ? opf : files[path];
      return typeof file === 'string' && !unreadable.includes(path) ? file : undefined;
    },
    readBlob: async (path: string, type: string) => {
      const file = files[path] ?? files[decodeURIComponent(path)];
      return file ? new Blob([typeof file === 'string' ? file : JSON.stringify(file)], { type }) : undefined;
    },
  };
  const structure = (await readBookStructure(archive, 'content.opf'))!;
  const { pick } = await resolveStructureCover(structure, archive, async (image) => {
    if (image.type === 'image/svg+xml') return 'unknown';
    const [width, height] = JSON.parse(await image.text()) as [number, number];
    return { width, height };
  });
  return pick ? pick.candidate.href + (pick.candidate.data ? ' (embedded)' : '') : null;
}

const CHAPTERS = {
  'c1.xhtml': page(PROSE), 'c2.xhtml': page(PROSE), 'c3.xhtml': page(PROSE), 'c4.xhtml': page(PROSE), 'c5.xhtml': page(PROSE),
};
const drawing = (content: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 600 900">${content}</svg>`;

describe('regression: a declared cover is right unless the book itself points to a better copy', () => {
  it.each<[string, Record<string, string | [number, number]>, string, string?]>([
    ['a small one, over title art of the same shape on page one', { 'p1.xhtml': page('<img src="i1.jpg"/>'), 'small.jpg': [180, 270], 'i1.jpg': [600, 900] }, 'small.jpg'],
    ['a small one, over a picture no page shows', { 'small.jpg': [180, 270], 'x7.jpg': [400, 600] }, 'small.jpg'],
    ['a small one, over a file that is merely named like a cover', { 'small.jpg': [180, 270], 'cover.jpg': [400, 600] }, 'small.jpg'],
    ['a small one, over title art styled with a "cover" class', { 'p1.xhtml': page('<img src="i1.jpg"/>', '', 'class="cover"'), 'small.jpg': [180, 270], 'i1.jpg': [600, 900] }, 'small.jpg'],
    ['a small one, over a cover page showing something of another shape', { 'cover.xhtml': page('<img src="i1.jpg"/>'), 'small.jpg': [180, 270], 'i1.jpg': [500, 650] }, 'small.jpg'],
    ['a landscape one, over the frontispiece', { 'p1.xhtml': page('<img src="i1.jpg"/>'), 'small.jpg': [1500, 1000], 'i1.jpg': [600, 900] }, 'small.jpg'],
    ['a landscape one, over a jacket shown in chapter five', { 'small.jpg': [1600, 1200], 'c5.xhtml': page(`${PROSE}<img src="jacket.jpg"/>${PROSE}`), 'jacket.jpg': [600, 900] }, 'small.jpg'],
    ['an opened-out jacket, over its front on a cover page', { 'cover.xhtml': page('<img src="i1.jpg"/>'), 'small.jpg': [1400, 1000], 'i1.jpg': [600, 900] }, 'small.jpg'],
    ['a tall, narrow one', { 'p1.xhtml': page('<img src="i1.jpg"/>'), 'small.jpg': [300, 1000], 'i1.jpg': [600, 900] }, 'small.jpg'],
    ['but not a small one, over the same shape on a cover page', { 'cover.xhtml': page('<img src="i1.jpg"/>'), 'small.jpg': [180, 270], 'i1.jpg': [600, 900] }, 'i1.jpg'],
    ['a small one, over title art on a page the guide calls the cover', { 'title.xhtml': page('<img src="i1.jpg"/>'), 'small.jpg': [180, 270], 'i1.jpg': [600, 900] }, 'small.jpg', 'title.xhtml'],
    ['but not a small one, over the cover page of Calibre', { 'titlepage.xhtml': page('<img src="i1.jpg"/>', '<title>Cover</title>'), 'small.jpg': [180, 270], 'i1.jpg': [600, 900] }, 'i1.jpg', 'titlepage.xhtml'],
  ])('keeps %s', async (_name, files, expected, guide) => {
    // Listing order is reading order: the pages under test come first.
    const { ['c5.xhtml']: c5 = CHAPTERS['c5.xhtml'], ...front } = files;
    expect(await coverOf({ ...front, ...CHAPTERS, 'c5.xhtml': c5 }, { declared: 'small.jpg', guide })).toBe(expected);
  });
});

describe('regression: a picture shown deep in a coverless book is not its cover', () => {
  const plate: [number, number] = [600, 900];
  it.each([
    ['brackets', 'plate (1).jpg', 'plate (1).jpg'],
    ['an ampersand', 'salt & oil.jpg', 'salt &amp; oil.jpg'],
    ['an apostrophe', "keeper's.jpg", "keeper's.jpg"],
    ['the other Unicode form', 'cafe\u0301.jpg', 'caf\u00e9.jpg'],
    ['a named entity', 'caf\u00e9.jpg', 'caf&eacute;.jpg'],
    ['a numeric entity', 'pic_1.jpg', 'pic&#95;1.jpg'],
    ['percent escapes', 'pic 1.jpg', 'pic%201.jpg'],
    ['another case', 'Pic1.JPG', 'pic1.jpg'],
  ])('when its reference uses %s', async (_name, file, reference) => {
    const files = { ...CHAPTERS, 'c4.xhtml': page(`${PROSE}<img src="${reference}"/>${PROSE}`), [file]: plate };
    expect(await coverOf(files)).toBeNull();
  });

  it('when it is reached through an SVG file, a page outside the spine, or an escaped stylesheet URL', async () => {
    const pic = { 'pic.jpg': plate };
    const plateSvg = { 'c4.xhtml': page(`${PROSE}<img src="plate.svg"/>`), 'plate.svg': drawing('<image xlink:href="pic.jpg"/>') };
    expect(await coverOf({ ...CHAPTERS, ...pic, ...plateSvg })).toBeNull();
    expect(await coverOf({ ...CHAPTERS, ...pic, 'popup.xhtml': page('<img src="pic.jpg"/>') }, { outside: ['popup.xhtml'] })).toBeNull();
    expect(await coverOf({ ...CHAPTERS, 'pic (1).jpg': plate, 's.css': 'hr { background: url(pic\\ \\28 1\\29 .jpg) }' })).toBeNull();
  });

  it('while a file called cover.jpg may be shown by a page left out of the reading order', async () => {
    const files = { ...CHAPTERS, 'front.xhtml': page('<img src="cover.jpg"/>'), 'cover.jpg': plate };
    expect(await coverOf(files, { outside: ['front.xhtml'] })).toBe('cover.jpg');
  });

  it('nor when part of the book cannot be read', async () => {
    expect(await coverOf({ ...CHAPTERS, 'jacket.jpg': plate })).toBe('jacket.jpg');
    expect(await coverOf({ ...CHAPTERS, 'jacket.jpg': plate }, { unreadable: ['c4.xhtml'] })).toBeNull();
  });

  it('but a file name that merely ends in its name is another picture', async () => {
    const files = { ...CHAPTERS, 'c4.xhtml': page(`${PROSE}<img src="my-front.jpg"/>`), 'my-front.jpg': [40, 40] as [number, number], 'front.jpg': plate };
    expect(await coverOf(files)).toBe('front.jpg');
  });

  it('while the only one that nothing shows is the cover, left in the manifest', async () => {
    expect(await coverOf({ ...CHAPTERS, 'x1.jpg': plate, 'thumb.jpg': [60, 90] })).toBe('x1.jpg');
    expect(await coverOf({ ...CHAPTERS, 'x1.jpg': plate, 'x2.jpg': plate })).toBeNull();
    expect(await coverOf({ ...CHAPTERS, 'x1.jpg': plate }, { unreadable: ['c4.xhtml'] })).toBeNull();
    expect(await coverOf({ ...CHAPTERS, 'x1.jpg': plate, 's.css': 'hr { background: url(x1.jpg) }' })).toBeNull();
  });

  it.each(['jacket.jpg', 'front.jpg', 'tapa.jpg', 'capa.jpg', 'portada.jpg', 'harbour_cover.jpg'])('even when it is called %s', async (name) => {
    const files = { ...CHAPTERS, 'c5.xhtml': page(`${PROSE}<img src="${name}"/>${PROSE}`), [name]: plate };
    expect(await coverOf(files)).toBeNull();
    expect(await coverOf({ ...CHAPTERS, [name]: plate })).toBe(name);
  });
});

describe('regression: words that rule an image out are read in context', () => {
  const firstPage = (image: string, title?: string) =>
    coverOf({ 'p1.xhtml': page(`<img src="${image}"/>`), ...CHAPTERS, [image]: [800, 1200] }, { title });

  it.each([
    ['Introduction_to_Sailing_cover.jpg', 'Introduction to Sailing'],
    ['The_Map_Maker_cover.jpg', 'The Map Maker'],
    ['Introduction.jpg', 'Introduction'],
    ['Coming_Back.jpg', 'Sailing Home'],
    ['ch001_001.jpg', 'Harbour Comics'],
    ['Vol 1 Part 1 - 001.jpg', 'Harbour Comics'],
  ])('%s, alone on the first page, is the cover', async (image, title) => {
    expect(await firstPage(image, title)).toBe(image);
  });

  it('a page label does not keep the picture from being alone', async () => {
    const files = { 'p1.xhtml': page('<h1 class="hidden">Cover</h1><img src="ch001_001.jpg"/>'), ...CHAPTERS, 'ch001_001.jpg': [800, 1200] as [number, number] };
    expect(await coverOf(files)).toBe('ch001_001.jpg');
  });

  it.each(['title.jpg', 'back-cover.jpg', '裏表紙.jpg'])('%s says it is something else', async (image) => {
    expect(await firstPage(image, 'Sailing Home')).toBeNull();
  });

  it('a file named after the book is recognised without a page', async () => {
    expect(await coverOf({ ...CHAPTERS, 'The_Map_Maker_cover.jpg': [600, 900] }, { title: 'The Map Maker: A Novel' })).toBe('The_Map_Maker_cover.jpg');
    expect(await coverOf({ ...CHAPTERS, 'back_cover.jpg': [600, 900] }, { title: 'The Way Back' })).toBeNull();
  });

  it('a book called "Cover" still finds its cover by name', async () => {
    expect(await coverOf({ 'p1.xhtml': page(PROSE), 'cover.xhtml': page('<img src="i1.jpg"/>'), 'i1.jpg': [600, 900] }, { title: 'Cover' })).toBe('i1.jpg');
    expect(await coverOf({ ...CHAPTERS, 'cover.jpg': [600, 900], 'x.jpg': [600, 900] }, { title: 'Cover' })).toBe('cover.jpg');
  });

  it('a book called "The Jacket" does not mark its title page as a cover', async () => {
    const files = { 'p1.xhtml': page(PROSE), 'p2.xhtml': page('<img src="i1.jpg"/>', '<title>The Jacket</title>'), ...CHAPTERS, 'i1.jpg': [600, 900] as [number, number] };
    expect(await coverOf(files, { title: 'The Jacket' })).toBeNull();
  });
});

describe('regression: CSS backgrounds', () => {
  it('count on an empty page, not behind the text of a title page', async () => {
    const painted = (text: string) => page(`<div style="background-image:url('paper (2).jpg')">${text}</div>`);
    const paper = { ...CHAPTERS, 'paper (2).jpg': [800, 1200] as [number, number] };
    expect(await coverOf({ 'p1.xhtml': painted(''), ...paper })).toBe('paper (2).jpg');
    expect(await coverOf({ 'p1.xhtml': painted('<h1>A Title</h1><p>by A Person</p>'), ...paper })).toBeNull();
    expect(await coverOf({ 'cover.xhtml': painted('<h1>A Title</h1>'), ...paper })).toBe('paper (2).jpg');
  });

  it.each<[string, string, string]>([
    ['an unclosed rule', '', `.a{margin:0}@font-face{src:url(data:font/ttf;base64,${'QUJD'.repeat(50_000)}`],
    ['no braces at all', '', 'lorem ipsum '.repeat(20_000)],
    ['unclosed comments', '', '/*'.repeat(100_000)],
    ['a background URL that never ends', `background:url(${' '.repeat(100_000)}`, ''],
    ['backgrounds without a URL', 'background: '.repeat(20_000), ''],
  ])('are read in linear time: %s', async (_name, style, css) => {
    const first = page(`<div class="a" style="${style}"></div>`, '<link rel="stylesheet" href="s.css"/>');
    const started = performance.now();
    expect(await coverOf({ 'p1.xhtml': first, ...CHAPTERS, 's.css': css })).toBeNull();
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

const COVER: [number, number] = [800, 1200];
const img = (name: string, attributes = '') => `<div><img src="${name}" ${attributes}/></div>`;
type Files = Record<string, string | [number, number]>;

describe('regression: pages are searched from the front', () => {
  it.each<[string, Files, string | null, string?]>([
    ['the cover page before the title page, both called a cover in Spanish', { 'cubierta.xhtml': page(img('i1.jpg')), 'portada.xhtml': page(img('i2.jpg')), 'i1.jpg': COVER, 'i2.jpg': COVER }, 'i1.jpg'],
    ['whichever of the two comes first', { 'portada.xhtml': page(img('i1.jpg')), 'cubierta.xhtml': page(img('i2.jpg')), 'i1.jpg': COVER, 'i2.jpg': COVER }, 'i1.jpg'],
    ['a declared cover, over a page with a doubtful name', { 'portada.xhtml': page(img('i2.jpg')), 'i2.jpg': COVER, 'th.jpg': [160, 240] }, 'th.jpg', 'th.jpg'],
    ['a declared landscape cover, over a page with a doubtful name', { 'cover-title.xhtml': page(img('i2.jpg')), 'i2.jpg': COVER, 'th.jpg': [2000, 1200] }, 'th.jpg', 'th.jpg'],
    ['a declared cover, over the cover page of a volume behind the text', { 'p1.xhtml': page(PROSE), 'vol1/cover.xhtml': page(img('v1.jpg')), 'vol1/v1.jpg': COVER, 'th.jpg': [190, 285] }, 'th.jpg', 'th.jpg'],
    ['a declared cover, over the cover page of a volume behind its own', { 'p1.xhtml': page(img('i1.jpg')), 'vol1/cover.xhtml': page(img('v1.jpg')), 'i1.jpg': COVER, 'vol1/v1.jpg': COVER, 'th.jpg': [190, 285] }, 'th.jpg', 'th.jpg'],
    ['the cover of a boxed set, over that of its first volume', { 'p1.xhtml': page(img('i1.jpg')), 'vol1/cover.xhtml': page(img('v1.jpg')), 'vol2/cover.xhtml': page(img('v2.jpg')), 'i1.jpg': COVER, 'vol1/v1.jpg': COVER, 'vol2/v2.jpg': COVER }, 'i1.jpg'],
    ['a small declared cover of a boxed set, over that of its first volume', { 'vol1/cover.xhtml': page(img('v1.jpg')), 'vol2/cover.xhtml': page(img('v2.jpg')), 'vol1/v1.jpg': COVER, 'vol2/v2.jpg': COVER, 'th.jpg': [190, 285] }, 'th.jpg', 'th.jpg'],
    ['the only cover page, though it has a folder of its own', { 'text/p1.xhtml': page(img('mark.jpg')), 'cover/cover.xhtml': page(img('i2.jpg')), 'text/mark.jpg': [600, 700], 'cover/i2.jpg': COVER }, 'cover/i2.jpg'],
    ['the picture that opens a collection, over the cover of a part', { 'p1.xhtml': page(img('i1.jpg')), 'p2.xhtml': page(img('cover.jpg')), 'i1.jpg': COVER, 'cover.jpg': [700, 1050] }, 'i1.jpg'],
    ['the picture that opens a new edition, over the cover of an old one', { 'p1.xhtml': page(img('i1.jpg')), 'p2.xhtml': page(PROSE), 'p3.xhtml': page(`${img('original_front_cover.jpg')}<p>First edition, 1931</p>`), 'i1.jpg': COVER, 'original_front_cover.jpg': [700, 1050] }, 'i1.jpg'],
    ['a picture page behind a short notice', { 'p1.xhtml': page('<p>Thank you for buying this book from its author.</p>'), 'p2.xhtml': page(img('i1.jpg')), 'i1.jpg': COVER }, 'i1.jpg'],
    ['nothing in a picture behind the title page', { 'p1.xhtml': page('<h1>The Tide Table</h1><p>by Ada Merrow</p>', '<title>Title Page</title>'), 'p2.xhtml': page(img('i1.jpg')), 'i1.jpg': COVER }, null],
    ['nothing in a captioned picture behind some text', { 'p1.xhtml': page('<h1>The Tide Table</h1>'), 'p2.xhtml': page(`${img('i1.jpg')}<p>The harbour</p>`), 'i1.jpg': COVER }, null],
    ['a cover page on the second page, over a picture on the first', { 'p1.xhtml': page(img('i1.jpg')), 'cover.xhtml': page(img('i2.jpg')), 'i1.jpg': COVER, 'i2.jpg': COVER }, 'i2.jpg'],
  ])('finds %s', async (_name, files, expected, declared) => {
    expect(await coverOf({ ...files, ...CHAPTERS }, { declared })).toBe(expected);
  });

  it.each(['4e_couverture', '4_couverture', 'umschlag_u4', 'cover_c4', 'cover-b', 'cover4', 'quatrieme_de_couverture', 'contraportada'])(
    'a last page called %s is not the front',
    async (name) => {
      const last = { ...CHAPTERS, [`${name}.xhtml`]: page(img('i9.jpg')), 'i9.jpg': COVER };
      expect(await coverOf(last)).toBeNull();
      expect(await coverOf({ 'p1.xhtml': page(img('i1.jpg')), ...last, 'i1.jpg': COVER })).toBe('i1.jpg');
      expect(await coverOf({ ...last, 'small.jpg': [190, 285] }, { declared: 'small.jpg' })).toBe('small.jpg');
    },
  );

  it('goes on with the second page when the first is missing', async () => {
    const files = { 'p1.xhtml': page(''), 'p2.xhtml': page(img('i1.jpg')), ...CHAPTERS, 'i1.jpg': COVER } satisfies Files;
    expect(await coverOf(files, { unreadable: ['p1.xhtml'] })).toBe('i1.jpg');
  });

  it('a cover page further back counts when the opening pages show nothing', async () => {
    const back = { ...CHAPTERS, 'cover.xhtml': page(img('i9.jpg')), 'i9.jpg': COVER };
    expect(await coverOf(back)).toBe('i9.jpg');
    expect(await coverOf({ 'p1.xhtml': page(img('logo.png')), ...back, 'logo.png': [120, 60] })).toBe('i9.jpg');
    expect(await coverOf({ 'p1.xhtml': page(img('i1.jpg')), ...back, 'i1.jpg': COVER })).toBe('i1.jpg');
  });

  it('of the files no page shows, the one marked as the front is taken', async () => {
    expect(await coverOf({ ...CHAPTERS, 'cover_b.jpg': COVER, 'cover_f.jpg': COVER })).toBe('cover_f.jpg');
    expect(await coverOf({ ...CHAPTERS, 'cover_b.jpg': COVER })).toBeNull();
  });

  it('knows a cover page by its markup, though the file is called a title page', async () => {
    const files = { 'titlepage.xhtml': page(img('i1.jpg'), '<meta name="calibre:cover" content="true"/>'), ...CHAPTERS, 'i1.jpg': COVER } satisfies Files;
    expect(await coverOf(files)).toBe('i1.jpg');
  });

  it('follows a doubtful page name when the book opens with text', async () => {
    const files = { 'p1.xhtml': page(PROSE), 'cubierta.xhtml': page(img('i1.jpg')), ...CHAPTERS, 'i1.jpg': COVER } satisfies Files;
    expect(await coverOf(files)).toBe('i1.jpg');
  });

  it.each<[string, Files]>([
    ['background.jpg', { 'badge.jpg': [180, 180] }],
    ['page0_bg.jpg', { 'page0_text.jpg': COVER }],
    ['photo_harbour.jpg', { 'sticker.jpg': [200, 200] }],
    ['series_01.jpg', { 'line.jpg': [700, 4] }],
    ['9780000000019_author_title.jpg', { 'badge.jpg': [180, 180] }],
  ])('%s is the cover when it comes first on the cover page', async (name, others) => {
    const pictures: Files = { [name]: COVER, ...others };
    const files = { 'p1.xhtml': page(Object.keys(pictures).map((file) => img(file)).join('')), ...CHAPTERS, ...pictures };
    expect(await coverOf(files, { guide: 'p1.xhtml' })).toBe(name);
  });

  it('a cover page may describe its picture to a screen reader first', async () => {
    const files = { 'cover.xhtml': page(`<p class="hidden">${PROSE.slice(0, 500)}</p>${img('i1.jpg')}`), ...CHAPTERS, 'i1.jpg': COVER } satisfies Files;
    expect(await coverOf(files)).toBe('i1.jpg');
    expect(await coverOf({ ...files, 'cover.xhtml': page(`<p>${PROSE}</p>${img('i1.jpg')}`) })).toBeNull();
  });

  it('title art does not stand in for a broken cover on the same page', async () => {
    const files = { 'cover.xhtml': page(img('cover.jpg') + img('title.jpg')), ...CHAPTERS, 'cover.jpg': '', 'title.jpg': COVER } satisfies Files;
    expect(await coverOf(files)).toBeNull();
  });

  it('passes over a picture labelled as something else on a cover page', async () => {
    const files = { 'cover.xhtml': page(`<img alt="Logo" src="i0.jpg"/>${img('i1.jpg')}`), ...CHAPTERS, 'i0.jpg': [400, 400], 'i1.jpg': COVER } satisfies Files;
    expect(await coverOf(files)).toBe('i1.jpg');
  });
});

describe('regression: a picture alone on the first page', () => {
  const alone = (name: string, size: [number, number], title = 'x', file = 'p1.xhtml') =>
    coverOf({ [file]: page(img(name), `<title>${title}</title>`), ...CHAPTERS, [decodeURIComponent(name)]: size });

  it.each(['cover%202.jpg', 'cover2.jpg', 'cover@2x.jpg', 'maps_cover.jpg', 'Blank_cover.jpg', 'preview_000.jpg', 'fig000.jpg', 'Sample_Page_000.jpg', 'photo.jpg'])(
    'may be called %s',
    async (name) => expect(await alone(name, COVER)).toBe(decodeURIComponent(name)),
  );

  it.each(['title_page.jpg', 'back-cover.jpg', 'Logo.png', 'map2.jpg'])('is refused when it is called %s', async (name) => {
    expect(await alone(name, COVER)).toBeNull();
  });

  it('may stand on a page with any name or title but that of the title page', async () => {
    expect(await alone('i1.jpg', COVER, '00_FrontMatter', '00_FrontMatter.xhtml')).toBe('i1.jpg');
    expect(await alone('i1.jpg', COVER, 'Contents')).toBe('i1.jpg');
    expect(await alone('i1.jpg', COVER, 'Title Page')).toBeNull();
    expect(await alone('i1.jpg', COVER, 'x', '02-title.xhtml')).toBeNull();
  });

  it('is judged by its name, whatever its label or a title picture on the same page', async () => {
    const files = { ...CHAPTERS, 'i1.jpg': [1400, 1400], 'title.jpg': COVER } satisfies Files;
    expect(await coverOf({ 'p1.xhtml': page('<img alt="Title" src="i1.jpg"/>'), ...files })).toBe('i1.jpg');
    // Both together leave no doubt.
    expect(await coverOf({ 'p1.xhtml': page('<img alt="Title page" src="tides_title.jpg"/>'), ...files, 'tides_title.jpg': COVER })).toBeNull();
    expect(await coverOf({ 'p1.xhtml': page(img('i1.jpg') + img('title.jpg')), ...files })).toBe('i1.jpg');
    expect(await coverOf({ 'p1.xhtml': page(img('i1.jpg') + img('i2.jpg')), ...files, 'i2.jpg': [1400, 1400] })).toBeNull();
  });

  it('may be followed by the title page in the same file', async () => {
    const both = page(`${img('i1.jpg')}<section epub:type="titlepage"><h1>The Tide</h1></section>`);
    expect(await coverOf({ 'p1.xhtml': both, ...CHAPTERS, 'i1.jpg': COVER })).toBe('i1.jpg');
  });

  it('may come after a table of contents', async () => {
    const files = { 'nav.xhtml': page(PROSE), 'p1.xhtml': page(img('i1.jpg')), 'p2.xhtml': page(PROSE + img('i1.jpg')), 'i1.jpg': '' };
    expect(await found(book(files, { navPath: 'nav.xhtml' }))).toEqual(['first-document: i1.jpg']);
    expect(await found(book(files))).toEqual([]);
  });

  it('may be square or as small as a marked cover, but not wide', async () => {
    expect(await alone('i1.jpg', [1400, 1400])).toBe('i1.jpg');
    expect(await alone('i1.jpg', [190, 285])).toBe('i1.jpg');
    expect(await alone('i1.jpg', [1600, 1200])).toBeNull();
    // Beside text or other pictures it still needs the shape of a cover.
    expect(await coverOf({ 'p1.xhtml': page(`${img('i1.jpg')}<p>${PROSE}</p>`), 'i1.jpg': [1400, 1400] })).toBeNull();
  });
});

describe('regression: only an image file the package names is taken at any size', () => {
  it.each<[string, [number, number]]>([['a mark', [120, 60]], ['a square mark', [100, 100]], ['a banner', [800, 120]]])(
    '%s in front of the cover on a declared page is passed over',
    async (_name, size) => {
      const files = { 'cover.xhtml': page(img('mark.png') + img('i1.jpg')), ...CHAPTERS, 'mark.png': size, 'i1.jpg': COVER };
      expect(await coverOf(files, { declared: 'cover.xhtml' })).toBe('i1.jpg');
      expect(await coverOf(files, { declared: 'mark.png' })).toBe('mark.png');
    },
  );

  it('a logo on a declared title page does not hide the cover on page one', async () => {
    const files = { 'p1.xhtml': page(img('cover.jpg')), 'title.xhtml': page(`<h1>The Tide Table</h1>${img('imp.png')}`), ...CHAPTERS, 'cover.jpg': COVER, 'imp.png': [220, 90] as [number, number] };
    expect(await coverOf(files, { declared: 'title.xhtml' })).toBe('cover.jpg');
  });
});

describe('regression: an SVG is taken only when no raster passes, and when it draws something', () => {
  const DATA = '<image width="600" height="900" xlink:href="data:image/jpeg;base64,WzYwMCw5MDBd"/>';
  const FLOURISH = drawing('<path d="M0 0h10v2z"/>');
  const LINK = '<image width="600" height="900" xlink:href="art.jpg"/>';

  it('on a page', async () => {
    const flourish = (rest: string) => ({ 'cover.xhtml': page(img('f.svg') + rest), ...CHAPTERS, 'f.svg': FLOURISH, 'i1.jpg': COVER });
    expect(await coverOf(flourish(img('i1.jpg')))).toBe('i1.jpg');
    expect(await coverOf(flourish(''))).toBe('f.svg');
    const placeholder = `<img alt="Cover" src="data:image/svg+xml;base64,PHN2Zy8+"/><noscript>${img('i1.jpg')}</noscript>`;
    expect(await coverOf({ 'cover.xhtml': page(placeholder), ...CHAPTERS, 'i1.jpg': COVER })).toBe('i1.jpg');
  });

  it.each<[string, string, string | null]>([
    ['a wrapper', `<title>Cover</title><defs><path d="M0 0h9"/></defs><g>${LINK}</g>`, 'art.jpg'],
    ['a wrapper saved by a drawing program', `<defs/><sodipodi:namedview xmlns:sodipodi="urn:x"/><g>${LINK}</g>`, 'art.jpg'],
    ['a wrapper with a switch', `<switch><foreignObject width="1" height="1"/><g>${LINK}</g></switch>`, 'art.jpg'],
    ['a picture drawn by reference', `<defs><image id="p" xlink:href="art.jpg"/></defs><use xlink:href="#p"/>`, 'art.jpg'],
    ['a sheet of paper behind the picture', `<rect width="100%" height="100%" fill="#fff"/>${LINK}`, 'art.jpg'],
    ['a drawing with a small picture in it', `<rect width="600" height="900"/><image width="80" height="120" xlink:href="art.jpg"/>`, 'cover.svg'],
    ['a painted cover with a seal scaled by a matrix', `<rect width="600" height="900"/><image width="1240" height="1240" transform="matrix(.06 0 0 .06 360 1080)" xlink:href="art.jpg"/>`, 'cover.svg'],
    ['a painted cover with a seal scaled with its group', `<rect width="600" height="900"/><g transform="scale(.1)"><image width="600" height="900" xlink:href="art.jpg"/></g>`, 'cover.svg'],
    ['a painted cover with a seal sized in percent', `<rect width="600" height="900"/><image width="12%" xlink:href="art.jpg"/>`, 'cover.svg'],
    ['a painted cover with a seal sized by a style', `<rect width="600" height="900"/><image style="width:90px;height:90px" xlink:href="art.jpg"/>`, 'cover.svg'],
    ['a painted cover with a seal of unknown size', `<rect width="600" height="900"/><image xlink:href="art.jpg"/>`, 'cover.svg'],
    ['a painted cover with a seal in a drawing of its own', `<rect width="600" height="900"/><svg width="60" viewBox="0 0 10 10"><image width="100%" xlink:href="art.jpg"/></svg>`, 'cover.svg'],
    ['a painted cover with a picture used as a pattern', `<rect width="600" height="900"/><pattern id="p"><image width="600" height="900" xlink:href="art.jpg"/></pattern>`, 'cover.svg'],
    ['a painted cover with a picture filling the drawing, scaled up', `<rect width="600" height="900"/><image width="6" height="9" transform="scale(100)" xlink:href="art.jpg"/>`, 'art.jpg'],
    ['a painted cover with a picture filling the drawing by its style', `<rect width="600" height="900"/><image style="width:100%" xlink:href="art.jpg"/>`, 'art.jpg'],
    ['an embedded picture', DATA, 'cover.svg'],
    ['a painting with drawn lettering', `${DATA}<path d="M50 700h500v50z"/>`, 'cover.svg'],
    ['a wrapper whose picture is missing', '<image xlink:href="gone.jpg"/>', null],
    ['a wrapper around another drawing', '<image xlink:href="other.svg"/>', null],
    ['a wrapper around itself', '<image xlink:href="cover.svg"/>', null],
  ])('declared: %s', async (_name, content, expected) => {
    const files = { ...CHAPTERS, 'other.svg': drawing('<rect/>'), 'cover.svg': drawing(content), ...(expected ? { 'art.jpg': COVER } : {}) };
    expect(await coverOf(files, { declared: 'cover.svg' })).toBe(expected);
  });

  it('a drawing listed in the spine is not mistaken for the logo inside it', async () => {
    const svg = drawing('<rect width="600" height="900"/><image width="80" height="60" xlink:href="art.jpg"/>');
    const b = book({ 'cover.svg': svg, 'c1.xhtml': page(PROSE), 'art.jpg': '' }, { spine: ['cover.svg', 'c1.xhtml'] });
    expect(await found(b)).toEqual(['cover-document: cover.svg']);
  });
});

describe('regression: textures are not covers', () => {
  const linked = (body: string, css: string, file = 'p1.xhtml') =>
    coverOf({ [file]: page(body, '<link rel="stylesheet" href="s.css"/>'), ...CHAPTERS, 's.css': css, 'paper.jpg': COVER });

  it.each([
    ['of the body, set for every page', 'body { background: url(paper.jpg) }'],
    ['of the root element', 'html { background: #fff url(paper.jpg) no-repeat }'],
    ['that repeats', 'body, div { background: #fff url(paper.jpg) repeat-y }'],
    ['told to repeat separately', 'div { background-image: url(paper.jpg); background-repeat: repeat }'],
  ])('a background %s', async (_name, css) => {
    expect(await linked('<div>&#160;</div>', css)).toBeNull();
    expect(await linked('<div></div>', css, 'cover.xhtml')).toBeNull();
  });

  it('while a background made for the one page counts, also on its body', async () => {
    expect(await linked('<div></div>', 'div { background: url(paper.jpg) no-repeat }')).toBe('paper.jpg');
    const own = page('', '<style>body { background: url(paper.jpg) no-repeat center }</style>');
    expect(await coverOf({ 'p1.xhtml': own, ...CHAPTERS, 'paper.jpg': COVER })).toBe('paper.jpg');
  });
});

describe('regression: a file named like a cover, and where the book shows it', () => {
  it('counts anywhere when it is the only one with an unmistakable name', async () => {
    const credit = { ...CHAPTERS, 'credit.xhtml': page(`<p>Cover design: Ada Merrow</p>${img('cover.jpg')}`), 'cover.jpg': COVER };
    expect(await coverOf(credit)).toBe('cover.jpg');
    // … after the picture that opens the book.
    expect(await coverOf({ 'p1.xhtml': page(img('i1.jpg')), ...credit, 'i1.jpg': COVER })).toBe('i1.jpg');
    expect(await coverOf({ 'p1.xhtml': page(img('i1.jpg')), ...CHAPTERS, 'i1.jpg': COVER, 'cover.jpg': COVER })).toBe('cover.jpg');
  });

  it.each(['album_cover.jpg', 'cover_letter_1.jpg'])('%s among the prose of the first chapter is an illustration', async (name) => {
    const files = { 'c1.xhtml': page(`${PROSE}${img(name)}${PROSE}`), [name]: [600, 780] as [number, number] };
    expect(await coverOf({ ...CHAPTERS, ...files })).toBeNull();
    expect(await coverOf({ ...CHAPTERS, [name]: [600, 780] })).toBe(name);
  });

  it.each(['discovery.jpg', 'FrontMatter1.jpg', 'quarta_di_copertina.jpg', 'cover_4.jpg', 'chapter2_cover.jpg', 'Cover_Hinterseite.jpg', 'omslag_achter.jpg', 'okladka_tyl.jpg', 'couverture_arrière.jpg', 'обложка_зад.jpg'])('%s is not named like a cover', async (name) => {
    expect(await coverOf({ ...CHAPTERS, [name]: COVER, 'x1.jpg': COVER, 'x2.jpg': COVER })).toBeNull();
  });

  it('the number of a volume does not count as that of a side', async () => {
    expect(await coverOf({ ...CHAPTERS, 'tides_vol_2_cover.jpg': COVER, 'x1.jpg': COVER })).toBe('tides_vol_2_cover.jpg');
  });

  it('the manifest id speaks for a file as well as its name', async () => {
    const b = book({ ...CHAPTERS, 'x1.jpg': '', 'x2.jpg': '' }, {}, { 'x2.jpg': 'cover-image' });
    expect(await found(b)).toEqual(['named-image: x2.jpg']);
  });

  it('an ISBN is a cover name only when it is that of the book', async () => {
    const isbn = '9780000000002.jpg';
    const advert = { 'p1.xhtml': page('<h1>The Tide Table</h1>'), 'p2.xhtml': page(`<p>Also available</p>${img(isbn)}`), ...CHAPTERS, [isbn]: COVER };
    expect(await coverOf(advert, { identifier: 'urn:isbn:978-0-00-000001-9' })).toBeNull();
    const leftovers = { ...CHAPTERS, 'x1.jpg': COVER, [isbn]: COVER };
    expect(await coverOf(leftovers)).toBeNull();
    expect(await coverOf(leftovers, { identifier: 'urn:isbn:978-0-00-000000-2' })).toBe(isbn);
    // Covers of other books are left over, and a preview does not read the whole book.
    const others = { 'cover_9780000000019.jpg': COVER, 'cover_9780000000026.jpg': COVER };
    const options = { identifier: '9780000000002', unreadable: ['c5.xhtml'] };
    expect(await coverOf({ ...CHAPTERS, ...others, [isbn]: COVER }, options)).toBe(isbn);
    expect(await coverOf({ ...CHAPTERS, ...others, '9780000000002.MAIN.jpg': COVER }, options)).toBe('9780000000002.MAIN.jpg');
    const adverts = { 'c5.xhtml': page(PROSE + Object.keys(others).map((name) => img(name)).join('')), 'c4.xhtml': page(PROSE + img('cover.jpg')) };
    expect(await coverOf({ ...CHAPTERS, ...others, ...adverts, 'cover.jpg': COVER })).toBe('cover.jpg');
    // Not every such file is the cover: this one is a barcode.
    expect(await coverOf({ ...CHAPTERS, 'cover.jpg': [900, 900], [isbn]: [400, 200] }, options)).toBe('cover.jpg');
  });

  it.each(['The_Map_Maker_cover.jpg', 'Table_of_Kings_cover.jpg', 'inside_out_cover.jpg', 'maps_cover.jpg', 'cover_v2.jpg', 'cover 2nd edition.jpg', 'cover_2nd_ed.jpg', 'cover 8.5x11.jpg', 'Cover 5.5x8.5.jpg'])(
    '%s is found without a page',
    async (name) => expect(await coverOf({ ...CHAPTERS, [name]: COVER })).toBe(name),
  );
});

describe('regression: hostile sizes take linear time', () => {
  it('looks at a limited number of pictures on a page', async () => {
    const names = Array.from({ length: 400 }, (_, i) => `i${i}.jpg`);
    const files = { 'cover.xhtml': page(names.map((name) => img(name)).join('')), ...Object.fromEntries(names.map((name) => [name, ''])) };
    expect((await found(book(files))).length).toBeLessThanOrEqual(50);
  });

  const pictures = (count: number, name: (i: number) => string) => Object.fromEntries(Array.from({ length: count }, (_, i) => [name(i), '']));

  it.each<[string, Record<string, string>]>([
    ['thousands of images named with one repeated word', { ...pictures(5000, (i) => `${'na_'.repeat(90)}${i}.jpg`), ...CHAPTERS }],
    ['many such pages', { ...Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`p${i}.xhtml`, page('.jpg '.repeat(19_000))])), ...pictures(3000, (i) => `${'y'.repeat(i % 200)}${i}.jpg`), 'jacket.jpg': '' }],
    ['a page of image extensions and names of many lengths', { 'p1.xhtml': page('.jpg '.repeat(400_000)), ...pictures(3000, (i) => `${'y'.repeat(i % 200)}${i}.jpg`), ...CHAPTERS }],
  ])('%s', async (_name, files) => {
    const started = performance.now();
    expect(await found(book(files))).toEqual([]);
    expect(await guessed(book(files))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(4000);
  });
});

describe('regression: a search through the whole book parses only the pages that need it', () => {
  const chapters = (body: string) => Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`ch${i}.xhtml`, page(`<p>${body}</p>`)]));
  const unusedIn = async (files: Record<string, string>) => describeAll(await search(book(files)).unused());

  it('reads the common entities without the HTML parser', async () => {
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    try {
      const files = { ...chapters('Fish &amp; chips&#160;&#x2014; &quot;to go&quot; & back.'), 'plate.jpg': '' };
      expect(await unusedIn(files)).toEqual(['unreferenced: plate.jpg']);
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it.each([
    ['a &amp; b.jpg', 'a%20&amp;%20b.jpg'],
    ['a & b.jpg', 'a & b.jpg'],
    ['plate.jpg', 'plate&#46;jpg'],
    ['plate.jpg', 'plate&#x2E;JPG'],
    ['plate.jpg', 'plate&period;jpg'],
    ['caf\u00e9.jpg', 'caf&eacute;.jpg'],
    ['caf\u00e9.jpg', 'cafe\u0301.jpg'],
    ['\u20ac.jpg', '&#128;.jpg'],
    ['a\u00a9.jpg', 'a&copy.jpg'],
  ])('finds %s written as %s', async (name, written) => {
    const file = name.replace('&amp;', '&');
    const files = { ...chapters('Plain.'), 'ch30.xhtml': page(`<img src="${written}"/>`), [file]: '' };
    expect(await unusedIn(files)).toEqual([]);
  });

  it('finds a picture whose name has no image extension', async () => {
    const b = book({ ...chapters('Plain.'), 'ch30.xhtml': page('<img src="Plate-7"/>'), 'plate-7': '', 'plate-8': '' });
    for (const entry of b.index.model.manifest) if (entry.href.startsWith('plate')) entry.mediaType = 'image/jpeg';
    expect(describeAll(await search(b).unused())).toEqual(['unreferenced: plate-8']);
  });
});

describe('regression: names of the reading order are read when a page asks for them', () => {
  it('opens a book of many chapters without looking at each of them', async () => {
    const b = book(Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`ch${i}.xhtml`, page(PROSE)])));
    const find = vi.spyOn(b.index, 'find');
    expect(await search(b).openingCover()).toEqual([]);
    expect(find.mock.calls.length).toBeLessThan(10);
  });

  it('reads the name of a file once for all stages', async () => {
    const files = { ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`ch${i}.xhtml`, page(PROSE)])), 'plate.jpg': '' };
    const b = book(files);
    const find = vi.spyOn(b.index, 'find');
    await found(b);
    // Once for the text and once for the page of each leading document, besides its name.
    expect(find.mock.calls.filter(([path]) => path === 'ch0.xhtml').length).toBeLessThanOrEqual(3);
  });
});

describe('CoverSearch', () => {
  it('opens no more documents than each stage needs, and none twice', async () => {
    const b = book(
      { 'one.xhtml': page('<img src="i.png"/>'), 'two.xhtml': page('<img src="j.png"/>'), 'i.png': '', 'j.png': '' },
      { guide: [{ type: 'cover', href: 'two.xhtml' }] },
    );
    const s = search(b);
    expect(await s.declared()).toEqual([]);
    expect(b.reads).toEqual([]);
    expect(await s.referenced()).toEqual([{ href: 'j.png', mediaType: 'image/png', reason: 'guide', evidence: 'marked', via: 'two.xhtml' }]);
    expect(b.reads).toEqual(['two.xhtml']);
    expect(await s.openingCover()).toEqual([]);
    expect(b.reads).toEqual(['two.xhtml', 'one.xhtml']);
    expect(describeAll(await s.conventional())).toEqual(['first-document: i.png']);
    expect(await s.coverPages()).toEqual([]);
    expect(await s.likelyNames()).toEqual([]);
    expect(await s.behindText()).toEqual([]);
    expect(await s.unused()).toEqual([]);
    expect(b.reads).toEqual(['two.xhtml', 'one.xhtml']);
  });

  it('lists <img> and SVG <image> in document order, resolved against the document', async () => {
    const b = book({
      'Text/cover.xhtml': page(`<img src="../img/a.jpg"/>
        <svg xmlns="http://www.w3.org/2000/svg"><image xlink:href="b.png"/></svg>
        <img src="https://example.com/c.png"/><img src="../img/a.jpg"/>`),
    });
    expect((await search(b).openingCover()).map((c) => c.href)).toEqual(['img/a.jpg', 'Text/b.png']);
  });

  it('C4: a meta cover naming a file by href resolves through the manifest', async () => {
    const index = new PackageIndex(
      model({
        manifest: [{ id: 'img1', href: 'images/c%20v.jpg', mediaType: 'image/jpeg', properties: [] }],
        metaCover: 'images/c v.jpg',
      }),
    );
    const out = await new CoverSearch(index, { readText: async () => undefined }).declared();
    expect(out).toEqual([{ href: 'images/c%20v.jpg', mediaType: 'image/jpeg', reason: 'meta-cover', evidence: 'declared' }]);
  });

  describe('regression: declarations that almost follow the standard', () => {
    it('takes the word of the manifest for a file without an extension', async () => {
      const manifest = [{ id: 'c', href: 'images/front', mediaType: 'image/jpeg', properties: ['cover-image'] }];
      expect(await found(book({}, { manifest }))).toEqual(['cover-image-property: images/front']);
    });

    it('matches a meta cover whose id differs in case', async () => {
      expect(await found(book({ 'a.jpg': '' }, { metaCover: 'Cover-Img' }, { 'a.jpg': 'cover-img' }))).toEqual(['meta-cover: a.jpg']);
    });

    it('reads vendor guide types, but not a guide entry for the back cover', async () => {
      const files = { 'a.jpg': '', 'b.jpg': '' };
      const guide = [
        { type: 'other.back-cover', href: 'b.jpg' },
        { type: 'other.ms-coverimage-standard', href: 'a.jpg' },
      ];
      expect(await found(book(files, { guide }))).toEqual(['guide: a.jpg']);
    });

    it.each(['application/octet-stream', 'application/xhtml+xml', 'image/jpg', ''])(
      'treats a .jpg declared as "%s" as an image',
      async (mediaType) => {
        const manifest = [{ id: 'c', href: 'c.jpg', mediaType, properties: ['cover-image'] }];
        const out = await new CoverSearch(new PackageIndex(model({ manifest })), { readText: async () => undefined }).declared();
        expect(out).toMatchObject([{ href: 'c.jpg', mediaType: 'image/jpeg', evidence: 'declared' }]);
      },
    );
  });

  describe('regression: a cover shown by something other than <img src>', () => {
    it.each([
      ['an inline CSS background', page(`<div style="height:100%; background:#fff url('a.jpg') no-repeat"></div>`)],
      ['a <style> background', page('<div class="full"></div>', '<style>.full{background-image:url(a.jpg)} .gone{background:url(b.jpg)}</style>')],
      ['a linked stylesheet', page('<div class="full"></div>', '<link rel="stylesheet" href="s.css"/>')],
      ['<object>', page('<object data="a.jpg" type="image/jpeg"></object>')],
      ['<picture> without a fallback', page('<picture><source srcset="b-small.jpg 300w, a.jpg 1200w"/></picture>')],
      ['SVG <image>', page('<svg xmlns="http://www.w3.org/2000/svg"><image xlink:href="a.jpg"/></svg>')],
      ['an SVG file', page('<img src="w.svg"/>')],
    ])('finds it in %s', async (_name, first) => {
      const b = book({
        'p1.xhtml': first,
        'p2.xhtml': page(PROSE),
        'a.jpg': '',
        's.css': '.full { background: url("a.jpg") }',
        'w.svg': '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="a.jpg"/></svg>',
      });
      expect((await found(b))[0]).toBe('first-document: a.jpg');
    });

    it('keeps an SVG that is drawn rather than wrapped', async () => {
      const b = book({ 'cover.svg': '<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9"/></svg>' });
      expect(await found(b)).toEqual(['named-image: cover.svg']);
    });

    it('carries a data: URI along instead of a path', async () => {
      const b = book({ 'cover.xhtml': page('<img src="data:image/png;base64,AAAA"/>') });
      const [first] = await search(b).openingCover();
      expect(first).toMatchObject({ reason: 'cover-document', mediaType: 'image/png', data: 'data:image/png;base64,AAAA' });
    });
  });

  describe('regression: names decide which images are considered', () => {
    it.each(['Cover', 'cover-image', 'bookcover', 'FrontCover_large', 'couverture', 'Okładka', 'обложка', '封面', '표지'])(
      '"%s" is a cover',
      async (name) => {
        const file = `${name}.jpg`;
        expect(await found(book({ 'p1.xhtml': page(PROSE), [file]: '' }))).toEqual([`named-image: ${file}`]);
      },
    );

    it.each([
      'jacket', 'capa', 'fc', // Perhaps, but as likely a picture of one.
      'BackCover', 'cover_back', 'cover2', 'inside-cover', 'logo', 'title', 'discovery', 'recovered', 'contracapa', 'author_photo', '封底',
    ])('"%s" is not', async (name) => {
      expect(await found(book({ 'p1.xhtml': page(PROSE), [`${name}.jpg`]: '' }))).toEqual([]);
    });

    it('reads nothing into the letters of an embedded picture', async () => {
      const b = book({ 'p1.xhtml': page('<img src="data:image/png;base64,AAAA/map"/>') });
      expect(await found(b)).toEqual(['first-document: p1.xhtml']);
    });

    it('puts the picture labelled as the cover ahead of others on the page', async () => {
      const b = book({ 'cover.xhtml': page('<img src="logo.png"/><img src="a.jpg"/><img src="b.jpg" alt="Front cover"/>') });
      expect(await found(b)).toEqual(['cover-document: b.jpg', 'cover-document: a.jpg']);
    });
  });

  describe('regression: the picture on the first page', () => {
    it('counts when the page shows it before the text', async () => {
      const b = book({ 'p1.xhtml': page(`<img src="a.jpg"/><p>${PROSE}</p>`), 'a.jpg': '' });
      expect(await found(b)).toEqual(['first-document: a.jpg']);
    });

    it.each([
      ['in the middle of a page of text', `<p>${PROSE}</p><img src="a.jpg"/><p>${PROSE}</p>`],
      ['below a few lines', '<h2>About the author</h2><p>Ada Merrow was born by the sea and never left it.</p><img src="a.jpg"/>'],
    ])('does not count %s', async (_name, body) => {
      expect(await found(book({ 'p1.xhtml': page(body), 'a.jpg': '' }))).toEqual([]);
      // … unless the page is the cover page and has little else on it.
      const cover = await found(book({ 'cover.xhtml': page(body), 'a.jpg': '' }));
      expect(cover).toEqual(body.length < 300 ? ['cover-document: a.jpg'] : []);
    });

    it('is looked for behind blank pages', async () => {
      const b = book({ 'p1.xhtml': page(''), 'p2.xhtml': page('<img src="a.jpg"/>'), 'a.jpg': '' });
      expect(await found(b)).toEqual(['first-document: a.jpg']);
    });

    it('does not count when the page says it is the title page', async () => {
      const b = book({ 'p1.xhtml': page('<section epub:type="titlepage"><img src="a.jpg"/></section>'), 'a.jpg': '' });
      expect(await found(b)).toEqual([]);
    });
  });
});

describe('CoverSearch.likelyNames, behindText and unused', () => {
  const chapters = { 'c1.xhtml': page(PROSE), 'c2.xhtml': page(PROSE), 'c3.xhtml': page(PROSE), 'c4.xhtml': page(PROSE) };

  it('offers a suggestive name unless the book only shows it deep inside', async () => {
    const image = 'lantern_cover_final.jpg';
    expect(await guessed(book({ ...chapters, [image]: '' }))).toEqual([`likely-name: ${image}`]);
    const advert = { ...chapters, 'c4.xhtml': page(`<p>Also available</p><img src="${image}"/>`), [image]: '' };
    expect(await guessed(book(advert))).toEqual([]);
  });

  it('counts pictures listed in the spine as used, without reading them as text', async () => {
    const b = book({ ...chapters, 'a.jpg': '' }, { spine: [...Object.keys(chapters), 'a.jpg'] });
    expect(await guessed(b)).toEqual([]);
    expect(b.reads).not.toContain('a.jpg');
  });

  it('looks at where an image with a doubtful name is used', async () => {
    // Shown by a file outside the reading order, it may still be the cover …
    expect(await guessed(book({ ...chapters, 'fc.jpg': '', 's.css': 'hr { background: url(fc.jpg) }' }))).toEqual(['likely-name: fc.jpg']);
    // … but not when a page of the text shows it.
    expect(await guessed(book({ ...chapters, 'c4.xhtml': page(`${PROSE}<img src="fc.jpg"/>`), 'fc.jpg': '' }))).toEqual([]);
  });

  it('trusts only the one file named like a cover when the book could not be read in full', async () => {
    const files = { 'c1.xhtml': page(PROSE), 'c2.xhtml': '', 'c3.xhtml': '', 'a.jpg': '', 'lantern_cover_final.jpg': '' };
    expect(await guessed(book(files))).toEqual(['likely-name: lantern_cover_final.jpg']);
    expect(await guessed(book({ ...files, 'lantern_cover_old.jpg': '' }))).toEqual([]);
    expect(await found(book(files))).toEqual([]);
    expect(await found(book({ ...files, '9780000000002_cover.jpg': '' }))).toEqual(['named-image: 9780000000002_cover.jpg']);
    expect(await found(book({ ...files, '9780000000002_cover.jpg': '', '9780000000019_cover.jpg': '' }))).toEqual([]);
    expect(await found(book({ ...files, 'cover1.jpg': '' }))).toEqual([]);
  });

  it('takes a file with a doubtful name only when no other such file could be the cover', async () => {
    expect(await coverOf({ ...chapters, 'cubierta.jpg': COVER })).toBe('cubierta.jpg');
    expect(await coverOf({ ...chapters, 'cubierta.jpg': COVER, 'portada.jpg': COVER })).toBeNull();
    expect(await coverOf({ ...chapters, 'tide_cvt.jpg': [90, 135], 'tide_cvi.jpg': COVER })).toBe('tide_cvi.jpg');
  });
});

describe('chooseCover', () => {
  const candidate = (href: string, evidence: CoverCandidate['evidence'] = 'inferred'): CoverCandidate => ({
    href,
    mediaType: 'image/png',
    reason: 'meta-cover',
    evidence,
  });
  const blob = new Blob([new Uint8Array([1])]);
  /** Choose among candidates given as [evidence, width, height], named by position. */
  const choose = (list: Array<[CoverCandidate['evidence'], number, number]>, held?: CoverPick) => {
    const sizes = list.map(([, width, height]) => ({ width, height }));
    return chooseCover(list.map(([evidence], i) => candidate(`${i}.png`, evidence)), async () => blob, async () => sizes.shift()!, held);
  };

  it.each<[CoverCandidate['evidence'], number, number, 'taken' | 'provisional' | 'refused']>([
    ['declared', 800, 300, 'taken'],
    ['declared', 100, 150, 'provisional'],
    ['declared', 100, 40, 'refused'],
    ['marked', 1000, 1000, 'taken'],
    ['marked', 1400, 1000, 'provisional'],
    ['marked', 140, 210, 'refused'],
    ['opening', 190, 285, 'taken'],
    ['opening', 1400, 1000, 'refused'],
    ['inferred', 600, 900, 'taken'],
    ['inferred', 190, 285, 'refused'],
    ['inferred', 1000, 1000, 'refused'],
    ['guessed', 600, 900, 'taken'],
    ['guessed', 1000, 1000, 'refused'],
  ])('an image that is %s, %ix%i, is %s', async (evidence, width, height, expected) => {
    const { pick } = await choose([[evidence, width, height]]);
    expect(pick ? (pick.provisional ? 'provisional' : 'taken') : 'refused').toBe(expected);
  });

  it('rejects missing, undecodable, implausible and unverifiable candidates in turn', async () => {
    const choice = await chooseCover(
      [candidate('missing.png'), candidate('bad.png'), candidate('ok.png')],
      async (c) => (c.href === 'missing.png' ? undefined : blob),
      async () => 'unknown',
    );
    expect(choice.pick).toBeUndefined();
    expect(choice.rejected.map((r) => r.why)).toEqual(['missing', 'unverifiable', 'unverifiable']);

    // Probed in order: corrupt bytes, a logo strip, a real cover.
    const sizes: Array<'undecodable' | { width: number; height: number }> = [
      'undecodable',
      { width: 400, height: 100 },
      { width: 300, height: 450 },
    ];
    const sized = await chooseCover(
      [candidate('bad.png'), candidate('logo.png'), candidate('ok.png')],
      async () => blob,
      async () => sizes.shift() ?? 'undecodable',
    );
    expect(sized.rejected.map((r) => [r.candidate.href, r.why])).toEqual([
      ['bad.png', 'undecodable'],
      ['logo.png', 'implausible-size'],
    ]);
    expect(sized.pick).toMatchObject({ candidate: { href: 'ok.png' }, width: 300, height: 450 });
  });

  it('decodes a data: URI without touching the archive', async () => {
    const read = async () => {
      throw new Error('not in the archive');
    };
    const withData = { ...candidate('p.xhtml', 'marked'), data: 'data:image/png;base64,AQID' };
    const choice = await chooseCover([withData], read, async () => ({ width: 300, height: 450 }));
    expect(choice.pick?.blob).toMatchObject({ size: 3, type: 'image/png' });
  });

  describe('regression: a declared thumbnail gives way only to an image also said to be the cover', () => {
    it.each<[string, Array<[CoverCandidate['evidence'], number, number]>, string]>([
      ['the same shape on a cover page', [['declared', 100, 150], ['marked', 1000, 1500]], '1.png'],
      ['not another shape on a cover page', [['declared', 100, 150], ['marked', 1000, 1250]], '0.png'],
      ['not the same shape on the first page', [['declared', 100, 150], ['opening', 1000, 1500]], '0.png'],
      ['not the same shape under a telling name', [['declared', 100, 150], ['inferred', 1000, 1500]], '0.png'],
      ['a wide picture on a cover page gives way to any other there', [['marked', 800, 350], ['marked', 660, 1000]], '1.png'],
    ])('%s', async (_name, list, expected) => {
      expect((await choose(list)).pick?.candidate.href).toBe(expected);
    });

    it('also across lists', async () => {
      const { pick: held } = await choose([['declared', 100, 150]]);
      expect((await choose([], held)).pick).toBe(held);
      expect((await choose([['marked', 1000, 1500]], held)).pick).toMatchObject({ width: 1000 });
    });
  });

  describe('regression: a guessed image is only the cover when no other could be', () => {
    it('takes one, and refuses to guess between two', async () => {
      expect((await choose([['guessed', 600, 900], ['guessed', 40, 40]])).pick?.width).toBe(600);
      const two = await choose([['guessed', 600, 900], ['guessed', 700, 1000]]);
      expect(two.pick).toBeUndefined();
      expect(two.rejected.map((r) => r.why)).toEqual(['ambiguous']);
    });
  });
});

describe('regression: Chinese names say what a picture is', () => {
  const PICTURE: [number, number] = [800, 1200];
  const firstPage = (image: string) =>
    coverOf({ 'p1.xhtml': page(`<img src="${encodeURIComponent(image)}"/>`), ...CHAPTERS, [image]: PICTURE });

  it.each(['后封面.jpg', '後封面.jpg', '封底.jpg', '封四.jpg', '书脊.jpg', '書背.jpg', '内封面.jpg', '書名頁.jpg', '版权页.jpg', '公众号二维码.jpg'])(
    '%s, alone on the first page, is not the cover',
    async (image) => expect(await firstPage(image)).toBeNull(),
  );

  it.each(['封面.jpg', '封面图.jpg', '書封.jpg', '书皮.jpg', '封一.jpg'])('%s is the cover, though no page shows it and there is another', async (image) => {
    expect(await coverOf({ ...CHAPTERS, 'a.jpg': PICTURE, 'b.jpg': PICTURE, [image]: PICTURE })).toBe(image);
  });

  it('a subject in the title is not that of the picture', async () => {
    for (const image of ['中国地图集封面.jpg', '扉页的故事封面.jpg', '中國地圖集 封面.jpg']) {
      expect(await coverOf({ ...CHAPTERS, 'a.jpg': PICTURE, 'b.jpg': PICTURE, [image]: PICTURE })).toBe(image);
    }
  });

  it('the cover of a chapter, or of another book shown at the end, is not that of the book', async () => {
    const shown = (image: string) =>
      coverOf({ ...CHAPTERS, 'z.xhtml': page(`<p>${PROSE}</p><img src="${image}"/>`), [image]: PICTURE });
    expect(await shown('第三章封面.jpg')).toBeNull();
    expect(await shown('许三观卖血记封面.jpg')).toBeNull();
    expect(await shown('封面.jpg')).toBe('封面.jpg');
  });
});
