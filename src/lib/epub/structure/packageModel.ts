/**
 * The parts of an OPF package document the TOC and cover resolvers need,
 * parsed once into plain data. Built either from the raw OPF (import, the
 * Drive range reader, tests) or from epub.js's already-parsed packaging
 * (the live reader) — both produce the same shape.
 */
import { byLocalName, parseMarkup } from './markup';
import { parsePackageMetadata, type PackageMetadata } from './packageMetadata';
import { dirname, hasSoundEscapes, normalizePath, safeDecode } from './paths';

export interface ManifestEntry {
  id: string;
  /** As written in the OPF: relative to the OPF's directory, possibly percent-encoded. */
  href: string;
  mediaType: string;
  properties: string[];
}

export interface PackageModel {
  /** Zip path of the OPF (e.g. `OEBPS/content.opf`). */
  opfPath: string;
  /** Zip directory of the OPF (`OEBPS/`, or `''` at the root). */
  opfDir: string;
  manifest: ManifestEntry[];
  /** Manifest hrefs of the spine items, in reading order. */
  spine: string[];
  /** OPF-relative path of the EPUB 3 nav document, if declared. */
  navPath?: string;
  /** OPF-relative path of the NCX, if declared. */
  ncxPath?: string;
  /** Raw `content` of `<meta name="cover">` (an id by spec; an href in the wild). */
  metaCover?: string;
  /** EPUB 2 `<guide>` references (OPF-relative hrefs). */
  guide: { type: string; href: string }[];
  /** The `<metadata>` block; absent from a model built out of epub.js's packaging. */
  metadata?: PackageMetadata;
}

/** Zip entry of the OCF container file, at the root of a well-formed EPUB. */
export const CONTAINER_PATH = 'META-INF/container.xml';

/** An `&` that starts none of the references XML knows by itself; comments and CDATA are matched whole, to be kept. */
const STRAY_AMPERSAND = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/g;

/**
 * Package or container XML with its stray ampersands (`Fish & Chips`,
 * `&nbsp;`) escaped, when they are all that keeps it from parsing; otherwise
 * the text as it is. epub.js has no lenient parser to fall back on.
 */
export function escapeStrayAmpersands(text: string): string {
  const escaped = text.replace(STRAY_AMPERSAND, (match) => (match === '&' ? '&amp;' : match));
  // `parseMarkup` answers with an HTML document when the XML parser gives up.
  const isXml = (markup: string) => parseMarkup(markup).contentType !== 'text/html';
  return escaped !== text && !isXml(text) && isXml(escaped) ? escaped : text;
}

/**
 * Package XML with the links corrected whose escapes epub.js cannot decode:
 * names escaped in GBK or Big5, and a `%` that escapes nothing.
 */
