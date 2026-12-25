import type { ReadingListEntry } from '~types/user-data';
import Papa from 'papaparse';

/**
 * Column headers used in the CSV.
 * Includes standard Goodreads headers for compatibility and custom Versicle headers for full state restoration.
 */
const HEADERS = {
    TITLE: 'Title',
    AUTHOR: 'Author',
    ISBN: 'ISBN',
    RATING: 'My Rating',
    SHELF: 'Exclusive Shelf',
    DATE_READ: 'Date Read',
    FILENAME: 'Filename',
    PERCENTAGE: 'Percentage'
};

/**
 * What a Chinese spreadsheet or a Douban export calls the same columns. An
 * unrecognised title column is not a missing nicety: every row then becomes
 * 'Unknown Title' by 'Unknown Author' and they all collapse into one entry.
 */
const CHINESE_HEADERS: Readonly<Record<string, string>> = {
    书名: HEADERS.TITLE, 書名: HEADERS.TITLE, 标题: HEADERS.TITLE, 標題: HEADERS.TITLE,
    作者: HEADERS.AUTHOR,
    我的评分: HEADERS.RATING, 我的評分: HEADERS.RATING, 评分: HEADERS.RATING, 評分: HEADERS.RATING,
    状态: HEADERS.SHELF, 狀態: HEADERS.SHELF, 阅读状态: HEADERS.SHELF, 閱讀狀態: HEADERS.SHELF,
    读完日期: HEADERS.DATE_READ, 讀完日期: HEADERS.DATE_READ, 阅读日期: HEADERS.DATE_READ, 閱讀日期: HEADERS.DATE_READ,
    文件名: HEADERS.FILENAME, 檔案名稱: HEADERS.FILENAME,
    进度: HEADERS.PERCENTAGE, 進度: HEADERS.PERCENTAGE, 阅读进度: HEADERS.PERCENTAGE, 閱讀進度: HEADERS.PERCENTAGE,
};

const CHINESE_SHELVES: Readonly<Record<string, string>> = {
    读过: 'read', 讀過: 'read', 已读: 'read', 已讀: 'read', 读完: 'read', 讀完: 'read',
    在读: 'currently-reading', 在讀: 'currently-reading', 正在读: 'currently-reading', 正在讀: 'currently-reading',
    想读: 'to-read', 想讀: 'to-read', 未读: 'to-read', 未讀: 'to-read',
};

/**
 * A calendar date in the reader's OWN time zone (`YYYY-MM-DD`). The UTC date
 * (`toISOString()`) is a different day for part of every day west or east of
 * Greenwich, so a finish date drifted by one on each export/import round trip.
 */
function formatLocalDate(date: Date): string {
    const pad = (n: number) => n.toString().padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Parses a date cell. A bare `YYYY-MM-DD` is read as a LOCAL calendar date
 * (`new Date('2024-01-15')` would be UTC midnight — the evening of the 14th
 * in the Americas); anything else is left to `Date`. NaN when unparseable.
 */
function parseDateCell(cell: string): number {
    // Chinese Excel saves a date cell the way it displays it: 2024年3月5日.
    const iso = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(cell)
        ?? /^\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*$/.exec(cell);
    if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])).getTime();
    return new Date(cell).getTime();
}

/**
 * Entry key for a row with neither a Filename nor an ISBN (a Goodreads
 * export). ASCII-only folding is kept for Latin-script titles, so existing
 * keys stay stable. A title or author with letters of any other script keeps
 * its letters instead: folded, 红楼梦 is `___`, 活着1 and 家春1 are both
 * `__1`, and one Latin title by 张伟 or by 王芳 is one key — different books
 * collapsing into one entry.
 */
function fallbackKey(title: string, author: string): string {
    const raw = `${title}-${author}`;
    const latinOnly = !/[^\p{Script=Latin}\P{L}]/u.test(raw);
    return raw.replace(latinOnly ? /[^a-z0-9]/gi : /[^\p{L}\p{N}]/gu, '_').toLowerCase();
}

