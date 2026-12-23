/**
 * Scripture-profile suite: the decision thresholds, on bare counts. The scan
 * that produces the counts is covered by scriptureDetector.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { citesScripture } from './scriptureProfile';

describe('citesScripture', () => {
    it('qualifies a book that cites several books often enough for its length', () => {
        expect(citesScripture({ references: 240, books: 31, chars: 420_000 })).toBe(true);
    });

    it('does not qualify a long novel with a single epigraph', () => {
        // Jane Eyre, as scanned: one "St. Matt. v. 16" in a million characters.
        expect(citesScripture({ references: 1, books: 1, chars: 1_060_949 })).toBe(false);
    });

    it('raises the bar with length: the same citations qualify a booklet but not a tome', () => {
        const citations = { references: 8, books: 5 };
        expect(citesScripture({ ...citations, chars: 80_000 })).toBe(true);
        expect(citesScripture({ ...citations, chars: 400_000 })).toBe(true); // exactly 2 per 100k
        expect(citesScripture({ ...citations, chars: 900_000 })).toBe(false);
    });

    it('never qualifies on a handful of citations, however short the text', () => {
        expect(citesScripture({ references: 5, books: 5, chars: 2_000 })).toBe(false);
        expect(citesScripture({ references: 6, books: 3, chars: 2_000 })).toBe(true);
    });

    it('needs several distinct books at the base threshold…', () => {
        // Six "John n:n" hits could be appointments with someone called John.
        expect(citesScripture({ references: 6, books: 1, chars: 100_000 })).toBe(false);
        expect(citesScripture({ references: 6, books: 2, chars: 100_000 })).toBe(false);
    });

    it('…unless one book is cited overwhelmingly (a psalter, a single-book study)', () => {
        expect(citesScripture({ references: 23, books: 1, chars: 100_000 })).toBe(false);
        expect(citesScripture({ references: 24, books: 1, chars: 100_000 })).toBe(true);
    });

    it('does not qualify an empty or citation-free book', () => {
        expect(citesScripture({ references: 0, books: 0, chars: 0 })).toBe(false);
        expect(citesScripture({ references: 0, books: 0, chars: 500_000 })).toBe(false);
    });
});
