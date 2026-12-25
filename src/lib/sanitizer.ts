import DOMPurify from 'dompurify';

/** http:, https:, or protocol-relative — anything that leaves the origin. */
const REMOTE_URL_RE = /^\s*(?:https?:|\/\/)/i;

/** Resource-loading elements whose remote references are stripped. */
const REMOTE_REF_TAGS = new Set(['IMG', 'SOURCE', 'VIDEO', 'AUDIO', 'TRACK', 'IMAGE', 'USE']);
const REMOTE_REF_ATTRS = ['src', 'srcset', 'poster', 'href', 'xlink:href'];

/** What the HTML parser does not hand back verbatim: tags, entities, NUL, form feeds and carriage returns. */
const NEEDS_HTML_PARSE_RE = /[<&\0\f\r]/;

/** True when a srcset value contains any remote candidate URL. */
const srcsetHasRemote = (value: string): boolean =>
  value.split(',').some((candidate) => REMOTE_URL_RE.test(candidate.trim()));
// Configure DOMPurify hooks once. DOMPurify only binds its API (addHook/sanitize) when a DOM
// is present; in a Web Worker there is no `window`, so it's a no-op shell. Guard the init so
// this module can be imported in a worker (e.g. transitively via the worker engine's data-repo
// imports) — TTS orchestration never sanitizes HTML off the main thread.
if (typeof DOMPurify.addHook === 'function') {
  // EPUB XHTML may declare its language with `xml:lang` alone. The reader
  // renders through the HTML parser, which reads only `lang`, and the
  // allow-list drops `xml:lang` — so mirror it first. Without it Han text
  // loses its zh-Hans/zh-Hant font selection and `:lang()` styling.
  DOMPurify.addHook('beforeSanitizeAttributes', (node) => {
    if (!('getAttribute' in node)) return;
    const xmlLang = node.getAttribute('xml:lang');
    if (xmlLang && !node.getAttribute('lang')) {
      node.setAttribute('lang', xmlLang);
    }
  });

  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    // Fix Reverse Tabnabbing Vulnerability
    // Ensure all links with target="_blank" have rel="noopener noreferrer"
    if ('getAttribute' in node) {
      const target = node.getAttribute('target');
      if (target && target.toLowerCase() === '_blank') {
        const currentRel = node.getAttribute('rel') || '';
        const rels = new Set(currentRel.toLowerCase().split(/\s+/).filter(Boolean));
        rels.add('noopener');
        rels.add('noreferrer');
        node.setAttribute('rel', Array.from(rels).join(' '));
      }
    }

    // Security Hardening: Prevent External CSS Injection
    // Disallow <link> tags that point to external domains
    if (node.tagName === 'LINK') {
      const href = node.getAttribute('href');
      if (href && (href.startsWith('http:') || href.startsWith('https:') || href.startsWith('//'))) {
        node.remove();
      }
    }

    // Privacy hardening: EPUB content must never trigger remote fetches —
    // a 1×1 remote image is a read-tracking beacon. Strip remote
    // references from resource-loading elements; legitimate EPUB images
    // are zip-internal and arrive as blob:/data: URLs (untouched). The
    // element itself stays, so alt text still renders as the
    // placeholder. The strict CSP (img-src 'self' data: blob:) is the
    // defense-in-depth backstop on every deploy copy.
    if ('getAttribute' in node && REMOTE_REF_TAGS.has(node.tagName.toUpperCase())) {
      for (const attr of REMOTE_REF_ATTRS) {
        const value = node.getAttribute(attr);
        if (value === null) continue;
        if (attr === 'srcset' ? srcsetHasRemote(value) : REMOTE_URL_RE.test(value)) {
          node.removeAttribute(attr);
        }
      }
    }
  });
}

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const SVG_NS = 'http://www.w3.org/2000/svg';

/** DOMPurify's default URI policy plus `blob:`, the form the book's own files arrive in. */
const CHAPTER_URI_RE =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

