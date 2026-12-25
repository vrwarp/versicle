import { useMemo } from 'react';
import { useAnnotationStore } from '@store/useAnnotationStore';
import { useBookStore } from '@store/useBookStore';
import type { UserAnnotation } from '~types/user-data';

export interface BookAnnotationGroup {
    bookId: string;
    annotations: UserAnnotation[];
    latestActivity: number;
}

export const useGroupedAnnotations = (searchQuery: string): BookAnnotationGroup[] => {
    const annotations = useAnnotationStore(state => state.annotations);
    const books = useBookStore(state => state.books);

    return useMemo(() => {
        const query = searchQuery.toLowerCase().trim();
        const grouped = new Map<string, UserAnnotation[]>();

        // Searching for a book by its title or author finds every note made in it.
        const matchedBooks = new Set<string>();
        if (query) {
            for (const [bookId, book] of Object.entries(books)) {
                const names = [book.customTitle || book.title, book.customAuthor || book.author];
                if (names.some(name => name?.toLowerCase().includes(query))) matchedBooks.add(bookId);
            }
        }

        Object.values(annotations).forEach(ann => {
            // 1. Filter
            if (query &&
                !matchedBooks.has(ann.bookId) &&
                !ann.text.toLowerCase().includes(query) &&
                !(ann.note?.toLowerCase().includes(query))) {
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
    }, [annotations, books, searchQuery]);
};
