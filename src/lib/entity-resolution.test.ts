import { describe, it, expect, vi } from 'vitest';
import { normalizeMetadata, generateMatchKey, generateWorkKey, isGenericTitle, primaryAuthorKey, volumesConflict } from './entity-resolution';
import { parseMarkup } from './epub/structure/markup';
import { parsePackageMetadata, principalAuthor } from './epub/structure/packageMetadata';

describe('entity-resolution', () => {

    describe('normalizeMetadata', () => {

        // --- Edge cases: empty/null inputs ---

        it('should return empty string for empty input', () => {
            expect(normalizeMetadata("")).toBe("");
        });

        it('should return empty string for undefined-like input', () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            expect(normalizeMetadata(undefined as any)).toBe("");
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            expect(normalizeMetadata(null as any)).toBe("");
        });

        // --- Step 1: Lowercasing ---

        it('should lowercase all characters', () => {
            expect(normalizeMetadata("ALL SYSTEMS RED")).toBe("all systems red");
        });

        it('should handle mixed case', () => {
            expect(normalizeMetadata("The Hitchhiker's Guide")).toBe("the hitchhikers guide");
        });

        // --- Step 2: File extension stripping ---

        it('should strip .epub extension', () => {
            expect(normalizeMetadata("All Systems Red.epub")).toBe("all systems red");
        });

        it('should strip .pdf extension', () => {
            expect(normalizeMetadata("Project Hail Mary.pdf")).toBe("project hail mary");
        });

        it('should strip .mobi extension', () => {
            expect(normalizeMetadata("Dune.mobi")).toBe("dune");
        });

        it('should strip .azw3 extension', () => {
            expect(normalizeMetadata("Foundation.azw3")).toBe("foundation");
        });

        it('should strip extensions case-insensitively', () => {
            expect(normalizeMetadata("Book.EPUB")).toBe("book");
        });

        it('should NOT strip extension if it appears mid-string', () => {
            // "something.epub more text" — the regex only strips trailing extensions
            expect(normalizeMetadata("file.epub.bak")).toBe("file epub bak");
        });

        // --- Step 3: Parenthetical/bracket removal ---

        it('should remove parenthetical metadata', () => {
            expect(normalizeMetadata("Dune (Deluxe Edition)")).toBe("dune");
        });

        it('should remove bracketed metadata', () => {
            expect(normalizeMetadata("Dune [Special Edition]")).toBe("dune");
        });

        it('should remove multiple bracketed sections', () => {
            expect(normalizeMetadata("Dune [v2] (2021 Reprint)")).toBe("dune");
        });

        it('should handle nested brackets gracefully (non-greedy match)', () => {
            expect(normalizeMetadata("Title (a) Middle (b)")).toBe("title middle");
        });

        // --- Step 4: Structural punctuation → spaces ---

        it('should convert hyphens to spaces', () => {
            expect(normalizeMetadata("The Three-Body Problem")).toBe("the three body problem");
        });

        it('should convert underscores to spaces', () => {
            expect(normalizeMetadata("The_Murderbot_Diaries")).toBe("the murderbot diaries");
        });

        it('should convert colons to spaces', () => {
            expect(normalizeMetadata("Project: Hail Mary")).toBe("project hail mary");
        });

        it('should convert commas to spaces', () => {
            expect(normalizeMetadata("Flowers for Algernon, Daniel Keyes")).toBe("flowers for algernon daniel keyes");
        });

        it('should convert periods to spaces', () => {
            expect(normalizeMetadata("Dr. Jekyll and Mr. Hyde")).toBe("dr jekyll and mr hyde");
        });

        it('should handle multiple punctuation types together', () => {
            expect(normalizeMetadata("Title-with_mixed:punctuation,and.dots")).toBe("title with mixed punctuation and dots");
        });

        // --- Step 5: Quote/apostrophe deletion ---

        it('should remove single quotes', () => {
            expect(normalizeMetadata("Don't")).toBe("dont");
        });

        it('should remove double quotes', () => {
            expect(normalizeMetadata('"Hello"')).toBe("hello");
        });

        it('should remove curly/smart apostrophes', () => {
            expect(normalizeMetadata("The Handmaid\u2019s Tale")).toBe("the handmaids tale");
        });

        it('should remove curly/smart double quotes', () => {
            expect(normalizeMetadata("\u201CHello\u201D")).toBe("hello");
        });

        // --- Step 6: Whitespace collapse ---

        it('should collapse multiple spaces', () => {
            expect(normalizeMetadata("Title    with   spaces")).toBe("title with spaces");
        });

        it('should trim leading/trailing whitespace', () => {
            expect(normalizeMetadata("  Padded Title  ")).toBe("padded title");
        });

        it('should collapse whitespace left from bracket removal', () => {
            expect(normalizeMetadata("Title [edition]  Extra")).toBe("title extra");
        });

        // --- Step 8: Unknown author nullification ---

        it('should return empty string for "Unknown Author"', () => {
            expect(normalizeMetadata("Unknown Author")).toBe("");
        });

        it('should return empty string for "unknown author" (already lowercased)', () => {
            expect(normalizeMetadata("unknown author")).toBe("");
        });

        it('should return empty string for "UNKNOWN AUTHOR" (uppercase)', () => {
            expect(normalizeMetadata("UNKNOWN AUTHOR")).toBe("");
        });

        it('should NOT nullify partial matches like "Unknown Author Jr"', () => {
            expect(normalizeMetadata("Unknown Author Jr")).toBe("unknown author jr");
        });

        // --- Full pipeline (combined) ---

        it('should handle a realistic messy title: extension + brackets + underscores', () => {
            expect(normalizeMetadata("All_Systems_Red_(Murderbot_Diaries_1).epub"))
                .toBe("all systems red");
        });

        it('should handle a realistic author with edition noise', () => {
            expect(normalizeMetadata("Martha Wells [Tor.com]"))
                .toBe("martha wells");
        });

        it('should handle hyphens and colons in subtitles', () => {
            expect(normalizeMetadata("Sapiens: A Brief History of Humankind - Yuval Noah Harari"))
                .toBe("sapiens a brief history of humankind yuval noah harari");
        });
    });

    describe('generateMatchKey', () => {

        it('should combine normalized title and author', () => {
            expect(generateMatchKey("All Systems Red", "Martha Wells"))
                .toBe("all systems red martha wells");
        });

        it('should match despite extension in title', () => {
            const key1 = generateMatchKey("All Systems Red.epub", "Martha Wells");
            const key2 = generateMatchKey("All Systems Red", "Martha Wells");
            expect(key1).toBe(key2);
        });

        it('should match despite underscores vs spaces', () => {
            const key1 = generateMatchKey("The_Three_Body_Problem", "Liu Cixin");
            const key2 = generateMatchKey("The Three Body Problem", "Liu Cixin");
            expect(key1).toBe(key2);
        });

        it('should match despite brackets in one dataset', () => {
            const key1 = generateMatchKey("Dune [Deluxe Edition]", "Frank Herbert");
            const key2 = generateMatchKey("Dune", "Frank Herbert");
            expect(key1).toBe(key2);
        });

        it('should match despite colon vs no colon', () => {
            const key1 = generateMatchKey("Project: Hail Mary", "Andy Weir");
            const key2 = generateMatchKey("Project Hail Mary", "Andy Weir");
            expect(key1).toBe(key2);
        });

        it('should match despite apostrophe differences', () => {
            const key1 = generateMatchKey("The Hitchhiker's Guide", "Douglas Adams");
            const key2 = generateMatchKey("The Hitchhikers Guide", "Douglas Adams");
            expect(key1).toBe(key2);
        });

        it('should match despite smart quotes vs straight quotes', () => {
            const key1 = generateMatchKey("The Hitchhiker\u2019s Guide", "Douglas Adams");
            const key2 = generateMatchKey("The Hitchhiker's Guide", "Douglas Adams");
            expect(key1).toBe(key2);
        });

        it('should collapse unknown author to empty', () => {
            const key = generateMatchKey("Orphan Book", "Unknown Author");
            expect(key).toBe("orphan book");
        });

        it('should handle empty author gracefully', () => {
            const key = generateMatchKey("Solo Title", "");
            expect(key).toBe("solo title");
        });

        it('should handle empty title gracefully', () => {
            const key = generateMatchKey("", "Solo Author");
            expect(key).toBe("solo author");
        });

        it('should handle both empty gracefully', () => {
            const key = generateMatchKey("", "");
            expect(key).toBe("");
        });

        // --- Real-world cross-dataset scenarios ---

        it('should reconcile a Goodreads CSV title with an EPUB filename-derived title', () => {
            // Reading list from CSV import: clean title
            // Inventory from EPUB ingestion: filename-derived title with extension
            const csvKey = generateMatchKey("Crazy Rich Asians", "Kevin Kwan");
            const epubKey = generateMatchKey("Crazy_Rich_Asians.epub", "Kevin Kwan");
            expect(csvKey).toBe(epubKey);
        });

        it('should reconcile metadata with edition brackets and commas in author', () => {
            const key1 = generateMatchKey("War and Peace [Penguin Classics]", "Tolstoy, Leo");
            const key2 = generateMatchKey("War and Peace", "Tolstoy Leo");
            expect(key1).toBe(key2);
        });

        it('should NOT false-match genuinely different books', () => {
            const key1 = generateMatchKey("Crazy Love", "Francis Chan");
            const key2 = generateMatchKey("Crazy Rich Asians", "Kevin Kwan");
            expect(key1).not.toBe(key2);
        });

        it('should NOT false-match books with same title but different authors', () => {
            const key1 = generateMatchKey("Crazy Love", "Francis Chan");
            const key2 = generateMatchKey("Crazy Love", "Leslie Morgan Steiner");
            expect(key1).not.toBe(key2);
        });
    });

    // ============================================================
    // CHALLENGING REAL-WORLD PAIRS
    // These test cases are derived from actual e-book library data
    // where structural discrepancies between export formats cause
    // entity resolution failures.
    // ============================================================
    describe('challenging real-world pairs', () => {

        // --- SHOULD MATCH ---

        it('C1: Punctuation sanitization — underscore for colon in subtitle', () => {
            // The file system export replaces colons with underscores
            const key1 = generateMatchKey(
                "Empowered Witness_ Politics, Culture, and the Spiritual Mission of the Church",
                "Alan D. Strange, Kevin DeYoung"
            );
            const key2 = generateMatchKey(
                "Empowered Witness: Politics, Culture, and the Spiritual Mission of the Church",
                "Alan D. Strange, Kevin DeYoung"
            );
            expect(key1).toBe(key2);
        });

        it('C2: Edition metadata + extension bleed — author baked into filename title', () => {
            // JSON tracks "Crazy Love" but filename has "Francis Chan - Crazy Love (Revised and Updated).epub"
            const key1 = generateMatchKey(
                "Francis Chan - Crazy Love (Revised and Updated).epub",
                "Francis Chan"
            );
            const key2 = generateMatchKey(
                "Crazy Love",
                "Francis Chan"
            );
            expect(key1).toBe(key2);
        });

        it('C3: Encoding/diacritics — non-ASCII characters preserved across formats', () => {
            const key1 = generateMatchKey(
                "Biblical Theology_ A Canonical, Thematic, and Ethical Approach",
                "Andreas J. Köstenberger, Gregory Goswell"
            );
            const key2 = generateMatchKey(
                "Biblical Theology: A Canonical, Thematic, and Ethical Approach",
                "Andreas J. Köstenberger, Gregory Goswell"
            );
            expect(key1).toBe(key2);
        });

        it('C4: Missing metadata fallback — snake_case filename with extension as title', () => {
            const key1 = generateMatchKey(
                "five_lies_of_our_anti-christian_age_1.epub",
                "Unknown Author"
            );
            const key2 = generateMatchKey(
                "five lies of our anti christian age 1",
                "Unknown Author"
            );
            expect(key1).toBe(key2);
        });

        it('C5: Whitespace anomalies — colon stripped leaving double space, plus extension', () => {
            const key1 = generateMatchKey(
                "Anxious Generation  How the Great Rewiring of Childhood.epub",
                "Unknown Author"
            );
            const key2 = generateMatchKey(
                "Anxious Generation: How the Great Rewiring of Childhood",
                "Unknown Author"
            );
            expect(key1).toBe(key2);
        });

        it('C7: Apostrophes + double underscores — __ representing colon-space', () => {
            // "Fool's Gold__" vs "Fools Gold:"
            const key1 = generateMatchKey(
                "Fool's Gold__ Discerning Truth in an Age of Error",
                "John MacArthur"
            );
            const key2 = generateMatchKey(
                "Fools Gold: Discerning Truth in an Age of Error",
                "John MacArthur"
            );
            expect(key1).toBe(key2);
        });

        it('C10: Extraneous contributor roles — "gen. ed." noise in author field', () => {
            const key1 = generateMatchKey(
                "1 Samuel: Looking for a Leader",
                "John Woodhouse, R. Kent Hughes, gen. ed."
            );
            const key2 = generateMatchKey(
                "1 Samuel: Looking for a Leader",
                "John Woodhouse, R. Kent Hughes"
            );
            expect(key1).toBe(key2);
        });

        // --- SHOULD NOT MATCH (collision guards) ---

        it('C6: Collision risk — same base title, different subtitles (should NOT match)', () => {
            const key1 = generateMatchKey(
                "Redeeming Our Thinking about History",
                "Vern S. Poythress"
            );
            const key2 = generateMatchKey(
                "Redeeming Our Thinking about History_ A God-Centered Approach",
                "Vern S. Poythress"
            );
            expect(key1).not.toBe(key2);
        });

        it('C11: Sequel volume collision — distinguished only by trailing integer (should NOT match)', () => {
            const key1 = generateMatchKey(
                "Wind and Truth 1.epub",
                "Unknown Author"
            );
            const key2 = generateMatchKey(
                "Wind and Truth.epub",
                "Unknown Author"
            );
            expect(key1).not.toBe(key2);
        });

        // --- INHERENTLY UNSOLVABLE with pure normalization ---
        // These document known limitations where cross-field heuristics
        // or substring matching would be needed, which risk false positives.

        it('C8: OS-level truncation — truncated title cannot match full title (documents limitation)', () => {
            // The OS or export script truncated "Brain Science..." to "Brain.epub"
            // This is lossy data — no normalization can recover lost words.
            const key1 = generateMatchKey(
                "The Other Half of Church Christian Community, Brain.epub",
                "Unknown Author"
            );
            const key2 = generateMatchKey(
                "The Other Half of Church: Christian Community, Brain Science, and Overcoming Spiritual Stagnation",
                "Unknown Author"
            );
            // These CANNOT match without substring/prefix matching, which would cause false positives
            expect(key1).not.toBe(key2);
        });

        it('C9: Author baked into title — cross-field heuristic needed (documents limitation)', () => {
            // title1 = "R. Kent Hughes - John.epub", author1 = "Unknown Author"
            // title2 = "John", author2 = "R. Kent Hughes"
            // The author is in the title field on one side and the author field on the other.
            const key1 = generateMatchKey(
                "R. Kent Hughes - John.epub",
                "Unknown Author"
            );
            const key2 = generateMatchKey(
                "John",
                "R. Kent Hughes"
            );
            // The words are the SAME but in different order, so the keys differ.
            // Solving this requires "Author - Title" pattern detection, a different algorithm.
            expect(key1).not.toBe(key2);
        });
    });
});

