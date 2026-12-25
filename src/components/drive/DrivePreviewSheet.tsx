/**
 * DrivePreviewSheet (R3) — the canonical pre-import preview. Shows the cover,
 * verified title/author/description/language and size for a Drive file before
 * the user commits to a full download+import. Metadata comes from the
 * partial-fetch preview service (a few ranged reads); a fetch failure degrades
 * to filename + size and says so (never blocks import).
 *
 * The detected language is shown as an editable-looking suggestion, never a
 * silent config change. The dedup line is informational — it never blocks an
 * import, because EPUB identifiers/titles are too unreliable to gate on — but
 * it does say WHICH outcome is coming: a filename already in the library is
 * the one signal the import pipeline itself acts on (Replace), while a
 * title-only match still adds a separate entry.
 */
import React, { useMemo, useState } from 'react';
import { Modal, ModalContent, ModalHeader, ModalTitle, ModalDescription } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Book, BookOpen, Download, Loader2 } from 'lucide-react';
import { cn } from '@lib/utils';
import type { DriveFileIndex } from '@store/useDriveStore';
import { useBookStore } from '@store/useBookStore';
import { formatBytes, formatDate } from '@kernel/locale/format';
import { useDrivePreview, type UseDrivePreviewResult } from './useDrivePreview';

type LibraryBooks = ReturnType<typeof useBookStore.getState>['books'];

/** Why the sheet has only a filename to show, for the outcomes that carry no preview. */
const PREVIEW_NOTES: Partial<Record<UseDrivePreviewResult['status'], string>> = {
  auth: 'Reconnect Google Drive to load the preview.',
  offline: 'You are offline, so the preview could not be loaded.',
  gone: 'This file is no longer in Google Drive. Refresh the list to update it.',
  unextractable: 'The details of this file could not be read. You can still try to import it.',
  unsupported: 'The preview could not be loaded. You can still import this book.',
  error: 'The preview could not be loaded. You can still import this book.',
};

interface DrivePreviewSheetProps {
  file: DriveFileIndex | null;
  onClose: () => void;
  onImport: (file: DriveFileIndex) => void;
  onOpenBook?: (bookId: string) => void;
  importing?: boolean;
  /**
   * An import is running somewhere on the shelf — possibly for another file.
   * Imports run one at a time, so the action is unavailable rather than a
   * button that silently ignores the click.
   */
  importDisabled?: boolean;
}

interface LibraryMatch {
  /** ID of the matched book in the library. */
  bookId: string;
  /** "Title — Author" of the book already held. */
  label: string;
  /**
   * The match is on the SOURCE FILENAME — the same key
   * `ImportOrchestrator.findExistingBookIdByFilename` gates on, so importing
   * this file will land on the Replace prompt rather than adding a new book.
   */
  byFilename: boolean;
}

/**
 * Best-effort dedup hint. Two signals, deliberately distinguished because they
 * lead to different outcomes:
 *
 *  - **Filename** — authoritative. It is exactly what the import gate checks,
 *    so a hit here means the import resolves to Replace, not a second copy.
 *  - **Title** — advisory. The same book under a different filename imports
 *    cleanly as a separate entry, which the user may or may not want.
 *
 * Neither blocks the import; the sheet only states which one is about to
 * happen, so it never promises "import anyway?" when the pipeline is about to
 * refuse a plain add.
 */
function useLibraryMatch(
  books: LibraryBooks | null,
  filename?: string,
  title?: string,
): LibraryMatch | undefined {
  return useMemo(() => {
    if (!books) return undefined;
    const describe = (bookTitle?: string, bookAuthor?: string) =>
      bookAuthor ? `${bookTitle} — ${bookAuthor}` : bookTitle || 'Untitled';

    if (filename) {
      for (const book of Object.values(books)) {
        if (book.sourceFilename === filename) {
          return { bookId: book.bookId, label: describe(book.title, book.author), byFilename: true };
        }
      }
    }

    if (!title) return undefined;
    const normalized = title.trim().toLowerCase();
    for (const book of Object.values(books)) {
      if (book.title?.trim().toLowerCase() === normalized) {
        return { bookId: book.bookId, label: describe(book.title, book.author), byFilename: false };
      }
    }
    return undefined;
  }, [books, filename, title]);
}

