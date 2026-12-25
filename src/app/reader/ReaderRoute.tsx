/**
 * The `/read/:id` route gate: holds the reader until the book's FULL static
 * metadata is in the library projection.
 *
 * Why a gate exists: boot hydration is served from the cover-less book index
 * (`cache_book_index`), so a projection entry starts WITHOUT the stored TOC —
 * reading every book's structure row on every launch is what made boot scale
 * with library size. The reader is the one consumer of that field and reads
 * it at book-load time (label repair in useEpubReader, the synthetic-TOC
 * toggle), so it must already be there when ReaderShell mounts. This is the
 * single choke point every way into the reader passes through: a library
 * card, a resume toast, the notes/search views, a deep link, browser back.
 *
 * The read is one manifest + structure row (LibraryService.ensureFullMetadata)
 * and happens once per book per session; a book that is already full renders
 * straight through with no intermediate frame. A failed read never blocks the
 * reader — it opens with the publisher TOC, exactly as a book with no stored
 * TOC does.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { getLibrary } from '../library/createLibrary';
import { createLogger } from '@lib/logger';
import { useToastStore } from '@store/useToastStore';

const logger = createLogger('ReaderRoute');

interface ReaderRouteProps {
  /** Rendered while the book's full metadata is being read. */
  fallback: ReactNode;
  /** The reader shell (lazy route element). */
  children: ReactNode;
}

export function ReaderRoute({ fallback, children }: ReaderRouteProps) {
  const { id } = useParams<{ id: string }>();
  // The id the metadata has been ensured for. Seeded synchronously so a book
  // that is already full never renders the fallback.
  const [ensuredId, setEnsuredId] = useState<string | undefined>(() =>
    id && getLibrary().service.hasFullMetadata(id) ? id : undefined,
  );

  useEffect(() => {
    if (!id || ensuredId === id) return;
    let cancelled = false;
    getLibrary()
      .service.ensureFullMetadata(id)
      .catch((error: unknown) => {
        logger.warn(`Full metadata read failed for ${id}; opening with the publisher TOC:`, error);
      })
      .finally(() => {
        if (!cancelled) setEnsuredId(id);
      });
    return () => {
      cancelled = true;
    };
  }, [id, ensuredId]);

  // An "Imported … Open" toast has nothing left to offer once its book is open,
  // and on a phone it covers the contents list. The import may also report
  // itself just after the reader opened the book, hence the subscription.
  useEffect(() => {
    if (!id) return;
    const clear = () => useToastStore.getState().dismissOpenBookOffers(id);
    clear();
    return useToastStore.subscribe(clear);
  }, [id]);

  if (id && ensuredId !== id) return <>{fallback}</>;
  return <>{children}</>;
}
