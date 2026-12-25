/**
 * Data Management settings panel: self-contained wiring for the
 * presentational DataManagementTab — reading-list CSV import/export,
 * backup/restore, DB repair, metadata regeneration, clear-all-data — plus
 * the CSV-import progress overlay and the ReadingListDialog.
 */
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { useReadingListStore } from '@store/useReadingListStore';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { useBookStore } from '@store/useLibraryStore';
import { maintenanceService } from '@lib/MaintenanceService';
import { backupService } from '@lib/BackupService';
import { WipeBlockedError, wipeAllData } from '@data/wipe';
import { restoreWillUseNewCloudLibrary, runWithRestoreFork } from '@app/sync/restoreFork';
import { exportReadingListToCSV, parseReadingListCSV } from '@lib/csv';
import { decodeCsvBytes } from '@lib/tts/CsvUtils';
import { exportFile, isExportCancelled } from '@lib/export';
import { Button } from '@components/ui/Button';
import { ReadingListDialog } from '@components/ReadingListDialog';
import { DataManagementTab } from '@components/settings';
import { useConfirm } from '@components/ui/ConfirmDialog';
import { useToastStore } from '@store/useToastStore';
import { useNavigationGuard } from '@hooks/useNavigationGuard';
import { BackButtonPriority } from '@store/useBackNavigationStore';
import { formatNumber } from '@kernel/locale/format';
import { createLogger } from '@lib/logger';
import { rescanCovers } from '@app/boot/coverBackfill';

const logger = createLogger('DataPanel');

/** How long a failed CSV import's message stays up before the overlay closes. */
const CSV_FAILURE_DISMISS_MS = 2000;

const EXPORT_CANCELLED = 'Export cancelled. Nothing was saved.';

/** `1 entry`, `1,204 entries`. */
const countOf = (count: number, one: string, many: string) =>
  `${formatNumber(count)} ${count === 1 ? one : many}`;

/** Moves focus to the import's next step when it appears: it covers the button that started it. */
const focusOnMount = (element: HTMLElement | null) => element?.focus();

/** The key the CSV parser gives a row with no title, author, ISBN or filename. */
const UNIDENTIFIED_ROW = 'unknown_title_unknown_author';

/**
 * What went wrong with a restore, in the reader's terms. The checks that run
 * before anything is replaced report file internals; the messages that say
 * what became of the library are written to be read, and pass through.
 */
function describeRestoreFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/^Restore (failed|aborted)/.test(message)) return message;
  if (message.startsWith('Unsupported file format')) return `Restore failed. ${message}`;
  // BackupService says this of every file it turned down for a stated reason.
  if (message.includes('Your library was left as it was.')) {
    return `Restore failed. ${message.replace(/^Invalid backup manifest: it/, 'It')}`;
  }
  if (error instanceof SyntaxError || /yjsSnapshot|^Invalid backup|zip/i.test(message)) {
    return 'Restore failed. This file is damaged or is not a Versicle backup. Your library was not changed.';
  }
  return `Restore failed: ${message || 'something unexpected went wrong. Try again.'}`;
}