export const DrivePreviewSheet: React.FC<DrivePreviewSheetProps> = ({
  file,
  onClose,
  onImport,
  onOpenBook,
  importing = false,
  importDisabled = false,
}) => {
  const livePreview = useDrivePreview(file?.id, {
    md5Checksum: file?.md5Checksum,
    priority: 'interactive',
    interactive: true,
  });

  // The sheet describes a file against the library AS IT WAS when it opened. An
  // import adds its book before it finishes, and against the live library the
  // file would then match itself: "already in your library", "Replacing...".
  // (The import gate itself always consults the live library.)
  // The sheet stays mounted on the shelf: closed, it ignores library writes.
  const books = useBookStore((s) => (file ? s.books : null));
  const [opened, setOpened] = useState({ file, books, isOpen: !!file });
  if (file && (!opened.isOpen || opened.file !== file)) setOpened({ file, books, isOpen: true });
  else if (!file && opened.isOpen) setOpened({ ...opened, isOpen: false });

  // `file` is cleared the moment the sheet closes, but the dialog stays on
  // screen while it animates out: keep showing what it was showing.
  const [lastPreview, setLastPreview] = useState(livePreview);
  if (file && lastPreview !== livePreview) setLastPreview(livePreview);
  const preview = file ? livePreview : lastPreview;
  const shownFile = file ?? opened.file;

  const match = useLibraryMatch(opened.books, shownFile?.name, preview.title);
  const note = PREVIEW_NOTES[preview.status];

  const displayTitle = preview.title || shownFile?.name || 'Untitled';

  return (
    <Modal open={!!file} onOpenChange={(open) => { if (!open && !importing) onClose(); }}>
      <ModalContent className="sm:max-w-md">
        <ModalHeader>
          <ModalTitle>Preview</ModalTitle>
          <ModalDescription>Review this book before importing it.</ModalDescription>
        </ModalHeader>

        <div className="flex gap-4 py-2">
          <div
            className={cn(
              "w-24 h-36 shrink-0 rounded-md overflow-hidden bg-muted flex items-center justify-center border",
              !preview.coverUrl && preview.loading && "animate-pulse"
            )}
          >
            {preview.coverUrl ? (
              <img
                src={preview.coverUrl}
                alt={`Cover of ${displayTitle}`}
                className="w-full h-full object-cover"
              />
            ) : (
              <Book className="w-8 h-8 text-muted-foreground" aria-hidden="true" />
            )}
          </div>

          <div className="flex-1 min-w-0 space-y-1">
            <p className="font-semibold text-foreground leading-snug break-words">{displayTitle}</p>
            {preview.author && (
              <p className="text-sm text-muted-foreground break-words">{preview.author}</p>
            )}
            <p className="text-xs text-muted-foreground">
              {shownFile ? `${formatBytes(shownFile.size)} • ${formatDate(shownFile.modifiedTime)}` : ''}
            </p>
            {preview.language && (
              <p className="text-xs text-muted-foreground">Language: {preview.language}</p>
            )}
            {note && (
              <p className="text-xs text-amber-600" data-testid="drive-preview-note">{note}</p>
            )}
          </div>
        </div>

        {preview.description && (
          <p className="text-sm text-muted-foreground max-h-28 overflow-y-auto border-t pt-3">
            {preview.description}
          </p>
        )}

        {match && (
          <p className="text-xs text-amber-600 border-t pt-3" data-testid="drive-preview-dedup">
            {match.byFilename
              ? `“${match.label}” is already in your library — importing asks whether to replace it (your progress and notes are kept).`
              : `Looks like “${match.label}” is already in your library — import anyway?`}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-4">
          <Button variant="outline" onClick={onClose} disabled={importing}>
            Cancel
          </Button>
          {match?.byFilename ? (
            <>
              <Button
                variant="outline"
                onClick={() => file && onImport(file)}
                disabled={importing || importDisabled || !file}
                data-testid="drive-preview-replace"
              >
                {importing ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="w-4 h-4 mr-2" aria-hidden="true" />
                )}
                {importing ? 'Replacing...' : 'Replace'}
              </Button>
              <Button
                onClick={() => onOpenBook?.(match.bookId)}
                disabled={importing || !onOpenBook}
                data-testid="drive-preview-open"
              >
                <BookOpen className="w-4 h-4 mr-2" aria-hidden="true" />
                Open Book
              </Button>
            </>
          ) : (
            <Button
              onClick={() => file && onImport(file)}
              disabled={importing || importDisabled || !file}
              data-testid="drive-preview-import"
            >
              {importing ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="w-4 h-4 mr-2" aria-hidden="true" />
              )}
              {importing ? 'Importing...' : 'Import'}
            </Button>
          )}
        </div>

        <p className="sr-only" aria-live="polite">
          {preview.loading ? 'Loading preview' : preview.status === 'ok' ? 'Preview ready' : (note ?? '')}
        </p>
      </ModalContent>
    </Modal>
  );
};