/**
 * Exports a list of reading entries to a CSV formatted string.
 *
 * The output includes:
 * - Standard metadata: Title, Author, ISBN, Rating, Shelf (Status), Date Read
 * - Versicle specific: Filename, Percentage
 *
 * Logic:
 * - 'shelf' is mapped from status ('read', 'currently-reading', 'to-read').
 * - 'date read' is only populated if the status is 'read'.
 * - Fields are escaped to handle special characters (handled by PapaParse).
 *
 * @param entries - The list of reading entries to export.
 * @returns The generated CSV string.
 */
export function exportReadingListToCSV(entries: ReadingListEntry[]): string {
    const headerRow = [
        HEADERS.TITLE,
        HEADERS.AUTHOR,
        HEADERS.ISBN,
        HEADERS.RATING,
        HEADERS.SHELF,
        HEADERS.DATE_READ,
        HEADERS.FILENAME,
        HEADERS.PERCENTAGE
    ];

    const rows = entries.map(entry => {
        const title = entry.title || '';
        const author = entry.author || '';
        // Force Excel to treat ISBN as string to prevent scientific notation,
        // but only if it's present.
        const isbn = entry.isbn ? `="${entry.isbn}"` : '';
        const rating = entry.rating ? entry.rating.toString() : '';

        let shelf = 'to-read';
        if (entry.status) {
             shelf = entry.status;
        } else if (entry.percentage >= 0.98) {
             shelf = 'read';
        } else if (entry.percentage > 0) {
             shelf = 'currently-reading';
        }

        // toISOString() throws RangeError on an invalid (NaN) timestamp.
        // Date Read is the FINISH date; entries from before finish dates
        // existed fall back to their last-read stamp.
        const finished = entry.finishedAt ?? entry.lastUpdated;
        const dateRead = (shelf === 'read' && Number.isFinite(finished) && finished)
            ? formatLocalDate(new Date(finished))
            : '';
        const filename = entry.filename || '';
        const percentage = entry.percentage.toFixed(4);

        return [
            title,
            author,
            isbn,
            rating,
            shelf,
            dateRead,
            filename,
            percentage
        ];
    });

    // The UTF-8 byte-order mark is how Excel tells UTF-8 from the system code
    // page: without it a Chinese title opens as mojibake. Papa strips it on parse.
    // A plain ASCII list reads the same either way and stays as it always was.
    const csv = Papa.unparse([headerRow, ...rows], { newline: '\n' });
    return /\P{ASCII}/u.test(csv) ? `\uFEFF${csv}` : csv;
}

/**
 * Parses a CSV string into ReadingListEntry objects.
 *
 * Capabilities:
 * - Dynamic header mapping: Detects column positions from the header row.
 * - Robust parsing: Handles quoted fields and newlines within fields (via PapaParse).
 * - Fallbacks: Generates filenames from ISBN or Title/Author if missing (crucial for importing Goodreads exports).
 * - Normalization: Normalizes percentage (0-100 -> 0-1) and status.
 * - Cleaning: Removes Excel-style `="..."` formatting from ISBNs.
 *
 * @param csv - The raw CSV string content.
 * @returns An array of parsed ReadingListEntry objects.
 */