const DataPanel: React.FC = () => {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const showToast = useToastStore((state) => state.showToast);

  // The count only: reading progress rewrites entries while this panel is open.
  const readingListCount = useReadingListStore(state => (state.entries ? Object.keys(state.entries).length : 0));
  const [isReadingListOpen, setIsReadingListOpen] = useState(false);
  const [isCsvImporting, setIsCsvImporting] = useState(false);
  const [csvImportMessage, setCsvImportMessage] = useState('');
  const [csvImportComplete, setCsvImportComplete] = useState(false);
  const [csvImportFailed, setCsvImportFailed] = useState(false);

  const [orphanScanResult, setOrphanScanResult] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [regenerationProgress, setRegenerationProgress] = useState<string | null>(null);
  const [regenerationPercent, setRegenerationPercent] = useState(0);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [isBackupBusy, setIsBackupBusy] = useState(false);
  const [backupFailed, setBackupFailed] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [isRescanningCovers, setIsRescanningCovers] = useState(false);
  const [coverRescanResult, setCoverRescanResult] = useState<string | null>(null);

  // The reading-list overlay closes on hardware back BEFORE the settings
  // overlay does (the settings close is plain history navigation; this
  // guard outranks it while the inner dialog is open).
  useNavigationGuard(() => {
    setIsReadingListOpen(false);
  }, BackButtonPriority.OVERLAY, isReadingListOpen);

  const handleExportReadingList = async () => {
    try {
      const list = Object.values(useReadingListStore.getState().entries);
      if (!list || list.length === 0) {
        showToast('data.exportReadingList.empty', 'info');
        return;
      }
      const csv = exportReadingListToCSV(list);
      const filename = `versicle_reading_list_${new Date().toISOString().split('T')[0]}.csv`;

      await exportFile({
        filename,
        data: csv,
        mimeType: 'text/csv'
      });
    } catch (e) {
      // Closing the share sheet is the reader's choice, not a failure.
      if (isExportCancelled(e)) return;
      logger.error('Export reading list failed', e);
      showToast('data.exportReadingList.failed', 'error');
    }
  };

  const closeCsvImport = () => {
    setIsCsvImporting(false);
    setCsvImportComplete(false);
    setCsvImportMessage('');
  };

  const handleReturnToLibrary = () => {
    closeCsvImport();
    navigate('/');
  };

  /**
   * Show a failure message on the import overlay, then dismiss it. The toast
   * outlives the overlay and says what to try next.
   */
  const failCsvImport = () => {
    setCsvImportMessage('Failed to import CSV.');
    setCsvImportFailed(true);
    showToast('data.importReadingList.failed', 'error', 8000);
    setTimeout(() => setIsCsvImporting(false), CSV_FAILURE_DISMISS_MS);
  };

  const handleImportReadingListFile = async (file: File) => {
    setIsCsvImporting(true);
    setCsvImportFailed(false);
    setCsvImportComplete(false);
    setCsvImportMessage('Reading file...');

    const reader = new FileReader();
    // Without these two paths an unreadable or empty file left the full-screen
    // overlay up forever (nothing ever cleared isCsvImporting).
    reader.onerror = () => {
      logger.error('CSV import failed: file could not be read', reader.error);
      failCsvImport();
    };
    reader.onload = async (ev) => {
      // By its bytes: Excel on a Chinese Windows saves CSV as GBK, not UTF-8.
      const text = decodeCsvBytes(ev.target?.result as ArrayBuffer);
      if (!text) {
        failCsvImport();
        return;
      }
      try {
        setCsvImportMessage('Parsing CSV...');
        await new Promise(r => setTimeout(r, 500));
        const entries = parseReadingListCSV(text);
        // Some other spreadsheet: no row names a book. Importing it would
        // add an "Unknown Title" and report success.
        if (entries.every((entry) => entry.filename === UNIDENTIFIED_ROW)) {
          failCsvImport();
          return;
        }

        setCsvImportMessage(`Importing ${countOf(entries.length, 'entry', 'entries')} and matching them to your library...`);
        await new Promise(r => setTimeout(r, 500));

        const store = useReadingListStore.getState();
        const rsStore = useReadingStateStore.getState();

        // Pre-compute a mapping of sourceFilename -> bookId to avoid O(N*M) lookups in the loop
        const libraryBooks = useBookStore.getState().books;
        const filenameToBookId: Record<string, string> = {};
        for (const book of Object.values(libraryBooks)) {
          if (book && book.sourceFilename && !filenameToBookId[book.sourceFilename]) {
            // Only set if not already set (first match wins)
            filenameToBookId[book.sourceFilename] = book.bookId;
          }
        }

        for (const entry of entries) {
          const bookId = filenameToBookId[entry.filename];
          const targetId = bookId || entry.filename;
          // A CSV row carries a percentage but no position. A book this
          // device is already reading has an exact one (a CFI), and it is
          // the truth here: writing the row's percentage over it — the only
          // thing updateLocation can do without a CFI — blanked the position
          // and, for an older export, sent the reader back to where the file
          // was written.
          const current = rsStore.getProgress(targetId);
          const hasLocalPosition = !!current?.currentCfi;
          const unchanged =
            current != null && current.percentage.toFixed(4) === entry.percentage.toFixed(4);
          if (!hasLocalPosition && !unchanged) {
            rsStore.updateLocation(targetId, '', entry.percentage);
          }
          // Entry LAST: updateLocation mirrors progress into the reading
          // list, re-deriving status and stamping lastUpdated = now. The
          // imported row is the authority for those (and for the rating);
          // its percentage yields to the local position when there is one.
          //
          // It is MERGED onto the entry already here, not swapped in: a row
          // from an older export knows nothing of a finish made since, and
          // replacing the entry with it erased the Read mark and finish
          // date. A finish on this device stands unless the row brings a
          // finish DATE of its own.
          const existingEntry = useReadingListStore.getState().entries[entry.filename];
          const row = Object.fromEntries(
            Object.entries(entry).filter(([, value]) => value !== undefined),
          ) as typeof entry;
          const keepsLocalFinish =
            existingEntry?.status === 'read' &&
            existingEntry.finishedAt !== undefined &&
            !row.finishedAt;
          store.upsertEntry({
            ...existingEntry,
            ...row,
            ...(bookId ? { bookId } : {}),
            ...(hasLocalPosition ? { percentage: current.percentage } : {}),
            ...(keepsLocalFinish ? { status: 'read' as const, finishedAt: existingEntry.finishedAt } : {}),
          });
        }

        setCsvImportMessage(`Successfully imported ${countOf(entries.length, 'entry', 'entries')}.`);
        setCsvImportComplete(true);
      } catch (err) {
        logger.error('CSV import failed', err);
        failCsvImport();
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleClearAllData = async () => {
    if (await confirm({ titleKey: 'data.clearAll.title', bodyKey: 'data.clearAll.body', confirmKey: 'data.clearAll.confirm', danger: true })) {
      setIsClearing(true);
      try {
        // Single owner of the wipe: stops sync + Yjs persistence, deletes
        // every app IndexedDB database (EpubLibraryDB, versicle-yjs, …),
        // clears Versicle localStorage keys and app caches, then reloads.
        await wipeAllData();
      } catch (e) {
        logger.error('Failed to clear data', e);
        setIsClearing(false);
        if (e instanceof WipeBlockedError) showToast('data.clearAll.blocked', 'error', 10000);
        else showToast('data.clearAll.failed', 'error');
      }
    }
  };

  const handleRepairDB = async () => {
    setIsScanning(true);
    setOrphanScanResult(null);
    try {
      const report = await maintenanceService.scanForOrphans();
      const total = report.files + report.locations + report.tts_prep;
      if (total > 0) {
        const proceed = await confirm({
          titleKey: 'data.orphans.title',
          bodyKey: 'data.orphans.body',
          params: { items: countOf(total, 'leftover item', 'leftover items') },
          danger: true,
        });
        if (proceed) {
          await maintenanceService.pruneOrphans();
          setOrphanScanResult('Repair complete. Orphans removed.');
        } else {
          setOrphanScanResult('Repair cancelled. Nothing was deleted.');
        }
      } else {
        setOrphanScanResult('Database is healthy. No orphans found.');
      }
    } catch (e) {
      logger.error('Repair DB failed', e);
      setOrphanScanResult('The check could not finish. Reload the app and try again.');
    } finally {
      setIsScanning(false);
    }
  };

  const handleRegenerateMetadata = async () => {
    const bookCount = Object.keys(useBookStore.getState().books).length;
    if (bookCount === 0) {
      setRegenerationProgress('There are no books to regenerate yet.');
      return;
    }
    if (!(await confirm({ titleKey: 'data.regenerate.title', bodyKey: 'data.regenerate.body', params: { books: countOf(bookCount, 'book', 'books') }, confirmKey: 'common.continue' }))) {
      return;
    }

    setIsRegenerating(true);
    setRegenerationProgress('Starting...');
    setRegenerationPercent(0);

    try {
      const { failed, missing } = await maintenanceService.regenerateAllMetadata((current, total, message) => {
        setRegenerationProgress(message);
        setRegenerationPercent(total > 0 ? Math.round((current / total) * 100) : 0);
      });
      const skipped = [
        failed > 0 ? `${countOf(failed, 'book', 'books')} could not be regenerated.` : '',
        missing > 0 ? `${countOf(missing, 'book has', 'books have')} no file on this device.` : '',
      ].filter(Boolean);
      setRegenerationProgress(['Regeneration complete.', ...skipped].join(' '));
    } catch (e) {
      logger.error('Regenerate metadata failed', e);
      setRegenerationProgress('Failed to regenerate metadata. Try again.');
    } finally {
      setIsRegenerating(false);
    }
  };

  const handleRescanCovers = async () => {
    setIsRescanningCovers(true);
    setCoverRescanResult(null);
    try {
      const { scanned, found, failed } = await rescanCovers();
      const summary =
        scanned > 0
          ? `Found ${found} cover${found === 1 ? '' : 's'} for ${scanned} book${scanned === 1 ? '' : 's'} without one.`
          : failed > 0
            ? ''
            : 'Every book on this device already has a cover.';
      const problem = failed > 0 ? `${countOf(failed, 'book', 'books')} could not be checked.` : '';
      setCoverRescanResult([summary, problem].filter(Boolean).join(' '));
    } catch (e) {
      logger.error('Cover re-scan failed', e);
      setCoverRescanResult('The cover scan could not finish. Try again.');
    } finally {
      setIsRescanningCovers(false);
    }
  };

  /** One export or restore at a time: each shows its progress in the same line. */
  const startBackupJob = (status: string) => {
    setIsBackupBusy(true);
    setBackupFailed(false);
    setBackupStatus(status);
  };

  const endBackupJob = (outcome: string, failed = false) => {
    setIsBackupBusy(false);
    setBackupFailed(failed);
    setBackupStatus(outcome);
  };

  const handleExportLight = async () => {
    startBackupJob('Exporting metadata...');
    try {
      await backupService.createLightBackup();
      endBackupJob('Metadata export complete.');
    } catch (error) {
      if (isExportCancelled(error)) return endBackupJob(EXPORT_CANCELLED);
      logger.error('Export light failed', error);
      endBackupJob('Export failed. Nothing was saved. Try again.', true);
    }
  };

  const handleExportFull = async () => {
    startBackupJob('Starting full backup...');
    try {
      const { omittedFiles } = await backupService.createFullBackup((percent, msg) => {
        setBackupStatus(`Backup: ${Math.round(percent)}% - ${msg}`);
      });
      // A book whose file is offloaded or unreadable is in the backup as
      // metadata only. Saying "complete" hid that until a restore.
      endBackupJob(omittedFiles > 0
        ? `Full backup saved, but ${omittedFiles} book file${omittedFiles === 1 ? ' was' : 's were'} not included (offloaded or missing).`
        : 'Full backup complete.');
    } catch (error) {
      if (isExportCancelled(error)) return endBackupJob(EXPORT_CANCELLED);
      logger.error('Export full failed', error);
      endBackupJob('Full backup failed. Check that this device has free space, then try again.', true);
    }
  };

  const handleRestoreBackupFile = async (file: File) => {
    // With sync on the restored library goes into a new cloud library (the
    // old one would undo the restore on the next sync) — say so up front.
    let synced = false;
    try {
      synced = await restoreWillUseNewCloudLibrary();
    } catch (error) {
      logger.warn('Could not read sync state before restore', error);
    }
    const bodyKey = synced ? 'data.restoreBackup.bodySynced' : 'data.restoreBackup.body';
    if (!(await confirm({
      titleKey: 'data.restoreBackup.title',
      bodyKey,
      params: { file: file.name },
      confirmKey: 'data.restoreBackup.confirm',
      danger: true,
    }))) {
      return;
    }

    startBackupJob('Starting restore...');
    try {
      const newCloudLibrary = await runWithRestoreFork(() =>
        backupService.restoreBackup(file, (percent, msg) => {
          setBackupStatus(`Restore: ${Math.round(percent)}% - ${msg}`);
        }),
      );
      // Still busy: the page reloads in a moment.
      setBackupStatus(
        newCloudLibrary
          ? `Restore complete! Now syncing to a new cloud library, "${newCloudLibrary}". Reloading...`
          : 'Restore complete! Reloading...',
      );
      setTimeout(() => window.location.reload(), newCloudLibrary ? 2500 : 500);
    } catch (error) {
      logger.error('Restore failed', error);
      endBackupJob(describeRestoreFailure(error), true);
    }
  };

  return (
    <>
      {isCsvImporting && (
        <div className="absolute inset-0 bg-background/95 backdrop-blur-sm z-50 flex flex-col items-center justify-center p-8 text-center">
          {csvImportComplete ? (
            <CheckCircle2 className="h-12 w-12 text-success mb-4" aria-hidden="true" />
          ) : csvImportFailed ? (
            <AlertCircle className="h-12 w-12 text-destructive mb-4" aria-hidden="true" />
          ) : (
            <Loader2 className="h-12 w-12 text-primary mb-4 animate-spin" aria-hidden="true" />
          )}
          <h3 className="text-xl font-semibold mb-2">{csvImportComplete ? 'Import Complete' : 'Importing Reading List'}</h3>
          <p className="text-muted-foreground mb-6" role="status">{csvImportMessage}</p>

          {csvImportComplete && (
            <div className="flex flex-col-reverse sm:flex-row gap-2">
              <Button size="lg" variant="outline" onClick={closeCsvImport}>
                Back to Settings
              </Button>
              <Button size="lg" onClick={handleReturnToLibrary} ref={focusOnMount}>
                Return to Library
              </Button>
            </div>
          )}
        </div>
      )}

      <DataManagementTab
        readingListCount={readingListCount}
        onViewReadingList={() => setIsReadingListOpen(true)}
        onExportReadingList={handleExportReadingList}
        onImportReadingList={handleImportReadingListFile}
        backupStatus={backupStatus}
        isBackupBusy={isBackupBusy}
        backupFailed={backupFailed}
        onExportFull={handleExportFull}
        onExportLight={handleExportLight}
        onRestoreBackup={handleRestoreBackupFile}
        isScanning={isScanning}
        orphanScanResult={orphanScanResult}
        onRepairDB={handleRepairDB}
        isRegenerating={isRegenerating}
        regenerationProgress={regenerationProgress}
        regenerationPercent={regenerationPercent}
        onRegenerateMetadata={handleRegenerateMetadata}
        onRescanCovers={handleRescanCovers}
        isRescanningCovers={isRescanningCovers}
        coverRescanResult={coverRescanResult}
        onClearAllData={handleClearAllData}
        isClearing={isClearing}
      />

      <ReadingListDialog open={isReadingListOpen} onOpenChange={setIsReadingListOpen} />
    </>
  );
};

export default DataPanel;
