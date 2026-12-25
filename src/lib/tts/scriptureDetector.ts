/**
 * Scripture-citation detector — the heuristic behind the Bible lexicon's
 * automatic per-book state (see ./biblePreference).
 *
 * The Bible lexicon only earns its keep in books that cite scripture; in any
 * other book its rules misfire on ordinary prose ("is 42" → "Isaiah 42",
 * "CO2" → "Colossians2", "但3个月" → "但以理書3个月"). So the question asked
 * here is deliberately narrower than "is this a Christian book?": does the
 * text contain the citations the lexicon exists to read aloud?
 *
 * A citation is a chapter-and-verse pair ("3:16", "3.16", "iii. 16",
 * "3：16") directly preceded by a Bible book name or abbreviation. Anchoring
 * on the verse pair keeps the scan to one cheap regex pass, and requiring the
 * book name keeps clock times and ratios out. The names are DERIVED from
 * `bible-lexicon.json` (each book rule's alternation + its replacement), so
 * the detector recognises exactly the books the lexicon acts on, in every
 * language the data ships — there is no second book table to keep in sync.
 *
 * Pure and worker-safe: no store, repo or DOM access. The caller feeds text
 * in whatever chunks it has (one string per section is ideal — raw sentence
 * rows may split "Rom." from "8:28").
 *
 * Loaded on demand (./bookScriptureProfiles imports it dynamically): a book
 * is scanned once, so the scan stays out of the entry chunk. What the counts
 * MEAN — the version stamp and the yes/no decision — is ./scriptureProfile.
 */
import { zhSpellings, type BibleLexiconData } from './bible-lexicon';
import { SCRIPTURE_PROFILE_VERSION, type ScriptureProfile } from './scriptureProfile';

export interface ScriptureScanner {
    /** Scan one chunk of book text; counts accumulate across calls. */
    scan(text: string): void;
    profile(): ScriptureProfile;
}

// ── Book names, derived from the lexicon data ──────────────────────────────

/** `\b(Gen|Ge|Gn)\.?(?=\s?\d+)` — a Latin-script book rule; group 1 is the alternation. */
const LATIN_BOOK_RULE = /^\\b\((.+)\)\\\.\?\(\?=\\s\?\\d\+\)$/;
/** `(?<![\u4e00-\u9fa5])(创|創)(?=\s?\d+)` — a CJK book rule. */
const CJK_BOOK_RULE = /^\(\?<!\[\\u4e00-\\u9fa5\]\)\((.+)\)\(\?=\\s\?\\d\+\)$/;

/**
 * Names the lexicon needs no rule for (they are already pronounceable) but
 * that citations use, keyed by the rule replacement of the book they belong to.
 */
const EXTRA_LATIN_NAMES: Record<string, string[]> = {
    Psalms: ['Psalm'],
    'Song of Solomon': ['Song of Songs'],
    Revelation: ['Revelations'],
};

/** Other names in use for a Chinese book, keyed as {@link EXTRA_LATIN_NAMES} is. */
const EXTRA_CJK_NAMES: Record<string, string[]> = {
    创世记: ['创世纪', '創世紀'],
    創世記: ['创世纪', '創世紀'],
};

/**
 * A Latin-script name is usable for DETECTION when it cannot be an ordinary
 * word: three or more characters, or a vowel-less pair (Mt, Jn, Ps, Dt).
 * This drops the lexicon's Is/Am/So/He/Co-style abbreviations, which are
 * exactly the ones that collide with prose. Matching is case-sensitive, so
 * names must also start with a capital or a digit (which excludes "ch").
 */
function isDistinctiveLatinName(name: string): boolean {
    if (!/^[A-Z0-9]/.test(name)) return false;
    return name.length >= 3 || /^[B-DF-HJ-NP-TV-Z][b-df-hj-np-tv-z]$/.test(name);
}

interface BookTables {
    /** Whitespace-free Latin names ("1Cor", "SongofSolomon") → book id. */
    latin: Map<string, number>;
    /** CJK full names ("約翰福音") → book id; valid after any character. */
    cjkNames: Map<string, number>;
    /** CJK abbreviations ("約", "林前") → book id; valid only at a word start. */
    cjkAbbreviations: Map<string, number>;
    /** Longest CJK key, in characters. */
    cjkMaxLength: number;
}

