import { memo, forwardRef } from 'react';
import type { TTSQueueItem as TTSQueueItemType } from '~types/tts';
import { cn } from '@lib/utils';

interface TTSQueueItemProps {
    item: TTSQueueItemType;
    index: number;
    isActive: boolean;
    onJump: (index: number) => void;
    /** Content language of the book (`book.language`) — `lang=` on the sentence text (i18n ADR §3). */
    contentLang?: string;
}

/**
 * Individual queue item component.
 * Memoized to prevent re-renders of inactive items when the current index changes.
 */
export const TTSQueueItem = memo(forwardRef<HTMLButtonElement, TTSQueueItemProps>(
    ({ item, index, isActive, onJump, contentLang }, ref) => {
        return (
            <button
                type="button"
                aria-current={isActive ? "true" : undefined}
                data-testid={`tts-queue-item-${index}`}
                data-current={isActive ? "true" : "false"}
                ref={ref}
                onClick={() => onJump(index)}
                className={cn(
                    "text-left text-sm p-2 min-h-11 shrink-0 rounded transition-all duration-200 w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    isActive
                        ? "bg-primary/20 text-foreground border-l-4 border-primary font-medium shadow-sm"
                        : "text-muted-foreground hover:text-foreground hover:bg-muted",
                    item.isSkipped && "opacity-70 hover:opacity-100"
                )}
            >
                <p lang={contentLang} className={cn("line-clamp-2 break-words", item.isSkipped && "line-through decoration-muted-foreground/50")}>
                    {item.text}
                </p>
                {item.isSkipped && <span className="text-xs italic ml-1 block mt-0.5">Skipped</span>}
            </button>
        );
    }
));

TTSQueueItem.displayName = 'TTSQueueItem';
