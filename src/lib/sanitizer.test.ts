
import { describe, it, expect, vi } from 'vitest';
import DOMPurify from 'dompurify';
import { sanitizeContent, sanitizeMetadata } from './sanitizer';

describe('Sanitizer Link Safety', () => {
    it('should add rel="noopener noreferrer" to links with target="_blank"', () => {
        const dirty = '<a href="http://example.com" target="_blank">External Link</a>';
        const clean = sanitizeContent(dirty);
        expect(clean).toContain('rel="noopener noreferrer"');
    });

    it('should NOT add rel="noopener noreferrer" to links without target="_blank"', () => {
        const dirty = '<a href="http://example.com">Internal Link</a>';
        const clean = sanitizeContent(dirty);
        expect(clean).not.toContain('rel="noopener noreferrer"');
    });
});

describe('regression: remote-resource stripping (Phase 8 §H — tracking pixels)', () => {
    // The strict CSP has no `img-src https:`; the sanitizer is the FUNCTIONAL
    // guard: EPUB HTML must never reference remote resources, so opening a
    // book cannot beacon the reader's activity.
    it('strips the classic 1x1 remote tracking pixel (keeps the element + alt)', () => {
        const dirty = '<p>text</p><img src="https://tracker.example/p.gif" width="1" height="1" alt="cover" />';
        const clean = sanitizeContent(dirty);
        expect(clean).not.toContain('tracker.example');
        expect(clean).not.toContain('https://');
        expect(clean).toContain('<img'); // placeholder element survives
        expect(clean).toContain('alt="cover"');
    });

    it('strips http: and protocol-relative refs across img/source/video/audio', () => {
        const dirty = [
            '<img src="http://x.example/a.png" />',
            '<picture><source srcset="//x.example/b.png 1x, images/c.png 2x" /><img src="images/c.png" /></picture>',
            '<video poster="https://x.example/p.jpg" src="https://x.example/v.mp4"></video>',
            '<audio src="//x.example/a.mp3"></audio>',
        ].join('');
        const clean = sanitizeContent(dirty);
        expect(clean).not.toContain('x.example');
    });

    it('strips remote SVG image references (href and xlink:href)', () => {
        const dirty =
            '<svg><image xlink:href="https://x.example/i.png" /><image href="//x.example/j.png" /></svg>';
        const clean = sanitizeContent(dirty);
        expect(clean).not.toContain('x.example');
    });

    it('keeps zip-internal (relative) references untouched', () => {
        // blob:/data: handling is DOMPurify's own default URI policy and
        // not this hook's concern — epub.js injects blob resources AFTER
        // sanitize-at-serialize, so relative refs are what must survive.
        const dirty =
            '<img src="../images/cover.jpeg" alt="c" />' +
            '<svg><image xlink:href="images/fig1.png" /></svg>';
        const clean = sanitizeContent(dirty);
        expect(clean).toContain('../images/cover.jpeg');
        expect(clean).toContain('images/fig1.png');
    });

    it('remote links (a href) remain navigable — only RESOURCE loads are stripped', () => {
        const dirty = '<a href="https://example.com/source">Source</a>';
        const clean = sanitizeContent(dirty);
        expect(clean).toContain('https://example.com/source');
    });
});

describe('regression: Chinese XHTML that declares its language with xml:lang only', () => {
    it('keeps the language on the root and on inline runs as lang', () => {
        const dirty =
            '<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-Hant"><head><title></title></head>' +
            '<body><p>繁體中文<span xml:lang="zh-Hans">简体</span></p></body></html>';
        const doc = new DOMParser().parseFromString(sanitizeContent(dirty), 'text/html');
        expect(doc.documentElement.getAttribute('lang')).toBe('zh-Hant');
        expect(doc.querySelector('span')?.getAttribute('lang')).toBe('zh-Hans');
    });

    it('does not override an explicit lang', () => {
        const clean = sanitizeContent('<p lang="zh-TW" xml:lang="zh">字</p>');
        const doc = new DOMParser().parseFromString(clean, 'text/html');
        expect(doc.querySelector('p')?.getAttribute('lang')).toBe('zh-TW');
    });
});

describe('regression: plain metadata skips the HTML parse', () => {
    it('returns plain text unchanged without calling DOMPurify', () => {
        const spy = vi.spyOn(DOMPurify, 'sanitize');
        try {
            const plain = 'War and Peace: Vol. 1 > "Annotated"  \n红楼梦 ';
            expect(sanitizeMetadata(plain)).toBe(plain);
            expect(spy).not.toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
    });

    it('still parses markup, entities and carriage returns', () => {
        expect(sanitizeMetadata('<b>Bold</b> &amp; more')).toBe('Bold & more');
        expect(sanitizeMetadata('  padded\r\nline')).toBe('  padded\nline');
    });
});

describe('regression: sanitizing a chapter must not move the text a CFI points at', () => {
    /** Every text node of the body with its CFI-relevant address: element ordinals and offsets. */
    const addresses = (html: string): string[] => {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('script, noscript, title, iframe').forEach((el) => { el.textContent = ''; });
        const found: string[] = [];
        const visit = (node: Node, path: string) => {
            let elements = 0;
            node.childNodes.forEach((child, i) => {
                if (child.nodeType === Node.ELEMENT_NODE) visit(child, `${path}/${(elements += 1) * 2}`);
                else if (child.nodeType === Node.TEXT_NODE && child.nodeValue) found.push(`${path}[${i}]:${child.nodeValue}`);
            });
        };
        visit(doc.body, '');
        return found;
    };

    it.each([
        ['scripts and comments', '<p>a</p><script>x()</script><!-- <b>note</b> --><p>b<!-- c -->d</p>'],
        ['forms and embedded documents', '<form action="/x"><p>a</p></form><iframe src="x.html"></iframe><p>b</p>'],
        ['unknown elements', '<section><foo>a</foo><my-note>b</my-note></section><p>c</p>'],
        ['a leading newline in pre', '<pre>\n\n  code</pre><p>b</p>'],
        ['a base and a title in the body', '<p>a</p><base href="/x"><title>t</title><p>b</p>'],
    ])('keeps every position across %s', (_name, html) => {
        expect(addresses(sanitizeContent(html))).toEqual(addresses(html));
    });

    it('keeps the ids a table of contents links to, whatever they are called', () => {
        expect(sanitizeContent('<h1 id="title">T</h1><div id="body">B</div>')).toMatch(/id="title".*id="body"/);
    });

    it('keeps blob images but not links to blob pages', () => {
        const clean = sanitizeContent('<img src="blob:https://app.example/1"><a href="blob:https://app.example/2">x</a>');
        expect(clean).toContain('src="blob:https://app.example/1"');
        expect(clean).not.toContain('blob:https://app.example/2');
    });

    it.each([
        '<script>alert(1)</script>',
        '<p onclick="alert(1)">x</p>',
        '<a href="javascript:alert(1)">x</a>',
        '<svg><script>alert(1)</script><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>',
        '<svg><foreignObject><img src="x" onerror="alert(1)"></foreignObject></svg>',
        '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
        '<object data="javascript:alert(1)"></object>',
        '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
        '<foo onclick="alert(1)">x</foo>',
        '<template><img src="x" onerror="alert(1)"></template>',
    ])('leaves nothing that runs in %s', (html) => {
        const clean = sanitizeContent(html);
        expect(clean).not.toMatch(/<script|<iframe|\son\w+=|http-equiv|srcdoc|(?:href|data|src)="javascript:/i);
    });
});
