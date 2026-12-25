import { RegexPatterns } from './RegexPatterns';

/**
 * Sanitizes text by removing or replacing non-narrative artifacts.
 */
export class Sanitizer {
    // Pre-compile global regexes to avoid instantiation overhead per sanitize call
    private static readonly RE_URL_GLOBAL = new RegExp(RegexPatterns.URL, 'g');
    private static readonly RE_CITATION_NUMERIC_GLOBAL = new RegExp(RegexPatterns.CITATION_NUMERIC, 'g');
    private static readonly RE_CITATION_NUMERIC_IN_PARENTHESES_GLOBAL = new RegExp(RegexPatterns.CITATION_NUMERIC_IN_PARENTHESES, 'g');
    private static readonly RE_CITATION_AUTHOR_YEAR_GLOBAL = new RegExp(RegexPatterns.CITATION_AUTHOR_YEAR, 'g');
    private static readonly RE_MULTIPLE_SPACES_GLOBAL = new RegExp(RegexPatterns.MULTIPLE_SPACES, 'g');
    // A dot that opens a word or number (".5 inches", ".NET") keeps its space: glued to
    // the word before, it would be read as the end of a sentence.
    private static readonly RE_SPACE_BEFORE_PUNCTUATION = /\s+(?!\.[\p{L}\p{N}])([.,!?;:])/gu;
    private static readonly RE_CITATION_NUMERIC_CHINESE_GLOBAL = new RegExp(RegexPatterns.CITATION_NUMERIC_CHINESE, 'g');
    private static readonly RE_NOTE_GLYPH_CHINESE_GLOBAL = new RegExp(RegexPatterns.NOTE_GLYPH_CHINESE, 'g');
    private static readonly RE_CITATION_AUTHOR_YEAR_CHINESE_GLOBAL = new RegExp(RegexPatterns.CITATION_AUTHOR_YEAR_CHINESE, 'g');

    /**
     * Stands where a Chinese citation was cut out until {@link closeRemovals} has
     * repaired the punctuation on both sides. A noncharacter, so no book contains it.
     */
    private static readonly REMOVED = '\uFFFF';

    /**
     * Joins the text around removed citations: `他说。[1]。` must not leave `。。`, and
     * a sentence that was nothing but a citation must not leave a bare `。` to speak.
     */
    private static closeRemovals(text: string): string {
        const joined = text
            .replace(/([。！？])\s*\uFFFF[\s\uFFFF]*[。．，；、]/g, '$1')
            .replace(/[，；、：]\s*\uFFFF[\s\uFFFF]*([。！？，；])/g, '$1')
            .replace(/\s*\uFFFF[\s\uFFFF]*([。！？，；：、）」』”])/g, '$1')
            .replace(/\uFFFF+/g, '');
        return /^[\s。．，；、：！？]*$/.test(joined) ? '' : joined;
    }

