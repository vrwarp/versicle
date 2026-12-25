/**
 * SearchPanel — the reader's in-book search sidebar, driven by the
 * reader-session SearchSession.
 *
 * Indexing feeds from the PERSISTED corpus (cache_search_text): no epubjs
 * Book, no spine walking, no DOM parsing here. Books imported before the
 * corpus store existed come back 'no-text' — the panel then runs ONE
 * reprocess through the ImportOrchestrator queue (mutex-guarded, populating
 * the corpus lazily on first search) and retries. Results are
 * per-occurrence (`DetailedSearchResult`): clicking one hands the full
 * result to `onNavigate`, which lands on the EXACT match with a temporary
 * highlight (app/reader/searchNavigation).
 */
import React, { useState, useEffect, useCallback, useRef, useLayoutEffect, memo } from 'react';
import { Input } from '../../ui/Input';
import { Button } from '../../ui/Button';
import { Search, Loader2, X } from 'lucide-react';
import { cn } from '@lib/utils';
import type { SearchSession } from '@domains/search';
import type { DetailedSearchResult, EmbeddingStatus } from '~types/search';
import { useImportController } from '@app/library/useImportController';
import { useToastStore } from '@store/useToastStore';
import { useBook } from '@store/libraryViewStore';
import { useTraditionalDisplay } from '../useTraditionalDisplay';
import { createLogger } from '@lib/logger';

const logger = createLogger('SearchPanel');

interface LastSearch {
    bookId: string;
    query: string;
    results: DetailedSearchResult[];
    truncated: boolean;
    openedIndex: number | null;
}

/**
 * The last completed search of each reader session. The panel unmounts when
 * it closes, so a reader who closes it to look at a match would otherwise
 * come back to an empty box and have to search again.
 */
const lastSearches = new WeakMap<SearchSession, LastSearch>();

export interface SearchPanelProps {
    bookId: string | undefined;
    /** The reader-session search surface (owned by the reader controller). */
    session: SearchSession;
    /** Land the reader on the exact occurrence. */
    onNavigate: (result: DetailedSearchResult) => void;
}

interface SearchResultListProps {
    results: DetailedSearchResult[];
    truncated: boolean;
    /** Display-only script conversion; the results themselves are never changed. */
    toDisplay: ((text: string) => string) | null;
    displayLang?: string;
    /** The match the reader last jumped to. */
    openedIndex: number | null;
    onOpen: (result: DetailedSearchResult, index: number) => void;
}

/**
 * The rendered matches. Memoized: the panel re-renders on every keystroke and
 * embedding-status poll, and the list holds up to hundreds of rows.
 */
const SearchResultList = memo(function SearchResultList({ results, truncated, openedIndex, toDisplay, displayLang, onOpen }: SearchResultListProps) {
    const show = (text: string) => (toDisplay ? toDisplay(text) : text);
    return (
    <ul className="space-y-4">
        {results.map((result, idx) => {
            const sectionTitle = result.sectionTitle && show(result.sectionTitle);
            return (
                <li key={`${result.href}-${result.charOffset}-${idx}`} className="border-b border-border pb-2 last:border-0">
                    <Button
                        variant="ghost"
                        data-testid={`search-result-${idx}`}
                        aria-current={idx === openedIndex ? 'true' : undefined}
                        className={cn("text-left w-full h-auto p-2 block items-start justify-start font-normal overflow-hidden", idx === openedIndex && "bg-accent/50")}
                        onClick={() => onOpen(result, idx)}
                    >
                        <p className="text-xs text-muted-foreground mb-1 truncate" title={sectionTitle ? `${sectionTitle} · Result ${idx + 1}` : `Result ${idx + 1}`}>
                            {sectionTitle ? `${sectionTitle} · ` : ''}Result {idx + 1}
                        </p>
                        <p lang={displayLang} className="text-sm text-foreground line-clamp-3 whitespace-normal break-words">
                            {result.matchStartInExcerpt !== undefined && result.matchLengthInExcerpt !== undefined ? (
                                <>
                                    {show(result.excerpt.substring(0, result.matchStartInExcerpt))}
                                    <strong className="font-semibold text-foreground bg-primary/20 px-0.5 rounded">
                                        {show(result.excerpt.substring(result.matchStartInExcerpt, result.matchStartInExcerpt + result.matchLengthInExcerpt))}
                                    </strong>
                                    {show(result.excerpt.substring(result.matchStartInExcerpt + result.matchLengthInExcerpt))}
                                </>
                            ) : (
                                show(result.excerpt)
                            )}
                        </p>
                    </Button>
                </li>
            );
        })}
        {truncated && (
            <li className="text-center text-muted-foreground text-xs">
                Showing the first {results.length} matches
            </li>
        )}
    </ul>
    );
});

