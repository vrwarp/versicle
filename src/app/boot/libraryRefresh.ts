/**
 * Batched refresh of the library's book cards for the background passes that
 * rewrite manifest rows (covers, titles and authors).
 *
 * Every write to `staticMetadata` makes the library re-project and re-sort all
 * of its books, so a pass that changes hundreds of books must not write once
 * per book. Changed books are collected, read back when the batch is written
 * (so a card never shows older data than the row holds) and stored together.
 */
import { bookRepository } from '@app/repositories/BookRepository';
import { useLibraryStore } from '@store/useLibraryStore';
import { createLogger } from '@lib/logger';
import type { BookMetadata } from '~types/book';

const logger = createLogger('Boot');

/** How long a changed book may wait for the ones after it. */
const REFRESH_DELAY_MS = 2000;

export interface LibraryRefresh {
  /** The stored row of `bookId` changed; its card follows within the delay. */
  add(bookId: string): void;
  /** Bring the cards of all collected books up to date. Never rejects. */
  flush(): Promise<void>;
}

export function createLibraryRefresh(): LibraryRefresh {
  let pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = async (): Promise<void> => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const ids = [...pending];
    pending = new Set();
    const entries: Array<readonly [string, BookMetadata]> = [];
    for (const id of ids) {
      try {
        const fresh = await bookRepository.getBookMetadata(id);
        if (fresh) entries.push([id, fresh]);
      } catch (error) {
        logger.warn(`Could not refresh the library entry of ${id}:`, error);
      }
    }
    if (entries.length > 0) useLibraryStore.getState().setStaticMetadataMany(entries);
  };

  return {
    add(bookId) {
      pending.add(bookId);
      timer ??= setTimeout(() => void flush(), REFRESH_DELAY_MS);
    },
    flush,
  };
}
