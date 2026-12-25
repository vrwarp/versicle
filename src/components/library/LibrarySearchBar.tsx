import { useState, useEffect, useRef, forwardRef, useImperativeHandle } from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '../ui/Input';
import { Button } from '../ui/Button';
import { cn } from '@lib/utils';
import { useDebounce } from '@hooks/useDebounce';

interface LibrarySearchBarProps {
  onQueryChange: (debouncedQuery: string) => void;
  filteredCount: number;
  isFilteredEmpty: boolean;
  /** Placeholder + accessible name. Defaults to the library wording. */
  placeholder?: string;
  label?: string;
  /** Regular ("-s") plural used in the screen-reader result count ("12 books found", "1 book found"). */
  itemNoun?: string;
  testId?: string;
}

export interface LibrarySearchBarRef {
  clearSearch: () => void;
}

export const LibrarySearchBar = forwardRef<LibrarySearchBarRef, LibrarySearchBarProps>(({
  onQueryChange,
  filteredCount,
  isFilteredEmpty,
  placeholder = 'Search library...',
  label = 'Search library',
  itemNoun = 'books',
  testId = 'library-search-input'
}, ref) => {
  const [searchQuery, setSearchQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const debouncedSearchQuery = useDebounce(searchQuery, 300);

  useEffect(() => {
    onQueryChange(debouncedSearchQuery);
  }, [debouncedSearchQuery, onQueryChange]);

  // Every control that clears the search unmounts once the query is empty, so
  // hand focus to the field instead of dropping it on <body>.
  const clearSearch = () => {
    setSearchQuery('');
    inputRef.current?.focus();
  };

  useImperativeHandle(ref, () => ({ clearSearch }));

  return (
    <div className="relative w-full">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
      <Input
        ref={inputRef}
        type="search"
        placeholder={placeholder}
        aria-label={label}
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        className={cn("pl-9", searchQuery && "pr-9")}
        data-testid={testId}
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
