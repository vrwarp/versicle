import React from 'react';
import { Book, Check, Download, Loader2 } from 'lucide-react';
import { cn } from '@lib/utils';
import { formatBytes, formatDate } from '@kernel/locale/format';
import { Button } from '../ui/Button';
import type { DriveShelfItemProps } from './DriveBookCard';
import { useDrivePreview } from './useDrivePreview';
import { useInView } from './useInView';

/**
 * List row for one Drive file — the shelf's counterpart to the library's
 * BookListItem, sharing its geometry (40×56 thumbnail, single-line title, a
 * bullet-separated meta line) so the grid/list toggle behaves identically in
 * both contexts.
 *
 * Same lazy hydration contract as {@link DriveBookCard}: the preview fetch
 * starts when the row scrolls into view and degrades to filename + size.
 */
export const DriveBookListItem: React.FC<DriveShelfItemProps> = React.memo(({
  file,
  inLibrary,
  importing,
  disabled,
  onImport,
  onOpenPreview,
}) => {
  const [ref, inView] = useInView<HTMLDivElement>();
  const preview = useDrivePreview(file.id, {
    md5Checksum: file.md5Checksum,
    enabled: inView,
    priority: 'viewport',
  });
  const title = preview.title || file.name;

  return (
    <div ref={ref} className="sm:px-4 py-2" data-testid={`drive-list-item-${file.id}`}>
      <div
        className="flex items-center gap-4 p-2 rounded-lg hover:bg-muted/50 transition-colors relative group h-full border border-transparent hover:border-border"
      >
        {/* Thumbnail */}
        <div
          className={cn(
            "flex-none w-10 h-14 bg-muted rounded overflow-hidden shadow-sm relative flex items-center justify-center",
            !preview.coverUrl && preview.loading && "animate-pulse"
          )}
        >
          {preview.coverUrl ? (
            <img src={preview.coverUrl} alt="" className="w-full h-full object-cover" />
          ) : (
            <Book className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
          )}
        </div>

        {/* Info */}
        <div className="flex-1 min-w-0 flex flex-col justify-center">
          {/* lang: book-sourced text carries the CONTENT language (i18n ADR §3) */}
          <h3
            lang={preview.language}
            className="text-sm font-semibold truncate text-foreground pr-2"
            title={title}
          >
            {/* Stretched over the whole row, so any point on it opens the preview
                while the import button stays a separate control above it. */}
            <button
              type="button"
              onClick={() => onOpenPreview(file)}
              aria-haspopup="dialog"
              className="block w-full truncate text-left focus-visible:outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
            >
              {title}
            </button>
          </h3>
          {/* "In library" drops to its own line on a narrow phone rather than
              being cut off behind a long author. */}
          <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground mt-0.5">
            <div className="flex min-w-0 max-w-full items-center gap-2">
            {preview.author && (
              <>
                <span lang={preview.language} className="truncate max-w-[150px]" title={preview.author}>
                  {preview.author}
                </span>
                <span aria-hidden="true">•</span>
              </>
            )}
            <span className="shrink-0">{formatBytes(file.size)}</span>
            <span aria-hidden="true">•</span>
            <span className="shrink-0">{formatDate(file.modifiedTime)}</span>
            </div>
            {inLibrary && (
              <span className="text-primary font-medium flex items-center gap-1 shrink-0">
                <Check className="w-3 h-3" aria-hidden="true" />
                In library
              </span>
            )}
          </div>
        </div>

        {/* Actions — lifted above the title button's stretched hit area. */}
        <div className="relative z-10 flex-none">
          <Button
            size="sm"
            variant={importing ? 'ghost' : 'secondary'}
            onClick={() => onImport(file)}
            disabled={disabled}
            data-testid={`drive-import-${file.id}`}
            aria-label={`${importing ? 'Importing' : 'Import'} ${title}`}
            className="shrink-0 touch-manipulation pointer-coarse:h-11 pointer-coarse:min-w-11"
          >
            {importing ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <>
                <Download className="w-4 h-4 sm:mr-2" aria-hidden="true" />
                <span className="hidden sm:inline">Import</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
});
DriveBookListItem.displayName = 'DriveBookListItem';