    /**
     * Sanitizes the input text.
     * @param text The raw text to sanitize.
     * @returns The sanitized text.
     */
    static sanitize(text: string): string {
        if (!text) return text;

        let processed = text;

        // 1. Remove Page Numbers (if the text is JUST a page number or very short line)
        // We generally process chunks of text, so we need to be careful.
        // If the segment is just a page number, return empty string.
        if (RegexPatterns.PAGE_NUMBER.test(processed) || RegexPatterns.PAGE_NUMBER_CHINESE.test(processed)) {
            return '';
        }

        // 2. Replace URLs with just the domain
        // A replace callback handles multiple URLs; the regex captures the domain in group 1.
        // RegexPatterns.URL isn't global, so a precompiled global copy (RE_URL_GLOBAL) is used.

        // OPTIMIZATION: Only run URL regex if 'http' or 'www' is present.
        // This avoids expensive regex scans on 99% of sentences that don't contain URLs.
        if (processed.includes('http') || processed.includes('www.')) {
            processed = processed.replace(Sanitizer.RE_URL_GLOBAL, (match, domain) => {
                // Check for unbalanced trailing parentheses
                if (match.endsWith(')')) {
                    const openCount = (match.match(/\(/g) || []).length;
                    const closeCount = (match.match(/\)/g) || []).length;
                    if (closeCount > openCount) {
                        // Assume the last ')' is a closing punctuation mark, not part of the URL
                        return domain + ')';
                    }
                }
                return domain;
            });
        }

        // 3. Remove Citations
        const isChineseText = RegexPatterns.CHINESE_TEXT.test(processed);

        // OPTIMIZATION: Only check for numeric citations if bracket is present.
        if (processed.includes('[')) {
            processed = processed.replace(Sanitizer.RE_CITATION_NUMERIC_IN_PARENTHESES_GLOBAL, isChineseText ? Sanitizer.REMOVED : '');
            processed = processed.replace(Sanitizer.RE_CITATION_NUMERIC_GLOBAL, (match, offset: number, whole: string) =>
                /^\[\s*\d{4}\s*\]$/.test(match)
                    && RegexPatterns.DOCUMENT_NUMBER_AFTER_YEAR.test(whole.slice(offset + match.length))
                    ? match
                    : isChineseText ? Sanitizer.REMOVED : '');
        }

        if (isChineseText) {
            processed = processed.replace(Sanitizer.RE_CITATION_NUMERIC_CHINESE_GLOBAL, Sanitizer.REMOVED);
            processed = processed.replace(Sanitizer.RE_NOTE_GLYPH_CHINESE_GLOBAL, (match, before: string, glyph: string) => {
                const isSuperscript = !/[①-㉟]/.test(glyph);
                const isContent = isSuperscript
                    ? RegexPatterns.LENGTH_UNIT_CHINESE.test(before)
                    : RegexPatterns.NOTE_GLYPH_IS_CONTENT.test(before);
                return isContent ? match : before + Sanitizer.REMOVED;
            });
        }

        // OPTIMIZATION: Only check for author-year citations if parenthesis is present.
        if (processed.includes('(')) {
            processed = processed.replace(Sanitizer.RE_CITATION_AUTHOR_YEAR_GLOBAL,
                (match) => RegexPatterns.PARENTHESISED_DATE.test(match) ? match : '');
        }

        if (isChineseText) {
            processed = processed.replace(Sanitizer.RE_CITATION_AUTHOR_YEAR_CHINESE_GLOBAL, (match) => {
                // Without a comma a Latin word before a year is as likely a product: （Windows 2000）.
                if (/^[（(]\s*[A-Z][^，,]*$/.test(match)) return match;
                const names = match.replace(/^[（(]\s*(?:见|見|参见|參見)?/, '').match(/[\u3400-\u9fff]{2,4}/g) ?? [];
                const authors = names.join('、').replace(/等(?=、|$)/g, '').split(/[、与與和及]/).filter(Boolean);
                const areNames = authors.every((name) =>
                    RegexPatterns.CITED_CHINESE_NAME.test(name) && !RegexPatterns.NOT_A_CHINESE_NAME.test(name));
                return areNames ? Sanitizer.REMOVED : match;
            });
        }

        if (processed.includes(Sanitizer.REMOVED)) {
            processed = Sanitizer.closeRemovals(processed);
        }

        // 4. Handle Visual Separators
        // If the text is just a separator, we might return a pause or empty string.
        if (RegexPatterns.SEPARATOR.test(processed) || RegexPatterns.SEPARATOR_CHINESE.test(processed)) {
            // For now, return empty. The TTS engine handles silence for empty segments or we can inject a pause later.
            return '';
        }

        // 5. Clean up extra spaces introduced by removals
        processed = processed.replace(Sanitizer.RE_MULTIPLE_SPACES_GLOBAL, ' ').trim();

        // 6. Clean up spaces before punctuation (often left when inline citations are removed)
        processed = processed.replace(Sanitizer.RE_SPACE_BEFORE_PUNCTUATION, '$1');

        return processed;
    }
}
