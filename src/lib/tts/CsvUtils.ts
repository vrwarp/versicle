import type { LexiconRule } from '~types/user-data';
import Papa from 'papaparse';
import { lexiconLanguageKey } from './LexiconApplier';

/** A two-byte Han character as Big5 can write it but GB2312 cannot: ASCII-range trail byte. */
function looksLikeBig5(bytes: Uint8Array): boolean {
    let asciiTrails = 0;
    for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] < 0x80) continue;
        const lead = bytes[i];
        const trail = bytes[++i];
        // Big5 leads start at A1; a lower one is a GBK extension character.
        if (lead < 0xa1 || lead > 0xf9) return false;
        if (trail >= 0x40 && trail <= 0x7e) asciiTrails++;
    }
    return asciiTrails > 0;
}

/** Chinese code pages give two high bytes in a row; a lone `é` or `’` of Windows-1252 does not. */
function hasHighBytePair(bytes: Uint8Array): boolean {
    return bytes.some((byte, i) => byte >= 0x80 && bytes[i + 1] >= 0x80);
}

/**
 * Decodes an imported CSV file. Excel on Chinese Windows saves plain "CSV" in
 * the system code page (GBK, or Big5 in Taiwan and Hong Kong), so bytes that
 * are not valid UTF-8 are tried as those before settling for lossy UTF-8.
 */
export function decodeCsvBytes(data: ArrayBuffer): string {
    const bytes = new Uint8Array(data);
    const legacy = looksLikeBig5(bytes) ? ['big5', 'gb18030'] : ['gb18030'];
    const candidates = ['utf-8', ...(hasHighBytePair(bytes) ? legacy : [])];
    for (const encoding of candidates) {
        try {
            return new TextDecoder(encoding, { fatal: true }).decode(bytes);
        } catch {
            // Not this encoding (or not one the platform ships): try the next.
        }
    }
    return new TextDecoder().decode(bytes);
}

/** Papa only guesses ASCII delimiters; a header typed with a Chinese IME uses `，`. */
function csvDelimiter(text: string): string | undefined {
    const header = text.split(/\r?\n/, 1)[0];
    return header.includes('，') && !/[,;\t|]/.test(header) ? '，' : undefined;
}

/**
 * Utilities for parsing and generating CSV data for the Pronunciation Lexicon.
 * Handles standard CSV escaping (RFC 4180-ish) for original/replacement pairs
 * plus their match type, apply-before-global flag and optional language scope.
 */
export const LexiconCSV = {
  /**
   * Parses a CSV string into a list of partial LexiconRule objects.
   *
   * Expects a header row like the one generate() emits (though strict header validation is skipped:
   * the first row is always treated as the header).
   * Supports quoted values containing commas, newlines, and escaped quotes using double-double quotes ("").
   *
   * @param text - The raw CSV string to parse.
   * @returns An array of objects containing `original`, `replacement`, `isRegex`, `matchType`,
   *          `applyBeforeGlobal` and `language`.
   *          Properties `id`, `created`, and `bookId` are excluded as they are generated/managed by the system.
   */
  parse(text: string): Omit<LexiconRule, 'id' | 'created' | 'bookId'>[] {
    const source = text.trim();
    const result = Papa.parse<string[]>(source, { skipEmptyLines: true, delimiter: csvDelimiter(source) });
    const rawRows = result.data;

    if (rawRows.length < 2) return []; // Header only or empty

    const parsedRules: Omit<LexiconRule, 'id' | 'created' | 'bookId'>[] = [];

    // Skip header (index 0)
    for (let i = 1; i < rawRows.length; i++) {
        const row = rawRows[i];

        // We need at least original and replacement
        if (row.length >= 2) {
             let matchType: 'ignore_case' | 'match_case' | 'regex' = 'ignore_case';
             const matchTypeVal = row[2]?.trim().toLowerCase();
             const priorityVal = row[3]?.trim().toLowerCase();

             if (matchTypeVal === 'regex' || matchTypeVal === 'match_case' || matchTypeVal === 'ignore_case') {
                 matchType = matchTypeVal as 'ignore_case' | 'match_case' | 'regex';
             } else if (matchTypeVal === 'true' || matchTypeVal === '1') {
                 matchType = 'regex';
             }

             // Optional 5th column: ISO 639-1 language scope. Empty/missing
             // means the rule applies to all languages (undefined), keeping
             // the legacy 4-column format backward-compatible.
             // Rules are matched on the bare lowercase code, so "EN" or "zh-CN"
             // kept as typed would never apply to any book. Every Chinese tag
             // (zh-CN, zho, yue) folds to the `zh` the editor offers.
             const languageTag = row[4]?.trim().toLowerCase();
             const language = languageTag ? lexiconLanguageKey(languageTag).split(/[-_]/)[0] : undefined;

             parsedRules.push({
                 original: row[0],
                 replacement: row[1],
                 // Default to false if missing
                 isRegex: matchType === 'regex',
                 matchType,
                 applyBeforeGlobal: priorityVal === 'true' || priorityVal === '1',
                 language
             });
        }
    }
    return parsedRules;
  },

  /**
   * Generates a CSV string from an array of LexiconRule objects.
   *
   * Outputs a header row "original,replacement,isRegex,applyBeforeGlobal,language".
   * The trailing `language` column holds an ISO 639-1 code (empty = all
   * languages); parse() treats it as optional, so older 4-column exports still
   * round-trip. Automatically escapes quotes by doubling them and wraps all
   * string fields in quotes.
   *
   * @param rules - The array of lexicon rules to serialize.
   * @returns A string representing the CSV content.
   */
  generate(rules: LexiconRule[]): string {
    const header = "original,replacement,isRegex,applyBeforeGlobal,language";
    if (rules.length === 0) {
        return header;
    }

    const rows = rules.map(r => [
        r.original || '',
        r.replacement || '',
        r.matchType || (r.isRegex ? 'regex' : 'ignore_case'),
        !!r.applyBeforeGlobal,
        r.language || ''
    ]);

    const csv = Papa.unparse(rows, {
        quotes: [true, true, false, false, false],
        newline: '\n'
    });

    return header + '\n' + csv;
  }
};

/**
 * Utilities for parsing and generating simple newline-separated lists masquerading as CSV.
 * Primarily used for Abbreviations and Sentence Starters settings.
 */
export const SimpleListCSV = {
  /**
   * Parses a simple string list, optionally skipping a specific header line.
   * This is not a robust CSV parser; it primarily splits by newline.
   *
   * @param text - The raw string content to parse.
   * @param expectedHeader - Optional. If the first non-empty line matches this (case-insensitive), it is skipped.
   * @returns An array of strings representing the lines (trimmed and non-empty).
   */
  parse(text: string, expectedHeader?: string): string[] {
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line);

    // Remove header if it matches the expected header (case-insensitive)
    if (lines.length > 0 && expectedHeader) {
         if (lines[0].toLowerCase() === expectedHeader.toLowerCase()) {
            lines.shift();
         }
    }

    return lines;
  },

  /**
   * Generates a simple string list with a header.
   *
   * @param items - The list of strings to include.
   * @param header - The header line to prepend.
   * @returns A string containing the header followed by items, separated by newlines.
   */
  generate(items: string[], header: string): string {
    return `${header}\n` + items.join("\n");
  }
};
