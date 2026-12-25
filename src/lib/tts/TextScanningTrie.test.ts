
import { describe, it, expect } from 'vitest';
import { TextScanningTrie } from './TextScanningTrie';

describe('TextScanningTrie', () => {
    describe('insert & matchesEnd (Reverse Trie)', () => {
        const trie = new TextScanningTrie();
        trie.insert('Mr.', true);
        trie.insert('e.g.', true);
        trie.insert('et al.', true);

        it('matches simple abbreviations at the end', () => {
            expect(trie.matchesEnd('Hello Mr.')).toBe('Mr.');
            expect(trie.matchesEnd('See e.g.')).toBe('e.g.');
        });

        it('matches multi-word abbreviations at the end', () => {
            expect(trie.matchesEnd('Authors et al.')).toBe('et al.');
        });

        it('matches case-insensitively', () => {
            expect(trie.matchesEnd('HELLO MR.')).toBe('MR.');
            expect(trie.matchesEnd('hello mr.')).toBe('mr.');
        });

        it('skips trailing whitespace', () => {
            expect(trie.matchesEnd('Hello Mr.   ')).toBe('Mr.');
        });

        it('respects boundaries (must be preceded by space/punctuation/start)', () => {
            // "Hammer." ends in "r.", but "Mr." is not a suffix of it.
            expect(trie.matchesEnd('Hammer.')).toBeNull();
        });

        it('respects boundaries (boundary check logic)', () => {
            // matchesEnd requires the char before the match to be whitespace/punctuation/start.
            // In "AMr." the match starts at index 1 ('M') and the previous char 'A' is not a boundary.
            expect(trie.matchesEnd('AMr.')).toBeNull();
            expect(trie.matchesEnd(' Mr.')).toBe('Mr.');
        });
    });

    describe('insert & hasMatchEnd (Reverse Trie, Boolean)', () => {
        const trie = new TextScanningTrie();
        trie.insert('Mr.', true);
        trie.insert('e.g.', true);

        it('returns true for simple abbreviations at the end', () => {
            expect(trie.hasMatchEnd('Hello Mr.')).toBe(true);
            expect(trie.hasMatchEnd('See e.g.')).toBe(true);
        });

        it('returns true case-insensitively', () => {
            expect(trie.hasMatchEnd('HELLO MR.')).toBe(true);
        });

        it('skips trailing whitespace', () => {
            expect(trie.hasMatchEnd('Hello Mr.   ')).toBe(true);
        });

        it('returns false for partial matches not on boundary', () => {
            expect(trie.hasMatchEnd('AMr.')).toBe(false);
            expect(trie.hasMatchEnd('Hammer.')).toBe(false);
        });

        it('returns false when no match found', () => {
            expect(trie.hasMatchEnd('Hello world')).toBe(false);
        });
    });

    describe('insert & matchesStart (Forward Trie)', () => {
        const trie = new TextScanningTrie();
        trie.insert('He', false);
        trie.insert('She', false);
        trie.insert('The', false);

        it('matches words at the start', () => {
            expect(trie.matchesStart('He is here')).toBe(true);
            expect(trie.matchesStart('The end')).toBe(true);
        });

        it('matches case-insensitively', () => {
            expect(trie.matchesStart('he is here')).toBe(true);
            expect(trie.matchesStart('SHE matches')).toBe(true);
        });

        it('skips leading whitespace', () => {
            expect(trie.matchesStart('   He is here')).toBe(true);
        });

        it('respects boundaries (must be followed by space/punctuation/end)', () => {
            expect(trie.matchesStart('Hello')).toBe(false); // Starts with "He", but followed by 'l'
            expect(trie.matchesStart('He.')).toBe(true);
            expect(trie.matchesStart('He')).toBe(true);
        });
    });

    describe('Static Helpers', () => {
        it('identifies whitespace correctly', () => {
            expect(TextScanningTrie.isWhitespace(32)).toBe(true); // Space
            expect(TextScanningTrie.isWhitespace(160)).toBe(true); // NBSP
            expect(TextScanningTrie.isWhitespace(65)).toBe(false); // 'A'
        });

        it('identifies punctuation correctly', () => {
            expect(TextScanningTrie.isPunctuation(46)).toBe(true); // '.'
            expect(TextScanningTrie.isPunctuation(34)).toBe(true); // '"'
            expect(TextScanningTrie.isPunctuation(65)).toBe(false); // 'A'
            expect(TextScanningTrie.isPunctuation(45)).toBe(true); // '-'
            expect(TextScanningTrie.isPunctuation(47)).toBe(true); // '/'
            expect(TextScanningTrie.isPunctuation(0x2013)).toBe(true); // En Dash
            expect(TextScanningTrie.isPunctuation(0x2014)).toBe(true); // Em Dash
            expect(TextScanningTrie.isPunctuation(0x2026)).toBe(true); // Ellipsis
        });
    });

    describe('Punctuation Boundaries (Regression)', () => {
        it('should identify word boundaries with hyphen', () => {
            const trie = new TextScanningTrie();
            trie.insert('He');
            // "He-man" should match "He" with a boundary at '-'
            expect(trie.matchesStart('He-man')).toBe(true);
        });

        it('should identify word boundaries with em-dash', () => {
            const trie = new TextScanningTrie();
            trie.insert('He');
            // "He—who" (Em Dash U+2014)
            expect(trie.matchesStart('He\u2014who')).toBe(true);
        });

        it('should identify word boundaries with en-dash', () => {
            const trie = new TextScanningTrie();
            trie.insert('He');
            // "He–who" (En Dash U+2013)
            expect(trie.matchesStart('He\u2013who')).toBe(true);
        });

        it('should identify word boundaries with slash', () => {
            const trie = new TextScanningTrie();
            trie.insert('Yes');
            // "Yes/No"
            expect(trie.matchesStart('Yes/No')).toBe(true);
        });

        it('should identify word boundaries with ellipsis', () => {
            const trie = new TextScanningTrie();
            trie.insert('He');
            // "He…" (Ellipsis U+2026)
            expect(trie.matchesStart('He\u2026')).toBe(true);
        });
    });

    describe('regression: a sentence starter inside a quotation or brackets', () => {
        const trie = new TextScanningTrie();
        trie.insert('The');
        trie.insert("'Tis");

        it.each(['“The dog ran.”', '"The dog ran."', ' (The list goes on.)', '‘The end,’', '«The end»', '[The end]', '“‘The end’”'])(
            'matches %s',
            (text) => {
                expect(trie.matchesStart(text)).toBe(true);
            },
        );

        it('still matches a starter that itself begins with a mark', () => {
            expect(trie.matchesStart("'Tis the season")).toBe(true);
        });

        it('does not match other words behind a mark', () => {
            expect(trie.matchesStart('“Theodore')).toBe(false);
            expect(trie.matchesStart('“')).toBe(false);
        });
    });
});

describe('regression: a Latin abbreviation right after Chinese text', () => {
    const trie = new TextScanningTrie();
    trie.insert('Dr.', true);

    it.each(['我认识Dr.', '我認識Dr. ', '《Dr.', '𠮷Dr.'])('matches at the end of %s', (text) => {
        expect(trie.hasMatchEnd(text)).toBe(true);
        expect(trie.matchesEnd(text)).toContain('Dr.');
    });

    it('still needs a word boundary inside Latin text', () => {
        expect(trie.hasMatchEnd('xDr.')).toBe(false);
        expect(trie.hasMatchEnd('éDr.')).toBe(false);
    });
});
