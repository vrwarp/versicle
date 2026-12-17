/**
 * Main-thread repository for book inventory reads and book deletion.
 *
 * Merges the raw static rows (IndexedDB, via the worker-safe data repos in
 * src/data/repos) with the yjs-backed user inventory (useBookStore). Lives
 * outside the data layer so the TTS engine worker — which reaches IndexedDB
 * through those repos — never bundles yjs or opens a second Y.Doc/IndexedDB
 * connection. Worker-side engine code reaches merged book metadata through
 * the EngineContext book port, whose host implementation calls this
 * repository.
 */
import { bookContent, type BookIndexEntry, type ManifestBundle } from '@data/repos/bookContent';
import { toBookIndexRow } from '@data/rows/cache';
import { useBookStore } from '@store/useBookStore';
import { useContentAnalysisStore } from '@store/useContentAnalysisStore';
import type { BookMetadata } from '~types/book';
import type { UserInventoryItem } from '~types/user-data';

/**
 * Is the page currently served by our service worker?
 *
 * perf (P-mem): while it is, every cover renders through the SW route
 * (`/__versicle__/covers/<id>`, src/data/covers.ts) — the SW reads the bytes
 * from its OWN IndexedDB connection (src/data/sw-contract.ts), so the app
 * never needs the thumbnail in its own heap. Materializing one Blob per book
 * here pinned the whole library's covers (webp thumbnails capped at ~100KB by
 * the import path) for the life of the tab, and paid the deserialization on
 * the awaited boot path.
 *
 * Read per call, never memoized: `controller` is null until the first SW
 * takes control and can be dropped again by an update/unregister, and the
 * fallback lane (useCoverUrl) reads the cover on demand when it is.
 */
function isServiceWorkerControlled(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;
}

/**
 * The full single-book view: the index projection plus the two per-book
 * extras the bulk read leaves out (the fallback-lane cover bytes and the
 * stored TOC). Built ON the index mapping so the two can never disagree about
 * a shared field.
 */
function toBookMetadata(bundle: ManifestBundle, inventory: UserInventoryItem | undefined): BookMetadata {
    const { manifest, structure, hasResource } = bundle;
    // coverBlob may be ArrayBuffer at runtime (stored as ArrayBuffer for WebKit IDB compatibility)
    const rawCoverBlob = manifest.coverBlob as unknown as Blob | ArrayBuffer | undefined;
    // The blob is materialized ONLY for the fallback lane (Capacitor with a
    // degraded SW, the dev server, tests): with a controller the SW route
    // renders every cover and `hasCover` is all the projection needs.
    const coverBlob =
        rawCoverBlob && !isServiceWorkerControlled()
            ? rawCoverBlob instanceof ArrayBuffer
                ? new Blob([rawCoverBlob])
                : rawCoverBlob
            : undefined;
    return {
        ...toBookMetadataFromIndex({ row: toBookIndexRow(manifest), hasResource }, inventory),
        coverBlob,
        syntheticToc: structure?.toc,
    };
}

/**
 * The boot-path projection of one book, from its `cache_book_index` row.
 *
 * Carries everything the library renders and sorts by, and deliberately NOT:
 *  - `coverBlob` — `hasCover` drives the SW cover route, and the fallback
 *    lane (useCoverUrl) reads a single cover on demand when a card renders;
 *  - `syntheticToc` — the stored TOC lives in `static_structure` and is only
 *    consumed by the reader, which gets it from the single-book read
 *    ({@link BookRepository.getBookMetadata}, via
 *    LibraryService.ensureFullMetadata) before it mounts.
 *
 * Reading either for every book is what made boot scale with library size.
 */
function toBookMetadataFromIndex(entry: BookIndexEntry, inventory: UserInventoryItem | undefined): BookMetadata {
    const { row, hasResource } = entry;
    return {
        id: row.bookId,
        title: inventory?.customTitle || inventory?.title || row.title,
        author: inventory?.customAuthor || inventory?.author || row.author,
        description: row.description,
        hasCover: row.hasCover,
        addedAt: inventory?.addedAt || Date.now(),

        bookId: row.bookId,
        filename: inventory?.sourceFilename || 'unknown.epub',
        fileHash: row.fileHash,
        fileSize: row.fileSize,
        totalChars: row.totalChars,
        version: row.schemaVersion,

        isOffloaded: !hasResource,
        language: inventory?.language || row.language,
        coverPalette: inventory?.coverPalette || row.coverPalette,
        perceptualPalette: inventory?.perceptualPalette || row.perceptualPalette,
        baseFontSize: row.baseFontSize,
        baseLineHeight: row.baseLineHeight
    };
}

class BookRepository {
    /**
     * Retrieves the merged metadata for a specific book.
     * The user inventory lives in Yjs (useBookStore), not IndexedDB.
     */
    async getBookMetadata(id: string): Promise<BookMetadata | undefined> {
        const bundle = await bookContent.getManifestBundle(id);
        if (!bundle) return undefined;
        return toBookMetadata(bundle, useBookStore.getState().books[id]);
    }

    /**
     * Retrieves merged metadata for multiple books in a single IDB transaction.
     * Preserves the exact index mapping of the input array.
     *
     * This is the library's boot read, so it is served from the cover-less
     * book index: the results carry no `coverBlob` and no `syntheticToc`
     * (see {@link toBookMetadataFromIndex}). Use {@link getBookMetadata} for
     * the full single-book view.
     */
    async getBookMetadataBulk(ids: string[]): Promise<(BookMetadata | undefined)[]> {
        const entries = await bookContent.getBookIndexBulk(ids);
        const inventoryBooks = useBookStore.getState().books;
        return entries.map((entry, i) =>
            entry ? toBookMetadataFromIndex(entry, inventoryBooks[ids[i]]) : undefined
        );
    }

    /**
     * Retrieves the book ID associated with a given filename (from the yjs inventory).
     */
    getBookIdByFilename(filename: string): string | undefined {
        const books = useBookStore.getState().books;
        for (const book of Object.values(books)) {
            if (book.sourceFilename === filename) {
                return book.bookId;
            }
        }
        return undefined;
    }

    /**
     * Deletes a book: yjs content-analysis cleanup plus all static/cache rows in IndexedDB.
     * (Inventory/progress/annotation cleanup is handled by their own stores' actions.)
     */
    async deleteBook(id: string): Promise<void> {
        useContentAnalysisStore.getState().deleteBookAnalysis(id);
        await bookContent.deleteBook(id);
    }
}

export const bookRepository = new BookRepository();
