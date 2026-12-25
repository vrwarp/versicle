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

/** No title or author line is longer; a corrupt one must not hold up the patterns below, which look ahead from every bracket. */
const MAX_METADATA_LENGTH = 1_000;

/**
 * Normalizes a metadata string (title or author) for fuzzy comparison.
 *
 * Pipeline (order matters):
 * 1. Lowercase
 * 2. Strip trailing file extensions (.epub, .pdf, .mobi, .azw3)
 * 3. Remove parenthetical/bracketed metadata (e.g. "[Deluxe Edition]", "(2nd ed.)")
 * 4. Replace structural punctuation (- _ : , .) with spaces
 * 5. Remove quotes and apostrophes entirely
 * 6. Collapse whitespace and trim
 * 7. Strip trailing contributor role suffixes (e.g. "gen. ed.", "trans.")
 * 8. Nullify generic "unknown author" strings
 */
export function normalizeMetadata(text: string): string {
    if (!text) return "";

    let normalized = text.slice(0, MAX_METADATA_LENGTH).toLowerCase();

    // 2. Strip file extensions at the end of the string
    normalized = normalized.replace(/\.(epub|pdf|mobi|azw3)$/i, "");

    // 3. Remove parenthetical or bracketed metadata
    normalized = normalized.replace(/\(.*?\)|\[.*?\]/g, "");

    // 4. Replace structural punctuation with spaces
    normalized = normalized.replace(/[-_:,.]/g, " ");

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

    return normalized;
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

    let normTitle = normalizeMetadata(title);
    const normAuthor = normalizeMetadata(author);

    // Strip author prefix from title if present (common filename pattern: "Author - Title.epub")
    // e.g. "francis chan crazy love" with author "francis chan" → "crazy love"
    if (normAuthor && normTitle.startsWith(normAuthor + " ")) {
        normTitle = normTitle.slice(normAuthor.length).trim();
    }
    const result = `${normTitle} ${normAuthor}`.replace(/\s+/g, " ").trim();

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
    return /^(?:untitled|unknown|title)?$/i.test(title.trim());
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
    const line = author
        .slice(0, MAX_AUTHOR_LENGTH)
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

/**
 * Do two descriptions of a book (typically file names) name different
 * volumes of a set? Volumes often carry identical title and author metadata,
 * and the file name is all that tells them apart.
 */
export function volumesConflict(a: string, b: string): boolean {
    const ours = volumeNumbers(a);
    const theirs = volumeNumbers(b);
    return ours.size > 0 && theirs.size > 0 && ![...ours].some((n) => theirs.has(n));
}
