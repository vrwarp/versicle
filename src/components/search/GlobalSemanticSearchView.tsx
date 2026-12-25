import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  useGlobalSearch,
  type BookIndexingStatus,
  type GroupedBookMatches,
  type SearchErrorType,
} from '@app/search/useGlobalSearch';
import type { DetailedSearchResult } from '~types/search';
import { useSearchHistoryStore } from '@store/useSearchHistoryStore';
import { BookCover } from '../library/BookCover';
import { isPaletteBright } from '@lib/cover-palette';
import {
  Search,
  X,
  Star,
  History,
  WifiOff,
  ShieldAlert,
  KeyRound,
  ChevronRight,
  BookOpen,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { useConfirm } from '../ui/ConfirmDialog';
import { formatNumber } from '@kernel/locale/format';

const plural = (n: number, one: string, many = `${one}s`): string =>
  `${formatNumber(n)} ${n === 1 ? one : many}`;

// ── MEMOIZED SUBCOMPONENTS FOR RENDERING ISOLATION ─────────────────────────

interface SearchHistorySectionProps {
  onPillClick: (q: string) => void;
}

const SearchHistorySection = React.memo<SearchHistorySectionProps>(({ onPillClick }) => {
  const recentQueries = useSearchHistoryStore((state) => state.recentQueries);
  const savedQueries = useSearchHistoryStore((state) => state.savedQueries);
  const toggleSaved = useSearchHistoryStore((state) => state.toggleSaved);
  const deleteQuery = useSearchHistoryStore((state) => state.deleteQuery);
  const clearHistory = useSearchHistoryStore((state) => state.clearHistory);
  const confirm = useConfirm();
  const sectionRef = useRef<HTMLDivElement>(null);

  // The pressed button disappears with its pill, which would drop keyboard
  // focus to the top of the page.
  const keepFocus = () => sectionRef.current?.focus();

  const handleClear = async () => {
    const confirmed = await confirm({
      titleKey: 'search.history.clear.title',
      bodyKey: 'search.history.clear.body',
      confirmKey: 'search.history.clear.confirm',
      params: { count: plural(recentQueries.length, 'recent search', 'recent searches') },
      danger: true,
    });
    if (confirmed) clearHistory();
  };

  if (recentQueries.length === 0 && savedQueries.length === 0) return null;

  return (
    <div
      ref={sectionRef}
      role="region"
      aria-label="Search history"
      tabIndex={-1}
      className="flex flex-col gap-4 max-w-4xl mx-auto w-full bg-card/40 backdrop-blur-md p-5 rounded-2xl border border-border/80 shadow-sm focus:outline-none"
    >
      <div className="flex justify-between items-center border-b pb-2">
        <span className="font-semibold text-foreground/80 flex items-center gap-2">
          <History className="w-4 h-4 text-primary" /> Search history
        </span>
        {recentQueries.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void handleClear()}
            className="text-xs text-muted-foreground hover:text-destructive h-8 [@media(pointer:coarse)]:h-11"
          >
            Clear recent
          </Button>
        )}
      </div>

      {/* Saved/Starred queries */}
      {savedQueries.length > 0 && (
        <div className="flex flex-wrap gap-2 items-center">
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider mr-2">Saved:</span>
          {savedQueries.map((item) => (
            <div
              key={item.query}
              className="group flex items-center max-w-full min-w-0 bg-warning/10 hover:bg-warning/20 text-foreground text-sm pl-3 pr-1.5 rounded-full border border-warning/30 shadow-sm transition-all duration-150"
            >
              <button
                onClick={() => onPillClick(item.query)}
                className="flex items-center gap-1.5 min-w-0 min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                title={item.query}
              >
                <Star className="w-3.5 h-3.5 shrink-0 fill-warning text-warning" />
                <span className="truncate">{item.query}</span>
              </button>
              <button
                onClick={() => {
                  toggleSaved(item.query);
                  keepFocus();
                }}
                className="ml-0.5 shrink-0 flex items-center justify-center h-7 w-7 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-visible:opacity-100 hover:bg-warning/20 transition-all rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                title="Remove from saved"
                aria-label={`Remove ${item.query} from saved searches`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Recent queries */}
      {recentQueries.length > 0 && (
        <div className="flex flex-wrap gap-2 items-center">
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider mr-2">Recent:</span>
          {recentQueries.map((item) => (
            <div
              key={item.query}
              className="group flex items-center max-w-full min-w-0 bg-muted/60 hover:bg-muted/80 text-foreground/80 text-sm pl-3 pr-1.5 rounded-full border border-border shadow-sm transition-all duration-150"
            >
              <button
                onClick={() => onPillClick(item.query)}
                className="flex items-center min-w-0 min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                title={item.query}
              >
                <span className="truncate">{item.query}</span>
              </button>
              <button
                onClick={() => {
                  deleteQuery(item.query);
                  keepFocus();
                }}
                className="ml-0.5 shrink-0 flex items-center justify-center h-7 w-7 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-visible:opacity-100 hover:bg-muted-foreground/15 transition-all text-muted-foreground rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                title="Delete from history"
                aria-label={`Delete ${item.query} from history`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
SearchHistorySection.displayName = 'SearchHistorySection';

const noop = () => {};

/**
 * The display-only cover. The `book` object is memoized on its fields so the
 * memoized BookCover is skipped when the surrounding row re-renders.
 */
const StaticBookCover: React.FC<{
  bookId: string;
  title: string;
  author: string;
  language?: string;
  coverPalette?: number[];
  coverUrl?: string;
  coverBlob?: Blob | null;
}> = ({ bookId, title, author, language, coverPalette, coverUrl, coverBlob }) => {
  const book = useMemo(
    () => ({ id: bookId, title, author, language, coverPalette, coverUrl, coverBlob }),
    [bookId, title, author, language, coverPalette, coverUrl, coverBlob],
  );
  return <BookCover book={book} onDelete={noop} onOffload={noop} onRestore={noop} showActions={false} />;
};

interface IndexingStatusGridProps {
  indexingStatuses: BookIndexingStatus[];
}

const IndexingStatusGrid = React.memo<IndexingStatusGridProps>(({ indexingStatuses }) => {
  if (indexingStatuses.length === 0) {
    return (
      <div className="text-center py-8 text-muted-foreground bg-muted/20 rounded-xl border border-dashed">
        Your library is empty. Add some books, then come back to search inside them.
      </div>
    );
  }

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-0 rounded-2xl overflow-hidden border border-border shadow-sm">
      {indexingStatuses.map((book) => (
        <div
          key={book.bookId}
          title={book.title}
          className={`relative aspect-[2/3] w-full bg-muted overflow-hidden transition-all duration-200 ${
            book.status === 'unindexed' ? 'opacity-70 dark:opacity-60 grayscale' : ''
          }`}
        >
          <StaticBookCover
            bookId={book.bookId}
            title={book.title}
            author={book.author}
            language={book.language}
            coverPalette={book.coverPalette}
            coverUrl={book.coverUrl}
            coverBlob={book.coverBlob}
          />

          {/* Status Badges Overlay */}
          {book.status === 'unindexed' && (
            <div className="absolute inset-0 bg-black/40 flex items-center justify-center p-2">
              <span className="text-xs font-semibold bg-secondary/90 text-secondary-foreground px-2 py-1 rounded-full shadow-sm">
                <span className="sr-only">{book.title}: </span>Not ready
              </span>
            </div>
          )}
          {book.status === 'partial' && (() => {
            const isBright = isPaletteBright(book.coverPalette);
            const overlayColor = isBright ? 'rgba(0, 0, 0, 0.35)' : 'rgba(255, 255, 255, 0.4)';
            const percent = book.progressPercent ?? 0;
            return (
              <>
              <div
                className="absolute inset-0 transition-all duration-300 pointer-events-none"
                style={{
                  background: `conic-gradient(from 0deg, transparent 0% ${percent}%, ${overlayColor} ${percent}% 100%)`
                }}
                role="progressbar"
                aria-valuenow={percent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuetext={`${percent}%${book.progressLabel ? `, ${book.progressLabel}` : ''}`}
                aria-label={`Getting ${book.title} ready to search`}
                data-testid="indexing-progress-overlay"
              />
              <span
                aria-hidden="true"
                className="absolute bottom-2 inset-x-1 mx-auto w-fit max-w-full truncate text-xs font-semibold bg-secondary/90 text-secondary-foreground px-2 py-1 rounded-full shadow-sm"
              >
                {percent}% ready
              </span>
              </>
            );
          })()}
        </div>
      ))}
    </div>
  );
});
IndexingStatusGrid.displayName = 'IndexingStatusGrid';

interface SearchResultsListProps {
  query: string;
  results: GroupedBookMatches[];
  /** The whole-library page was cut at the hook's TOP_K — say so under the list. */
  truncated: boolean;
  searchedBookCount: number;
  libraryBookCount: number;
  onOpenSettings: () => void;
  onResultClick: (bookId: string, href: string, charOffset: number, matchLength: number) => void;
  triggerHighlightFor: (bookId: string, href: string, charOffset: number, excerpt: string) => void;
}

const calculateSigmoidMatch = (similarity: number): number => {
  const k = 15;
  const x0 = 0.50;
  return Math.round(100 / (1 + Math.exp(-k * (similarity - x0))));
};

interface SearchMatchCardProps {
  bookId: string;
  language?: string;
  match: DetailedSearchResult;
  onResultClick: (bookId: string, href: string, charOffset: number, matchLength: number) => void;
  triggerHighlightFor: (bookId: string, href: string, charOffset: number, excerpt: string) => void;
}

const SearchMatchCard = React.memo<SearchMatchCardProps>(({
  bookId,
  language,
  match,
  onResultClick,
  triggerHighlightFor,
}) => {
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Intersection observer to load highlights when card is near viewport (100px threshold)
    const hasCalculated = match.sentenceHighlights && match.sentenceHighlights.some((hl: { score: number }) => hl.score > 0);
    if (hasCalculated) return;

    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        triggerHighlightFor(bookId, match.href, match.charOffset, match.excerpt);
        observer.disconnect();
      }
    }, { rootMargin: '100px' });

    if (cardRef.current) {
      observer.observe(cardRef.current);
    }

    return () => observer.disconnect();
  }, [bookId, match.href, match.charOffset, match.excerpt, triggerHighlightFor, match.sentenceHighlights]);

  const renderExcerptWithHighlights = (excerptStr: string, highlights: { start: number; end: number; score: number }[]) => {
    const elements: React.ReactNode[] = [];
    let lastIndex = 0;
    const sorted = [...highlights].sort((a, b) => a.start - b.start);
    sorted.forEach((hl, sIdx) => {
      if (hl.start > lastIndex) {
        elements.push(excerptStr.substring(lastIndex, hl.start));
      }
      const sentenceText = excerptStr.substring(hl.start, hl.end);
      elements.push(
        <span
          key={`hl-${sIdx}`}
          className="px-0.5 rounded not-italic transition-all duration-300"
          style={{
            backgroundColor: `color-mix(in srgb, var(--primary) ${Math.round(hl.score * 25)}%, transparent)`,
          }}
        >
          {sentenceText}
        </span>
      );
      lastIndex = hl.end;
    });
    if (lastIndex < excerptStr.length) {
      elements.push(excerptStr.substring(lastIndex));
    }
    return elements;
  };

  return (
    <div
      ref={cardRef}
      onClick={() => onResultClick(bookId, match.href, match.charOffset, match.matchLength)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onResultClick(bookId, match.href, match.charOffset, match.matchLength);
        }
      }}
      role="button"
      tabIndex={0}
      className="p-4 sm:p-5 hover:bg-muted/30 cursor-pointer transition-colors duration-150 group/item flex flex-col gap-2 relative focus-visible:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-xl animate-in fade-in duration-300"
    >
      <div className="flex justify-between items-center gap-4 text-xs font-semibold">
        <span lang={match.sectionTitle ? language : undefined} className="text-primary truncate max-w-xs" title={match.sectionTitle}>{match.sectionTitle || 'Chapter'}</span>
        <span className="bg-primary/10 text-primary px-2.5 py-0.5 rounded-full shrink-0 flex items-center gap-1 font-bold">
          {match.similarity ? `${calculateSigmoidMatch(match.similarity)}%` : '—'} match
        </span>
      </div>
      {/* Han, kana and hangul fonts have no italic face: the browser would slant the glyphs itself. */}
      <p lang={language} className={`text-foreground/90 text-sm leading-relaxed border-l-2 border-primary/20 pl-3 [overflow-wrap:anywhere] ${/^(zh|ja|ko)\b/i.test(language ?? '') ? '' : 'italic'}`}>
        {match.sentenceHighlights && match.sentenceHighlights.length > 0 ? (
          renderExcerptWithHighlights(match.excerpt, match.sentenceHighlights)
        ) : (
          match.excerpt
        )}
      </p>
      <div className="self-end text-muted-foreground group-hover/item:text-primary group-focus-visible/item:text-primary transition-colors flex items-center gap-1 text-xs font-bold">
        Open in book <ChevronRight className="w-3.5 h-3.5" />
      </div>
    </div>
  );
});
SearchMatchCard.displayName = 'SearchMatchCard';

/**
 * One book's run of matches. Memoized on the group: a highlight arriving for
 * one card replaces only that card's group, so the other groups are skipped.
 */
const SearchResultGroup = React.memo<
  { group: GroupedBookMatches } & Pick<SearchResultsListProps, 'onResultClick' | 'triggerHighlightFor'>
>(({ group, onResultClick, triggerHighlightFor }) => {
  return (
    <div className="bg-card rounded-2xl border border-border/80 overflow-hidden shadow-sm flex flex-col md:flex-row">
      {/* Left Side: Book Cover Sidebar */}
      <div className="w-full md:w-44 bg-muted/10 p-4 flex flex-row md:flex-col items-center gap-4 border-b md:border-b-0 md:border-r border-border shrink-0">
        <div className="w-16 md:w-28 aspect-[2/3] rounded-lg shadow-md overflow-hidden relative shrink-0">
          <StaticBookCover
            bookId={group.bookId}
            title={group.bookTitle}
            author={group.author}
            language={group.language}
            coverPalette={group.coverPalette}
            coverUrl={group.coverUrl}
            coverBlob={group.coverBlob}
          />
        </div>
        <div className="flex flex-col md:text-center select-none overflow-hidden">
          <h4 lang={group.language} title={group.bookTitle} className="font-bold text-sm md:text-base text-foreground line-clamp-2 leading-snug [overflow-wrap:anywhere]">
            {group.bookTitle}
          </h4>
          <p lang={group.author ? group.language : undefined} className="text-xs text-muted-foreground line-clamp-1 mt-1">
            {group.author}
          </p>
        </div>
      </div>

      {/* Right Side: Matches list */}
      <div className="flex-1 min-w-0 flex flex-col divide-y divide-border">
        {group.matches.map((match, idx) => (
          <SearchMatchCard
            key={`${match.href}-${match.charOffset}-${idx}`}
            bookId={group.bookId}
            language={group.language}
            match={match}
            onResultClick={onResultClick}
            triggerHighlightFor={triggerHighlightFor}
          />
        ))}
      </div>
    </div>
  );
});
SearchResultGroup.displayName = 'SearchResultGroup';

const SearchResultsList = React.memo<SearchResultsListProps>(({
  query,
  results,
  truncated,
  searchedBookCount,
  libraryBookCount,
  onOpenSettings,
  onResultClick,
  triggerHighlightFor,
}) => {
  const matchCount = results.reduce((acc, curr) => acc + curr.matches.length, 0);
  // Results are ranked by match, so one book can appear in several groups.
  const bookCount = new Set(results.map((group) => group.bookId)).size;
  const partialSearch = searchedBookCount > 0 && searchedBookCount < libraryBookCount;
  return (
    <div className="flex flex-col gap-6 animate-in fade-in duration-300">
      <div className="flex flex-wrap justify-between items-baseline gap-x-4 gap-y-1 border-b pb-2">
        <h3 className="font-semibold text-lg text-foreground/80 min-w-0 [overflow-wrap:anywhere]">
          Search results for "{query}"
        </h3>
        {matchCount > 0 && (
          <span className="text-sm text-muted-foreground font-medium">
            Found {plural(matchCount, 'match', 'matches')} in {plural(bookCount, 'book')}
          </span>
        )}
        {partialSearch && (
          <p className="w-full text-xs text-muted-foreground">
            Searched {searchedBookCount} of {plural(libraryBookCount, 'book')}. The rest are not ready to search yet.
          </p>
        )}
      </div>

      {results.length === 0 ? (
        <div className="flex flex-col items-center gap-4 text-center py-16 px-4 text-muted-foreground bg-muted/10 rounded-2xl border border-dashed max-w-xl mx-auto w-full">
          {searchedBookCount > 0 ? (
            <p>No matching passages found. Try describing the idea in different words.</p>
          ) : libraryBookCount === 0 ? (
            <p>Your library is empty. Add some books, then search again.</p>
          ) : (
            <>
              <p>
                None of your books are ready to search yet. Turn on Semantic Search for your library in settings,
                then give your books time to be prepared.
              </p>
              <Button variant="outline" onClick={onOpenSettings}>Open settings</Button>
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-6 max-w-4xl mx-auto w-full">
          {results.map((group, groupIdx) => (
            <SearchResultGroup
              key={`${group.bookId}-${groupIdx}`}
              group={group}
              onResultClick={onResultClick}
              triggerHighlightFor={triggerHighlightFor}
            />
          ))}
          {truncated && (
            <p className="text-center text-muted-foreground text-xs">
              Showing the {matchCount} closest matches. Add detail to your search to narrow it down.
            </p>
          )}
        </div>
      )}
    </div>
  );
});
SearchResultsList.displayName = 'SearchResultsList';

/** What each failure means for the reader, and which way forward to offer. */
const ERROR_CONTENT: Record<
  SearchErrorType,
  { title: string; body: string; icon: LucideIcon; tone: string; retry?: boolean; settings?: boolean }
> = {
  offline: {
    title: 'You are offline',
    body: 'A new search needs an internet connection. Reconnect, then try again.',
    icon: WifiOff,
    tone: 'bg-destructive/10 text-destructive',
    retry: true,
  },
  timeout: {
    title: 'The search took too long',
    body: 'The Gemini service did not answer in time. Check your connection, then try again.',
    icon: WifiOff,
    tone: 'bg-destructive/10 text-destructive',
    retry: true,
  },
  quota: {
    title: 'Too many requests',
    body: 'You have reached the Gemini usage limit for now. Wait a minute, then try again. If it keeps happening, your daily limit may be used up.',
    icon: ShieldAlert,
    tone: 'bg-warning/10 text-warning',
    retry: true,
  },
  disabled: {
    title: 'AI features are off',
    body: 'Searching by meaning uses the Google Gemini service. Turn on AI features in settings to use it.',
    icon: KeyRound,
    tone: 'bg-primary/10 text-primary',
    settings: true,
  },
  unconfigured: {
    title: 'API key required',
    body: 'Searching by meaning uses the Google Gemini service. Add your Gemini API key in settings to use it.',
    icon: KeyRound,
    tone: 'bg-primary/10 text-primary',
    settings: true,
  },
  'rejected-key': {
    title: 'Your API key was not accepted',
    body: 'Google turned down the Gemini API key. Check it in settings, then try again.',
    icon: KeyRound,
    tone: 'bg-destructive/10 text-destructive',
    retry: true,
    settings: true,
  },
  general: {
    title: 'Search failed',
    body: 'Something went wrong during the search. Try again. If it keeps failing, check your Gemini settings.',
    icon: ShieldAlert,
    tone: 'bg-destructive/10 text-destructive',
    retry: true,
    settings: true,
  },
};

interface SearchErrorPanelProps {
  errorType: SearchErrorType;
  onRetry: () => void;
  onOpenSettings: () => void;
}

const SearchErrorPanel: React.FC<SearchErrorPanelProps> = ({ errorType, onRetry, onOpenSettings }) => {
  const { title, body, icon: Icon, tone, retry, settings } = ERROR_CONTENT[errorType];
  return (
    <div className="flex flex-col items-center gap-3">
      <div className={`p-3 rounded-full shadow-sm ${tone}`}>
        <Icon className="w-8 h-8" />
      </div>
      <h3 className="text-xl font-bold text-foreground">{title}</h3>
      <p className="text-muted-foreground text-sm">{body}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {retry && <Button className="h-11" onClick={onRetry}>Try again</Button>}
        {settings && (
          <Button className="h-11" variant={retry ? 'outline' : 'default'} onClick={onOpenSettings}>
            Open settings
          </Button>
        )}
      </div>
    </div>
  );
};

// ── MAIN VIEW COMPONENT ────────────────────────────────────────────────────

export const GlobalSemanticSearchView: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlQuery = searchParams.get('q') || '';
  const {
    query,
    results,
    status,
    errorType,
    truncated,
    searchedBookCount,
    libraryBookCount,
    indexingStatuses,
    indexingLoad,
    savedQueries,
    toggleSaved,
    executeSearch,
    triggerHighlightFor,
  } = useGlobalSearch();

  const inputRef = useRef<HTMLInputElement>(null);
  const [prevUrlQuery, setPrevUrlQuery] = useState(urlQuery);
  const [inputVal, setInputVal] = useState(urlQuery || query);

  if (urlQuery !== prevUrlQuery) {
    setPrevUrlQuery(urlQuery);
    setInputVal(urlQuery);
  }

  // Sync urlQuery parameter to execute search
  useEffect(() => {
    executeSearch(urlQuery);
  }, [urlQuery, executeSearch]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputVal.trim();
    // On a phone the open keyboard would cover the results.
    if (trimmed && window.matchMedia?.('(pointer: coarse)').matches) inputRef.current?.blur();
    if (trimmed && trimmed === urlQuery) {
      // The address does not change, so nothing else would start the search.
      if (status !== 'searching') void executeSearch(trimmed);
      return;
    }
    setSearchParams(trimmed ? { q: trimmed } : {});
  };

  const handlePillClick = useCallback((q: string) => {
    setSearchParams({ q: q.trim() });
  }, [setSearchParams]);

  const handleResultClick = useCallback((bookId: string, href: string, charOffset: number, matchLength: number) => {
    navigate(`/read/${bookId}?location=${encodeURIComponent(href)}&offset=${charOffset}&length=${matchLength}`);
  }, [navigate]);

  const openSettings = useCallback(() => navigate('/settings/genai'), [navigate]);

  // Saved searches match whatever the capitals, so the stored spelling is what
  // has to be toggled off.
  const savedQuery = savedQueries.find((q) => q.query.toLowerCase() === inputVal.trim().toLowerCase())?.query;
  const isStarred = savedQuery !== undefined;

  const matchCount = results.reduce((n, group) => n + group.matches.length, 0);
  const announcement =
    status === 'searching'
      ? 'Searching your library'
      : status === 'success'
        ? matchCount > 0
          ? `Found ${plural(matchCount, 'match', 'matches')}`
          : searchedBookCount > 0
            ? 'No matching passages found'
            : 'None of your books are ready to search yet'
        : status === 'error' && errorType
          ? `${ERROR_CONTENT[errorType].title}. ${ERROR_CONTENT[errorType].body}`
          : '';

  const readyCount = indexingStatuses.filter((book) => book.status === 'indexed').length;

  return (
    // The bottom padding lets the last result scroll clear of the resume pill.
    <div className="flex-1 flex flex-col gap-6 pb-24" data-testid="global-semantic-search-view">
      <div className="w-full max-w-2xl mx-auto text-center">
        <p className="text-sm text-muted-foreground leading-relaxed">
          Search inside every book in your library by meaning. Type an idea, a question or a theme to find matching passages, even when the words are different.
        </p>
        <div role="status" aria-live="polite" className="sr-only">{announcement}</div>
      </div>

      {/* Search Input Bar */}
      <form role="search" onSubmit={handleSubmit} className="flex gap-2 items-center w-full max-w-2xl mx-auto relative">
        <div className="relative flex-1">
          <Input
            ref={inputRef}
            enterKeyHint="search"
            autoComplete="off"
            value={inputVal}
            onChange={(e) => setInputVal(e.target.value)}
            placeholder="Describe an idea or scene"
            className="pr-[5.5rem] pl-10 py-6 h-12 text-lg rounded-xl shadow-sm border-border focus-visible:ring-primary focus-visible:ring-offset-0 focus-visible:ring-2 focus-visible:border-primary"
            data-testid="semantic-search-input"
            aria-label="Search your library by meaning"
          />
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />

          <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center">
            {inputVal && (
              <button
                type="button"
                onClick={() => {
                  setInputVal('');
                  if (urlQuery) setSearchParams({});
                  inputRef.current?.focus();
                }}
                className="flex items-center justify-center h-10 w-10 [@media(pointer:coarse)]:h-11 hover:bg-muted rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Clear search input"
              >
                <X className="w-4 h-4 text-muted-foreground" />
              </button>
            )}
            {status !== 'idle' && inputVal.trim() && (
              <button
                type="button"
                onClick={() => toggleSaved(savedQuery ?? inputVal)}
                className="flex items-center justify-center h-10 w-10 [@media(pointer:coarse)]:h-11 hover:bg-muted rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={isStarred ? 'Remove from saved searches' : 'Save search'}
                title={isStarred ? 'Remove from saved searches' : 'Save search'}
              >
                <Star
                  className={`w-4 h-4 transition-colors ${
                    isStarred ? 'fill-warning text-warning' : 'text-muted-foreground hover:text-warning'
                  }`}
                />
              </button>
            )}
          </div>
        </div>
        <Button type="submit" size="default" className="h-12 px-4 sm:px-6 rounded-xl font-medium shadow-md transition-all hover:scale-[1.02]">
          Search
        </Button>
      </form>

      {/* Main Content Pane */}
      {status === 'idle' && (
        <div className="flex flex-col gap-8 animate-in fade-in duration-300">
          <SearchHistorySection onPillClick={handlePillClick} />

          {/* Library Index Status Grid */}
          <div className="flex flex-col gap-4">
            <h3 className="font-semibold text-lg text-foreground/80 flex items-center gap-2 border-b pb-2">
              <BookOpen className="w-5 h-5 text-primary" /> Books ready to search
            </h3>
            {indexingLoad === 'loading' ? (
              <p className="text-sm text-muted-foreground">Checking your books...</p>
            ) : indexingLoad === 'error' ? (
              <p className="text-sm text-muted-foreground">
                Could not check which books are ready. You can still search.
              </p>
            ) : (
              <>
                {indexingStatuses.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                    <p>
                      {readyCount} of {plural(indexingStatuses.length, 'book')} fully ready
                    </p>
                    {readyCount < indexingStatuses.length && (
                      <Button variant="outline" size="sm" className="[@media(pointer:coarse)]:h-11" onClick={openSettings}>
                        Semantic Search settings
                      </Button>
                    )}
                  </div>
                )}
                <IndexingStatusGrid indexingStatuses={indexingStatuses} />
              </>
            )}
          </div>
        </div>
      )}

      {status === 'searching' && (
        <div className="flex flex-col justify-center items-center py-20 flex-1 gap-4">
          <div className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent shadow-sm" />
          <p className="text-muted-foreground font-medium animate-pulse">Searching your library...</p>
        </div>
      )}

      {status === 'error' && (
        <div className="flex flex-col justify-center items-center py-16 flex-1 text-center max-w-md mx-auto gap-4">
          {errorType && (
            <SearchErrorPanel
              errorType={errorType}
              onRetry={() => void executeSearch(query)}
              onOpenSettings={openSettings}
            />
          )}
        </div>
      )}

      {status === 'success' && (
        <SearchResultsList
          query={query}
          results={results}
          truncated={truncated}
          searchedBookCount={searchedBookCount}
          libraryBookCount={libraryBookCount}
          onOpenSettings={openSettings}
          onResultClick={handleResultClick}
          triggerHighlightFor={triggerHighlightFor}
        />
      )}
    </div>
  );
};