describe('primaryAuthorKey', () => {
    it.each([
        'Ada B. Marsh',
        'Marsh, Ada B.',
        'ADA B. MARSH',
        'Ada B. Marsh and Bo Quill',
        'Ada B. Marsh, Bo Quill, and Cy Reed',
        'Marsh, Ada B. & Quill, Bo',
        'Ada B. Marsh; Bo Quill, gen. ed.',
        'Edited by Ada B. Marsh',
        'Ada B. Marsh, eds.',
        'Ada B. Marsh, MD',
        'Ada B. Marsh Jr.',
    ])('is the same person: %s', (author) => {
        expect(primaryAuthorKey(author)).toBe('ada b marsh');
    });

    it('keeps different people, scripts and surnames with particles apart', () => {
        expect(primaryAuthorKey('Bo Quill and Ada B. Marsh')).not.toBe(primaryAuthorKey('Ada B. Marsh'));
        expect(primaryAuthorKey('van der Berg, Ada')).toBe(primaryAuthorKey('Ada van der Berg'));
        expect(primaryAuthorKey('Zoë Marsh')).toBe(primaryAuthorKey('Zoe Marsh'));
        expect(primaryAuthorKey('林小雨、陳大文')).toBe(primaryAuthorKey('林小雨'));
    });

    it('regression: takes Ed for a person and "ed." for a role', () => {
        expect(primaryAuthorKey('Marsh, Ed')).toBe('ed marsh');
        expect(primaryAuthorKey('Ed Marsh')).toBe('ed marsh');
        expect(primaryAuthorKey('Ada Marsh, ed.')).toBe('ada marsh');
        expect(primaryAuthorKey('Ada Marsh, gen ed')).toBe('ada marsh');
        expect(primaryAuthorKey('Ada Marsh and Bo Quill, eds')).toBe('ada marsh');
    });

    // Rows written by an earlier build hold the declared string, rows of this one the derived name.
    it.each([
        'Ada B. Marsh, Bo Quill, general editor',
        'Marsh, Ada B. & Quill, Bo C.',
        'Marsh, Ed',
        'Marsh, Ed.',
        'Marsh, Jr., Ada',
        'Marsh Jr., Ada Bell',
        'Marsh, Ada, Jr.',
        'Ada Marsh, M.D.',
        'Ada Marsh, MPH, BSN',
        'Marsh, Ada, 1950-2001',
        'Marsh Quill, Ada',
        'van der Berg, Ada',
        'Plato, Cicero, and Seneca',
        'Ada Marsh (Author), Bo Quill (Illustrator)',
        'Ada Marsh [author], Bo Quill [editor]',
        'Ada Marsh, translated by Bo Quill',
        'Ada Marsh w/ Bo Quill',
        'Ada Marsh; translated from the German by Bo Quill',
        'Ada Q. Marsh, Senior Pastor',
        'Ada Marsh, MD/PhD',
        'Ward, JR',
        'Homer, Bo Quill',
        'by Ada Marsh',
        '林小雨、陳大文',
    ])('regression: is the same before and after the import reads "%s"', (declared) => {
        const opf = `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:creator>${declared.replace('&', '&amp;')}</dc:creator></metadata></package>`;
        const { author } = principalAuthor(parsePackageMetadata(parseMarkup(opf)));
        expect(primaryAuthorKey(author!)).toBe(primaryAuthorKey(declared));
    });

    it.each(['(', '[', '(a) ', ', ', 'by ', '.', 'book '])('regression: a line of %j is keyed in no time', (part) => {
        const text = part.repeat(30_000);
        const started = performance.now();
        generateWorkKey(text, 'Ada Marsh');
        generateMatchKey(text, text);
        primaryAuthorKey(text);
        volumesConflict(text, 'vol 2');
        expect(performance.now() - started).toBeLessThan(500);
    });

    it('is empty for nobody', () => {
        expect(primaryAuthorKey('')).toBe('');
        expect(primaryAuthorKey('Unknown Author')).toBe('');
    });
});

