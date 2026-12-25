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
import { canonicalizeChar } from '@domains/chinese/vocabulary/canonicalize';
import React, { useState, useEffect, useCallback, useRef, useLayoutEffect, memo } from 'react';
import { Input } from '../../ui/Input';
import { Button } from '../../ui/Button';
import { Search, Loader2, X } from 'lucide-react';
import { cn } from '@lib/utils';
import type { IndexOutcome, SearchSession } from '@domains/search';
import type { DetailedSearchResult, EmbeddingStatus } from '~types/search';
import { useImportController } from '@app/library/useImportController';
import { useToastStore } from '@store/useToastStore';
import { createLogger } from '@lib/logger';

const logger = createLogger('SearchPanel');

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
    onNavigate: (result: DetailedSearchResult) => void;
}

/**
 * The rendered matches. Memoized: the panel re-renders on every keystroke and
 * embedding-status poll, and the list holds up to hundreds of rows.
 */
const SearchResultList = memo(function SearchResultList({ results, truncated, onNavigate }: SearchResultListProps) {
    return (
    <ul className="space-y-4">
        {results.map((result, idx) => {
            return (
                <li key={`${result.href}-${result.charOffset}-${idx}`} className="border-b border-border pb-2 last:border-0">
                    <Button
                        variant="ghost"
                        data-testid={`search-result-${idx}`}
                        className="text-left w-full h-auto p-2 block items-start justify-start font-normal overflow-hidden"
                        onClick={() => onNavigate(result)}
                    >
                        <p className="text-xs text-muted-foreground mb-1 truncate" title={result.sectionTitle ? `${result.sectionTitle} · Result ${idx + 1}` : `Result ${idx + 1}`}>
                            {result.sectionTitle ? `${result.sectionTitle} · ` : ''}Result {idx + 1}
                        </p>
                        <p className="text-sm text-foreground line-clamp-3 whitespace-normal break-words">
                            {result.matchStartInExcerpt !== undefined && result.matchLengthInExcerpt !== undefined ? (
                                <>
                                    {result.excerpt.substring(0, result.matchStartInExcerpt)}
                                    <strong className="font-semibold text-foreground bg-primary/5 px-0.5 rounded">
                                        {result.excerpt.substring(result.matchStartInExcerpt, result.matchStartInExcerpt + result.matchLengthInExcerpt)}
                                    </strong>
                                    {result.excerpt.substring(result.matchStartInExcerpt + result.matchLengthInExcerpt)}
                                </>
                            ) : (
                                result.excerpt
                            )}
                        </p>
                    </Button>
                </li>
            );
        })}
        {truncated && (
            <li className="text-center text-muted-foreground text-xs" role="status">
                Showing the first {results.length} matches
            </li>
        )}
    </ul>
    );
});

/** What the panel shows for a finished search. */
interface FinishedSearch {
    query: string;
    results: DetailedSearchResult[];
    truncated: boolean;
}

/**
 * The last search of each reading session. The panel unmounts when it closes —
 * on a phone, every time a result is opened — and reopening it returns to the
 * same list. Keyed by the session, so another book starts blank.
 */
