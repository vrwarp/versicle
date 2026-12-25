/**
 * SearchPanel on the SearchSession. The session is REAL with an in-process
 * engine (no worker, no Comlink); the corpus comes from an injected
 * textSource; the orchestrator reprocess fallback and the toast surface are
 * the only mocks.
 */
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SearchPanel, type SearchPanelProps } from './SearchPanel';
import { SearchSession, type SearchEngineProtocol } from '@domains/search';
import { SearchEngine } from '@lib/search-engine';
import { usePreferencesStore } from '@store/usePreferencesStore';
import type { CacheSearchTextRow } from '@data/repos/searchText';

const { reprocessBook, showToast } = vi.hoisted(() => ({
    reprocessBook: vi.fn(),
    showToast: vi.fn(),
}));

vi.mock('@app/library/useImportController', () => {
    // Stable identity like the real module-level libraryController (the
    // panel's indexing effect depends on it).
    const controller = { reprocessBook };
    return { useImportController: () => controller };
});

vi.mock('@store/useToastStore', () => ({
    useToastStore: vi.fn(() => ({ showToast })),
}));

const { bookLanguage } = vi.hoisted(() => ({ bookLanguage: { value: 'en' } }));

vi.mock('@store/libraryViewStore', () => ({
    useBook: () => ({ language: bookLanguage.value }),
}));

const BOOK_ID = 'test-book-id';

const corpusRow: CacheSearchTextRow = {
    bookId: BOOK_ID,
    extractionVersion: 3,
    sections: [
        { href: 'ch1.xhtml', title: 'Chapter 1', text: 'This is the first result. And the first again.' },
        { href: 'ch2.xhtml', title: 'Chapter 2', text: 'This is the second result.' },
    ],
};

function makeSession(opts: {
    rows?: Record<string, CacheSearchTextRow | undefined>;
    engine?: SearchEngineProtocol;
    getRow?: (bookId: string) => Promise<CacheSearchTextRow | undefined>;
} = {}): SearchSession {
    return new SearchSession({
        engineFactory: () => ({
            engine: opts.engine ?? new SearchEngine(),
            dispose: vi.fn(),
        }),
        textSource: {
            get: opts.getRow ?? (async (bookId) => (opts.rows ?? { [BOOK_ID]: corpusRow })[bookId]),
        },
    });
}

const renderPanel = (overrides: Partial<SearchPanelProps> = {}) => {
    const props: SearchPanelProps = {
        bookId: BOOK_ID,
        session: makeSession(),
        onNavigate: vi.fn(),
        ...overrides,
    };
    return { props, ...render(<SearchPanel {...props} />) };
};

const awaitIndexed = (session: SearchSession) =>
    waitFor(() => {
        expect(session.isIndexed(BOOK_ID)).toBe(true);
    });

const runSearch = async (query: string, via: 'enter' | 'button' = 'button') => {
    const input = screen.getByTestId('search-input');
    fireEvent.change(input, { target: { value: query } });
    if (via === 'enter') {
        fireEvent.keyDown(input, { key: 'Enter' });
    } else {
        fireEvent.click(screen.getByLabelText('Search'));
    }
};