describe('isGenericTitle', () => {
    it('knows what stands for no title at all', () => {
        expect(['Untitled', ' unknown ', 'Title', ''].filter((t) => !isGenericTitle(t))).toEqual([]);
        expect(['Untitled Lives', 'The Unknown', 'Harbor_v3.indd'].filter(isGenericTitle)).toEqual([]);
    });
});

describe('generateWorkKey', () => {
    it('needs both halves', () => {
        expect(generateWorkKey('The Tide', '')).toBe('');
        expect(generateWorkKey('', 'Ada Marsh')).toBe('');
        expect(generateWorkKey('The Tide', 'Unknown Author')).toBe('');
    });

    it('survives an author list, a sort form and a title cut off in a parenthesis', () => {
        const key = generateWorkKey('Neap (Harbor Light Novella 1)', 'Ada Marsh and Bo Quill');
        expect(generateWorkKey('Neap (Harbor Light', 'Marsh, Ada')).toBe(key);
        expect(generateWorkKey('Spring', 'Ada Marsh')).not.toBe(key);
    });
});

describe('volumesConflict', () => {
    it('is true only when both name a volume and the volumes differ', () => {
        expect(volumesConflict('Harbor - Book 1.epub', 'Harbor - Book 2.epub')).toBe(true);
        expect(volumesConflict('Harbor Vol. II.epub', 'Harbor, Volume 6.epub')).toBe(true);
        expect(volumesConflict('Harbor Vol. II.epub', 'harbor_volume_2.epub')).toBe(false);
        expect(volumesConflict('Harbor Vol. IV.epub', 'harbor_volume_2.epub')).toBe(true);
        expect(volumesConflict('Harbor - Book 2.5.epub', 'Harbor - Book 2.epub')).toBe(true);
        expect(volumesConflict('Harbor - Book 1.epub', 'harbor.epub')).toBe(false);
        expect(volumesConflict('The Book Thief.epub', 'The Book Lover.epub')).toBe(false);
    });
});

