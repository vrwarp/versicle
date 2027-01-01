import { useState, useEffect, useRef, forwardRef, useImperativeHandle } from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '../ui/Input';
import { Button } from '../ui/Button';
import { cn } from '@lib/utils';

interface LibrarySearchBarProps {
  onQueryChange: (debouncedQuery: string) => void;
  filteredCount: number;
  isFilteredEmpty: boolean;
  /** Placeholder + accessible name. Defaults to the library wording. */
  placeholder?: string;
  label?: string;
  /** Plural noun used in the screen-reader result count ("12 books found"). */
  itemNoun?: string;
  testId?: string;
  /** Text the field starts with (read on mount only). */
  initialQuery?: string;
}

export interface LibrarySearchBarRef {
  clearSearch: () => void;
  focus: () => void;
}

export const LibrarySearchBar = forwardRef<LibrarySearchBarRef, LibrarySearchBarProps>(({
  onQueryChange,
  filteredCount,
  isFilteredEmpty,
  placeholder = 'Search library...',
  label = 'Search library',
  itemNoun = 'books',
  testId = 'library-search-input',
  initialQuery = ''
}, ref) => {
  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const inputRef = useRef<HTMLInputElement>(null);
  // Clearing applies at once; only typing waits. The clear also drops what
  // the debounce holds (adjusted during render): left in place, the query from
  // before the clear would be reported again for the first 300ms of the next
  // one typed.
  const [typedQuery, setTypedQuery] = useState(initialQuery);
  if (!searchQuery && typedQuery) setTypedQuery('');
  useEffect(() => {
    if (!searchQuery) return;
    const timer = setTimeout(() => setTypedQuery(searchQuery), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);
  const debouncedSearchQuery = searchQuery && typedQuery;

  useEffect(() => {
    onQueryChange(debouncedSearchQuery);
  }, [debouncedSearchQuery, onQueryChange]);

  useImperativeHandle(ref, () => ({
    clearSearch: () => setSearchQuery(''),
    focus: () => inputRef.current?.focus()
  }));

  return (
    <div className="relative w-full">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" aria-hidden="true" />
      <Input
        ref={inputRef}
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder={placeholder}
        aria-label={label}
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && searchQuery) {
            e.preventDefault();
            setSearchQuery('');
          } else if (e.key === 'Enter' && window.matchMedia?.('(pointer: coarse)').matches) {
            // Results filter as you type; put the on-screen keyboard away so they show.
            e.currentTarget.blur();
          }
        }}
        // 16px text on phones: iOS zooms the page into any smaller field. The
        // browser's own clear button would sit beside ours.
        className={cn(
          "h-11 pl-9 text-base md:h-9 md:text-sm [&::-webkit-search-cancel-button]:hidden",
          searchQuery && "pr-11 md:pr-9",
        )}
        data-testid={testId}
      />
      {searchQuery && (
        <Button
          variant="ghost"
          size="icon"
          className="absolute right-1 top-1/2 -translate-y-1/2 h-9 w-9 md:h-7 md:w-7 text-muted-foreground hover:text-foreground"
          onClick={() => {
            setSearchQuery('');
            inputRef.current?.focus();
          }}
          aria-label="Clear search"
        >
          <X className="h-4 w-4" />
        </Button>
      )}
      {/* Live region for screen readers */}
      <div role="status" aria-live="polite" className="sr-only">
        {debouncedSearchQuery ? (
          isFilteredEmpty
            ? `No ${itemNoun} found`
            : `${filteredCount} ${filteredCount === 1 ? itemNoun.replace(/s$/, '') : itemNoun} found`
        ) : ''}
      </div>
    </div>
  );
});
LibrarySearchBar.displayName = 'LibrarySearchBar';
