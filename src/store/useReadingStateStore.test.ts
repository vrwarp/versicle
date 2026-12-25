import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

// Mock device-id before importing the store
vi.mock('@lib/device-id', () => ({
    getDeviceId: vi.fn(() => 'test-device-id')
}));

// Mock the kernel's mergeCfiRanges to avoid real epub.js interactions
// (the store imports @kernel/cfi directly).
// importOriginal keeps the rest of the kernel surface real for any other
// module loaded in this test graph.
vi.mock('@kernel/cfi', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@kernel/cfi')>()),
    mergeCfiRanges: vi.fn((ranges: string[], newRange: string) => {
        const last = ranges[ranges.length - 1];
        if (last === newRange) return [...ranges];
        return [...ranges, newRange];
    })
}));

import { useReadingStateStore } from './useReadingStateStore';
import { getDeviceId } from '@lib/device-id';

describe('useReadingStateStore - Per-Device Progress', () => {
    beforeEach(() => {
        // Reset the store before each test
        useReadingStateStore.getState().reset();
        vi.mocked(getDeviceId).mockReturnValue('test-device-id');
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    describe('updateLocation', () => {
        it('should store progress under the current device ID', () => {
            const bookId = 'book-1';
            useReadingStateStore.getState().updateLocation(bookId, 'epubcfi(/6/4)', 0.5);

            const state = useReadingStateStore.getState();
            expect(state.progress[bookId]).toBeDefined();
            expect(state.progress[bookId]['test-device-id']).toBeDefined();
            expect(state.progress[bookId]['test-device-id'].percentage).toBe(0.5);
        });

        it('should not overwrite other device progress', () => {
            const bookId = 'book-1';

            // Simulate Device A writing progress
            vi.mocked(getDeviceId).mockReturnValue('device-A');
            useReadingStateStore.getState().updateLocation(bookId, 'epubcfi(/6/4)', 0.5);

            // Simulate Device B writing progress
            vi.mocked(getDeviceId).mockReturnValue('device-B');
            useReadingStateStore.getState().updateLocation(bookId, 'epubcfi(/6/2)', 0.1);

            const state = useReadingStateStore.getState();

            // Both devices should have their progress preserved
            expect(state.progress[bookId]['device-A'].percentage).toBe(0.5);
            expect(state.progress[bookId]['device-B'].percentage).toBe(0.1);
        });
    });

    describe('updateReadingSession', () => {
        it('should atomically update location and append history', () => {
            const bookId = 'book-1';
            const updates = [
                { range: 'epubcfi(/6/2)', type: 'page' as const },
                { range: 'epubcfi(/6/4)', type: 'page' as const }
            ];

            useReadingStateStore.getState().updateReadingSession(
                bookId,
                'epubcfi(/6/6)',
                0.75,
                updates
            );

            const state = useReadingStateStore.getState();
            const deviceProgress = state.progress[bookId]['test-device-id'];

            // Check Location Update
            expect(deviceProgress.percentage).toBe(0.75);
            expect(deviceProgress.currentCfi).toBe('epubcfi(/6/6)');

            // Check History Appended (merged into a single session)
            expect(deviceProgress.readingSessions).toBeDefined();
            expect(deviceProgress.readingSessions!).toHaveLength(1);
            expect(deviceProgress.readingSessions![0].cfiRange).toBe('epubcfi(/6/2)');
            expect(deviceProgress.readingSessions![0].cfiRanges).toEqual(['epubcfi(/6/2)', 'epubcfi(/6/4)']);
        });

        it('should merge completed ranges', () => {
            const bookId = 'book-merge';
            // Setup initial state
            useReadingStateStore.getState().addCompletedRange(bookId, 'epubcfi(/6/2)');

            const updates = [
                { range: 'epubcfi(/6/2)', type: 'page' as const }, // Overlap
                { range: 'epubcfi(/6/6)', type: 'page' as const }  // New
            ];

            useReadingStateStore.getState().updateReadingSession(
                bookId,
                'epubcfi(/6/10)',
                0.5,
                updates
            );

            const state = useReadingStateStore.getState();
            const deviceProgress = state.progress[bookId]['test-device-id'];

            // Completed ranges logic is mocked to merge duplicates
            expect(deviceProgress.completedRanges).toEqual(['epubcfi(/6/2)', 'epubcfi(/6/6)']);

            // Check readingSessions for the append log
            // Since time elapsed is < 20 mins, all updates merge temporally into the initial session.
            // Deduplication via mocked mergeCfiRanges leaves us with ['epubcfi(/6/2)', 'epubcfi(/6/6)']
            expect(deviceProgress.readingSessions).toHaveLength(1);
            expect(deviceProgress.readingSessions![0].cfiRanges).toEqual(['epubcfi(/6/2)', 'epubcfi(/6/6)']);
        });
    });

    describe('History Tracking (Temporal Merging & Legacy Support)', () => {
        it('should merge disparate spatial ranges into a single temporal session', () => {
            const bookId = 'book-merge-temporal';
            const now = Date.now();
            vi.useFakeTimers();
            vi.setSystemTime(now);

            // Add first range
            useReadingStateStore.getState().addCompletedRange(bookId, 'epubcfi(/6/10)', 'tts');

            // Advance time within the 20-minute window (MERGE_TIME_WINDOW)
            vi.setSystemTime(now + 5 * 60 * 1000); // 5 minutes later

            // Add a discontinuous range
            useReadingStateStore.getState().addCompletedRange(bookId, 'epubcfi(/6/50)', 'tts');

            const state = useReadingStateStore.getState();
            const deviceProgress = state.progress[bookId]['test-device-id'];

            // Should be merged into 1 session because within time window and same type
            expect(deviceProgress.readingSessions).toBeDefined();
            expect(deviceProgress.readingSessions!).toHaveLength(1);

            const session = deviceProgress.readingSessions![0];
            expect(session.cfiRanges).toEqual(['epubcfi(/6/10)', 'epubcfi(/6/50)']);
            expect(session.endTime).toBe(now + 5 * 60 * 1000);

            vi.useRealTimers();
        });

        it('regression: prunes legacy history sessions via the CRDT migration coordinator', async () => {
            const bookId = 'book-legacy-prune';
            const now = Date.now();

            const { runCrdtMigrationsOnDoc } = await import('@app/migrations');
            const { getYDoc, CURRENT_SCHEMA_VERSION } = await import('./yjs-provider');
            const { useBookStore } = await import('./useBookStore');

            // Set __schemaVersion to 1 to simulate pre-migration state
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            useBookStore.setState({ __schemaVersion: 1 } as any);

            // Inject legacy session and a valid session
            useReadingStateStore.setState({
                progress: {
                    [bookId]: {
                        'test-device-id': {
                            bookId,
                            percentage: 0.1,
                            currentCfi: 'epubcfi(/6/4)',
                            lastRead: now,
                            completedRanges: [],
                            readingSessions: [
                                {
                                    cfiRange: 'epubcfi(/6/2)',
                                    // missing startTime and endTime -> Legacy
                                    timestamp: now - 50000,
                                    type: 'page' as const
                                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                                } as any,
                                {
                                    cfiRange: 'epubcfi(/6/4)',
                                    cfiRanges: ['epubcfi(/6/4)'],
                                    startTime: now - 10000,
                                    endTime: now,
                                    type: 'page' as const
                                }
                            ]
                        }
                    }
                }
            });

            // Drain the middleware's outbound microtask batch so the Y.Doc
            // holds the injected state (the coordinator reads the DOC).
            await new Promise(resolve => setTimeout(resolve, 0));

            // Run the coordinator on the singleton doc with a stub checkpoint
            // (the engine never reaches IndexedDB in this unit test).
            const result = await runCrdtMigrationsOnDoc(getYDoc(), {
                createCheckpoint: () => Promise.resolve(101),
            });
            expect(result.status).toBe('migrated');
            expect(result.from).toBe(1);
            expect(result.to).toBe(CURRENT_SCHEMA_VERSION);
            expect(result.checkpointId).toBe(101);

            // The migration transactions reach the stores as ordinary inbound.
            await new Promise(resolve => setTimeout(resolve, 0));

            const state = useReadingStateStore.getState();
            const deviceProgress = state.progress[bookId]['test-device-id'];

            // Should have pruned the legacy session, keeping only the valid one
            expect(deviceProgress.readingSessions).toHaveLength(1);
            const remainingSession = deviceProgress.readingSessions![0];

            // Valid session remains
            expect(remainingSession.cfiRange).toBe('epubcfi(/6/4)');
            expect(remainingSession.startTime).toBe(now - 10000);

            // meta carries the authoritative version; the library stamp is
            // FROZEN at 8 (the v9 dual-write retirement — see
            // clearHusksAndRetireDualWrite in app/migrations.ts) and the
            // store state mirrors the doc's library map.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            expect((useBookStore.getState() as any).__schemaVersion).toBe(8);
            expect(getYDoc().getMap('library').get('__schemaVersion')).toBe(8);
            expect(getYDoc().getMap('meta').get('schemaVersion')).toBe(CURRENT_SCHEMA_VERSION);
        });
    });

    describe('getProgress', () => {
        it('should prioritize local device progress even if older', () => {
            const bookId = 'book-1';

            // Set progress with Local (Old) and Remote (New)
            vi.mocked(getDeviceId).mockReturnValue('test-device-id');

            useReadingStateStore.setState({
                progress: {
                    [bookId]: {
                        'test-device-id': { // Local
                            bookId,
                            percentage: 0.1, // Old position
                            currentCfi: 'epubcfi(/6/2)',
                            lastRead: Date.now() - 10000,
                            completedRanges: []
                        },
                        'remote-device': { // Remote
                            bookId,
                            percentage: 0.9, // Newer position
                            currentCfi: 'epubcfi(/6/20)',
                            lastRead: Date.now(),
                            completedRanges: []
                        }
                    }
                }
            });

            const result = useReadingStateStore.getState().getProgress(bookId);

            // Should return Local progress (10%) NOT Remote (90%)
            expect(result).not.toBeNull();
            expect(result?.percentage).toBe(0.1);
        });

        it('should fallback to most recent remote progress if no local state', () => {
            const bookId = 'book-1';
            vi.mocked(getDeviceId).mockReturnValue('test-device-id');

            useReadingStateStore.setState({
                progress: {
                    [bookId]: {
                        'remote-old': {
                            bookId,
                            percentage: 0.5,
                            currentCfi: 'epubcfi(/6/10)',
                            lastRead: Date.now() - 5000,
                            completedRanges: []
                        },
                        'remote-new': {
                            bookId,
                            percentage: 0.8,
                            currentCfi: 'epubcfi(/6/18)',
                            lastRead: Date.now(), // Most Recent
                            completedRanges: []
                        }
                    }
                }
            });

            const result = useReadingStateStore.getState().getProgress(bookId);

            // Should return Most Recent Remote (80%)
            expect(result).not.toBeNull();
            expect(result?.percentage).toBe(0.8);
        });


        it('should return null for unknown book', () => {
            const result = useReadingStateStore.getState().getProgress('unknown-book');
            expect(result).toBeNull();
        });

        it('should handle single device correctly', () => {
            const bookId = 'book-1';
            useReadingStateStore.getState().updateLocation(bookId, 'epubcfi(/6/4)', 0.75);

            const result = useReadingStateStore.getState().getProgress(bookId);
            expect(result?.percentage).toBe(0.75);
        });
    });

    describe('useBookProgress hook', () => {
        it('should return most recent progress across devices', () => {
            const bookId = 'book-1';

            // Set progress for multiple devices
            useReadingStateStore.setState({
                progress: {
                    [bookId]: {
                        'device-A': {
                            bookId,
                            percentage: 0.25,
                            currentCfi: 'epubcfi(/6/2)',
                            lastRead: Date.now(), // Newer
                            completedRanges: []
                        },
                        'device-B': {
                            bookId,
                            percentage: 0.75,
                            currentCfi: 'epubcfi(/6/8)',
                            lastRead: Date.now() - 5000, // Older
                            completedRanges: []
                        }
                    }
                }
            });

            // Test the selector function directly
            const selector = (state: ReturnType<typeof useReadingStateStore.getState>) => {
                if (!bookId) return null;
                return state.getProgress(bookId);
            };

            const result = selector(useReadingStateStore.getState());
            expect(result?.percentage).toBe(0.25); // Device A has newer
        });
    });

    describe('Scenario 1: New Device Setup (No Local State)', () => {
        it('should pick up the most recent progress from cloud', () => {
            const bookId = 'test-book';
            const now = Date.now();
            vi.mocked(getDeviceId).mockReturnValue('new-device');

            useReadingStateStore.setState({
                progress: {
                    [bookId]: {
                        'old-phone': {
                            bookId,
                            percentage: 0.3,
                            currentCfi: 'epubcfi(/6/6)',
                            lastRead: now - 10000,
                            completedRanges: []
                        },
                        'tablet': {
                            bookId,
                            percentage: 0.6,
                            currentCfi: 'epubcfi(/6/12)',
                            lastRead: now, // Most Recent
                            completedRanges: []
                        }
                    }
                }
            });

            const result = useReadingStateStore.getState().getProgress(bookId);
            expect(result?.percentage).toBe(0.6);
        });
    });

    describe('Scenario 2: Existing Device (Has Local State)', () => {
        it('should stick to local progress even if cloud is ahead', () => {
            const bookId = 'test-book';
            const now = Date.now();
            vi.mocked(getDeviceId).mockReturnValue('my-device');

            useReadingStateStore.setState({
                progress: {
                    [bookId]: {
                        'my-device': {
                            bookId,
                            percentage: 0.1, // Valid (> 0.5%)
                            currentCfi: 'epubcfi(/6/2)',
                            lastRead: now - 100000,
                            completedRanges: []
                        },
                        'tablet': {
                            bookId,
                            percentage: 0.9,
                            currentCfi: 'epubcfi(/6/20)',
                            lastRead: now,
                            completedRanges: []
                        }
                    }
                }
            });

            const result = useReadingStateStore.getState().getProgress(bookId);
            expect(result?.percentage).toBe(0.1);
        });
    });

    describe('Scenario 3: Ignore Tiny Progress (False Starts)', () => {
        it('should ignore local progress if < 0.5% and prefer remote valid progress', () => {
            const bookId = 'test-book';
            const now = Date.now();
            vi.mocked(getDeviceId).mockReturnValue('my-device');

            useReadingStateStore.setState({
                progress: {
                    [bookId]: {
                        'my-device': {
                            bookId,
                            percentage: 0.001, // 0.1% (INVALID)
                            currentCfi: 'epubcfi(/6/2)',
                            lastRead: now, // recent but false start
                            completedRanges: []
                        },
                        'tablet': {
                            bookId,
                            percentage: 0.5, // 50% (VALID)
                            currentCfi: 'epubcfi(/6/20)',
                            lastRead: now - 5000,
                            completedRanges: []
                        }
                    }
                }
            });

            const result = useReadingStateStore.getState().getProgress(bookId);
            expect(result?.percentage).toBe(0.5); // Should pick Tablet
        });

        it('should return local 0% if NO valid remote progress exists', () => {
            const bookId = 'test-book';
            vi.mocked(getDeviceId).mockReturnValue('my-device');

            useReadingStateStore.setState({
                progress: {
                    [bookId]: {
                        'my-device': {
                            bookId,
                            percentage: 0,
                            currentCfi: '',
                            lastRead: Date.now(),
                            completedRanges: []
                        }
                    }
                }
            });

            const result = useReadingStateStore.getState().getProgress(bookId);
            expect(result?.percentage).toBe(0);
        });
    });

    describe('History Pruning', () => {
        it('should prune 200 entries when max sessions (500) is exceeded', () => {
            const bookId = 'book-history-test';

            // Fill up to 500 sessions
            const initialSessions = Array.from({ length: 500 }, (_, i) => ({
                cfiRange: `cfi(${i})`,
                startTime: Date.now() + i,
                endTime: Date.now() + i,
                type: 'page' as const
            }));

            // Manually inject state
            useReadingStateStore.setState({
                progress: {
                    [bookId]: {
                        'test-device-id': {
                            bookId,
                            percentage: 0.5,
                            currentCfi: 'cfi(500)',
                            lastRead: Date.now(),
                            completedRanges: [],
                            readingSessions: initialSessions
                        }
                    }
                }
            });

            // Verify initial state
            let state = useReadingStateStore.getState();
            expect(state.progress[bookId]['test-device-id'].readingSessions).toHaveLength(500);

            // Advance time to force a NEW session (prevent merging)
            vi.useFakeTimers();
            vi.setSystemTime(Date.now() + 25 * 60 * 1000); // 25 mins later

            // Add one more session
            useReadingStateStore.getState().addCompletedRange(bookId, 'cfi(501)', 'page');

            // Check new length
            state = useReadingStateStore.getState();
            const sessions = state.progress[bookId]['test-device-id'].readingSessions;

            // Expect to drop to 300 (500 max - 200 deleted)
            expect(sessions).toHaveLength(300);

            // Verify the last one is the new one
            expect(sessions![sessions!.length - 1].cfiRange).toBe('cfi(501)');

            vi.useRealTimers();
        });
    });

    /**
     * perf: the Yjs scoped diff Object.is-SKIPS an array whose identity is
     * unchanged but DEEP-diffs a new identity (toJSON + per-element compare)
     * — and `readingSessions` grows to MAX_READING_SESSIONS (500). A store
     * that rebuilt both arrays on every write (`mergeCfiRanges` always
     * returns a fresh array; an eager copy of the session list) would make
     * every page turn pay that diff even when nothing was appended.
     */
    describe('regression: updateReadingSession keeps array identity when nothing changed', () => {
        const seed = (bookId: string) => {
            useReadingStateStore.setState({
                progress: {
                    [bookId]: {
                        'test-device-id': {
                            bookId,
                            percentage: 0.4,
                            currentCfi: 'epubcfi(/6/4)',
                            lastRead: Date.now(),
                            completedRanges: ['epubcfi(/6/4)'],
                            readingSessions: [{
                                cfiRange: 'epubcfi(/6/4)',
                                cfiRanges: ['epubcfi(/6/4)'],
                                startTime: Date.now() - 1000,
                                endTime: Date.now(),
                                type: 'scroll' as const,
                            }],
                        }
                    }
                }
            });
            return useReadingStateStore.getState().progress[bookId]['test-device-id'];
        };

        it('keeps both arrays on a location-only update whose range is already covered', () => {
            const bookId = 'book-identity-1';
            const before = seed(bookId);

            // No `type` => nothing is appended, and the trailing session is a
            // 'scroll' so the (u.type || 'page') merge does not apply either.
            // The mocked mergeCfiRanges returns a structurally identical NEW
            // array for an already-covered range — exactly the case the guard
            // has to absorb.
            useReadingStateStore.getState().updateReadingSession(bookId, 'epubcfi(/6/6)', 0.45, [
                { range: 'epubcfi(/6/4)' },
            ]);

            const after = useReadingStateStore.getState().progress[bookId]['test-device-id'];
            expect(after.completedRanges).toBe(before.completedRanges);
            expect(after.readingSessions).toBe(before.readingSessions);
            // The scalar fields still advance — behavior is otherwise identical.
            expect(after.currentCfi).toBe('epubcfi(/6/6)');
            expect(after.percentage).toBe(0.45);
        });

        it('keeps both arrays when there is nothing to apply at all', () => {
            const bookId = 'book-identity-2';
            const before = seed(bookId);

            useReadingStateStore.getState().updateReadingSession(bookId, 'epubcfi(/6/8)', 0.5, []);

            const after = useReadingStateStore.getState().progress[bookId]['test-device-id'];
            expect(after.completedRanges).toBe(before.completedRanges);
            expect(after.readingSessions).toBe(before.readingSessions);
        });

        it('still rebuilds the arrays when a range/session IS added', () => {
            const bookId = 'book-identity-3';
            const before = seed(bookId);

            useReadingStateStore.getState().updateReadingSession(bookId, 'epubcfi(/6/10)', 0.6, [
                { range: 'epubcfi(/6/10)', type: 'page' as const },
            ]);

            const after = useReadingStateStore.getState().progress[bookId]['test-device-id'];
            expect(after.completedRanges).not.toBe(before.completedRanges);
            expect(after.completedRanges).toEqual(['epubcfi(/6/4)', 'epubcfi(/6/10)']);
            expect(after.readingSessions).not.toBe(before.readingSessions);
            expect(after.readingSessions).toHaveLength(2);
        });

        it('addCompletedRange keeps completedRanges identity when the range is already covered', () => {
            const bookId = 'book-identity-4';
            const before = seed(bookId);

            useReadingStateStore.getState().addCompletedRange(bookId, 'epubcfi(/6/4)', 'page');

            const after = useReadingStateStore.getState().progress[bookId]['test-device-id'];
            expect(after.completedRanges).toBe(before.completedRanges);
            // A session is always merged or appended here, so that array moves.
            expect(after.readingSessions).not.toBe(before.readingSessions);
        });
    });

    /**
     * perf + FK: the reading-list mirror runs on EVERY page turn — `upsertEntry`
     * spreads the whole entries map and opens a second Yjs transaction, and
     * libraryViewStore subscribes to both stores — and the whole-entry rebuild
     * must not drop the `bookId` FK the v8 linker wrote.
     */
    describe('regression: re-saving the same playback position writes nothing', () => {
        it('notifies once for a pause followed by a stop on the same sentence', () => {
            const store = useReadingStateStore.getState();
            store.updateLocation('book-1', 'epubcfi(/6/4)', 0.5);
            const listener = vi.fn();
            const unsubscribe = useReadingStateStore.subscribe(listener);

            store.updatePlaybackPosition('book-1', 'epubcfi(/6/4!/4/2)');
            store.updatePlaybackPosition('book-1', 'epubcfi(/6/4!/4/2)');
            expect(listener).toHaveBeenCalledTimes(1);

            store.updatePlaybackPosition('book-1', 'epubcfi(/6/4!/4/4)');
            expect(listener).toHaveBeenCalledTimes(2);
            expect(useReadingStateStore.getState().progress['book-1']['test-device-id'].lastPlayedCfi)
                .toBe('epubcfi(/6/4!/4/4)');
            unsubscribe();
        });
    });

    describe('regression: the reading-list mirror is skipped when nothing visible changed', () => {
        const BOOK_ID = 'book-reading-list';
        const FILENAME = 'reading-list.epub';

        const seedInventory = async () => {
            const { useBookStore } = await import('./useBookStore');
            const { useReadingListStore } = await import('./useReadingListStore');
            useReadingListStore.setState({ entries: {} });
            useBookStore.setState({
                books: {
                    [BOOK_ID]: {
                        bookId: BOOK_ID,
                        title: 'Inventory Title',
                        author: 'Inventory Author',
                        addedAt: 0,
                        lastInteraction: 0,
                        sourceFilename: FILENAME,
                        tags: [],
                        status: 'reading' as const,
                    }
                }
            });
            return useReadingListStore;
        };

        it('upserts once for two writes at the same exported percentage, and carries bookId', async () => {
            const useReadingListStore = await seedInventory();
            const upsert = vi.spyOn(useReadingListStore.getState(), 'upsertEntry');

            useReadingStateStore.getState().updateReadingSession(BOOK_ID, 'epubcfi(/6/2)', 0.42, [
                { range: 'epubcfi(/6/2)', type: 'page' as const },
            ]);
            // 0.42004 is the SAME value once the CSV serializes it (toFixed(4)),
            // so the mirror still skips — the per-page-turn write is still gone.
            useReadingStateStore.getState().updateReadingSession(BOOK_ID, 'epubcfi(/6/4)', 0.42004, [
                { range: 'epubcfi(/6/4)', type: 'page' as const },
            ]);

            expect(upsert).toHaveBeenCalledTimes(1);
            expect(upsert.mock.calls[0][0]).toMatchObject({
                filename: FILENAME,
                bookId: BOOK_ID,
                percentage: 0.42,
                status: 'currently-reading',
            });
            expect(useReadingListStore.getState().entries[FILENAME].bookId).toBe(BOOK_ID);
        });

        it('upserts again once the displayed percentage moves', async () => {
            const useReadingListStore = await seedInventory();
            const upsert = vi.spyOn(useReadingListStore.getState(), 'upsertEntry');

            useReadingStateStore.getState().updateLocation(BOOK_ID, 'epubcfi(/6/2)', 0.42);
            useReadingStateStore.getState().updateLocation(BOOK_ID, 'epubcfi(/6/4)', 0.43);

            expect(upsert).toHaveBeenCalledTimes(2);
            expect(useReadingListStore.getState().entries[FILENAME].percentage).toBe(0.43);
        });
    });

    /**
     * The skip above decides on the DISPLAYED/EXPORTED fields only, so both of
     * the things it does NOT compare have to stay bounded:
     *
     *  - `lastUpdated` is written by the upsert but never compared, so an
     *    unbounded skip freezes it for the whole span of reading that holds the
     *    other fields still. The ReadingListDialog "Last Read" cell, that
     *    dialog's default sort and the CSV export's "Date Read" column all read
     *    it (src/components/ReadingListDialog.tsx, src/lib/csv.ts).
     *  - `percentage` is compared rounded, and the CSV export serializes
     *    `percentage.toFixed(4)` (src/lib/csv.ts) — four decimals, so rounding
     *    the comparison to whole percents would let the exported column trail
     *    visibly.
     */
    describe('regression: a page turn must not erase the rating / Read mark set in the reading list', () => {
        it('keeps the user-set rating and status when progress moves', async () => {
            const { useBookStore } = await import('./useBookStore');
            const { useReadingListStore } = await import('./useReadingListStore');
            useBookStore.setState({
                books: {
                    rated: {
                        bookId: 'rated', title: 'T', author: 'A', addedAt: 0, lastInteraction: 0,
                        sourceFilename: 'rated.epub', tags: [], status: 'reading' as const,
                    }
                }
            });
            useReadingListStore.setState({
                entries: {
                    'rated.epub': {
                        filename: 'rated.epub', bookId: 'rated', title: 'T', author: 'A',
                        percentage: 0.1, lastUpdated: 1, status: 'read', rating: 5,
                    }
                }
            });

            useReadingStateStore.getState().updateReadingSession('rated', 'epubcfi(/6/4)', 0.2, [
                { range: 'epubcfi(/6/4)', type: 'page' as const },
            ]);

            const entry = useReadingListStore.getState().entries['rated.epub'];
            expect(entry.percentage).toBe(0.2);
            expect(entry.rating).toBe(5);
            expect(entry.status).toBe('read');
        });
    });

    describe('regression: a page turn keeps everything the user put on the entry', () => {
        const seed = async (entry: Record<string, unknown>) => {
            const { useBookStore } = await import('./useBookStore');
            const { useReadingListStore } = await import('./useReadingListStore');
            useBookStore.setState({
                books: {
                    kept: {
                        bookId: 'kept', title: 'Inventory Title', author: 'Inventory Author', addedAt: 0,
                        lastInteraction: 0, sourceFilename: 'kept.epub', tags: [], status: 'reading' as const,
                    }
                }
            });
            useReadingListStore.setState({
                entries: {
                    'kept.epub': {
                        filename: 'kept.epub', bookId: 'kept', title: 'Inventory Title', author: 'Inventory Author',
                        percentage: 0.3, lastUpdated: 1, status: 'currently-reading', ...entry,
                    } as never
                }
            });
            (globalThis as { __rl?: unknown }).__rl = useReadingListStore;
            return () => useReadingListStore.getState().entries['kept.epub'];
        };
        /** Ages the stored stamp so the next write is observably newer. */
        const useReadingListStore_setStale = () => {
            const store = (globalThis as { __rl?: typeof import('./useReadingListStore').useReadingListStore }).__rl!;
            const current = store.getState().entries['kept.epub'];
            store.setState({ entries: { 'kept.epub': { ...current, lastUpdated: 1 } } });
        };
        const turnPageTo = (percentage: number) =>
            useReadingStateStore.getState().updateReadingSession('kept', `epubcfi(/6/${Math.round(percentage * 100)})`, percentage, []);

        it('keeps the ISBN and an edited title and author', async () => {
            const entry = await seed({ isbn: '9780141439518', title: 'My Title', author: 'My Author' });
            turnPageTo(0.4);
            expect(entry()).toMatchObject({ isbn: '9780141439518', title: 'My Title', author: 'My Author', percentage: 0.4 });
        });

        it('un-marks a Read that came from JUMPING to the last page, and dates nothing', async () => {
            const entry = await seed({});
            turnPageTo(0.99); // from 30%: a peek, not a finish
            expect(entry().status).toBe('read');
            expect(entry().finishedAt).toBeUndefined();
            turnPageTo(0.3);
            expect(entry().status).toBe('currently-reading');
        });

        it('dates a finish reached by reading, and keeps mark and date when the book is reopened', async () => {
            const entry = await seed({ percentage: 0.95 });
            turnPageTo(0.99);
            const finishedAt = entry().finishedAt;
            expect(entry().status).toBe('read');
            expect(finishedAt).toBeTypeOf('number');

            // Reopen at the start and read on: Last Read moves, the finish stays.
            useReadingListStore_setStale();
            turnPageTo(0.02);
            expect(entry()).toMatchObject({ status: 'read', finishedAt, percentage: 0.02 });
            expect(entry().lastUpdated).toBeGreaterThan(1);
        });

        describe('regression: finishing is judged by HOW the reader got to the end', () => {
            const move = (percentage: number, byJump: boolean) =>
                useReadingStateStore.getState().updateReadingSession(
                    'kept', `epubcfi(/6/${Math.round(percentage * 100)})`, percentage, [], { byJump },
                );

            it('a link to an endnote from 80% does not finish the book', async () => {
                const entry = await seed({ percentage: 0.8 });
                move(0.99, true);
                expect(entry().status).toBe('read'); // while the last page is open
                expect(entry().finishedAt).toBeUndefined();
                move(0.8, true); // back to the text
                expect(entry().status).toBe('currently-reading');
            });

            it('a page turn made after jumping into the last pages does not finish it either', async () => {
                const entry = await seed({ percentage: 0.1 });
                move(0.985, true); // link to an index entry near the end
                move(0.99, false); // one page turned there
                expect(entry().finishedAt).toBeUndefined();
                move(0.1, true); // back to where they were
                expect(entry().status).toBe('currently-reading');

                // Reading into the end later is still a finish.
                move(0.97, true);
                move(0.99, false);
                expect(entry().status).toBe('read');
                expect(entry().finishedAt).toBeTypeOf('number');
            });

            it('reading into the end finishes it, however far the last step was', async () => {
                const entry = await seed({ percentage: 0.3 });
                move(0.99, false); // e.g. audio carried the page there
                expect(entry().status).toBe('read');
                expect(entry().finishedAt).toBeTypeOf('number');
            });
        });

        describe('regression: a Read with no known date is still a finish', () => {
            it('keeps the mark when a book imported as Read (no Date Read) is opened and read', async () => {
                const entry = await seed({ status: 'read', percentage: 1, finishedAt: 0 });
                turnPageTo(0.02);
                expect(entry()).toMatchObject({ status: 'read', finishedAt: 0, percentage: 0.02 });
            });
        });

        it('still keeps a Read the user set by hand', async () => {
            const entry = await seed({ status: 'read', percentage: 0.1 });
            turnPageTo(0.2);
            expect(entry().status).toBe('read');
        });
    });

    describe('regression: the reading-list mirror skip is bounded in time and precision', () => {
        const BOOK_ID = 'book-reading-list-bounds';
        const FILENAME = 'reading-list-bounds.epub';

        const seedInventory = async () => {
            const { useBookStore } = await import('./useBookStore');
            const { useReadingListStore } = await import('./useReadingListStore');
            useReadingListStore.setState({ entries: {} });
            useBookStore.setState({
                books: {
                    [BOOK_ID]: {
                        bookId: BOOK_ID,
                        title: 'Inventory Title',
                        author: 'Inventory Author',
                        addedAt: 0,
                        lastInteraction: 0,
                        sourceFilename: FILENAME,
                        tags: [],
                        status: 'reading' as const,
                    }
                }
            });
            return useReadingListStore;
        };

        it('advances lastUpdated once the stored entry goes stale, at an unchanged percentage', async () => {
            const useReadingListStore = await seedInventory();

            // A finished book, left open: percentage and status hold still, so
            // every field the skip compares matches on the next write.
            const upsert = vi.spyOn(useReadingListStore.getState(), 'upsertEntry');
            useReadingStateStore.getState().updateLocation(BOOK_ID, 'epubcfi(/6/2)', 1);
            const seeded = useReadingListStore.getState().entries[FILENAME];
            expect(seeded.status).toBe('read');
            upsert.mockClear();

            // Moments later: still skipped — the per-page-turn write stays gone.
            useReadingStateStore.getState().updateLocation(BOOK_ID, 'epubcfi(/6/2)', 1);
            expect(upsert).not.toHaveBeenCalled();
            expect(useReadingListStore.getState().entries[FILENAME].lastUpdated).toBe(seeded.lastUpdated);

            // Six minutes on (the entry is now past the staleness bound), e.g.
            // the read rolled over midnight: the identical write must land or
            // the exported "Date Read" still names the previous day.
            const stale = Date.now() - 6 * 60 * 1000;
            useReadingListStore.setState({
                entries: { [FILENAME]: { ...useReadingListStore.getState().entries[FILENAME], lastUpdated: stale } },
            });

            useReadingStateStore.getState().updateLocation(BOOK_ID, 'epubcfi(/6/2)', 1);

            expect(upsert).toHaveBeenCalledTimes(1);
            expect(useReadingListStore.getState().entries[FILENAME].lastUpdated).toBeGreaterThan(stale);
        });

        it('upserts when the percentage moves at the precision the CSV serializes', async () => {
            const useReadingListStore = await seedInventory();

            const upsert = vi.spyOn(useReadingListStore.getState(), 'upsertEntry');
            useReadingStateStore.getState().updateLocation(BOOK_ID, 'epubcfi(/6/2)', 0.416);
            upsert.mockClear();

            // 41.6% -> 42.49%: identical at DISPLAY precision (Math.round(p*100)
            // is 42 either way) but two different values in the export's
            // four-decimal Percentage column.
            useReadingStateStore.getState().updateLocation(BOOK_ID, 'epubcfi(/6/4)', 0.4249);

            expect(upsert).toHaveBeenCalledTimes(1);
            expect(useReadingListStore.getState().entries[FILENAME].percentage.toFixed(4)).toBe('0.4249');
        });
    });
});

describe('regression: loading the audio queue of the page on screen is not reading', () => {
    const own = () => useReadingStateStore.getState().progress['book-1']['test-device-id'];

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        useReadingStateStore.getState().reset();
        vi.mocked(getDeviceId).mockReturnValue('test-device-id');
        useReadingStateStore.getState().updateLocation('book-1', 'epubcfi(/6/6)', 0.1);
        useReadingStateStore.getState().updateTTSProgress('book-1', 0, 2);
        vi.setSystemTime(9_000);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('keeps lastRead when the engine reports the queue position already saved', () => {
        useReadingStateStore.getState().updateTTSProgress('book-1', 0, 2);
        expect(own().lastRead).toBe(1_000);
    });

    it('still counts listening: a new sentence or section moves lastRead', () => {
        useReadingStateStore.getState().updateTTSProgress('book-1', 1, 2);
        expect(own()).toMatchObject({ currentQueueIndex: 1, currentSectionIndex: 2, lastRead: 9_000 });
        vi.setSystemTime(12_000);
        useReadingStateStore.getState().updateTTSProgress('book-1', 1, 3);
        expect(own()).toMatchObject({ currentSectionIndex: 3, lastRead: 12_000 });
    });
});