describe('regression: Chinese titles of the same book match', () => {
    it.each([
        ['三体：黑暗森林', '三体:黑暗森林'],
        ['三体：黑暗森林', '三体 黑暗森林'],
        ['《三体》', '三体'],
        ['三 体', '三体'],
        ['三体　Ⅱ', '三体Ⅱ'],
        ['活着（精装版）', '活着'],
        ['活着【豆瓣高分】', '活着'],
        ['ＡＩ简史', 'AI简史'],
        ['平凡的世界（第一部）', '平凡的世界 第1部'],
        ['资治通鉴 第十二卷', '资治通鉴（卷12）'],
        ['红楼梦（上）', '红楼梦 上册'],
        ['余华 - 活着', '活着'],
    ])('%s and %s', (a, b) => {
        expect(generateMatchKey(a, '余华')).toBe(generateMatchKey(b, '余华'));
        expect(generateMatchKey(a, '余华')).not.toBe(generateMatchKey('许三观卖血记', '余华'));
    });

    it.each([
        ['红楼梦（上册）', '红楼梦（下册）'],
        ['红楼梦（上）', '红楼梦（下）'],
        ['平凡的世界（第一部）', '平凡的世界（第二部）'],
        ['平凡的世界（一）', '平凡的世界（二）'],
        ['史记【卷十】', '史记【卷一】'],
        ['活着', '活着与我'],
    ])('but %s and %s stay two books', (a, b) => {
        expect(generateMatchKey(a, '余华')).not.toBe(generateMatchKey(b, '余华'));
        expect(generateWorkKey(a, '余华')).not.toBe(generateWorkKey(b, '余华'));
    });
});