/** Marks where a comment stood while DOMPurify, which must not see comments, does its work. */
const COMMENT_MARKER = 'data-versicle-comment';

/** HTML elements that lose their content and leave an empty, inert `<template>` behind. */
const DROPPED_HTML = new Set([
  'script', 'noscript', 'iframe', 'frame', 'frameset', 'embed', 'noembed', 'noframes', 'template', 'base', 'title',
]);
const DROPPED_SVG = new Set(['script', 'foreignobject', 'animate', 'animatemotion', 'animatetransform', 'set', 'discard']);
const TABLE_PARTS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup']);

/** `to` in `from`'s place, with its children and attributes (DOMPurify filters those later). */
function renameElement(from: Element, to: string): void {
  const next = from.ownerDocument.createElement(to);
  for (const attr of Array.from(from.attributes)) next.setAttributeNode(attr.cloneNode() as Attr);
  next.append(...Array.from(from.childNodes));
  from.replaceWith(next);
}

/** `<object>`/`<embed>` showing a picture: an `<img>` shows the same one and cannot run its scripts. */
function pictureFor(el: Element, name: string): HTMLImageElement | null {
  const src = el.getAttribute(name === 'object' ? 'data' : 'src');
  if (!src || el.firstElementChild || !/^image\//i.test(el.getAttribute('type') ?? '')) return null;
  const img = el.ownerDocument.createElement('img');
  img.setAttribute('src', src);
  for (const attr of ['id', 'class', 'style', 'width', 'height', 'title']) {
    const value = el.getAttribute(attr);
    if (value !== null) img.setAttribute(attr, value);
  }
  img.setAttribute('alt', el.getAttribute('aria-label') ?? el.textContent ?? '');
  return img;
}

/**
 * Takes the active content out of a chapter body WITHOUT moving anything else:
 * a CFI counts a node's siblings, so what goes leaves a stand-in, and stored
 * positions, highlights and sentences of already imported books keep resolving.
 * Returns the names of unknown (inert) elements to let through, for the same reason.
 */
function neutralizeInPlace(doc: Document): string[] {
  const inert = new Set<string>();
  const nodes: Node[] = [];
  const walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_COMMENT);
  while (walker.nextNode()) nodes.push(walker.currentNode);

  // The first base is epub.js's own (its link handling reads it); any other is the book's.
  const ownBase = doc.head?.querySelector('base');

  for (const node of nodes) {
    if (node.nodeType === Node.COMMENT_NODE) {
      if ((node.parentNode as Element).namespaceURI !== HTML_NS) {
        (node as Comment).remove();
        continue;
      }
      const marker = doc.createElement('span');
      marker.setAttribute(COMMENT_MARKER, '');
      (node as Comment).replaceWith(marker);
      continue;
    }

    const el = node as Element;
    const name = el.localName.toLowerCase();
    el.removeAttribute(COMMENT_MARKER);

    if (el.namespaceURI !== HTML_NS) {
      if (el.namespaceURI === SVG_NS && DROPPED_SVG.has(name)) {
        el.replaceWith(doc.createElementNS(SVG_NS, 'g'));
      } else if (name === 'use') {
        // Only symbols of this very page (MathJax output draws every glyph so).
        for (const attr of ['href', 'xlink:href']) {
          if (el.hasAttribute(attr) && !/^\s*#/.test(el.getAttribute(attr)!)) el.removeAttribute(attr);
        }
      }
      continue;
    }

    if (el === ownBase || (name === 'title' && el.parentNode === doc.head)) continue;
    const picture = name === 'object' || name === 'embed' ? pictureFor(el, name) : null;
    if (picture) {
      el.replaceWith(picture);
    } else if (DROPPED_HTML.has(name)) {
      el.replaceWith(doc.createElement('template'));
    } else if (name === 'form') {
      renameElement(el, TABLE_PARTS.has(el.parentElement?.localName ?? '') ? 'template' : 'div');
    } else if (name === 'xmp' || name === 'listing' || name === 'plaintext') {
      renameElement(el, 'pre');
    } else if (name === 'style') {
      // DOMPurify drops a sheet holding anything tag-like, such as the comment
      // and CDATA wrappers of older books. CSS ignores those, and reads the escape as `<`.
      const css = el.textContent ?? '';
      if (css.includes('<')) {
        el.textContent = css
          .replace(/<!--|-->|<!\[CDATA\[|\]\]>/g, '')
          .replace(/<(?=[/\w!])/g, '\\3c ');
      }
    } else if (name === 'a' || name === 'area') {
      // A followed link would open a book file as a page of the app's own origin.
      if (/^\s*blob:/i.test(el.getAttribute('href') ?? '')) el.removeAttribute('href');
    } else if (name === 'img' || name === 'object') {
      // document[name] resolves to these, over the DOM's own properties.
      el.removeAttribute('name');
      if (name === 'object' && el.id in document) el.removeAttribute('id');
    } else if (el instanceof HTMLUnknownElement || name.includes('-')) {
      inert.add(name);
    }
  }
  return [...inert];
}

/**
 * Sanitizes a chapter to prevent XSS while preserving book formatting: scripts,
 * event handlers, embedded documents, form submission and remote resources go.
 *
 * Every other node of the body keeps its place (see neutralizeInPlace), so a
 * CFI made against the unsanitized chapter still points at the same text.
 *
 * @param html - The chapter as epub.js is about to display it, blob URLs included.
 * @returns The sanitized HTML string.
 */
export function sanitizeContent(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const inertTags = neutralizeInPlace(doc);

  const clean = DOMPurify.sanitize(doc.documentElement, {
    WHOLE_DOCUMENT: true,
    ADD_TAGS: ['base', 'link', 'meta', 'object', 'param', 'slot', 'style', 'use', 'semantics', 'annotation', ...inertTags],
    ADD_ATTR: [
      'xmlns', 'epub:type', 'target', 'content', 'property', COMMENT_MARKER,
      'frame', 'rules', 'hspace', 'vspace', 'compact',
    ],
    ALLOWED_URI_REGEXP: CHAPTER_URI_RE,
    // TOC anchors and book styles point at ids such as "title" or "body". The
    // elements an id or name could shadow the DOM with were dealt with above.
    SANITIZE_DOM: false,
    RETURN_DOM: true,
  }) as HTMLElement;

  clean.querySelectorAll(`[${COMMENT_MARKER}]`).forEach((marker) => marker.replaceWith(new Comment()));
  // The parser eats one newline at the start of these; without a spare, text offsets shift.
  clean.querySelectorAll('pre, textarea').forEach((el) => {
    const first = el.firstChild;
    if (first?.nodeType === Node.TEXT_NODE && first.nodeValue?.startsWith('\n')) first.nodeValue = `\n${first.nodeValue}`;
  });
  return clean.outerHTML;
}

/**
 * Sanitizes a string for use in metadata (Title, Author, etc.).
 * Strips ALL HTML tags to ensure plain text, and decodes HTML entities.
 *
 * @param text - The input string.
 * @returns The sanitized plain text string.
 */
export function sanitizeMetadata(text: string): string {
  if (!text) return '';
  // Each DOMPurify call parses a whole document, and Drive scans call this
  // three times per file; most titles and authors are already plain text.
  if (!NEEDS_HTML_PARSE_RE.test(text)) return text;
  // RETURN_DOM: true returns a DocumentFragment (or HTMLElement).
  // We use textContent to get the plain text, effectively stripping tags and decoding entities.
  const cleanDOM = DOMPurify.sanitize(text, {
    ALLOWED_TAGS: [], // Strip all tags
    FORBID_TAGS: ['style', 'script'], // Explicitly forbid to remove content of these tags
    KEEP_CONTENT: true, // Keep content of other removed tags (e.g. <b>Text</b> -> Text)
    RETURN_DOM: true,
  });
  return cleanDOM.textContent || '';
}
