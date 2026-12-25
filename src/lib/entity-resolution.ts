/**
 * Entity Resolution Utilities
 *
 * Provides deterministic normalization for matching ReadingListEntry records
 * to UserInventoryItem records when the primary key (filename) lookup fails.
 *
 * The normalization pipeline neutralizes structural discrepancies inherent in
 * e-book metadata: file extensions in titles, snake_case, edition tags in
 * brackets, inconsistent punctuation, and generic author strings.
 */

import { canonicalizeChar } from "@domains/chinese/vocabulary/canonicalize";

/** No title or author line is longer; a corrupt one must not hold up the patterns below, which look ahead from every bracket. */
const MAX_METADATA_LENGTH = 1_000;

const HAN = /\p{Script=Han}/u;

/** Fullwidth ASCII (`：`, `（`, `２`) as its plain form, and the other brackets of Chinese metadata as the ones the patterns below know. */
function toHalfwidth(text: string): string {
    return text
        .replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
        .replace(/[【〔]/g, "[")
        .replace(/[】〕]/g, "]");
}

const HAN_DIGITS = "〇一二三四五六七八九";
const NUMERAL = "\\d+|[〇零一二两兩三四五六七八九十百]+";

/** `12`, `十二`, `二十`, `一百零三`, `一二`: the number a volume is counted by. */
function parseNumeral(text: string): number {
    if (/^\d/.test(text)) return Number.parseInt(text, 10);
    const digits = text.replace(/零/g, "〇").replace(/[两兩]/g, "二");
    if (!/[十百]/.test(digits)) return Number(Array.from(digits, (d) => HAN_DIGITS.indexOf(d)).join(""));
    let total = 0;
    let digit = 0;
    for (const d of digits) {
        if (d === "十" || d === "百") {
            total += (digit || 1) * (d === "十" ? 10 : 100);
            digit = 0;
        } else {
            digit = HAN_DIGITS.indexOf(d);
        }
    }
    return total + digit;
}

/** `第一卷`, `第2册`, `卷三`, `(四)`: one of a set, by number. Not `第一部分`, a part of one book. */
const HAN_VOLUME = new RegExp(`第\\s*(${NUMERAL})\\s*(?:[卷册冊集辑輯季]|部(?!分))|卷\\s*(${NUMERAL})|[(\\[]\\s*([〇零一二三四五六七八九十]+)\\s*[)\\]]`, "g");
/** `上册`, `(下)`: one of a set of two or three. */
const HAN_PART = /([上中下])(?:[册冊卷]|部(?!分))|[([]\s*([上中下])\s*[)\]]/g;

/**
 * Normalizes a metadata string (title or author) for fuzzy comparison.
 *
 * Pipeline (order matters):
 * 1. Lowercase
 * 2. Strip trailing file extensions (.epub, .pdf, .mobi, .azw3)
 * 3. Remove parenthetical/bracketed metadata (e.g. "[Deluxe Edition]", "(2nd ed.)")
 *    — but a Chinese volume number is kept there: it names another book
 * 4. Replace structural punctuation (- _ : , .) with spaces
 * 5. Remove quotes and apostrophes entirely
 * 6. Collapse whitespace and trim
 * 7. Strip trailing contributor role suffixes (e.g. "gen. ed.", "trans.")
 * 8. Nullify generic "unknown author" strings
 * 9. Fold Traditional characters to Simplified
 * 10. Close up the spaces around Chinese characters, which separate nothing
 */
export function normalizeMetadata(text: string): string {
    return closeUpHan(normalizeSpaced(text));
}

const closeUpHan = (text: string): string => text.replace(/(\p{Script=Han}) | (?=\p{Script=Han})/gu, "$1");

/** Simplified, character by character: a Traditional copy of a book is the same work (三體, 三体). */
const toSimplified = (text: string): string => text.replace(/\p{Script=Han}/gu, canonicalizeChar);

