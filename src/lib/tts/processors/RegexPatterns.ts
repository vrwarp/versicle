/**
 * Regular expression patterns for text sanitization.
 * Used to remove or replace non-narrative artifacts from text.
 */
export const RegexPatterns = {
    // Matches standalone page numbers (e.g., "12", "Page 12", "pg. 12") on a line by themselves
    PAGE_NUMBER: /^\s*(?:(?:page|pg\.?)\s*)?\d+\s*$/i,

    // Matches URLs, capturing the domain.
    // Group 1: Domain (the only capture group; protocol, "www." and path/query are non-capturing)
    URL: /https?:\/\/(?:www\.)?([-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9]{1,63})\b(?:[-a-zA-Z0-9()@:%_+.~#?&//=]*[^.,?!:;"'\s])?/,

    // Matches academic citations like [1], [12], (Author, 2020)
    // Simple numeric citations: \[ \d+ \]
    CITATION_NUMERIC: /\[\s*\d+(?:\s*,\s*\d+)*\s*\]/,

    // The same inside parentheses, "([1])" or "([1], [2])", which go with it
    CITATION_NUMERIC_IN_PARENTHESES: /\(\s*\[\s*\d+(?:\s*,\s*\d+)*\s*\](?:\s*[,;]?\s*\[\s*\d+(?:\s*,\s*\d+)*\s*\])*\s*\)/,

    // Parenthetical citations are harder to distinguish from normal text.
    // We'll target specific common patterns like (Name, Year) or (Name Year)
    // careful not to match "(He said hello)"
    CITATION_AUTHOR_YEAR: /\([A-Z][a-zA-Z\s]+,?\s+\d{4}(?::\d+)?\)/,

    // Dates have the same shape as (Name Year) but belong to the story:
    // "(June 1944)", "(Summer 1920)", "(In April 1945)", "(Born 1903)"
    PARENTHESISED_DATE: /^\((?:In|On|At|By|From|Since|Until|Till|Before|After|During|Around|About|Circa|Early|Late|Born|Died|Founded|Published|Written)\s|\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Spring|Summer|Autumn|Fall|Winter),?\s+\d{4}/,

    // Visual separators like ***, ---, ___
    SEPARATOR: /^\s*[-*_]{3,}\s*$/,

    // Multiple spaces
    MULTIPLE_SPACES: /\s{2,}/
};
