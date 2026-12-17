import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { bookRepository } from './BookRepository';
import { bookContent } from '@data/repos/bookContent';
import { useBookStore } from '@store/useBookStore';
import { useContentAnalysisStore } from '@store/useContentAnalysisStore';
import type { BookIndexEntry, ManifestBundle } from '@data/repos/bookContent';
import { toBookIndexRow } from '@data/rows/cache';

vi.mock('@data/repos/bookContent', () => ({
    bookContent: {
        getManifestBundle: vi.fn(),
        getBookIndexBulk: vi.fn(),
        deleteBook: vi.fn().mockResolvedValue(undefined),
    },
}));

// The yjs-backed stores are mocked with plain state holders: the repository only reads
// getState(), so the merge logic is exercised without loading yjs.
vi.mock('@store/useBookStore', () => ({
    useBookStore: { getState: vi.fn(() => ({ books: {} })) },
}));

vi.mock('@store/useContentAnalysisStore', () => ({
    useContentAnalysisStore: { getState: vi.fn() },
}));

function bundle(overrides: Partial<ManifestBundle['manifest']> = {}, hasResource = true): ManifestBundle {
    return {
        manifest: {
            bookId: 'b1',
            title: 'Manifest Title',
            author: 'Manifest Author',
            description: 'desc',
            schemaVersion: 3,
            fileHash: 'hash',
            fileSize: 100,
            totalChars: 1000,
            language: 'en',
            ...overrides,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any,
        structure: { bookId: 'b1', toc: [{ id: 't1', href: 'h', label: 'L' }], spineItems: [] },
        hasResource,
    };
}

/** The boot-path view of {@link bundle}: its cover-less index row + resource presence. */
function indexEntry(overrides: Partial<ManifestBundle['manifest']> = {}, hasResource = true): BookIndexEntry {
    const { manifest } = bundle(overrides, hasResource);
    return { row: toBookIndexRow(manifest), hasResource };
}

describe('BookRepository', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useBookStore.getState).mockReturnValue({ books: {} } as never);
    });

    describe('getBookMetadata', () => {
        it('returns undefined when there is no manifest', async () => {
            vi.mocked(bookContent.getManifestBundle).mockResolvedValue(undefined);
            expect(await bookRepository.getBookMetadata('missing')).toBeUndefined();
        });

        it('builds metadata from the manifest when no inventory exists', async () => {
            vi.mocked(bookContent.getManifestBundle).mockResolvedValue(bundle());

            const meta = await bookRepository.getBookMetadata('b1');

            expect(meta).toMatchObject({
                id: 'b1',
                bookId: 'b1',
                title: 'Manifest Title',
                author: 'Manifest Author',
                filename: 'unknown.epub',
                isOffloaded: false,
                language: 'en',
                version: 3,
            });
            expect(meta?.syntheticToc).toEqual([{ id: 't1', href: 'h', label: 'L' }]);
        });

        it('prefers inventory overrides (custom title/author, filename, language)', async () => {
            vi.mocked(bookContent.getManifestBundle).mockResolvedValue(bundle());
            vi.mocked(useBookStore.getState).mockReturnValue({
                books: {
                    b1: {
                        bookId: 'b1',
                        title: 'Inventory Title',
                        customTitle: 'Custom Title',
                        customAuthor: 'Custom Author',
                        sourceFilename: 'real.epub',
                        language: 'fr',
                        addedAt: 42,
                    },
                },
            } as never);

            const meta = await bookRepository.getBookMetadata('b1');

            expect(meta).toMatchObject({
                title: 'Custom Title',
                author: 'Custom Author',
                filename: 'real.epub',
                language: 'fr',
                addedAt: 42,
            });
        });

        it('flags offloaded books when the binary resource is missing', async () => {
            vi.mocked(bookContent.getManifestBundle).mockResolvedValue(bundle({}, false));
            const meta = await bookRepository.getBookMetadata('b1');
            expect(meta?.isOffloaded).toBe(true);
        });

        it('converts an ArrayBuffer coverBlob to a Blob (WebKit IDB storage shape)', async () => {
            vi.mocked(bookContent.getManifestBundle).mockResolvedValue(
                bundle({ coverBlob: new ArrayBuffer(4) as never })
            );
            const meta = await bookRepository.getBookMetadata('b1');
            expect(meta?.coverBlob).toBeInstanceOf(Blob);
        });
    });

    describe('getBookMetadataBulk', () => {
        it('preserves index mapping, including missing books', async () => {
            vi.mocked(bookContent.getBookIndexBulk).mockResolvedValue([
                indexEntry({ bookId: 'a' }),
                undefined,
                indexEntry({ bookId: 'c' }),
            ]);

            const result = await bookRepository.getBookMetadataBulk(['a', 'b', 'c']);

            expect(result).toHaveLength(3);
            expect(result[0]?.bookId).toBe('a');
            expect(result[1]).toBeUndefined();
            expect(result[2]?.bookId).toBe('c');
        });
    });

    /**
     * perf: the library's boot read used to be one `static_manifests` +
     * `static_structure` read PER BOOK. A manifest row embeds the cover
     * thumbnail, so that pulled every cover and every stored TOC through
     * IndexedDB on each launch (~150 MB for a 3,000-book library). The bulk
     * read is now served from the cover-less book index; the two views must
     * agree on every field they share, and the bulk one must carry neither
     * per-book extra.
     */
    describe('regression: the bulk boot read is served from the book index', () => {
        it('reads the index, never the manifest bundles', async () => {
            vi.mocked(bookContent.getBookIndexBulk).mockResolvedValue([indexEntry({ bookId: 'a' })]);

            await bookRepository.getBookMetadataBulk(['a']);

            expect(bookContent.getBookIndexBulk).toHaveBeenCalledWith(['a']);
            expect(bookContent.getManifestBundle).not.toHaveBeenCalled();
        });

        it('agrees with the single-book view on every shared field', async () => {
            const overrides = { bookId: 'a', coverBlob: new ArrayBuffer(4) as never, coverPalette: [1, 2, 3, 4, 5] };
            vi.mocked(useBookStore.getState).mockReturnValue({
                books: { a: { bookId: 'a', customTitle: 'Custom', author: 'Inv Author', addedAt: 42, sourceFilename: 'a.epub' } },
            } as never);
            vi.mocked(bookContent.getManifestBundle).mockResolvedValue(bundle(overrides, false));
            vi.mocked(bookContent.getBookIndexBulk).mockResolvedValue([indexEntry(overrides, false)]);

            const full = await bookRepository.getBookMetadata('a');
            const [lean] = await bookRepository.getBookMetadataBulk(['a']);

            // The single-book view = the bulk view + the two per-book extras.
            expect({ ...full, coverBlob: undefined, syntheticToc: undefined }).toEqual({
                ...lean,
                coverBlob: undefined,
                syntheticToc: undefined,
            });
            expect(lean).toMatchObject({ title: 'Custom', author: 'Inv Author', addedAt: 42, isOffloaded: true, hasCover: true });
        });

        it('carries no stored TOC — the reader route loads it per book', async () => {
            vi.mocked(bookContent.getBookIndexBulk).mockResolvedValue([indexEntry({ bookId: 'a' })]);
            vi.mocked(bookContent.getManifestBundle).mockResolvedValue(bundle({ bookId: 'a' }));

            const [lean] = await bookRepository.getBookMetadataBulk(['a']);
            const full = await bookRepository.getBookMetadata('a');

            expect(lean?.syntheticToc).toBeUndefined();
            expect(full?.syntheticToc).toEqual([{ id: 't1', href: 'h', label: 'L' }]);
        });
    });

    describe('getBookIdByFilename', () => {
        it('finds the book id by source filename in the inventory', () => {
            vi.mocked(useBookStore.getState).mockReturnValue({
                books: {
                    b1: { bookId: 'b1', sourceFilename: 'one.epub' },
                    b2: { bookId: 'b2', sourceFilename: 'two.epub' },
                },
            } as never);

            expect(bookRepository.getBookIdByFilename('two.epub')).toBe('b2');
            expect(bookRepository.getBookIdByFilename('nope.epub')).toBeUndefined();
        });
    });

    /**
     * perf (P-mem): every book's cover thumbnail used to be copied into a
     * fresh Blob on the awaited boot path and then held — in the merged
     * metadata, in the library projection and in `useBook` — for the life of
     * the tab (~6-30MB on a 300-book shelf). Every real consumer prefers the
     * service-worker route, which reads the bytes from the SW's own IndexedDB
     * connection, so while the page is SW controlled the bytes never have to
     * enter the app's heap at all; `hasCover` is what the projection needs.
     */
    describe('regression: cover bytes are not pinned while the SW serves covers', () => {
        const setController = (controller: object | null) => {
            Object.defineProperty(navigator, 'serviceWorker', {
                value: { controller },
                writable: true,
                configurable: true,
            });
        };

        afterEach(() => {
            // Restore jsdom's default (no serviceWorker container at all).
            Reflect.deleteProperty(navigator, 'serviceWorker');
        });

        it('omits coverBlob but still reports hasCover when a controller is active', async () => {
            setController({});
            vi.mocked(bookContent.getManifestBundle).mockResolvedValue(
                bundle({ coverBlob: new ArrayBuffer(4) as never })
            );

            const meta = await bookRepository.getBookMetadata('b1');

            expect(meta?.coverBlob).toBeUndefined();
            expect(meta?.hasCover).toBe(true);
        });

        it('keeps the fallback blob when no controller is present', async () => {
            setController(null);
            vi.mocked(bookContent.getManifestBundle).mockResolvedValue(
                bundle({ coverBlob: new ArrayBuffer(4) as never })
            );

            const meta = await bookRepository.getBookMetadata('b1');

            expect(meta?.coverBlob).toBeInstanceOf(Blob);
            expect(meta?.hasCover).toBe(true);
        });

        it('reports hasCover false for a coverless book in both lanes', async () => {
            vi.mocked(bookContent.getManifestBundle).mockResolvedValue(bundle());
            expect((await bookRepository.getBookMetadata('b1'))?.hasCover).toBe(false);

            setController({});
            expect((await bookRepository.getBookMetadata('b1'))?.hasCover).toBe(false);
        });

        it('holds no cover bytes for ANY book in the bulk boot read', async () => {
            // With OR without a controller: the bulk read is served from the
            // cover-less index, so there are no bytes to hold in either lane
            // (the fallback lane reads one cover on demand, see useCoverUrl).
            for (const controller of [{}, null]) {
                setController(controller);
                vi.mocked(bookContent.getBookIndexBulk).mockResolvedValue([
                    indexEntry({ bookId: 'a', coverBlob: new ArrayBuffer(4) as never }),
                    indexEntry({ bookId: 'b', coverBlob: new ArrayBuffer(4) as never }),
                ]);

                const result = await bookRepository.getBookMetadataBulk(['a', 'b']);

                expect(result.map((m) => m?.coverBlob)).toEqual([undefined, undefined]);
                expect(result.map((m) => m?.hasCover)).toEqual([true, true]);
            }
        });
    });

    describe('deleteBook', () => {
        it('cleans up yjs content analysis then deletes the IDB rows', async () => {
            const deleteBookAnalysis = vi.fn();
            vi.mocked(useContentAnalysisStore.getState).mockReturnValue({ deleteBookAnalysis } as never);

            await bookRepository.deleteBook('b1');

            expect(deleteBookAnalysis).toHaveBeenCalledWith('b1');
            expect(bookContent.deleteBook).toHaveBeenCalledWith('b1');
        });
    });
});