/** {@link normalizeMetadata} before its last step: the spaces still show where punctuation stood. */
function normalizeSpaced(text: string): string {
    if (!text) return "";

    let normalized = toHalfwidth(text.slice(0, MAX_METADATA_LENGTH)).toLowerCase();
    const isChinese = HAN.test(normalized);
    if (isChinese) {
        normalized = normalized
            .replace(HAN_VOLUME, (_, a?: string, b?: string, c?: string) => ` 卷${parseNumeral(a ?? b ?? c ?? "")} `)
            .replace(HAN_PART, (_, a?: string, b?: string) => ` ${a ?? b}册 `);
    }

    // 2. Strip file extensions at the end of the string
    normalized = normalized.replace(/\.(epub|pdf|mobi|azw3)$/i, "");

    // 3. Remove parenthetical or bracketed metadata
    normalized = normalized.replace(/\(.*?\)|\[.*?\]/g, (note) => (isChinese ? ` ${(note.match(/卷\d+|[上中下]册/g) ?? []).join(" ")} ` : ""));

    // 4. Replace structural punctuation with spaces
    normalized = normalized.replace(/[-_:,.]/g, " ");

    if (isChinese) normalized = normalized.replace(/[、。·・•;!?/|~—–…《》〈〉「」『』]/g, " ");

    // 5. Remove possessives and quotes entirely
    normalized = normalized.replace(/['"\u2018\u2019\u201C\u201D]/g, "");

    // 6. Collapse and trim whitespace
    normalized = normalized.replace(/\s+/g, " ").trim();

    // 7. Strip trailing contributor role suffixes (e.g. "gen. ed." → "gen ed" after punct removal)
    normalized = normalized.replace(/\b(?:gen ed|eds?|trans|illus|fwd|intro|comp|narr)$/, "").trim();

    // 8. Nullify generic author strings
    if (normalized === "unknown author") {
        return "";
    }

    // 9. One script for both copies of a Chinese book
    return isChinese ? toSimplified(normalized) : normalized;
}

/** `作者：`, and the word for what somebody did behind the name: with a space, or 著 written onto a name of two characters or more. */
const HAN_AUTHOR_LABEL = /^\s*(?:作者|著者|原著)\s*:\s*/;
const HAN_AUTHOR_ROLE =
    /(?:\s*[([]\s*(?:作者|著|编著|編著|主编|主編|编|編)\s*[)\]]|\s+(?:原著|编著|編著|合著|著|撰|作者|主编|主編|编|編|译|譯)|(\p{Script=Han}{2})(?:原著|编著|編著|合著|著))\s*$/u;
const HAN_UNKNOWN_AUTHOR = /^(?:未知|未知作者|作者未知|作者不[详詳]|不[详詳])$/;

/** A Chinese author line without its label, role word, `[美]` and `等`; a placeholder for nobody is empty. Other lines are returned as they are. */
function plainHanAuthor(author: string): string {
    if (!HAN.test(author)) return author;
    const line = toHalfwidth(author)
        .replace(HAN_AUTHOR_LABEL, "")
        .replace(HAN_AUTHOR_ROLE, "$1")
        .replace(/\([^()]*\)|\[[^[\]]*\]/g, " ")
        .trim()
        .replace(/(\p{Script=Han}{2})\s*等$/u, "$1");
    return HAN_UNKNOWN_AUTHOR.test(line) ? "" : line;
}

/** The first person of a Chinese author line: `曹雪芹，高鹗` lists two, but `余, 华` is one in sort form. */
function firstHanAuthor(author: string): string {
    const line = toHalfwidth(author)
        .replace(/\([^()]*\)|\[[^[\]]*\]/g, (note) => (HAN_AUTHOR_ROLE.test(` ${note}`) ? note : " "))
        // `曹雪芹 著 高鹗 续`: the role ends the first credit.
        .replace(/(\p{Script=Han}\s*著)\s.*$/u, "$1")
        .trim();
    const parts = line.split(/\s*[,、;/|&]\s*/).filter(Boolean);
    const isSortForm = parts.length === 2 && /^\p{Script=Han}$/u.test(parts[0]) && /^\p{Script=Han}{1,2}$/u.test(parts[1]);
    return plainHanAuthor(isSortForm ? parts.join("") : (parts[0] ?? ""));
}

// Bounded cache to prevent memory leaks while optimizing O(N*M) selector loops
// that repeatedly check the same titles/authors during render phases.
const matchKeyCache = new Map<string, string>();
const workKeyCache = new Map<string, string>();
// A projection pass looks up every library book and reading-list entry in the
// same order, so a bound below that count would evict each key before its reuse.
const MAX_CACHE_SIZE = 20_000;

/**
 * Generates a composite match key from a title and author.
 * Used to compare entries across different data stores.
 *
 * Includes a heuristic to strip author-name prefixes from titles,
 * which is common in filename-derived metadata (e.g. "Author - Title.epub").
 *
 * @returns A normalized, collapsed string: "normalizedtitle normalizedauthor"
 */
export function generateMatchKey(title: string, author: string): string {
    const rawKey = `${title}\0${author}`;
    const cached = matchKeyCache.get(rawKey);
    if (cached !== undefined) {
        return cached;
    }

    let normTitle = normalizeSpaced(title);
    const normAuthor = normalizeSpaced(plainHanAuthor(author.slice(0, MAX_METADATA_LENGTH)));

    // Strip author prefix from title if present (common filename pattern: "Author - Title.epub")
    // e.g. "francis chan crazy love" with author "francis chan" → "crazy love"
    if (normAuthor && normTitle.startsWith(normAuthor + " ")) {
        normTitle = normTitle.slice(normAuthor.length).trim();
    }
    const result = `${closeUpHan(normTitle)} ${closeUpHan(normAuthor)}`.replace(/\s+/g, " ").trim();

    if (matchKeyCache.size >= MAX_CACHE_SIZE) {
        // Simple eviction: clear the cache if it gets too large.
        // This is safe since this is purely a fast-path cache.
        matchKeyCache.clear();
    }
    matchKeyCache.set(rawKey, result);

    return result;
}

/** Is this what tools write when they do not know a title? It says nothing about which book it is. */
export function isGenericTitle(title: string): boolean {
    return /^(?:untitled|unknown|title|未知|未命名|[无無]标题|[无無]標題|未知书名|未知書名|未知标题|未知標題)?$/i.test(title.trim());
}

/** Words that open or close an author line without being part of a name. "Ed" is one only with its period: it is short for Edward too. */
const ROLE_PHRASE = /^(?:written|edited|compiled|translated|selected)\s+by\s+|^by\s+|[\s,]+(?:(?:general|gen|series|volume)\.?\s+(?:editors?|eds?)|editors?|eds|ed(?=\.)|translators?|trans)\.?$/g;
/** Particles that open a surname ("van der Berg, Anna"). */
const SURNAME_PARTICLE = /^(?:van|von|de|del|della|der|den|di|da|dos|du|la|le|st)\s/;
/** The first person is in here, however long the list. */
const MAX_AUTHOR_LENGTH = 300;
/** Generational and degree suffixes: on some copies of a book, not on others. */
const NAME_SUFFIX = /^(?:jr|sr|ii|iii|iv|md|phd|dr)$/;

/**
 * Identifies the first person an author string names, however it is written:
 * "Jane Q. Doe", "Doe, Jane Q." and "Jane Q. Doe and John Roe, eds." share
 * one key. Metadata sources disagree on exactly those points — some list
 * only the first author, some use the sort form — while the first person is
 * the same everywhere.
 */
export function primaryAuthorKey(author: string): string {
    const chinese = HAN.test(author) ? toSimplified(firstHanAuthor(author.slice(0, MAX_AUTHOR_LENGTH))) : "";
    // Written without spaces, and with a dot or a space between the parts of a foreign name.
    // `Liu Cixin 刘慈欣` spells the name twice, in either word order: its words are compared as Latin ones are.
    const isBilingual = /\p{Script=Latin}{2}/u.test(chinese);
    if (HAN.test(chinese) && !isBilingual) return (chinese.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join("");
    if (HAN_UNKNOWN_AUTHOR.test(author.trim())) return "";
    const line = (isBilingual ? chinese : author.slice(0, MAX_AUTHOR_LENGTH))
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/\([^()]*\)|\[[^[\]]*\]/g, " ")
        .trim()
        .replace(ROLE_PHRASE, "");
    const first = line.split(/\s+w\/|\s*[;/|&、]\s*|\s+(?:and|with)\s+/).find(Boolean) ?? "";
    // "Doe Jr., Jane" and "Doe, Jr., Jane" are the sort forms of "Jane Doe Jr."
    const isSuffix = (word: string) => NAME_SUFFIX.test(word.replace(/\./g, ""));
    const parts = first.split(/\s*,\s*/).map((part) => part.split(/\s+/).filter((word) => !isSuffix(word)).join(" "));
    const [head, next = ""] = parts.filter(Boolean);
    if (!head) return "";
    // A lone surname (or one led by a particle) before a comma is a sort form.
    const inverted = !!next && (!/\s/.test(head) || SURNAME_PARTICLE.test(head));
    const words = (inverted ? `${head} ${next}` : head).match(/[\p{L}\p{N}]+/gu) ?? [];
    const key = words.sort().join(" ");
    return key === "author unknown" || key === "unknown" ? "" : key;
}

/**
 * Match key for the same work under differing author lines: the title, plus
 * only the first author (see {@link primaryAuthorKey}). Looser than
 * {@link generateMatchKey}, so it is a fallback for when that finds nothing.
 * Empty when either half is missing — a title alone identifies no work.
 */
export function generateWorkKey(title: string, author: string): string {
    const rawKey = `${title}\0${author}`;
    const cached = workKeyCache.get(rawKey);
    if (cached !== undefined) return cached;

    const work = normalizeMetadata(title).replace(/\s*\([^)]*$/, "");
    const person = primaryAuthorKey(author);
    const result = work && person ? `${work}\0${person}` : "";

    if (workKeyCache.size >= MAX_CACHE_SIZE) workKeyCache.clear();
    workKeyCache.set(rawKey, result);
    return result;
}

const VOLUME_NUMBER = /(?:(?:^|[^a-z])(?:book|bk|volume|vol|part|pt)[\s._]*|#\s*)(\d+(?:\.\d+)?|[ivxl]+(?![a-z]))/gi;
const ROMAN_DIGITS: Record<string, number> = { i: 1, v: 5, x: 10, l: 50 };

function volumeNumbers(text: string): Set<number> {
    return new Set(
        Array.from(text.matchAll(VOLUME_NUMBER), ([, digits]) => {
            if (/^\d/.test(digits)) return Number.parseFloat(digits);
            const values = Array.from(digits.toLowerCase(), (d) => ROMAN_DIGITS[d]);
            return values.reduce((sum, v, i) => (v < (values[i + 1] ?? 0) ? sum - v : sum + v), 0);
        }),
    );
}

/** What a file name says about the volume in Chinese: numbers counted, and which of 上中下 it is. */
function hanVolumes(text: string): { numbers: Set<number>; parts: Set<string> } {
    const name = text.replace(/[\uff10-\uff19]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/\.[a-z0-9]{2,5}$/i, "");
    // A fullwidth bracket is the title's own; `三体(1).epub` is only the second download of one file.
    const numbers = [...toHalfwidth(name).matchAll(HAN_VOLUME)].map(([, a, b, c]) => parseNumeral(a ?? b ?? c));
    const trailing = /（(\d{1,3})）$|\p{Script=Han}[ _-]?(\d{1,2})$/u.exec(name);
    if (trailing) numbers.push(Number(trailing[1] ?? trailing[2]));
    const parts = [...toHalfwidth(name).matchAll(HAN_PART)].map(([, a, b]) => a ?? b);
    return { numbers: new Set(numbers), parts: new Set(parts) };
}

/** Do both name something, and nothing in common? */
const areDisjoint = <T>(a: Set<T>, b: Set<T>): boolean => a.size > 0 && b.size > 0 && ![...a].some((x) => b.has(x));

/**
 * Do two descriptions of a book (typically file names) name different
 * volumes of a set? Volumes often carry identical title and author metadata,
 * and the file name is all that tells them apart.
 */
export function volumesConflict(a: string, b: string): boolean {
    if (areDisjoint(volumeNumbers(a), volumeNumbers(b))) return true;
    if (!HAN.test(a) || !HAN.test(b)) return false;
    const [ours, theirs] = [hanVolumes(a), hanVolumes(b)];
    return areDisjoint(ours.numbers, theirs.numbers) || areDisjoint(ours.parts, theirs.parts);
}