/**
 * One panel per book: `/read/A` -> `/read/B` reuses the reader's elements, and
 * book A's query and matches must not stay up over book B.
 */
export const SearchPanel: React.FC<SearchPanelProps> = (props) => (
    <BookSearchPanel key={props.bookId} {...props} />
);

const BookSearchPanel: React.FC<SearchPanelProps> = ({
    bookId,
    session,
    onNavigate
}) => {
    // Search State
    const [restored] = useState(() => {
        const last = lastSearches.get(session);
        return last?.bookId === bookId ? last : undefined;
    });
    const [searchQuery, setSearchQuery] = useState(restored?.query ?? '');
    const [activeSearchQuery, setActiveSearchQuery] = useState(restored?.query ?? '');
    const [searchResults, setSearchResults] = useState<DetailedSearchResult[]>(restored?.results ?? []);
    const [truncated, setTruncated] = useState(restored?.truncated ?? false);
    const [openedIndex, setOpenedIndex] = useState<number | null>(restored?.openedIndex ?? null);
    const [isSearching, setIsSearching] = useState(false);
    const [searchFailed, setSearchFailed] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    // Opening the panel means typing a query — unless it reopens on earlier
    // results, which the on-screen keyboard would cover.
    useEffect(() => {
        if (!restored) inputRef.current?.focus();
    }, [restored]);
    const [embedStatus, setEmbedStatus] = useState<EmbeddingStatus | null>(null);

    // Indexing State
    const [isIndexing, setIsIndexing] = useState(false);
    const [indexProblem, setIndexProblem] = useState<'no-text' | 'failed' | null>(null);
    const [indexAttempt, setIndexAttempt] = useState(0);

    const retryIndexing = useCallback(() => {
        setIndexProblem(null);
        setIsIndexing(true);
        setIndexAttempt((attempt) => attempt + 1);
    }, []);

    const { showToast } = useToastStore();
    const importController = useImportController();

    // Excerpts and section titles follow the page into Traditional. Each part is
    // converted on its own, so the highlight keeps its place.
    const contentLang = useBook(bookId ?? null)?.language;
    const toDisplay = useTraditionalDisplay(contentLang);
    const displayLang = toDisplay && !/^zh[-_](tw|hk|mo|hant)/i.test(contentLang ?? '')
        ? 'zh-Hant'
        : contentLang;

    // A stable handler for the memoized list: the owner passes a new
    // `onNavigate` on each of its renders.
    const onNavigateRef = useRef(onNavigate);
    useLayoutEffect(() => {
        onNavigateRef.current = onNavigate;
    });
    const openResult = useCallback((result: DetailedSearchResult, index: number) => {
        setOpenedIndex(index);
        const last = lastSearches.get(session);
        if (last) last.openedIndex = index;
        onNavigateRef.current(result);
    }, [session]);

    useEffect(() => {
        // A retry always runs to the end, because that is what clears its progress bar.
        if (!bookId || (indexAttempt === 0 && session.isIndexed(bookId))) return;

        let mounted = true;
        setIsIndexing(true);

        const prepare = async () => {
            try {
                let outcome = await session.index(bookId);
                if (outcome === 'no-text') {
                    // Pre-corpus book (imported before the cache_search_text
                    // store existed): one reprocess through the orchestrator
                    // queue repopulates the persisted text, then indexing
                    // retries.
                    await importController.reprocessBook(bookId);
                    outcome = await session.index(bookId);
                }
                if (outcome === 'no-text' && mounted) {
                    setIndexProblem('no-text');
                    showToast('Search is unavailable for this book', 'error');
                }
            } catch (e) {
                logger.error('Indexing failed', e);
                if (mounted) setIndexProblem('failed');
            } finally {
                if (mounted) {
                    setIsIndexing(false);
                }
            }
        };

        void prepare();

        return () => {
            mounted = false;
        };
    }, [bookId, session, importController, showToast, indexAttempt]);

    useEffect(() => {
        if (!bookId || !session) return;

        let mounted = true;
        let timer: NodeJS.Timeout | undefined;

        const fetchStatus = async () => {
            try {
                const status = await session.getEmbeddingStatus(bookId);
                if (mounted) {
                    setEmbedStatus(status);
                    if (status && status.embeddedSections === status.totalSections) {
                        if (timer) {
                            clearInterval(timer);
                            timer = undefined;
                        }
                    }
                }
                return status;
            } catch (e) {
                logger.error('Failed to fetch embedding status', e);
            }
        };

        // Decide from the fetched value: React has not rendered it yet.
        void fetchStatus().then((currentStatus) => {
            if (
                mounted &&
                (!currentStatus || currentStatus.embeddedSections < currentStatus.totalSections)
            ) {
                timer = setInterval(() => {
                    void fetchStatus();
                }, 3000);
            }
        });

        return () => {
            mounted = false;
            if (timer) clearInterval(timer);
        };
    }, [bookId, session]);

    const requestCounter = useRef(0);

    // A search submitted while the book is still being indexed runs against
    // an empty index and reports nothing; remember it so it is repeated once
    // indexing settles instead of leaving "no results" on screen. The query
    // itself, because the field may have been typed in since.
    const searchedWhileIndexing = useRef<string | null>(null);

    // A search that outlives the panel (closed, or the reader left) has nobody
    // to answer, and nothing to report when the session goes away under it.
    useEffect(() => () => {
        requestCounter.current += 1;
    }, []);

    const runSearch = useCallback(async (query: string) => {
        const capturedQuery = query.trim();
        if (!capturedQuery || !bookId || indexProblem === 'no-text') return;
        // Without an index every query would report "no results": build it
        // first; the search is repeated once that settles. The session also
        // drops the index when its engine crashes.
        if (indexProblem === 'failed' || (!isIndexing && !session.isIndexed(bookId))) {
            searchedWhileIndexing.current = capturedQuery;
            retryIndexing();
            return;
        }
        searchedWhileIndexing.current = isIndexing ? capturedQuery : null;

        // Always increment to invalidate any currently pending request
        const currentReq = (requestCounter.current += 1);

        setIsSearching(true);
        // Clear previous results while searching to prevent stale data from showing
        // before the new search completes.
        setSearchResults([]);
        setTruncated(false);
        setOpenedIndex(null);
        setSearchFailed(false);

        try {
            const batch = await session.search(bookId, capturedQuery);
            // Re-verify after async operation
            if (currentReq === requestCounter.current) {
                setActiveSearchQuery(capturedQuery);
                setSearchResults(batch.results);
                setTruncated(batch.truncated);
                setIsSearching(false);
                if (batch.results.length > 0) {
                    lastSearches.set(session, {
                        bookId,
                        query: capturedQuery,
                        results: batch.results,
                        truncated: batch.truncated,
                        openedIndex: null,
                    });
                }
            }
        } catch (e) {
            // Re-verify after async operation
            if (currentReq === requestCounter.current) {
                logger.error("Search failed", e);
                showToast("Search failed", "error");
                setSearchFailed(true);
                setIsSearching(false);
            }
        }
    }, [bookId, session, showToast, isIndexing, indexProblem, retryIndexing]);
    const handleSearch = () => runSearch(searchQuery);

    useEffect(() => {
        const waiting = searchedWhileIndexing.current;
        if (isIndexing || waiting === null) return;
        searchedWhileIndexing.current = null;
        if (indexProblem) return;
        void runSearch(waiting);
    }, [isIndexing, indexProblem, runSearch]);

    const clearSearch = () => {
        // Drop a search still in flight too, so its results cannot land in
        // the emptied panel.
        requestCounter.current += 1;
        searchedWhileIndexing.current = null;
        lastSearches.delete(session);
        setSearchQuery('');
        setActiveSearchQuery('');
        setSearchResults([]);
        setTruncated(false);
        setOpenedIndex(null);
        setIsSearching(false);
        setSearchFailed(false);
        inputRef.current?.focus();
    };

    const waitingForIndex = isIndexing && !!activeSearchQuery && searchResults.length === 0;
    const noResults = !!activeSearchQuery && searchResults.length === 0 && !isSearching && !isIndexing && !searchFailed && !indexProblem;

    let status = '';
    if (isSearching) status = 'Searching...';
    else if (waitingForIndex) status = 'Results will appear when indexing finishes.';
    else if (searchFailed) status = 'Search failed. Try again.';
    else if (noResults) status = 'No results found';
    else if (searchResults.length > 0) {
        status = `${truncated ? 'First ' : ''}${searchResults.length} ${searchResults.length === 1 ? 'result' : 'results'} for “${activeSearchQuery}”`;
    }

    return (
        <div data-testid="reader-search-sidebar" className="w-64 shrink-0 bg-surface border-r border-border overflow-y-auto overflow-x-hidden z-50 absolute inset-y-0 left-0 flex flex-col">
            <div className="p-4 border-b border-border">
                <div className="flex items-center justify-between mb-2">
                    <h2 className="text-lg font-bold text-foreground">Search</h2>
                </div>
                <div className="flex gap-2">
                    <div className="relative flex-1">
                        <Input
                            ref={inputRef}
                            data-testid="search-input"
                            aria-label="Search query"
                            type="search"
                            enterKeyHint="search"
                            autoCapitalize="none"
                            autoCorrect="off"
                            autoComplete="off"
                            spellCheck={false}
                            value={searchQuery}
                            onChange={(e) => {
                                // An emptied field is a cleared search.
                                if (e.target.value) setSearchQuery(e.target.value);
                                else clearSearch();
                            }}
                            onKeyDown={(e) => {
                                // Enter that commits an IME composition
                                // (pinyin, kana) is not a submit.
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                    void handleSearch();
                                    // Put the on-screen keyboard away: it covers the results.
                                    if (window.matchMedia?.('(pointer: coarse)')?.matches) e.currentTarget.blur();
                                }
                            }}
                            placeholder="Search in book..."
                            className={cn("bg-background", searchQuery && "pr-9")}
                        />
                        {searchQuery && (
                            <Button
                                variant="ghost"
                                size="icon"
                                className="absolute right-1 top-1/2 -translate-y-1/2 h-7 w-7 text-muted-foreground hover:text-foreground"
                                onClick={clearSearch}
                                aria-label="Clear search"
                            >
                                <X className="h-4 w-4" />
                            </Button>
                        )}
                    </div>
                    <Button
                        size="icon"
                        variant="ghost"
                        onClick={handleSearch}
                        disabled={isSearching || !searchQuery.trim() || indexProblem === 'no-text'}
                        aria-label="Search"
                        className="shrink-0"
                    >
                        {isSearching && !isIndexing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" />}
                    </Button>
                </div>
                {isIndexing && (
                    <div className="mt-3 space-y-1">
                        <div className="flex justify-between text-xs text-muted-foreground">
                            <span>Indexing book...</span>
                        </div>
                        {/* Indeterminate: corpus-fed indexing has no per-spine
                            progress stream to report. */}
                        <div
                            className="h-1.5 bg-secondary rounded-full overflow-hidden w-full"
                            role="progressbar"
                            aria-label="Indexing progress"
                        >
                            <div className="h-full bg-primary w-full animate-pulse" />
                        </div>
                    </div>
                )}
                {indexProblem && (
                    <div className="mt-3 space-y-2 text-sm" role="alert">
                        {indexProblem === 'no-text' ? (
                            <p className="text-muted-foreground">This book has no text that can be searched.</p>
                        ) : (
                            <>
                                <p className="text-destructive">This book could not be prepared for search.</p>
                                <Button size="sm" variant="outline" onClick={retryIndexing}>Try again</Button>
                            </>
                        )}
                    </div>
                )}
            </div>
            <div className="flex-1 overflow-y-auto p-4">
                {/* Always mounted, so screen readers announce each change once
                    instead of reading out the whole result list. */}
                <div
                    className={cn("text-center text-muted-foreground text-sm break-words", searchResults.length > 0 && "mb-3 text-xs")}
                    role="status"
                    aria-live="polite"
                >
                    {status}
                </div>
                {isSearching || waitingForIndex ? null : searchResults.length > 0 ? (
                    <SearchResultList results={searchResults} truncated={truncated} openedIndex={openedIndex} toDisplay={toDisplay} displayLang={displayLang} onOpen={openResult} />
                ) : noResults ? (
                    <p className="mt-1 text-center text-muted-foreground text-xs break-words">
                        Nothing matches “{activeSearchQuery}”. Check the spelling or try fewer words.
                    </p>
                ) : (
                    // Show embedding progress before any search starts
                    embedStatus && (
                        <div className="p-3 rounded-lg border border-border bg-card/50 text-xs space-y-2">
                            {embedStatus.embeddedSections === embedStatus.totalSections ? (
                                <>
                                    <div className="font-semibold text-foreground flex items-center gap-1.5">
                                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                        Semantic Search Ready
                                    </div>
                                    <p className="text-muted-foreground">
                                        100% of book text indexed by meaning.
                                    </p>
                                </>
                            ) : (
                                <>
                                    <div className="font-semibold text-foreground flex items-center gap-1.5">
                                        <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
                                        Indexing for Semantic Search...
                                    </div>
                                    <div className="space-y-1">
                                        <div className="flex justify-between text-[10px] text-muted-foreground">
                                            <span>{Math.round((embedStatus.embeddedSections / embedStatus.totalSections) * 100)}% ({embedStatus.embeddedSections}/{embedStatus.totalSections} sections)</span>
                                        </div>
                                        <div className="h-1.5 bg-secondary rounded-full overflow-hidden w-full">
                                            <div
                                                className="h-full bg-primary transition-all duration-500"
                                                style={{ width: `${(embedStatus.embeddedSections / embedStatus.totalSections) * 100}%` }}
                                            />
                                        </div>
                                    </div>
                                    <p className="text-[10px] text-muted-foreground italic">
                                        Starting with the pages nearest to where you are.
                                    </p>
                                </>
                            )}
                        </div>
                    )
                )}
            </div>
        </div>
    );
};