function buildBookTables(lexicon: BibleLexiconData): BookTables {
    const latin = new Map<string, number>();
    const cjkNames = new Map<string, number>();
    const cjkAbbreviations = new Map<string, number>();
    let nextId = 0;

    for (const rule of lexicon.rules) {
        const latinMatch = LATIN_BOOK_RULE.exec(rule.original);
        if (latinMatch) {
            // "1\s?Sam" → "1Sam": names are compared with whitespace removed.
            const names = latinMatch[1].split('|').map((alt) => alt.replace(/\\s\?/g, ''));
            names.push(rule.replacement, ...(EXTRA_LATIN_NAMES[rule.replacement] ?? []));
            const keys = names.map((n) => n.replace(/\s+/g, '')).filter(isDistinctiveLatinName);
            if (keys.length === 0) continue; // e.g. the (ch|chap) → "chapter" rule
            const id = keys.map((k) => latin.get(k)).find((v) => v !== undefined) ?? nextId++;
            for (const key of keys) if (!latin.has(key)) latin.set(key, id);
            continue;
        }

        const cjkMatch = CJK_BOOK_RULE.exec(rule.original);
        if (cjkMatch) {
            // The data repeats each book per script (创 → 創世記, 创 → 创世记);
            // a shared abbreviation or name folds the variants into one id.
            const abbreviations = cjkMatch[1].split('|').flatMap(zhSpellings);
            const id =
                abbreviations.map((a) => cjkAbbreviations.get(a)).find((v) => v !== undefined) ??
                cjkNames.get(rule.replacement) ??
                nextId++;
            for (const abbr of abbreviations) if (!cjkAbbreviations.has(abbr)) cjkAbbreviations.set(abbr, id);
            for (const name of [rule.replacement, ...(EXTRA_CJK_NAMES[rule.replacement] ?? [])]) {
                if (!cjkNames.has(name)) cjkNames.set(name, id);
            }
        }
    }

    let cjkMaxLength = 0;
    for (const key of cjkNames.keys()) cjkMaxLength = Math.max(cjkMaxLength, key.length);
    for (const key of cjkAbbreviations.keys()) cjkMaxLength = Math.max(cjkMaxLength, key.length);
    return { latin, cjkNames, cjkAbbreviations, cjkMaxLength };
}

/** The distinct Bible books the lexicon data yields per script (the suite pins both at 66). */
export function countDerivedBooks(lexicon: BibleLexiconData): { latin: number; cjk: number } {
    const tables = buildBookTables(lexicon);
    return {
        latin: new Set(tables.latin.values()).size,
        cjk: new Set([...tables.cjkNames.values(), ...tables.cjkAbbreviations.values()]).size,
    };
}

// ── The scan ───────────────────────────────────────────────────────────────

/**
 * A chapter-and-verse pair: "3:16" / "3：16" / "3.16", or the older
 * roman-numeral chapter "iii. 16", or "3章16节". Not glued to a preceding word or number
 * ("2023:12", "civic. 3") nor followed by more digits.
 */
const VERSE_PAIR = /(?<![A-Za-z0-9])(?:(\d{1,3})(?:\s?[:：]\s?|\.|\s?[章篇]\s?(?=\d{1,3}\s?[节節]))|([ivxlc]{1,7})\.\s?)(\d{1,3})(?!\d)/g;
/** "10:30 am", "9:15 p.m." — a clock time, never a verse. */
const CLOCK_SUFFIX = /^\s?[ap]\.?\s?m\b/i;
/**
 * "约10:30左右", "，但3:1的比分": 约 and 但 are John and Daniel only when no
 * word for a time or a score follows. "太5:3的教导" stays a verse.
 */
const CJK_CLOCK_OR_SCORE_SUFFIX =
    /^\s?(?:分(?![享别別析])|左右|前[后後](?!文)|上下(?!文)|[许許]|[时時]|[开開]始|出[发發]|到[达達]|抵[达達]|[离離][开開]|起床|入睡|[结結]束|[领領]先|落[后後]|[获獲][胜勝]|[击擊][败敗]|[战戰][胜勝]|的?(?:比[例分率]|[优優][势勢]))/;
