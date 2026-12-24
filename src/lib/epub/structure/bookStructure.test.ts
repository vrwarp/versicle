/**
 * End-to-end over the pure resolvers with the malformed-EPUB corpus: every
 * fixture in `@test/harness/epubFixtures` must produce exactly its expected
 * TOC (hrefs, labels, greyed entries) and cover.
 */
import { describe, it, expect } from 'vitest';
import {
  MALFORMED_EPUB_FIXTURES,
  fixtureArchive,
  flattenToc,
  makePng,
  probePngHeader,
} from '@test/harness/epubFixtures';
import { readBookStructure, resolveStructureCover, resolveStructureToc } from './bookStructure';
import { headingOfTitle } from './headings';
import { repairTocLabels } from './tocLabels';

describe.each(MALFORMED_EPUB_FIXTURES.map((f) => [f.name, f] as const))('fixture %s', (_name, fixture) => {
  it(`resolves the TOC (${fixture.covers.filter((c) => c.startsWith('T')).join(', ')})`, async () => {
    const structure = await readBookStructure(fixtureArchive(fixture), fixture.opfPath);
    expect(structure).not.toBeNull();
    const choice = resolveStructureToc(structure!);
    expect(choice.source).toBe(fixture.expected.tocSource);
    // What the publisher's files cannot say is read off the chapters.
    const headings = new Map(Object.entries(fixture.expected.chapterTitles ?? {}).map(([href, title]) => [href, headingOfTitle(title)]));
    expect(flattenToc(repairTocLabels(choice.toc, [], headings))).toEqual(fixture.expected.toc);
  });

  it(`finds the cover (${fixture.covers.filter((c) => c.startsWith('C')).join(', ')})`, async () => {
    const archive = fixtureArchive(fixture);
    const structure = await readBookStructure(archive, fixture.opfPath);
    const result = await resolveStructureCover(structure!, archive, probePngHeader);
    expect(result.pick?.candidate.href ?? null).toBe(fixture.expected.cover);
    if (fixture.expected.cover) expect(result.pick?.blob.size).toBeGreaterThan(0);
  });
});

