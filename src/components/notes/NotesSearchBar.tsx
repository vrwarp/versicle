import React, { useRef } from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '../ui/Input';
import { Button } from '../ui/Button';
import { cn } from '@lib/utils';

interface NotesSearchBarProps {
    value: string;
    onChange: (value: string) => void;
    className?: string;
}

export const NotesSearchBar: React.FC<NotesSearchBarProps> = ({ value, onChange, className }) => {
    const inputRef = useRef<HTMLInputElement>(null);

    return (
        <div className={cn("w-full", className)}>
            <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
                <Input
                    ref={inputRef}
                    type="search"
                    enterKeyHint="search"
                    autoComplete="off"
                    onKeyDown={(e) => {
                        // Results are already live: Enter just puts the phone keyboard away.
                        if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    placeholder="Search annotations..."
                    aria-label="Search annotations"
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    className={cn("pl-9 text-base sm:text-sm [&::-webkit-search-cancel-button]:hidden", value && "pr-10")}
                    data-testid="notes-search-input"
                />
                {value && (
                    <Button
                        variant="ghost"
                        size="icon"
                        className="absolute right-0 top-1/2 -translate-y-1/2 h-9 w-9 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 text-muted-foreground hover:text-foreground"
                        onClick={() => {
                            onChange('');
                            inputRef.current?.focus();
                        }}
                        aria-label="Clear search"
                    >
                        <X className="h-4 w-4" />
                    </Button>
                )}
            </div>
        </div>
    );
};