const lastSearch = new WeakMap<SearchSession, FinishedSearch>();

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
    const [searchQuery, setSearchQuery] = useState(() => lastSearch.get(session)?.query ?? '');
    /** The finished search on screen; null before one, while one runs, and once cleared. */
    const [finished, setFinished] = useState<FinishedSearch | null>(() => lastSearch.get(session) ?? null);
    const [isSearching, setIsSearching] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const [embedStatus, setEmbedStatus] = useState<EmbeddingStatus | null>(null);

    // Indexing State: opening the panel on a book without an index builds it.
    const [isIndexing, setIsIndexing] = useState(() => bookId !== undefined && !session.isIndexed(bookId));

    const { showToast } = useToastStore();
    const importController = useImportController();

    // The running "make this book searchable" pass, shared by opening the panel
    // and by a search submitted before it finished.
    const preparing = useRef<Promise<IndexOutcome> | null>(null);
    // A book with no text to index even after the reprocess: not worth another.
    const hasNoText = useRef(false);

    const prepareIndex = useCallback((id: string): Promise<IndexOutcome> => {
        if (preparing.current) return preparing.current;

        const prepare = async (): Promise<IndexOutcome> => {
            if (hasNoText.current) return 'no-text';
            let outcome = await session.index(id);
            if (outcome === 'no-text') {
                // Pre-corpus book (imported before the cache_search_text
                // store existed): one reprocess through the orchestrator
                // queue repopulates the persisted text, then indexing
                // retries.
                await importController.reprocessBook(id);
                outcome = await session.index(id);
            }
            hasNoText.current = outcome === 'no-text';
            return outcome;
        };

        const task = prepare().finally(() => {
            preparing.current = null;
            setIsIndexing(false);
        });
        preparing.current = task;
        return task;
    }, [session, importController]);

    // A stable handler for the memoized list: the owner passes a new
    // `onNavigate` on each of its renders.
    const onNavigateRef = useRef(onNavigate);
    useLayoutEffect(() => {
        onNavigateRef.current = onNavigate;
    });
    const navigateToResult = useCallback((result: DetailedSearchResult) => onNavigateRef.current(result), []);

    useEffect(() => {
        if (!bookId) return;

        let mounted = true;
        prepareIndex(bookId)
            .then((outcome) => {
                if (outcome === 'no-text' && mounted) {
                    showToast('Search is unavailable for this book', 'error');
                }
            })
            .catch((e) => {
                logger.error('Indexing failed', e);
            });

        return () => {
            mounted = false;
        };
    }, [bookId, prepareIndex, showToast]);

    useEffect(() => {
        if (!bookId || !session) return;

        let mounted = true;
        let timer: NodeJS.Timeout | undefined;

        const fetchStatus = async (): Promise<EmbeddingStatus | null> => {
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
                return null;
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

    // A search that outlives the panel (closed, or the reader left) has nobody
    // to answer, and nothing to report when the session goes away under it.
    useEffect(() => () => {
        requestCounter.current += 1;
    }, []);

    const handleSearch = useCallback(async () => {
        const capturedQuery = searchQuery.trim();
        if (!capturedQuery || !bookId) return;

        // Always increment to invalidate any currently pending request
        const currentReq = (requestCounter.current += 1);

        setIsSearching(true);
        // Clear previous results while searching to prevent stale data from showing
        // before the new search completes.
        setFinished(null);

        try {
            // Wait for the index rather than scan a partial one and report
            // "no results"; and build it again if the engine crashed, because
            // the session drops the index with the engine.
            if (!session.isIndexed(bookId)) setIsIndexing(true);
            await prepareIndex(bookId);
            let batch = await session.search(bookId, capturedQuery);
            // A book stored in Simplified can be DISPLAYED in Traditional
            // (Force Traditional Characters), so the text a reader sees and
            // types finds nothing. Retry in Simplified: the table is
            // character-for-character, so offsets still line up.
            if (batch.results.length === 0) {
                const simplified = Array.from(capturedQuery, canonicalizeChar).join('');
                if (simplified !== capturedQuery) {
                    batch = await session.search(bookId, simplified);
                }
            }
            // Re-verify after async operation
            if (currentReq === requestCounter.current) {
                const search: FinishedSearch = { query: capturedQuery, ...batch };
                lastSearch.set(session, search);
                setFinished(search);
                setIsSearching(false);
            }
        } catch (e) {
            // Re-verify after async operation
            if (currentReq === requestCounter.current) {
                logger.error("Search failed", e);
                showToast("Search failed", "error");
                setIsSearching(false);
            }
        }
    }, [searchQuery, bookId, session, showToast, prepareIndex]);

    const handleQueryChange = (value: string) => {
        setSearchQuery(value);
        if (value) return;
        // An emptied field is a cleared search: drop what the old query left on
        // screen, and any request that would put it back.
        requestCounter.current += 1;
        lastSearch.delete(session);
        setFinished(null);
        setIsSearching(false);
    };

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
                            value={searchQuery}
                            onChange={(e) => handleQueryChange(e.target.value)}
                            onKeyDown={(e) => {
                                // Enter that commits an IME composition
                                // (pinyin, kana) is not a submit.
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                    void handleSearch();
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
                                onClick={() => {
                                    handleQueryChange('');
                                    // The button goes away with the text.
                                    inputRef.current?.focus();
                                }}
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
                        disabled={isSearching || !searchQuery.trim()}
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
            </div>
            <div className="flex-1 overflow-y-auto p-4" aria-live="polite">
                {isSearching ? (
                    <div className="text-center text-muted-foreground" role="status" aria-live="polite">Searching...</div>
                ) : finished && finished.results.length > 0 ? (
                    <SearchResultList results={finished.results} truncated={finished.truncated} onNavigate={navigateToResult} />
                ) : finished ? (
                    <div className="text-center text-muted-foreground text-sm" role="status" aria-live="polite">No results found</div>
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
                                        Indexing fanning out from your page.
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