describe('SearchPanel', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('renders search panel with input', () => {
        renderPanel();

        expect(screen.getByTestId('reader-search-sidebar')).toBeInTheDocument();
        expect(screen.getByTestId('search-input')).toBeInTheDocument();
        expect(screen.getByText('Search')).toBeInTheDocument();
    });

    it('shows search query value when typing', () => {
        renderPanel();

        const input = screen.getByTestId('search-input');
        fireEvent.change(input, { target: { value: 'test query' } });

        expect(input).toHaveValue('test query');
    });

    it('indexes from the persisted corpus and renders per-occurrence results (Enter)', async () => {
        const { props } = renderPanel();
        await awaitIndexed(props.session);

        await runSearch('first', 'enter');

        // 'first' occurs twice in ch1 — per-occurrence results, not per-section.
        await waitFor(() => {
            expect(screen.getByTestId('search-result-0')).toBeInTheDocument();
            expect(screen.getByTestId('search-result-1')).toBeInTheDocument();
        });
        expect(screen.getByText(/Result 1$/)).toBeInTheDocument();
        expect(screen.getAllByText(/Chapter 1/)).toHaveLength(2); // section title on every occurrence
    });

    it('searches via the button too', async () => {
        const { props } = renderPanel();
        await awaitIndexed(props.session);

        await runSearch('second');

        await waitFor(() => {
            expect(screen.getByTestId('search-result-0')).toBeInTheDocument();
        });
        expect(screen.getByTestId('search-result-0')).toHaveTextContent(/the second result/);
    });

    it('disables search button when query is empty', () => {
        renderPanel();
        expect(screen.getByLabelText('Search')).toBeDisabled();
    });

    it('shows searching indicator while a search is pending', async () => {
        let resolveSearch: (value: { results: never[]; truncated: boolean }) => void = () => {};
        const engine: SearchEngineProtocol = {
            initIndex: () => {},
            addDocuments: () => {},
            rankInt8: () => [],
            findBestSentences: () => [],
            searchDetailed: () =>
                new Promise((resolve) => {
                    resolveSearch = resolve;
                }),
        };
        renderPanel({ session: makeSession({ engine }) });

        await runSearch('anything');

        const searchingText = await screen.findByText('Searching...');
        expect(searchingText).toBeInTheDocument();
        expect(searchingText).toHaveAttribute('role', 'status');

        await act(async () => {
            resolveSearch({ results: [], truncated: false });
        });
    });

    it('shows the indexing indicator while the corpus loads', async () => {
        let resolveRow: (row: CacheSearchTextRow) => void = () => {};
        const session = makeSession({
            getRow: () =>
                new Promise((resolve) => {
                    resolveRow = resolve;
                }),
        });
        renderPanel({ session });

        const indexingText = await screen.findByText('Indexing book...');
        expect(indexingText).toBeInTheDocument();
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-label', 'Indexing progress');

        await act(async () => {
            resolveRow(corpusRow);
        });
        await waitFor(() => {
            expect(screen.queryByText('Indexing book...')).not.toBeInTheDocument();
        });
    });

    it('no-text: runs ONE reprocess through the orchestrator queue, then retries indexing', async () => {
        // First corpus read: nothing persisted (pre-v26 import). The reprocess
        // "populates" it; the retry read succeeds.
        let populated = false;
        reprocessBook.mockImplementation(async () => {
            populated = true;
        });
        const session = makeSession({
            getRow: async () => (populated ? corpusRow : undefined),
        });
        renderPanel({ session });

        await waitFor(() => {
            expect(reprocessBook).toHaveBeenCalledExactlyOnceWith(BOOK_ID);
        });

        // The retry indexed the freshly persisted corpus: searching works.
        await awaitIndexed(session);
        await runSearch('second');
        await waitFor(() => {
            expect(screen.getByTestId('search-result-0')).toBeInTheDocument();
        });
        expect(showToast).not.toHaveBeenCalled();
    });

    it('no-text after the reprocess fallback surfaces the unavailable toast', async () => {
        reprocessBook.mockResolvedValue(undefined);
        const session = makeSession({ getRow: async () => undefined });
        renderPanel({ session });

        await waitFor(() => {
            expect(showToast).toHaveBeenCalledWith('Search is unavailable for this book', 'error');
        });
    });

    it('hands the FULL DetailedSearchResult to onNavigate on click', async () => {
        const { props } = renderPanel();
        await awaitIndexed(props.session);

        await runSearch('second');
        await waitFor(() => {
            expect(screen.getByTestId('search-result-0')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByTestId('search-result-0'));
        expect(props.onNavigate).toHaveBeenCalledWith(
            expect.objectContaining({
                href: 'ch2.xhtml',
                charOffset: 12,
                matchLength: 6,
                occurrence: 1,
                sectionTitle: 'Chapter 2',
            }),
        );
    });

    it('says so when results were truncated (no silent cap)', async () => {
        const longText = Array.from({ length: 60 }, (_, i) => `apple number ${i}.`).join(' ');
        const session = makeSession({
            rows: {
                [BOOK_ID]: {
                    bookId: BOOK_ID,
                    extractionVersion: 3,
                    sections: [{ href: 'ch1.xhtml', title: 'Chapter 1', text: longText }],
                },
            },
        });
        renderPanel({ session });
        await awaitIndexed(session);

        await runSearch('apple');
        await waitFor(() => {
            expect(screen.getByText('Showing the first 50 matches')).toBeInTheDocument();
        });
    });

    it('shows no results message when search returns empty', async () => {
        const { props } = renderPanel();
        await awaitIndexed(props.session);

        await runSearch('missingword');

        const noResults = await screen.findByText('No results found');
        expect(noResults).toBeInTheDocument();
        expect(noResults).toHaveAttribute('role', 'status');
    });

    it('does not show no results message initially', () => {
        renderPanel();
        expect(screen.queryByText('No results found')).not.toBeInTheDocument();
    });

    it('shows semantic search status when enabled and configured', async () => {
        const session = makeSession();
        session.getEmbeddingStatus = vi.fn().mockResolvedValue({
            totalSections: 10,
            embeddedSections: 4,
        });

        renderPanel({ session });

        await screen.findByText('Indexing for Semantic Search...');
        expect(screen.getByText('40% (4/10 sections)')).toBeInTheDocument();
    });

    it('shows semantic search ready when fully indexed', async () => {
        const session = makeSession();
        session.getEmbeddingStatus = vi.fn().mockResolvedValue({
            totalSections: 10,
            embeddedSections: 10,
        });

        renderPanel({ session });

        await screen.findByText('Semantic Search Ready');
        expect(screen.getByText('100% of book text indexed by meaning.')).toBeInTheDocument();
    });

    describe('regression: a Traditional query finds text stored in Simplified', () => {
        it('finds the stored form from the displayed one', async () => {
            const zhRow: CacheSearchTextRow = {
                bookId: BOOK_ID,
                extractionVersion: 3,
                sections: [{ href: 'c1.xhtml', title: '第一回', text: '贾宝玉初试云雨情，刘姥姥一进荣国府。' }],
            };
            const session = makeSession({ rows: { [BOOK_ID]: zhRow } });
            renderPanel({ session });
            await awaitIndexed(session);

            // 劉姥姥 as shown with Force Traditional on; stored as 刘姥姥.
            await runSearch('劉姥姥', 'enter');

            await waitFor(() => {
                expect(screen.getAllByTestId(/^search-result/)).toHaveLength(1);
            });
        });
    });

    describe('regression: a search submitted during indexing is repeated when indexing finishes', () => {
        it('shows the matches instead of staying on an empty result', async () => {
            let resolveRow: (row: CacheSearchTextRow) => void = () => {};
            const session = makeSession({
                getRow: () =>
                    new Promise((resolve) => {
                        resolveRow = resolve;
                    }),
            });

            renderPanel({ session });
            await screen.findByText('Indexing book...');
            await runSearch('second', 'enter');

            await act(async () => {
                resolveRow(corpusRow);
            });

            await waitFor(() => {
                expect(screen.getAllByTestId(/^search-result/)).toHaveLength(1);
            });
        });
    });

    describe('regression: no verdict on a book that is still being indexed', () => {
        it('says it is waiting, and searches what was submitted, not what was typed since', async () => {
            let resolveRow: (row: CacheSearchTextRow) => void = () => {};
            const session = makeSession({
                getRow: () =>
                    new Promise((resolve) => {
                        resolveRow = resolve;
                    }),
            });
            renderPanel({ session });
            await screen.findByText('Indexing book...');
            await runSearch('second', 'enter');
            fireEvent.change(screen.getByTestId('search-input'), { target: { value: 'second thoughts' } });

            await act(async () => {});
            expect(screen.getByText('Results will appear when indexing finishes.')).toBeInTheDocument();
            expect(screen.queryByText('No results found')).not.toBeInTheDocument();

            await act(async () => {
                resolveRow(corpusRow);
            });
            expect(await screen.findAllByTestId(/^search-result/)).toHaveLength(1);
        });
    });

    describe('regression: the engine crashing does not break search until the panel is reopened', () => {
        it('fails the waiting search, then indexes again for the next one', async () => {
            let crash: (error: unknown) => void = () => {};
            let crashed = false;
            const session = new SearchSession({
                engineFactory: () => {
                    const engine = new SearchEngine();
                    return {
                        // The first engine takes the search and never answers.
                        engine: crashed
                            ? engine
                            : {
                                  initIndex: (id) => engine.initIndex(id),
                                  addDocuments: (id, sections) => engine.addDocuments(id, sections),
                                  rankInt8: () => [],
                                  findBestSentences: () => [],
                                  searchDetailed: () => new Promise(() => {}),
                              },
                        dispose: vi.fn(),
                        onError: (listener) => {
                            crash = listener;
                            return () => {};
                        },
                    };
                },
                textSource: { get: async () => corpusRow },
            });
            renderPanel({ session });
            await awaitIndexed(session);
            await runSearch('second', 'enter');
            await screen.findByText('Searching...');

            crashed = true;
            await act(async () => crash(new Error('worker died')));
            expect(screen.queryByText('Searching...')).not.toBeInTheDocument();
            expect(screen.queryByText('No results found')).not.toBeInTheDocument();
            expect(showToast).toHaveBeenCalledWith('Search failed', 'error');

            await runSearch('second', 'enter');
            expect(await screen.findAllByTestId(/^search-result/)).toHaveLength(1);
        });
    });

    describe('regression: clearing the field clears the search', () => {
        it('drops the old matches and keeps the caret in the field', async () => {
            const { props } = renderPanel();
            await awaitIndexed(props.session);
            await runSearch('second', 'enter');
            await screen.findByTestId('search-result-0');

            fireEvent.click(screen.getByLabelText('Clear search'));

            expect(screen.queryByTestId('search-result-0')).not.toBeInTheDocument();
            expect(screen.getByTestId('search-input')).toHaveFocus();
        });

        it('drops a "No results found" about a query that is no longer there', async () => {
            const { props } = renderPanel();
            await awaitIndexed(props.session);
            await runSearch('missingword', 'enter');
            await screen.findByText('No results found');

            fireEvent.change(screen.getByTestId('search-input'), { target: { value: '' } });

            expect(screen.queryByText('No results found')).not.toBeInTheDocument();
        });
    });

    describe('regression: reopening the panel returns to the last search', () => {
        it('restores the query and its matches for the same reading session only', async () => {
            const { props, unmount } = renderPanel();
            await awaitIndexed(props.session);
            await runSearch('first', 'enter');
            await screen.findByTestId('search-result-1');
            unmount();

            const reopened = renderPanel({ session: props.session });
            expect(screen.getByTestId('search-input')).toHaveValue('first');
            expect(screen.getAllByTestId(/^search-result/)).toHaveLength(2);
            reopened.unmount();

            renderPanel();
            expect(screen.getByTestId('search-input')).toHaveValue('');
            expect(screen.queryByTestId('search-result-0')).not.toBeInTheDocument();
        });
    });

    describe('regression: another book does not show the previous book\'s matches', () => {
        it('starts blank when the reader moves to another book with the panel open', async () => {
            const { props, rerender } = renderPanel();
            await awaitIndexed(props.session);
            await runSearch('first', 'enter');
            await screen.findByTestId('search-result-0');

            rerender(<SearchPanel {...props} bookId="other-book" session={makeSession({ rows: { 'other-book': corpusRow } })} />);

            expect(screen.queryByTestId('search-result-0')).not.toBeInTheDocument();
            expect(screen.getByTestId('search-input')).toHaveValue('');
            await waitFor(() => expect(screen.queryByText('Indexing book...')).not.toBeInTheDocument());
        });
    });

    describe('regression: Enter that commits an IME composition is not a submit', () => {
        it('waits for the Enter after it', async () => {
            const { props } = renderPanel();
            await awaitIndexed(props.session);
            const input = screen.getByTestId('search-input');
            fireEvent.change(input, { target: { value: 'missingword' } });

            fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
            await act(async () => {});
            expect(screen.queryByText('No results found')).not.toBeInTheDocument();

            fireEvent.keyDown(input, { key: 'Enter' });
            expect(await screen.findByText('No results found')).toBeInTheDocument();
        });
    });

    describe('regression: avoids stacked button spinner while book indexing bar is visible', () => {
        it('suppresses the Search button spinner while indexing and shows it once indexing finishes', async () => {
            let resolveRow: (row: CacheSearchTextRow) => void = () => {};
            let resolveSearch: (value: { results: never[]; truncated: boolean }) => void = () => {};

            const engine: SearchEngineProtocol = {
                initIndex: () => {},
                addDocuments: () => {},
                rankInt8: () => [],
                findBestSentences: () => [],
                searchDetailed: () =>
                    new Promise((resolve) => {
                        resolveSearch = resolve;
                    }),
            };
            const session = makeSession({
                engine,
                getRow: () =>
                    new Promise((resolve) => {
                        resolveRow = resolve;
                    }),
            });

            const { container } = renderPanel({ session });
            await screen.findByText('Indexing book...');

            await runSearch('whale', 'enter');

            // While indexing is active, the indeterminate Indexing progress bar owns feedback.
            expect(screen.getByRole('progressbar', { name: 'Indexing progress' })).toBeInTheDocument();
            expect(container.querySelectorAll('.animate-spin')).toHaveLength(0);

            // Once indexing completes and searchDetailed is in flight, the Search button spins.
            await act(async () => {
                resolveRow(corpusRow);
            });
            await waitFor(() => {
                expect(screen.queryByText('Indexing book...')).not.toBeInTheDocument();
                expect(container.querySelectorAll('.animate-spin')).toHaveLength(1);
            });

            await act(async () => {
                resolveSearch({ results: [], truncated: false });
            });
        });
    });

    describe('regression: the panel is ready to type in and remembers the last search', () => {
        it('focuses the input on open', () => {
            renderPanel();
            expect(screen.getByTestId('search-input')).toHaveFocus();
        });

        it('shows the query, results and opened match again after closing and reopening', async () => {
            const { props, unmount } = renderPanel();
            await awaitIndexed(props.session);
            await runSearch('first', 'enter');
            fireEvent.click(await screen.findByTestId('search-result-1'));
            unmount();

            render(<SearchPanel {...props} />);
            expect(screen.getByTestId('search-input')).toHaveValue('first');
            expect(screen.getByTestId('search-result-0')).not.toHaveAttribute('aria-current');
            expect(screen.getByTestId('search-result-1')).toHaveAttribute('aria-current', 'true');
        });
    });

    describe('regression: clearing the box clears the results', () => {
        it('empties the list and returns focus to the input', async () => {
            const { props } = renderPanel();
            await awaitIndexed(props.session);
            await runSearch('first', 'enter');
            await screen.findByTestId('search-result-0');

            fireEvent.click(screen.getByLabelText('Clear search'));
            expect(screen.queryByTestId('search-result-0')).not.toBeInTheDocument();
            expect(screen.getByTestId('search-input')).toHaveValue('');
            expect(screen.getByTestId('search-input')).toHaveFocus();
        });
    });

    describe('regression: result status', () => {
        it('announces the result count, not the whole list', async () => {
            const { props } = renderPanel();
            await awaitIndexed(props.session);
            await runSearch('second', 'enter');
            await screen.findByTestId('search-result-0');
            expect(screen.getByRole('status')).toHaveTextContent('1 result for “second”');
            expect(screen.getByTestId('search-result-0').closest('[aria-live]')).toBeNull();
        });

        it('names the query that found nothing', async () => {
            const { props } = renderPanel();
            await awaitIndexed(props.session);
            await runSearch('missingword');
            expect(await screen.findByText(/Nothing matches “missingword”/)).toBeInTheDocument();
        });

        it('a failed search says so instead of showing an idle or empty panel', async () => {
            const { props } = renderPanel();
            await awaitIndexed(props.session);
            props.session.search = vi.fn().mockRejectedValue(new Error('worker died'));
            await runSearch('second');
            expect(await screen.findByText('Search failed. Try again.')).toBeInTheDocument();
            expect(screen.queryByText('No results found')).not.toBeInTheDocument();
        });

        it('does not claim "no results" while the book is still being indexed', async () => {
            let resolveRow: (row: CacheSearchTextRow) => void = () => {};
            const session = makeSession({ getRow: () => new Promise((resolve) => { resolveRow = resolve; }) });
            renderPanel({ session });
            await screen.findByText('Indexing book...');
            await runSearch('second', 'enter');
            expect(await screen.findByText('Results will appear when indexing finishes.')).toBeInTheDocument();
            expect(screen.queryByText('No results found')).not.toBeInTheDocument();
            await act(async () => { resolveRow(corpusRow); });
            expect(await screen.findByTestId('search-result-0')).toBeInTheDocument();
        });
    });

    describe('regression: a failed index is reported and can be retried', () => {
        it('offers Try again, and searching works afterwards', async () => {
            let fail = true;
            const session = makeSession({
                getRow: async () => {
                    if (fail) throw new Error('read failed');
                    return corpusRow;
                },
            });
            renderPanel({ session });
            expect(await screen.findByRole('alert')).toHaveTextContent('This book could not be prepared for search.');

            // Searching retries once and keeps the reason on screen when that fails too.
            await runSearch('second', 'enter');
            expect(await screen.findByRole('alert')).toBeInTheDocument();
            expect(screen.queryByText('No results found')).not.toBeInTheDocument();

            fail = false;
            fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
            await awaitIndexed(session);
            await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
            await runSearch('second', 'enter');
            expect(await screen.findByTestId('search-result-0')).toBeInTheDocument();
        });
    });

    describe('regression: results follow Force Traditional Characters', () => {
        afterEach(() => {
            bookLanguage.value = 'en';
            usePreferencesStore.setState({ forceTraditionalChinese: false });
        });

        it('shows the excerpt and section title in the script of the page', async () => {
            bookLanguage.value = 'zh-CN';
            usePreferencesStore.setState({ forceTraditionalChinese: true });
            const row: CacheSearchTextRow = {
                bookId: BOOK_ID,
                extractionVersion: 3,
                sections: [{ href: 'ch1.xhtml', title: '龙门', text: '他们在龙门客栈说话。' }],
            };
            renderPanel({ session: makeSession({ rows: { [BOOK_ID]: row } }) });

            fireEvent.change(screen.getByTestId('search-input'), { target: { value: '客栈' } });
            fireEvent.click(screen.getByRole('button', { name: 'Search' }));

            const result = await screen.findByTestId('search-result-0');
            await waitFor(() => expect(result.textContent).toContain('他們在龍門客棧說話。'));
            expect(result.textContent).toContain('龍門 · Result 1');
            expect(result.querySelector('strong')?.textContent).toBe('客棧');
        });
    });

    describe('regression: typing does not re-render the result list', () => {
        it('leaves the rows alone while the query changes, and navigates with the latest handler', async () => {
            let reads = 0;
            const result = {
                href: 'ch1.xhtml',
                charOffset: 0,
                occurrence: 0,
                get excerpt() { reads += 1; return 'a match'; },
            };
            const session = {
                isIndexed: () => true,
                index: async () => 'indexed',
                getEmbeddingStatus: async () => null,
                search: async () => ({ results: [result], truncated: false }),
            } as unknown as SearchSession;
            const { rerender } = renderPanel({ session });
            await runSearch('match');
            await screen.findByTestId('search-result-0');
            const before = reads;

            const onNavigate = vi.fn();
            rerender(<SearchPanel bookId={BOOK_ID} session={session} onNavigate={onNavigate} />);
            fireEvent.change(screen.getByTestId('search-input'), { target: { value: 'matches' } });

            expect(reads).toBe(before);
            fireEvent.click(screen.getByTestId('search-result-0'));
            expect(onNavigate).toHaveBeenCalledTimes(1);
        });
    });

    describe('regression: a fully embedded book is not polled', () => {
        it('reads the embedding status once', async () => {
            vi.useFakeTimers();
            try {
                const getEmbeddingStatus = vi.fn(async () => ({ embeddedSections: 2, totalSections: 2 }));
                const session = { isIndexed: () => true, index: async () => 'indexed', getEmbeddingStatus } as unknown as SearchSession;
                renderPanel({ session });

                await act(() => vi.advanceTimersByTimeAsync(10_000));

                expect(getEmbeddingStatus).toHaveBeenCalledTimes(1);
            } finally {
                vi.useRealTimers();
            }
        });
    });
});
