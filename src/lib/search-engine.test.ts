import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { SearchEngine } from './search-engine';

/**
 * Scans through `searchDetailed`; the per-occurrence results carry the
 * href/excerpt fields most assertions below pin.
 */
const search = (engine: SearchEngine, bookId: string, query: string) =>
    engine.searchDetailed(bookId, query).results;

describe('SearchEngine', () => {
    let engine: SearchEngine;

    beforeEach(() => {
        engine = new SearchEngine();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('should index and search a book', () => {
        const sections = [
            { id: '1', href: 'chap1.html', text: 'Call me Ishmael.' },
            { id: '2', href: 'chap2.html', text: 'The white whale swam.' }
        ];

        engine.indexBook('moby-dick', sections);

        const results = search(engine, 'moby-dick', 'Ishmael');

        expect(results).toHaveLength(1);
        expect(results[0].href).toBe('chap1.html');
        expect(results[0].excerpt).toContain('Ishmael');
    });

    it('should return empty array for unknown book', () => {
        const results = search(engine, 'unknown', 'query');
        expect(results).toEqual([]);
    });

    it('should handle case-insensitive search', () => {
        const sections = [
            { id: '1', href: 'chap1.html', text: 'This is a TEST.' }
        ];
        engine.indexBook('test-book', sections);

        const results = search(engine, 'test-book', 'test');
        expect(results).toHaveLength(1);
    });

    it('should generate excerpts', () => {
         const text = "A long time ago in a galaxy far, far away.... It is a period of civil war.";
         const sections = [
            { id: '1', href: 'starwars.html', text }
        ];
        engine.indexBook('sw', sections);

        const results = search(engine, 'sw', 'galaxy');
        expect(results[0].excerpt).toContain('galaxy');
        // Check context
        expect(results[0].excerpt).toContain('far away');
    });

    it('should handle regex special characters in query', () => {
        const sections = [
            { id: '1', href: 'chap1.html', text: 'Why? Because I said so. (Parentheses) [Brackets] +Plus *Star.' }
        ];
        engine.indexBook('special-chars', sections);

        let results = search(engine, 'special-chars', 'Why?');
        expect(results).toHaveLength(1);
        expect(results[0].excerpt).toContain('Why?');

        results = search(engine, 'special-chars', '(Parentheses)');
        expect(results).toHaveLength(1);
        expect(results[0].excerpt).toContain('(Parentheses)');

        results = search(engine, 'special-chars', '[Brackets]');
        expect(results).toHaveLength(1);
        expect(results[0].excerpt).toContain('[Brackets]');

        results = search(engine, 'special-chars', '+Plus');
        expect(results).toHaveLength(1);
        expect(results[0].excerpt).toContain('+Plus');

        results = search(engine, 'special-chars', '*Star');
        expect(results).toHaveLength(1);
        expect(results[0].excerpt).toContain('*Star');
    });

    it('should handle unicode characters', () => {
        const sections = [
            { id: '1', href: 'unicode.html', text: 'Thé quick bröwn föx jumps över the lazy dögs. 💩' }
        ];
        engine.indexBook('unicode', sections);

        let results = search(engine, 'unicode', 'Thé');
        expect(results).toHaveLength(1);
        expect(results[0].excerpt).toContain('Thé');

        results = search(engine, 'unicode', 'bröwn');
        expect(results).toHaveLength(1);
        expect(results[0].excerpt).toContain('bröwn');

        results = search(engine, 'unicode', '💩');
        expect(results).toHaveLength(1);
        expect(results[0].excerpt).toContain('💩');
    });

    it('should return empty array when no match found in existing book', () => {
        const sections = [
            { id: '1', href: 'chap1.html', text: 'Just some normal text.' }
        ];
        engine.indexBook('no-match', sections);

        const results = search(engine, 'no-match', 'missing');
        expect(results).toHaveLength(0);
    });

    it('should find multiple matches in the same section', () => {
        const sections = [
            { id: '1', href: 'chap1.html', text: 'Apple banana apple orange Apple.' }
        ];
        engine.indexBook('multiple', sections);

        const results = search(engine, 'multiple', 'apple');
        expect(results).toHaveLength(3); // Apple, apple, Apple
        expect(results[0].excerpt).toContain('Apple');
        expect(results[1].excerpt).toContain('apple');
        expect(results[2].excerpt).toContain('Apple');
    });

    it('should cap results at 50', () => {
        const word = "repeat ";
        const text = word.repeat(100);
        const sections = [
            { id: '1', href: 'limit.html', text: text }
        ];
        engine.indexBook('limit', sections);

        const results = search(engine, 'limit', 'repeat');
        expect(results).toHaveLength(50);
    });

    it('should handle multiple sections', () => {
        const sections = [
             { id: '1', href: 'chap1.html', text: 'First chapter text.' },
             { id: '2', href: 'chap2.html', text: 'Second chapter text.' }
        ];
        engine.indexBook('multi-section', sections);

        const results = search(engine, 'multi-section', 'chapter');
        expect(results).toHaveLength(2);
        expect(results[0].href).toBe('chap1.html');
        expect(results[1].href).toBe('chap2.html');
    });

    describe('regression: edge placement and unicode (absorbed from search-engine.comprehensive.test.ts)', () => {
        it('handles bracketed/braced literals as plain text', () => {
            const text = 'This has a (parenthesis) and a [bracket] and a {brace}.';
            engine.indexBook('test-book', [{ id: '1', href: 'chap1.html', text }]);

            expect(search(engine, 'test-book', '(parenthesis)')).toHaveLength(1);
            expect(search(engine, 'test-book', '[bracket]')).toHaveLength(1);
            expect(search(engine, 'test-book', '{brace}')).toHaveLength(1);
            expect(search(engine, 'test-book', '(parenthesis)')[0].excerpt).toContain('(parenthesis)');
        });

        it('correctly handles matches at the very beginning', () => {
            engine.indexBook('start', [{ id: '1', href: 'start.html', text: 'Start of the text.' }]);
            const results = search(engine, 'start', 'Start');
            expect(results[0].excerpt.trim()).toMatch(/^Start/);
        });

        it('correctly handles matches at the very end', () => {
            engine.indexBook('end', [{ id: '1', href: 'end.html', text: 'End of the text' }]);
            const results = search(engine, 'end', 'text');
            expect(results[0].excerpt).toContain('text');
            expect(results[0].excerpt.endsWith('text')).toBe(true);
        });

        it('finds matches after length-changing lowercase mappings when context absorbs the drift', () => {
            // "İ" (U+0130) lowercases to "i̇" (2 code units); matching runs against
            // the original string, so the length change cannot shift the match.
            engine.indexBook('unicode', [{ id: '1', href: 'unicode.html', text: 'AİB matching text' }]);
            const results = search(engine, 'unicode', 'matching');
            expect(results).toHaveLength(1);
            expect(results[0].excerpt).toContain('matching');
        });
    });

    describe('regression: case-fold excerpt misalignment (pinned broken at PR-0c; FIXED by PR-S2)', () => {
        it('keeps the match inside the excerpt even when length-changing characters precede it', () => {
            // 45 × "İ" lowercase to 90 code units. A lowercase-then-slice scan
            // would find the match at the LOWERCASED index (+45 drift) and slice
            // the original string there, losing the match from its own excerpt.
            // Matching against the original string keeps it.
            const text = 'İ'.repeat(45) + 'target';
            engine.indexBook('turkish', [{ id: '1', href: 'i.html', text }]);

            const results = search(engine, 'turkish', 'target');
            expect(results).toHaveLength(1);
            expect(results[0].excerpt).toContain('target');
        });
    });

    describe('regression: typed queries match typeset text (quotes, wrapped lines)', () => {
        const text = 'Alice said “I don’t know” to her sister on the\n bank, and of having nothing to do. (x.*y)';
        beforeEach(() => engine.indexBook('q', [{ id: '1', href: 'c.html', text }]));
        const hit = (query: string) => {
            const { results } = engine.searchDetailed('q', query);
            return results.map((r) => text.substring(r.charOffset, r.charOffset + r.matchLength));
        };

        it('a straight apostrophe finds the curly one, and vice versa', () => {
            expect(hit("don't")).toEqual(['don’t']);
            expect(hit('don’t')).toEqual(['don’t']);
            expect(hit('"I don\'t know"')).toEqual(['“I don’t know”']);
        });

        it('a phrase matches across a line break / repeated spaces', () => {
            expect(hit('sister on the bank,   and of')).toEqual(['sister on the\n bank, and of']);
        });

        it('still treats the query as a literal, not a pattern', () => {
            expect(hit('x.*y')).toEqual(['x.*y']);
            expect(hit('.*')).toEqual(['.*']);
            expect(hit('[a-z]')).toEqual([]);
        });
    });

    describe('regression: typed queries match typeset text (hyphenation, dashes, accents, ellipses)', () => {
        const hit = (text: string, query: string) => {
            engine.indexBook('typeset', [{ id: 's', href: 'c.xhtml', text }]);
            return engine
                .searchDetailed('typeset', query)
                .results.map((r) => text.substr(r.charOffset, r.matchLength));
        };

        it('finds a word the publisher split with soft hyphens or zero-width characters', () => {
            expect(hit('an extra\u00ador\u00addi\u00adnary day', 'extraordinary')).toEqual([
                'extra\u00ador\u00addi\u00adnary',
            ]);
            expect(hit('two\u200bwords', 'twowords')).toEqual(['two\u200bwords']);
            // A copied query can carry them too.
            expect(hit('an extraordinary day', 'extra\u00adordinary')).toEqual(['extraordinary']);
            // They are not spaces: the words still have to be apart to match apart.
            expect(hit('two\u200bwords', 'two words')).toEqual([]);
        });

        it('a typed hyphen finds non-breaking hyphens and dashes, and vice versa', () => {
            expect(hit('a well\u2011known date, 1914\u20131918', 'well-known')).toEqual(['well\u2011known']);
            expect(hit('a well\u2011known date, 1914\u20131918', '1914-1918')).toEqual(['1914\u20131918']);
            expect(hit('a well-known date', 'well\u2011known')).toEqual(['well-known']);
        });

        it('an accented letter matches composed or decomposed', () => {
            const composed = 'caf\u00e9';
            const decomposed = 'cafe\u0301';
            expect(hit(`the ${decomposed} door`, composed)).toEqual([decomposed]);
            expect(hit(`the ${composed} door`, decomposed)).toEqual([composed]);
            expect(hit(`the ${composed} door`, 'CAF\u00c9')).toEqual([composed]);
        });

        it('three dots find an ellipsis, and vice versa', () => {
            expect(hit('Well\u2026 perhaps', 'well... perhaps')).toEqual(['Well\u2026 perhaps']);
            expect(hit('Well... perhaps', 'well\u2026 perhaps')).toEqual(['Well... perhaps']);
        });

        it('a query of invisible characters only finds nothing', () => {
            expect(hit('extra\u00adordinary', '\u00ad')).toEqual([]);
        });
    });

    describe('regression: an excerpt never shows half an emoji', () => {
        it('keeps the surrogate pairs at both edges whole and the match aligned', () => {
            const faces = '\u{1F600}'.repeat(30);
            // The 40-unit context edges fall between two pairs, then inside one.
            for (const [before, after] of [['x ', ' y'], ['xy ', ' yz']]) {
                engine.indexBook('emoji', [
                    { id: 's', href: 'c.xhtml', text: `${faces}${before}needle${after}${faces}` },
                ]);
                const [result] = engine.searchDetailed('emoji', 'needle').results;
                expect(result.excerpt).not.toMatch(/\p{Surrogate}/u);
                expect(
                    result.excerpt.substr(result.matchStartInExcerpt ?? -1, result.matchLengthInExcerpt),
                ).toBe('needle');
            }
        });
    });

    describe('regression: Chinese typed text matches its typeset form', () => {
        const hit = (text: string, query: string) => {
            engine.indexBook('zh', [{ id: '1', href: 'c.html', text }]);
            const { results } = engine.searchDetailed('zh', query);
            return results.map((r) => text.substring(r.charOffset, r.charOffset + r.matchLength));
        };

        it('matches punctuation, digits and letters of either width', () => {
            expect(hit('他说：你好，世界（一）！', '他说:你好,世界(一)!')).toEqual(['他说：你好，世界（一）！']);
            expect(hit('他说:你好,世界', '他说：你好，世界')).toEqual(['他说:你好,世界']);
            expect(hit('在２０２４年ＡＢＣ公司', '2024年abc公司')).toEqual(['２０２４年ＡＢＣ公司']);
            expect(hit('在2024年ABC公司', '２０２４年ａｂｃ')).toEqual(['2024年ABC']);
        });

        it('keeps a range or bracket character literal inside a class', () => {
            expect(hit('甲-乙－丙', '-')).toEqual(['-', '－']);
            expect(hit('甲[乙］', '[乙]')).toEqual(['[乙］']);
            expect(hit('甲\\乙^丙', '\\乙^')).toEqual(['\\乙^']);
        });

        it('matches corner brackets with curly and straight quotes', () => {
            expect(hit('他道：「好『極』了」', '“好‘極’了”')).toEqual(['「好『極』了」']);
            expect(hit('他道：“好了”', '「好了」')).toEqual(['“好了”']);
            expect(hit('他道：「好了」', '"好了"')).toEqual(['「好了」']);
            expect(hit('“Hello” he said', '‘Hello')).toEqual([]);
        });

        it('matches a word split by a line break or spacing in the book', () => {
            expect(hit('今天的天\n    气很好', '天气')).toEqual(['天\n    气']);
            expect(hit('第　一　章', '第一章')).toEqual(['第　一　章']);
            expect(hit('我用 iPhone 手机', '用iPhone手机')).toEqual(['用 iPhone 手机']);
            expect(hit('葛\u{e0100}城', '葛城')).toEqual(['葛\u{e0100}城']);
        });

        it('ignores a space typed between Chinese characters', () => {
            expect(hit('张三丰来了', '张 三丰')).toEqual(['张三丰']);
            expect(hit('张三丰来了', '张　三丰')).toEqual(['张三丰']);
            expect(hit('我用iPhone', '用 iphone')).toEqual(['用iPhone']);
        });

        it('does not join two paragraphs, or two Latin words', () => {
            expect(hit('他来了\n　　天黑了', '了天')).toEqual([]);
            expect(hit('他来了\n\n天黑了', '了天')).toEqual([]);
            expect(hit('ice cream 冰', 'icecream')).toEqual([]);
            expect(hit('icecream 冰', 'ice cream')).toEqual([]);
        });

        it('matches radicals and compatibility ideographs that look the same', () => {
            // U+2F08 for 人 and U+2F2D for 山, as PDF conversions emit them.
            expect(hit('\u2f08\u2f2d\u2f08海', '人山人海')).toEqual(['\u2f08\u2f2d\u2f08海']);
            expect(hit('音\uf914', '音樂')).toEqual(['音\uf914']);
            expect(hit('音樂', '音\uf914')).toEqual(['音樂']);
        });

        it('cuts the excerpt between characters, never through a rare one', () => {
            const text = '𠮷'.repeat(30) + '一目标二' + '𠮷'.repeat(30);
            engine.indexBook('cut', [{ id: '1', href: 'c.html', text }]);
            const [r] = engine.searchDetailed('cut', '目标').results;
            expect(r.excerpt).not.toMatch(/[\ud800-\udfff]/u); // lone halves only, under /u
            expect(r.excerpt.substr(r.matchStartInExcerpt!, r.matchLengthInExcerpt)).toBe('目标');
        });

        it('finds a word in a book annotated with ruby readings', () => {
            const text = (html: string) => {
                const el = document.createElement('div');
                el.innerHTML = html;
                return el.textContent;
            };
            const pinyin = text('<ruby>床<rt>chuáng</rt></ruby><ruby>前<rt>qián</rt></ruby><ruby>明<rt>míng</rt></ruby>');
            expect(hit(pinyin, '床前明')).toEqual(['床chuáng前qián明']);
            expect(hit(text('<ruby>我<rp>(</rp><rt>wǒ</rt><rp>)</rp>的<rt>de</rt>书<rt>shū</rt></ruby>'), '我的书')).toHaveLength(1);
            expect(hit(text('<ruby>明月<rt>míng yuè</rt></ruby>光'), '明月光')).toHaveLength(1);
            expect(hit(text('<ruby>學<rt>ㄒㄩㄝˊ</rt></ruby><ruby>生<rt>ㄕㄥ</rt></ruby>'), '學生')).toHaveLength(1);
            // Ordinary Latin text between two characters is not a reading.
            expect(hit('他说hello她', '说她')).toEqual([]);
        });

        it('matches the name separator, dashes and ellipsis in any code point', () => {
            expect(hit('列夫‧托尔斯泰、列夫・托尔斯泰、列夫•托尔斯泰', '列夫·托尔斯泰')).toHaveLength(3);
            expect(hit('他说──算了⋯⋯', '——算了……')).toEqual(['──算了⋯⋯']);
        });
    });

    describe('searchDetailed (Phase 7 §F: per-occurrence offsets + honest truncation)', () => {
        it('reports charOffset/matchLength/occurrence against the ORIGINAL string', () => {
            const text = 'Apple banana apple orange Apple.';
            engine.indexBook('occ', [{ id: '1', href: 'chap1.html', text, title: 'Fruit' }]);

            const { results, truncated } = engine.searchDetailed('occ', 'apple');

            expect(truncated).toBe(false);
            expect(results.map((r) => r.occurrence)).toEqual([1, 2, 3]);
            expect(results.map((r) => r.charOffset)).toEqual([0, 13, 26]);
            for (const r of results) {
                expect(text.substring(r.charOffset, r.charOffset + r.matchLength).toLowerCase()).toBe('apple');
                expect(r.sectionTitle).toBe('Fruit');
                expect(r.cfi).toBeUndefined(); // CFI is resolved lazily, never by the engine
            }
        });

        it('sets truncated instead of silently capping', () => {
            engine.indexBook('cap', [{ id: '1', href: 'limit.html', text: 'repeat '.repeat(100) }]);

            const capped = engine.searchDetailed('cap', 'repeat');
            expect(capped.results).toHaveLength(50);
            expect(capped.truncated).toBe(true);

            const generous = engine.searchDetailed('cap', 'repeat', { limit: 200 });
            expect(generous.results).toHaveLength(100);
            expect(generous.truncated).toBe(false);
        });

        it('treats the query as an escaped literal (regex metacharacters inert)', () => {
            engine.indexBook('lit', [{ id: '1', href: 'c.html', text: 'a (b) c .* d' }]);
            expect(engine.searchDetailed('lit', '.*').results).toHaveLength(1);
            expect(engine.searchDetailed('lit', '(b)').results).toHaveLength(1);
            expect(engine.searchDetailed('lit', 'x+').results).toHaveLength(0);
        });
    });

    describe('int8 quantize/cosine compute (Increment B §2.3/§4.4 pure helpers)', () => {
        /** Reference float32 cosine for the recall-tolerance comparison. */
        const floatCosine = (a: Float32Array, b: Float32Array): number => {
            let dot = 0;
            let aSq = 0;
            let bSq = 0;
            for (let i = 0; i < a.length; i++) {
                dot += a[i] * b[i];
                aSq += a[i] * a[i];
                bSq += b[i] * b[i];
            }
            if (aSq === 0 || bSq === 0) return 0;
            return dot / (Math.sqrt(aSq) * Math.sqrt(bSq));
        };

        it('quantize/dequantize round-trips within one int8 step', () => {
            const vec = new Float32Array([0.5, -0.25, 1.0, -1.0, 0.1, 0.0]);
            const { vectors, scale } = engine.quantizeInt8PerVector(vec);

            // scale = max(|v|)/127 = 1.0/127, so the dequantized value is
            // within ±scale (half-step rounding) of the original.
            expect(scale).toBeCloseTo(1.0 / 127, 12);
            for (let i = 0; i < vec.length; i++) {
                expect(Math.abs(vectors[i] * scale - vec[i])).toBeLessThanOrEqual(scale);
            }
            // The max-magnitude component maps to the int8 extreme.
            expect(vectors[2]).toBe(127);
            expect(vectors[3]).toBe(-127);
        });

        it('treats an all-zero vector as scale 0 with a zero int8 row', () => {
            const { vectors, scale } = engine.quantizeInt8PerVector(new Float32Array([0, 0, 0]));
            expect(scale).toBe(0);
            expect(Array.from(vectors)).toEqual([0, 0, 0]);
        });

        it('int8 cosine ≈ reference float32 cosine within recall tolerance', () => {
            const cases: [number[], number[]][] = [
                [[1, 0, 0, 0], [1, 0, 0, 0]], // identical unit vectors → 1
                [[1, 0, 0, 0], [0, 1, 0, 0]], // orthogonal → 0
                [[1, 1, 0, 0], [1, 0, 0, 0]], // 45° → ~0.707
                [[0.2, -0.7, 0.5, 0.1], [0.1, -0.6, 0.55, 0.3]], // near, non-unit
                [[-3, 4, 0, 0], [3, -4, 0, 0]], // anti-parallel → -1
            ];

            for (const [aArr, bArr] of cases) {
                const a = Float32Array.from(aArr);
                const b = Float32Array.from(bArr);
                const qa = engine.quantizeInt8PerVector(a);
                const qb = engine.quantizeInt8PerVector(b);

                const reference = floatCosine(a, b);
                // int8Cosine returns the BEST cosine; non-negative cases match
                // directly. Anti-parallel collapses to 0 (best of a single
                // negative row) — assert the sign-aware single-row formula
                // instead by checking against a clamped reference.
                const got = engine.int8Cosine(qa.vectors, qa.scale, qb.vectors, qb.scale, a.length);
                const expected = Math.max(0, reference);
                expect(Math.abs(got - expected)).toBeLessThan(0.02);
            }
        });

        it('returns the BEST cosine across a packed multi-row corpus', () => {
            const dims = 3;
            // Two packed query candidate rows: one orthogonal, one identical.
            const target = Float32Array.from([1, 0, 0]);
            const qt = engine.quantizeInt8PerVector(target);

            const orthogonal = engine.quantizeInt8PerVector(Float32Array.from([0, 1, 0]));
            const identical = engine.quantizeInt8PerVector(Float32Array.from([1, 0, 0]));

            const packed = new Int8Array(dims * 2);
            packed.set(orthogonal.vectors, 0);
            packed.set(identical.vectors, dims);
            // A single shared scale is fine here (both rows are unit-magnitude).
            const best = engine.int8Cosine(packed, identical.scale, qt.vectors, qt.scale, dims);
            expect(best).toBeCloseTo(1, 2);
        });

        it('treats a zero-scale operand as a cosine of 0', () => {
            const a = engine.quantizeInt8PerVector(Float32Array.from([0, 0, 0]));
            const b = engine.quantizeInt8PerVector(Float32Array.from([1, 2, 3]));
            expect(engine.int8Cosine(a.vectors, a.scale, b.vectors, b.scale, 3)).toBe(0);
            expect(engine.int8Cosine(b.vectors, b.scale, a.vectors, a.scale, 3)).toBe(0);
        });

        describe('rankInt8 (Increment D §2: search-side top-k cosine ranking)', () => {
            it('ranks packed rows by cosine, top-k descending, matching a float reference', () => {
                const dims = 4;
                // Corpus rows in deliberately scrambled relevance order vs the query.
                const corpus = [
                    Float32Array.from([0, 1, 0, 0]),       // orthogonal → 0
                    Float32Array.from([0.9, 0.1, 0, 0]),   // near the query → high
                    Float32Array.from([1, 0, 0, 0]),       // identical → best
                    Float32Array.from([0.4, 0.6, 0.2, 0]), // middling
                ];
                const query = Float32Array.from([1, 0, 0, 0]);

                const packed = new Int8Array(corpus.length * dims);
                const scales = new Float32Array(corpus.length);
                corpus.forEach((vec, i) => {
                    const { vectors, scale } = engine.quantizeInt8PerVector(vec);
                    packed.set(vectors, i * dims);
                    scales[i] = scale;
                });
                const q = engine.quantizeInt8PerVector(query);

                const ranked = engine.rankInt8(packed, scales, q.vectors, q.scale, dims, 3);

                // Reference float ranking: row 2 (identical) > row 1 (near) > row 3.
                // Row 0 is orthogonal (cosine ~0) → excluded from the top-3.
                expect(ranked.map((r) => r.row)).toEqual([2, 1, 3]);

                // Each returned cosine ≈ the float reference within the int8 tolerance
                // the existing int8Cosine test uses (<0.02).
                for (const { row, cosine } of ranked) {
                    const reference = floatCosine(corpus[row], query);
                    expect(Math.abs(cosine - Math.max(0, reference))).toBeLessThan(0.02);
                }
            });

            it('respects the limit and drops zero-cosine rows', () => {
                const dims = 3;
                const corpus = [
                    Float32Array.from([1, 0, 0]),  // identical
                    Float32Array.from([0, 1, 0]),  // orthogonal → 0, dropped
                    Float32Array.from([0.7, 0.7, 0]),
                ];
                const query = Float32Array.from([1, 0, 0]);
                const packed = new Int8Array(corpus.length * dims);
                const scales = new Float32Array(corpus.length);
                corpus.forEach((vec, i) => {
                    const { vectors, scale } = engine.quantizeInt8PerVector(vec);
                    packed.set(vectors, i * dims);
                    scales[i] = scale;
                });
                const q = engine.quantizeInt8PerVector(query);

                // limit 1 keeps only the best row.
                expect(engine.rankInt8(packed, scales, q.vectors, q.scale, dims, 1).map((r) => r.row)).toEqual([0]);

                // limit 10: the orthogonal row (cosine 0) is excluded, so only 2 survive.
                const all = engine.rankInt8(packed, scales, q.vectors, q.scale, dims, 10);
                expect(all.map((r) => r.row)).toEqual([0, 2]);
            });

            it('returns [] for a zero-scale query or a non-positive limit/dims', () => {
                const dims = 3;
                const corpus = engine.quantizeInt8PerVector(Float32Array.from([1, 0, 0]));
                const q = engine.quantizeInt8PerVector(Float32Array.from([1, 0, 0]));
                expect(engine.rankInt8(corpus.vectors, Float32Array.from([corpus.scale]), q.vectors, 0, dims, 5)).toEqual([]);
                expect(engine.rankInt8(corpus.vectors, Float32Array.from([corpus.scale]), q.vectors, q.scale, dims, 0)).toEqual([]);
                expect(engine.rankInt8(corpus.vectors, Float32Array.from([corpus.scale]), q.vectors, q.scale, 0, 5)).toEqual([]);
            });
        });
    });

    describe('regression: linear-scan throughput budget (absorbed from search-engine.perf.test.ts)', () => {
        it('scans a 2M-char no-match corpus within budget', () => {
            // No matches: early returns would hide the full-scan cost.
            const sections = Array.from({ length: 200 }, (_, i) => ({
                id: `sec-${i}`,
                href: `sec-${i}.xhtml`,
                text: 'abcdefghi '.repeat(1000),
            }));
            engine.initIndex('perf-book');
            engine.addDocuments('perf-book', sections);

            const start = performance.now();
            const results = search(engine, 'perf-book', 'APPLE');
            const duration = performance.now() - start;

            expect(results).toHaveLength(0);
            // Generous CI budget: a literal scan of 2M chars sits well under
            // 100ms; a 3s breach means the scan went accidentally quadratic.
            expect(duration).toBeLessThan(3000);
        });
    });

    describe('findBestSentences (Ternlight on-device re-ranking)', () => {

        it('correctly ranks sentences and returns the best matching index', async () => {
            const query = 'Hello universe';
            const chunksSentences = [
                ['Completely unrelated text.', 'Hello world!', 'Testing code.']
            ];
            const best = await engine.findBestSentences(query, chunksSentences);
            expect(best).toHaveLength(1);
            // 'Hello world!' is semantically closest to 'Hello universe' than the other options.
            expect(best[0].index).toBe(1);
            expect(best[0].cosine).toBeGreaterThan(0.5);
        });

        it('handles empty input gracefully', async () => {
            const best = await engine.findBestSentences('test', []);
            expect(best).toEqual([]);
        });

        it('handles chunks with empty sentences or only whitespace', async () => {
            const best = await engine.findBestSentences('test', [['   ', '', 'actual content']]);
            expect(best).toHaveLength(1);
            expect(best[0].index).toBe(2);
        });

        describe('regression: repeated texts are embedded once', () => {
            it('runs the model only for texts it has not seen, with the same scores', async () => {
                const tern = await import('@ternlight/mini');
                const sentence = 'The whale breached beside the boat.';
                const [fresh] = await engine.findBestSentences('sea voyage', [[sentence]]);

                const known = (engine as unknown as { sentenceEmbeddings: Map<string, Float32Array> })
                    .sentenceEmbeddings;
                const queryVector = known.get('sea voyage');
                expect([...known.keys()]).toEqual(['sea voyage', sentence]);
                expect(queryVector).toEqual(tern.embed('sea voyage'));

                const [again] = await engine.findBestSentences('sea voyage', [[sentence, 'A second line.']]);
                expect(again.scores[0]).toBe(fresh.scores[0]);
                // The same vector objects are still in use: nothing was re-embedded.
                expect(known.get('sea voyage')).toBe(queryVector);
                expect(known.size).toBe(3);
            });
        });
    });
});