export function parseReadingListCSV(csv: string): ReadingListEntry[] {
    const result = Papa.parse<string[]>(csv, { skipEmptyLines: true });
    const lines = result.data;

    if (lines.length === 0) return [];

    const headerLine = lines[0];
    const headers = headerLine.map(h => h.toLowerCase().trim());

    // Map headers to indices to support arbitrary column ordering
    const indices: {[key: string]: number} = {};
    headers.forEach((h, i) => indices[h] = i);
    headers.forEach((h, i) => {
        const field = CHINESE_HEADERS[h.normalize('NFKC')]?.toLowerCase();
        // The first column wins (我的评分 beside 评分), and never over an exact name.
        if (field && !(field in indices)) indices[field] = i;
    });

    const getIdx = (key: string) => indices[key.toLowerCase()];

    // Without a column that identifies a book this is some other CSV: every
    // row would become one "Unknown Title" entry in the reading list.
    if ([HEADERS.TITLE, HEADERS.FILENAME, HEADERS.ISBN].every(key => getIdx(key) === undefined)) {
        return [];
    }

    const entries: ReadingListEntry[] = [];

    for (let i = 1; i < lines.length; i++) {
        const values = lines[i];

        if (values.length < 2) continue; // Skip empty/invalid lines (though skipEmptyLines helps)

        // Extract fields using dynamic indices
        const title = values[getIdx(HEADERS.TITLE)] || 'Unknown Title';
        const author = values[getIdx(HEADERS.AUTHOR)] || 'Unknown Author';

        // Remove =" and " wrapper if present for ISBN (Excel export artifact)
        let isbn = values[getIdx(HEADERS.ISBN)];
        if (isbn) {
            isbn = isbn.replace(/^="|"$/g, '').replace(/"/g, '');
        }

        const filename = values[getIdx(HEADERS.FILENAME)];
        // A Chinese input method types full-width digits (５０％), which
        // parseFloat, parseInt and Date all reject; NFKC folds them.
        const percentageStr = values[getIdx(HEADERS.PERCENTAGE)]?.normalize('NFKC');
        const shelfCell = values[getIdx(HEADERS.SHELF)];
        const shelf = CHINESE_SHELVES[shelfCell?.trim()] ?? shelfCell;
        const dateRead = values[getIdx(HEADERS.DATE_READ)]?.normalize('NFKC');
        const ratingStr = values[getIdx(HEADERS.RATING)]?.normalize('NFKC');

        // Filename Strategy:
        // 1. Use explicit Filename column if present (Versicle export).
        // 2. Fallback to ISBN-based ID.
        // 3. Fallback to Title-Author-based ID.
        let finalFilename = filename;
        if (!finalFilename) {
             if (isbn) finalFilename = `isbn-${isbn}`;
             else finalFilename = fallbackKey(title, author);
        }

        // An unparseable value (e.g. "n/a") is treated like a missing one so NaN never reaches the store.
        const parsedPercentage = percentageStr ? parseFloat(percentageStr) : NaN;
        let percentage = 0;
        if (Number.isFinite(parsedPercentage)) {
            percentage = parsedPercentage;
            // Normalize percentage to 0.0 - 1.0 range if it appears to be 0-100
            if (percentage > 1.0 && percentage <= 100) percentage = percentage / 100;
        } else {
            // Infer percentage from shelf status if missing
            if (shelf === 'read') percentage = 1.0;
        }

        let status: 'read' | 'currently-reading' | 'to-read' = 'to-read';
        if (shelf === 'read') status = 'read';
        else if (shelf === 'currently-reading') status = 'currently-reading';

        // Correct status based on percentage if shelf is missing or ambiguous
        if (!shelf) {
            if (percentage >= 0.98) status = 'read';
            else if (percentage > 0) status = 'currently-reading';
        }

        // Invalid dates / ratings must not leak NaN into the persisted entry (a NaN
        // lastUpdated would also make a later export throw).
        const parsedDate = dateRead ? parseDateCell(dateRead) : NaN;
        const parsedRating = ratingStr ? parseInt(ratingStr, 10) : NaN;

        entries.push({
            filename: finalFilename,
            title,
            author,
            isbn,
            percentage,
            lastUpdated: Number.isNaN(parsedDate) ? Date.now() : parsedDate,
            // A Read row's Date Read is its finish date; a Read row WITHOUT
            // one is still a finished book (0 = date unknown), or it would
            // be un-marked the first time the book is opened.
            ...(status === 'read' ? { finishedAt: Number.isNaN(parsedDate) ? 0 : parsedDate } : {}),
            status,
            rating: Number.isNaN(parsedRating) ? undefined : parsedRating
        });
    }

    return entries;
}