describe('cover validation details', () => {
  const byName = (name: string) => MALFORMED_EPUB_FIXTURES.find((f) => f.name === name)!;

  it('C7: rejects a corrupt declared cover and passes over a logo for the named image', async () => {
    const fixture = byName('cover-meta-href-corrupt');
    const archive = fixtureArchive(fixture);
    const result = await resolveStructureCover((await readBookStructure(archive, fixture.opfPath))!, archive, probePngHeader);
    expect(result.rejected.map((r) => [r.candidate.href, r.why])).toEqual([['Images/broken.jpg', 'undecodable']]);
    expect(result.pick?.candidate.reason).toBe('likely-name');
    // The logo says what it is: it is never even read.
    expect(archive.reads).not.toContain('OEBPS/Images/logo.png');
  });

  it('C1: the cover page wins over decoy logo and social icons', async () => {
    const fixture = byName('nav-subfolder-undeclared-cover');
    const archive = fixtureArchive(fixture);
    const result = await resolveStructureCover((await readBookStructure(archive, fixture.opfPath))!, archive, probePngHeader);
    expect(result.pick?.candidate).toMatchObject({ reason: 'cover-document', via: 'Text/cover.xhtml' });
    expect(result.candidates.map((c) => c.href)).toEqual(['Images/img-0001.png']);
  });

  it('without a platform decoder, trusts declared/cover-named candidates only', async () => {
    const fixture = byName('nav-subfolder-undeclared-cover');
    const archive = fixtureArchive(fixture);
    const result = await resolveStructureCover(
      (await readBookStructure(archive, fixture.opfPath))!,
      archive,
      async () => 'unknown',
    );
    expect(result.pick?.candidate.href).toBe('Images/img-0001.png');
  });

  it('opens no documents when the package declares a usable cover', async () => {
    const fixture = byName('href-variants');
    const archive = fixtureArchive(fixture);
    const structure = (await readBookStructure(archive, fixture.opfPath))!;
    archive.reads.length = 0;
    await resolveStructureCover(structure, archive, probePngHeader);
    expect(archive.reads).toEqual(['OEBPS/Images/cover%20art.png']);
  });

  it('reads each document once, however many passes look at it', async () => {
    const fixture = byName('no-cover-lookalikes');
    const archive = fixtureArchive(fixture);
    const structure = (await readBookStructure(archive, fixture.opfPath))!;
    archive.reads.length = 0;
    await resolveStructureCover(structure, archive, probePngHeader);
    expect(archive.reads).toEqual([...new Set(archive.reads)]);
  });

  describe('regression: a declared thumbnail hides the full-size cover', () => {
    it('is replaced by the full-size art, and kept when there is none', async () => {
      const fixture = byName('cover-thumbnail-css-page');
      const archive = fixtureArchive(fixture);
      const found = await resolveStructureCover((await readBookStructure(archive, fixture.opfPath))!, archive, probePngHeader);
      expect(found.pick).toMatchObject({ width: 300, height: 450, candidate: { via: 'Text/opening.xhtml' } });

      const { ['OEBPS/Images/p-0001.png']: _art, ...files } = fixture.files;
      const bare = fixtureArchive({ ...fixture, files });
      const kept = await resolveStructureCover((await readBookStructure(bare, fixture.opfPath))!, bare, probePngHeader);
      expect(kept.pick?.candidate.href).toBe('Images/s-0001.png');
    });
  });

  describe('regression: a wide picture on a page called the cover', () => {
    const page = (image: string, text = '') => `<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="${image}" alt=""/><p>${text}</p></body></html>`;
    const PROSE = 'The harbor kept its own hours, and nobody remarked on it. '.repeat(40);
    /** A book of these pages (null for one that cannot be read) and images (by size), with `cover` for the page its guide calls the cover. */
    const coverOf = async (pages: Record<string, string | null>, images: Record<string, [number, number]>, cover?: string) => {
      const items = [
        ...Object.keys(pages).map((href, i) => `<item id="p${i}" href="${href}" media-type="application/xhtml+xml"/>`),
        ...Object.keys(images).map((href, i) => `<item id="i${i}" href="${href}" media-type="image/png"/>`),
      ].join('');
      const spine = Object.keys(pages).map((_, i) => `<itemref idref="p${i}"/>`).join('');
      const guide = cover ? `<guide><reference type="cover" title="Cover" href="${cover}"/></guide>` : '';
      const opf = `<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Tide</dc:title></metadata><manifest>${items}</manifest><spine>${spine}</spine>${guide}</package>`;
      const readable = Object.entries(pages).filter((entry): entry is [string, string] => entry[1] !== null);
      const files = { 'book.opf': opf, ...Object.fromEntries(readable), ...Object.fromEntries(Object.entries(images).map(([href, [w, h]]) => [href, makePng(w, h)])) };
      const archive = fixtureArchive({ ...byName('href-variants'), opfPath: 'book.opf', files });
      const { pick } = await resolveStructureCover((await readBookStructure(archive, 'book.opf'))!, archive, probePngHeader);
      return pick?.candidate.href;
    };
    const chapter = { 'ch1.xhtml': page('map.png', PROSE) };
    const map: Record<string, [number, number]> = { 'map.png': [600, 400] };

    it.each(['i1.png', 'cover.png'])('title art under the name does not hide the cover %s before it', async (art) => {
      const pages = { 'p1.xhtml': page(art), 'title.xhtml': page('t.png', 'Ada Marsh'), ...chapter };
      expect(await coverOf(pages, { [art]: [400, 600], 't.png': [800, 400], ...map }, 'title.xhtml')).toBe(art);
    });

    it('an opened-out jacket gives way to a file named as the cover, and is kept without one', async () => {
      const pages = { 'cover.xhtml': page('jacket-scan.png'), ...chapter };
      expect(await coverOf(pages, { 'jacket-scan.png': [880, 600], 'cover.png': [400, 600], ...map })).toBe('cover.png');
      expect(await coverOf(pages, { 'jacket-scan.png': [880, 600], ...map })).toBe('jacket-scan.png');
      // Nor does the cover of another edition, on a page at the back.
      const edition = { ...pages, 'ch2.xhtml': page('map.png', PROSE), 'original-cover.xhtml': page('p9.png') };
      expect(await coverOf(edition, { 'jacket-scan.png': [880, 600], 'p9.png': [400, 600], ...map })).toBe('jacket-scan.png');
      // A portrait nobody calls the cover, such as the author's, does not replace it.
      expect(await coverOf(pages, { 'jacket-scan.png': [880, 600], 'p7.png': [400, 600], ...map })).toBe('jacket-scan.png');
      // Part of a cover's name will do.
      expect(await coverOf(pages, { 'jacket-scan.png': [880, 600], 'TheTide_cover.png': [400, 600], ...map })).toBe('TheTide_cover.png');
      // Unless some of the book cannot be read: that may be where another book is advertised.
      expect(await coverOf({ ...pages, 'ads.xhtml': null }, { 'jacket-scan.png': [880, 600], 'TheDunes_cover.png': [400, 600], ...map })).toBe('jacket-scan.png');
    });

    it('the portrait that opens the book comes before a wide file named as the cover, and before art on a page called one', async () => {
      const opening = { 'p1.xhtml': page('i1.png'), ...chapter };
      expect(await coverOf(opening, { 'i1.png': [400, 600], 'cover.png': [880, 600], ...map })).toBe('i1.png');
      const titled = { 'p1.xhtml': page('i1.png'), 'p2.xhtml': page('i2.png', 'The Tide'), ...chapter };
      expect(await coverOf(titled, { 'i1.png': [400, 600], 'i2.png': [800, 400], ...map }, 'p2.xhtml')).toBe('i1.png');
    });
  });

  it('skips nav/NCX reads when only the cover is wanted', async () => {
    const fixture = byName('nav-subfolder-undeclared-cover');
    const archive = fixtureArchive(fixture);
    const structure = await readBookStructure(archive, fixture.opfPath, { toc: false });
    expect(structure?.nav).toBeNull();
    expect(archive.reads).toEqual(['OEBPS/content.opf']);
  });

  it('returns null for a missing OPF', async () => {
    const fixture = byName('href-variants');
    expect(await readBookStructure(fixtureArchive(fixture), 'nope.opf')).toBeNull();
  });
});
