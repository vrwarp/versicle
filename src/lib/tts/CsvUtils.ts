import type { LexiconRule } from '~types/user-data';
import Papa from 'papaparse';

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
    const result = Papa.parse<string[]>(text.trim(), { skipEmptyLines: true });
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
             // Rules are matched on the bare lowercase code, so "EN" or
             // "zh-CN" kept as typed would never apply to any book.
             const language = row[4]?.trim().toLowerCase().split(/[-_]/)[0] || undefined;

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