describe('regression: Chinese placeholder titles are generic', () => {
    it.each(['未知', '未命名', '无标题', '無標題', '未知书名'])('%s', (title) => {
        expect(isGenericTitle(title)).toBe(true);
    });

    it('does not take 无题 for one, which poems are called', () => {
        expect(isGenericTitle('无题')).toBe(false);
    });
});

describe('regression: Chinese author lines name the same first person', () => {
    it.each([
        ['[美]海明威', '海明威'],
        ['（美）海明威 著', '海明威'],
        ['【英】狄更斯', '狄更斯'],
        ['鲁迅 著', '鲁迅'],
        ['作者：余华', '余华'],
        ['余华著', '余华'],
        ['刘慈欣（作者）', '刘慈欣'],
        ['刘慈欣 (Cixin Liu)', '刘慈欣'],
        ['曹雪芹，高鹗', '曹雪芹'],
        ['曹雪芹、高鹗 著', '曹雪芹'],
        ['曹雪芹 著 高鹗 续', '曹雪芹'],
        ['金庸 著；张三 译', '金庸'],
        ['张三丰等著', '张三丰'],
        ['余, 华', '余华'],
        ['加西亚·马尔克斯', '加西亚 马尔克斯'],
        ['J.K.罗琳', 'J·K·罗琳'],
    ])('%s and %s', (a, b) => {
        expect(primaryAuthorKey(a)).toBe(primaryAuthorKey(b));
        expect(primaryAuthorKey(a)).not.toBe('');
    });

    it('keeps different people apart', () => {
        expect(primaryAuthorKey('余华')).not.toBe(primaryAuthorKey('余秋雨'));
        expect(primaryAuthorKey('张著')).not.toBe(primaryAuthorKey('张'));
    });

    it.each(['未知', '未知作者', '作者不詳'])('%s is nobody', (author) => {
        expect(primaryAuthorKey(author)).toBe('');
        expect(generateMatchKey('活着', author)).toBe(generateMatchKey('活着', ''));
    });

    it.each([
        ['[美]海明威 著', '海明威'],
        ['余华著', '余华'],
        ['曹雪芹，高鹗', '曹雪芹、高鹗 著'],
    ])('the match key agrees too: %s and %s', (a, b) => {
        expect(generateMatchKey('书', a)).toBe(generateMatchKey('书', b));
    });
});

