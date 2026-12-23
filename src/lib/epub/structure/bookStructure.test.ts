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
