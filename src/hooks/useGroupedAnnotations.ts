import { useMemo } from 'react';
import { useAnnotationStore } from '@store/useAnnotationStore';
import type { UserAnnotation } from '~types/user-data';

export interface BookAnnotationGroup {
    bookId: string;
    annotations: UserAnnotation[];
    latestActivity: number;
}

/**
 * Folds text for search matching: case, accents, typographic punctuation and
 * whitespace. A highlight is the book's RAW text, so it carries the source
 * file's line wraps, curly quotes and soft hyphens, none of which anyone types
 * into a search box. Only the Latin/Greek/Cyrillic combining accents are
 * dropped: in other scripts the marks are letters (Devanagari vowel signs,
 * Japanese voicing).
 */
export const foldForSearch = (text: string): string =>
    text
        .normalize('NFKD')
        .replace(/[\u0300-\u036f\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
        .replace(/[\u2018-\u201b\u2032]/g, "'")
        .replace(/[\u201c-\u201f\u2033]/g, '"')
        .replace(/[\u2010-\u2015\u2212]/g, '-')
        .replace(/\s+/g, ' ')
        .toLowerCase()
        .trim();

export const useGroupedAnnotations = (searchQuery: string): BookAnnotationGroup[] => {
    const annotations = useAnnotationStore(state => state.annotations);

    return useMemo(() => {
        const query = foldForSearch(searchQuery);
        const grouped = new Map<string, UserAnnotation[]>();

        Object.values(annotations).forEach(ann => {
            // 1. Filter. A pending audio bookmark is listed by the inbox above
            // the groups until it is kept or discarded; grouping it as well
            // showed it twice and exported it as a highlight. The inbox steps
            // aside during a search, so there the groups list it.
            if (!query && ann.type === 'audio-bookmark') return;
            if (query &&
                !foldForSearch(ann.text).includes(query) &&
                !(ann.note && foldForSearch(ann.note).includes(query))) {
                return;
            }

            // 2. Group by bookId
            if (!grouped.has(ann.bookId)) grouped.set(ann.bookId, []);
            grouped.get(ann.bookId)!.push(ann);
        });

        // 3. Sort intra-group (ascending by created) and inter-group (descending by latest)
        return Array.from(grouped.entries()).map(([bookId, anns]) => {
            const sortedAnns = anns.sort((a, b) => a.created - b.created);
            // OPTIMIZATION: sortedAnns is already sorted ascending, so max is the last element.
            // This avoids O(N) array allocation and iteration from Math.max(...map())
            const latestActivity = sortedAnns[sortedAnns.length - 1].created;
            return { bookId, annotations: sortedAnns, latestActivity };
        }).sort((a, b) => b.latestActivity - a.latestActivity);
    }, [annotations, searchQuery]);
};