describe('regression: Chinese file names of different volumes conflict', () => {
    it.each([
        ['红楼梦（上册）.epub', '红楼梦（下册）.epub'],
        ['红楼梦_上卷.epub', '红楼梦_下卷.epub'],
        ['红楼梦（上）.epub', '红楼梦（中）.epub'],
        ['平凡的世界 第一部.epub', '平凡的世界 第二部.epub'],
        ['资治通鉴 第十二卷.epub', '资治通鉴 第二十卷.epub'],
        ['史记 卷一.epub', '史记 卷二.epub'],
        ['史记（一）.epub', '史记（二）.epub'],
        ['三體 第１冊.epub', '三體 第２冊.epub'],
        ['三体2.epub', '三体3.epub'],
        ['第一部 上册.epub', '第一部 下册.epub'],
    ])('%s and %s', (a, b) => {
        expect(volumesConflict(a, b)).toBe(true);
    });

    it.each([
        ['平凡的世界 第一部.epub', '平凡的世界（第1部）.epub'],
        ['史记 卷十二.epub', '史记 第12卷.epub'],
        ['三体.epub', '三体(1).epub'],
        ['三体(1).epub', '三体(2).epub'],
        ['活着.epub', '活着（精装版）.epub'],
        ['红楼梦 上册.epub', '红楼梦.epub'],
    ])('%s and %s do not', (a, b) => {
        expect(volumesConflict(a, b)).toBe(false);
    });
});