export function repairLinkEscapes(text: string): string {
  return text.replace(/(\shref\s*=\s*)("[^"]*"|'[^']*')/gi, (match, attribute: string, quoted: string) => {
    const link = quoted.slice(1, -1);
    if (hasSoundEscapes(link)) return match;
    const decoded = safeDecode(link);
    const sound = decoded === link ? link.replace(/%(?![\da-f]{2})/gi, '%25') : encodeURI(decoded);
    // Characters XML or a URL gives a meaning of their own are not written into the link.
    const isSafe = hasSoundEscapes(sound) && (decoded === link || !/[&<"'?]/.test(decoded));
    return isSafe ? attribute + quoted[0] + sound + quoted[0] : match;
  });
}

/** Files an operating system leaves in archives: never part of the book. */
const ARCHIVE_JUNK = /(?:^|\/)(?:__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$|\._[^/]*$)/i;

export function isArchiveJunk(name: string): boolean {
  return ARCHIVE_JUNK.test(name);
}

export interface PackageLocation {
  /** Folder of the zip the whole EPUB sits in, with its trailing `/`; `''` when it sits at the root. */
  root: string;
  /** Zip entry name of the OPF. */
  opf: string;
  /**
   * The container file is where the spec puts it and leads straight to the
   * OPF, so any reader (epub.js included) opens the archive as it is.
   */
  conforming: boolean;
}

/**
 * Find the package document in a zip, given its entry names (with `/`
 * separators) and a text reader. Copes with an EPUB folder that was zipped
 * from outside (everything one level down), a missing container file when
 * the archive holds exactly one OPF, and a rootfile path that differs from
 * the entry in case, separators or encoding. `null` when nothing points at a
 * single OPF.
 */
export async function locatePackage(
  names: readonly string[],
  readText: (name: string) => Promise<string | undefined>,
): Promise<PackageLocation | null> {
  const files = names.filter((n) => !n.endsWith('/') && !isArchiveJunk(n));
  const depth = (name: string) => name.split('/').length;
  // Shallowest first: an EPUB may carry another one among its resources.
  const containers = files
    .filter((n) => n === CONTAINER_PATH || /(?:^|\/)meta-inf\/container\.xml$/i.test(n))
    .sort((a, b) => depth(a) - depth(b) || (a === CONTAINER_PATH ? -1 : b === CONTAINER_PATH ? 1 : 0));

  const container = containers[0];
  if (container && (containers.length === 1 || depth(containers[1]) > depth(container) || container === CONTAINER_PATH)) {
    const root = container.slice(0, -CONTAINER_PATH.length);
    const text = (await readText(container)) ?? '';
    const rootfiles = byLocalName(parseMarkup(text), 'rootfile');
    const declared = rootfiles.map((el) => ({
      path: el.getAttribute('full-path')?.trim() ?? '',
      isOpf: /oebps-package/i.test(el.getAttribute('media-type') ?? '') || /\.opf$/i.test(el.getAttribute('full-path') ?? ''),
    }));
    const at = Math.max(0, declared.findIndex((d) => d.isOpf));
    const path = declared[at]?.path;
    if (path) {
      const wanted = root + normalizePath(safeDecode(path));
      if (files.includes(wanted)) {
        // epub.js takes the first rootfile and decodes its path, which throws on a `%` that escapes nothing.
        const isReadable = !path.includes('\\') && hasSoundEscapes(path);
        const conforming = container === CONTAINER_PATH && at === 0 && isReadable && escapeStrayAmpersands(text) === text;
        return { root, opf: wanted, conforming };
      }
      const loose = (n: string) => n.normalize('NFC').toLowerCase();
      const matches = files.filter((n) => loose(n) === loose(wanted) || loose(n) === loose(root + normalizePath(path)));
      if (matches.length === 1) return { root, opf: matches[0], conforming: false };
    }
  }

  // No usable pointer: a lone OPF needs none.
  const packages = files.filter((n) => /\.opf$/i.test(n));
  if (packages.length !== 1) return null;
  const [opf] = packages;
  const root = container && opf.startsWith(container.slice(0, -CONTAINER_PATH.length)) ? container.slice(0, -CONTAINER_PATH.length) : '';
  return { root, opf, conforming: false };
}

const NCX_MEDIA_TYPE = 'application/x-dtbncx+xml';

export function parsePackageDocument(opf: Document, opfPath: string): PackageModel {
  const manifest: ManifestEntry[] = [];
  for (const item of byLocalName(opf, 'item')) {
    const href = item.getAttribute('href');
    if (!href) continue;
    manifest.push({
      id: item.getAttribute('id') ?? '',
      href,
      mediaType: (item.getAttribute('media-type') ?? '').toLowerCase(),
      properties: (item.getAttribute('properties') ?? '').split(/\s+/).filter(Boolean),
    });
  }
  const byId = new Map(manifest.map((m) => [m.id, m]));

  const spineEl = byLocalName(opf, 'spine')[0];
  const spine: string[] = [];
  for (const ref of byLocalName(opf, 'itemref')) {
    const entry = byId.get(ref.getAttribute('idref') ?? '');
    if (entry) spine.push(entry.href);
  }

  const tocId = spineEl?.getAttribute('toc');
  const ncx =
    (tocId ? byId.get(tocId) : undefined) ?? manifest.find((m) => m.mediaType === NCX_MEDIA_TYPE);

  const coverMeta = byLocalName(opf, 'meta').find((m) => m.getAttribute('name') === 'cover');

  const guide = byLocalName(opf, 'reference')
    .map((r) => ({ type: (r.getAttribute('type') ?? '').toLowerCase(), href: r.getAttribute('href') ?? '' }))
    .filter((r) => r.href);

  return {
    opfPath,
    opfDir: dirname(opfPath),
    manifest,
    spine,
    navPath: manifest.find((m) => m.properties.includes('nav'))?.href,
    ncxPath: ncx?.href,
    metaCover: coverMeta?.getAttribute('content')?.trim() || undefined,
    guide,
    metadata: parsePackageMetadata(opf),
  };
}

/** epub.js `packaging.manifest` entry shape (only the fields read here). */
export interface EpubJsManifestItem {
  href: string;
  type?: string;
  properties?: string[];
}

/**
 * Build the model from epub.js's parsed packaging (live reader). epub.js
 * keeps neither `<guide>` nor the meta-cover content, so those stay empty —
 * the reader only resolves TOC hrefs, never covers.
 */
export function packageModelFromEpubJs(input: {
  opfPath: string;
  manifest: Record<string, EpubJsManifestItem>;
  spineHrefs: string[];
  navPath?: string;
  ncxPath?: string;
}): PackageModel {
  return {
    opfPath: input.opfPath,
    opfDir: dirname(input.opfPath),
    manifest: Object.entries(input.manifest).map(([id, m]) => ({
      id,
      href: m.href,
      mediaType: (m.type ?? '').toLowerCase(),
      properties: m.properties ?? [],
    })),
    spine: input.spineHrefs,
    navPath: input.navPath || undefined,
    ncxPath: input.ncxPath || undefined,
    guide: [],
  };
}