/** Words of a book name inspected before the chapter ("Song of Solomon", "cf. 1 Cor"). */
const MAX_NAME_WORDS = 4;
const WHITESPACE = /\s/;
const CJK_CHAR = /[\u4e00-\u9fff]/;
/** Longest Latin run inspected before a verse pair ("Second Thessalonians" + slack). */
const LOOKBEHIND_CHARS = 48;
const MAX_CHAPTER = 150; // Psalms
const MAX_VERSE = 176; // Psalm 119

function isPlausibleNumber(digits: string, max: number): boolean {
    if (digits.startsWith('0')) return false; // "7:05" is a time; verses carry no leading zero
    const n = Number(digits);
    return n >= 1 && n <= max;
}

function isLatinWordCode(code: number): boolean {
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/**
 * The book named by the words that end `before`: up to four of them, each
 * optionally abbreviated with a full stop, one whitespace apart, and at most
 * two whitespace characters before the chapter. Read backwards by hand: a
 * study Bible holds tens of thousands of verse pairs, and an end-anchored
 * regex retries from every character of the context for each of them.
 */
function matchLatinBook(before: string, tables: BookTables): number | undefined {
    let end = before.length;
    for (let i = 0; i < 2 && end > 0 && WHITESPACE.test(before[end - 1]); i++) end--;

    let book: number | undefined;
    let name = '';
    for (let words = 0; words < MAX_NAME_WORDS; words++) {
        if (before[end - 1] === '.') end--;
        let start = end;
        while (start > 0 && isLatinWordCode(before.charCodeAt(start - 1))) start--;
        if (start === end) break;
        name = before.slice(start, end) + name;
        // The longest name wins: "1 John" must not be read as "John".
        book = tables.latin.get(name) ?? book;
        if (start === 0 || !WHITESPACE.test(before[start - 1])) break;
        end = start - 1;
    }
    return book;
}

function matchCjkBook(text: string, tables: BookTables): number | undefined {
    for (let length = Math.min(tables.cjkMaxLength, text.length); length >= 1; length--) {
        const candidate = text.slice(-length);
        const name = tables.cjkNames.get(candidate);
        if (name !== undefined) return name;
        const abbreviation = tables.cjkAbbreviations.get(candidate);
        if (abbreviation !== undefined) {
            // Same guard as the lexicon rule's lookbehind: "約3:16" is John,
            // "大約3:16" is the word "approximately" before a time.
            const previous = text.charAt(text.length - length - 1);
            if (!previous || !CJK_CHAR.test(previous)) return abbreviation;
        }
    }
    return undefined;
}

/** A scanner over the book tables derived from `lexicon` (see module docs). */
export function createScriptureScanner(lexicon: BibleLexiconData): ScriptureScanner {
    const tables = buildBookTables(lexicon);
    const seen = new Set<number>();
    let references = 0;
    let chars = 0;

    return {
        scan(text) {
            chars += text.length;
            VERSE_PAIR.lastIndex = 0;
            for (let m = VERSE_PAIR.exec(text); m; m = VERSE_PAIR.exec(text)) {
                const [whole, chapter, , verse] = m;
                if (chapter !== undefined && !isPlausibleNumber(chapter, MAX_CHAPTER)) continue;
                if (!isPlausibleNumber(verse, MAX_VERSE)) continue;
                if (CLOCK_SUFFIX.test(text.slice(m.index + whole.length, m.index + whole.length + 6))) continue;

                if (CJK_CLOCK_OR_SCORE_SUFFIX.test(text.slice(m.index + whole.length, m.index + whole.length + 6))) continue;

                const before = text.slice(Math.max(0, m.index - LOOKBEHIND_CHARS), m.index);
                // Like the lexicon rules, allow one space between name and chapter.
                const tight = before.replace(/\s$/, '');
                const book = CJK_CHAR.test(tight.slice(-1)) ? matchCjkBook(tight, tables) : matchLatinBook(before, tables);
                if (book === undefined) continue;
                references++;
                seen.add(book);
            }
        },
        profile: () => ({ version: SCRIPTURE_PROFILE_VERSION, references, books: seen.size, chars }),
    };
}
