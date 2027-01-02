/**
 * One entry point over the structure resolvers for callers that hold the
 * whole archive (local import, reprocess, the cover backfill) or a ranged
 * view of it (the Drive preview): read the OPF (+ nav/NCX), then resolve the
 * TOC and/or the cover. Archive access goes through a tiny port so this
 * module never imports jszip or epub.js (they ride lazy chunks).
 */
import type { NavigationItem } from '~types/book';
import { CoverSearch, chooseCover, type CoverCandidate, type CoverChoice, type ImageProbe } from './coverResolver';
import { probeImage } from './imageProbe';
import { byLocalName, parseMarkup } from './markup';
import { parseNavDocument, parseNcxDocument, type ParsedNav } from './navParser';
import { PackageIndex } from './packageIndex';
import { parsePackageDocument } from './packageModel';
import { chooseTocSource, type TocChoice } from './tocLabels';
import { hrefsAsWritten, resolveToc } from './tocResolver';

export interface ArchivePort {
  /** Text of a zip entry by zip path (as written; may be percent-encoded). */
  readText(zipPath: string): Promise<string | undefined>;
  /** Bytes of a zip entry as a Blob of `mediaType`. */
  readBlob(zipPath: string, mediaType: string): Promise<Blob | undefined>;
}

export interface BookStructure {
  index: PackageIndex;
  nav: ParsedNav | null;
  ncx: NavigationItem[] | null;
  /** Every `dc:identifier`, as written. */
  identifiers: string[];
}

async function readTextSafe(archive: ArchivePort, zipPath: string): Promise<string | undefined> {
  try {
    return await archive.readText(zipPath);
  } catch {
    return undefined;
  }
}

/**
 * Parse the package. `toc: false` skips the nav/NCX reads (the Drive
 * preview only wants the cover and pays per read).
 */
export async function readBookStructure(
  archive: ArchivePort,
  opfPath: string,
  options: { toc?: boolean } = {},
): Promise<BookStructure | null> {
  const opfText = await readTextSafe(archive, opfPath);
  if (!opfText) return null;
  const opf = parseMarkup(opfText);
  const index = new PackageIndex(parsePackageDocument(opf, opfPath));
  const identifiers = byLocalName(opf, 'identifier').map((el) => el.textContent ?? '');
  if (options.toc === false) return { index, nav: null, ncx: null, identifiers };

  const { navPath, ncxPath } = index.model;
  const [navText, ncxText] = await Promise.all(
    [navPath, ncxPath].map((path) => (path ? readTextSafe(archive, index.toZipPath(path)) : undefined)),
  );
  return {
    index,
    nav: navText ? parseNavDocument(parseMarkup(navText, 'application/xhtml+xml')) : null,
    ncx: ncxText ? parseNcxDocument(parseMarkup(ncxText)) : null,
    identifiers,
  };
}

/** Resolve nav and NCX against the spine and pick/repair the best TOC. */
export function resolveStructureToc(structure: BookStructure): TocChoice {
  const { index, nav, ncx } = structure;
  const { navPath, ncxPath } = index.model;
  return chooseTocSource([
    { kind: 'nav', items: nav ? resolveToc(nav.toc, { index, tocPath: navPath, order: 'raw' }) : [] },
    { kind: 'ncx', items: ncx ? resolveToc(ncx, { index, tocPath: ncxPath, order: 'raw' }) : [] },
  ]);
}

/**
 * Resolve a TOC tree parsed elsewhere (epub.js's navigation) against this
 * package — the fallback when neither nav nor NCX parsed here yielded
 * entries but epub.js did. `path` is the document it says it read.
 */
export function resolveForeignToc(structure: BookStructure, items: NavigationItem[], path?: string): NavigationItem[] {
  const { index } = structure;
  const tocPath = path ?? index.model.navPath ?? index.model.ncxPath;
  return resolveToc(hrefsAsWritten(items, path), { index, tocPath, order: 'raw' });
}

export interface CoverResolution extends CoverChoice {
  candidates: CoverCandidate[];
}

/**
 * Look for the cover stage by stage, cheapest evidence first, and stop at
 * the first image that holds up:
 *  1. the package's own markers — no documents are opened, and a well-formed
 *     book stops here;
 *  2. the cover pages the guide and landmarks point to;
 *  3. the page the book opens with, when it says that it is the cover;
 *  4. a file named like a cover, and the picture that opens the book;
 *  5. pages further back that say they are the cover;
 *  6. files with part of a cover's name;
 *  7. a page with nothing but a picture behind a short notice;
 *  8. the one cover-shaped picture that nothing in the book uses.
 * A declared thumbnail is kept in hand while stages 2 and 3 look for a better
 * copy of it. The later ones never replace it: their evidence is weaker than
 * the package's word. A picture wider than a cover (an opened-out jacket) that
 * only a page or a name calls the cover also gives way to the picture that
 * opens the book and to a file with (part of) a cover's name, but not to
 * another page, which may show the cover of another edition.
 */
export async function resolveStructureCover(
  structure: BookStructure,
  archive: ArchivePort,
  probe: ImageProbe = probeImage,
): Promise<CoverResolution> {
  const { index, nav, identifiers } = structure;
  const source = { readText: (path: string) => readTextSafe(archive, index.toZipPath(path)) };
  const read = (c: CoverCandidate) => archive.readBlob(index.toZipPath(c.href), c.mediaType);
  const search = new CoverSearch(index, source, { landmarks: nav?.landmarks, identifiers });
  const marked = [() => search.declared(), () => search.referenced(), () => search.openingCover()];
  const conventional = () => search.conventional();
  const likelyNames = () => search.likelyNames(!!pick);
  const besideWide = [conventional, likelyNames];
  const guessed = [
    conventional,
    () => search.coverPages(),
    likelyNames,
    () => search.behindText(),
    () => search.unused(),
  ];

  const candidates: CoverCandidate[] = [];
  const rejected: CoverChoice['rejected'] = [];
  let pick: CoverChoice['pick'];
  for (const stage of [...marked, ...guessed]) {
    let found: CoverCandidate[];
    if (!pick || (pick.provisional && marked.includes(stage))) {
      found = await stage();
    } else if (pick.provisional && pick.candidate.evidence !== 'declared') {
      if (!besideWide.includes(stage)) continue;
      found = (await stage()).filter(({ reason }) => reason !== 'cover-document');
    } else {
      break;
    }
    candidates.push(...found);
    const choice = await chooseCover(found, read, probe, pick);
    rejected.push(...choice.rejected);
    pick = choice.pick;
  }
  return { pick, rejected, candidates };
}