describe('regression: an author written in both Chinese and Latin letters', () => {
    it('shares one key whatever the order of the words', () => {
        expect(primaryAuthorKey('Liu Cixin 刘慈欣')).toBe(primaryAuthorKey('Cixin Liu 刘慈欣'));
        expect(primaryAuthorKey('刘慈欣 Liu Cixin')).toBe(primaryAuthorKey('Cixin Liu 刘慈欣'));
    });

    it('still closes up a Chinese name with Latin initials', () => {
        expect(primaryAuthorKey('J.K.罗琳')).toBe(primaryAuthorKey('J·K·罗琳'));
    });
});

describe('regression: Traditional and Simplified copies of one book', () => {
  it('share their keys', () => {
    expect(generateMatchKey('三體', '劉慈欣')).toBe(generateMatchKey('三体', '刘慈欣'));
    expect(generateWorkKey('紅樓夢（上冊）', '曹雪芹、高鶚')).toBe(generateWorkKey('红楼梦（上册）', '曹雪芹'));
    expect(primaryAuthorKey('劉慈欣 著')).toBe(primaryAuthorKey('刘慈欣'));
    expect(generateMatchKey('三體II', '劉慈欣')).not.toBe(generateMatchKey('三体', '刘慈欣'));
  });
});

describe('regression: match keys are not recomputed per projection pass', () => {
    it('normalizes an author once across repeated work-key lookups', () => {
        const spy = vi.spyOn(String.prototype, 'normalize');
        try {
            const first = generateWorkKey('Cached Work Title', 'Cached Q. Author');
            const second = generateWorkKey('Cached Work Title', 'Cached Q. Author');
            expect(second).toBe(first);
            expect(spy).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
        }
    });
});
