/**
 * Data Management settings panel: self-contained wiring for the
 * presentational DataManagementTab — reading-list CSV import/export,
 * backup/restore, DB repair, metadata regeneration, clear-all-data — plus
 * the CSV-import progress overlay and the ReadingListDialog.
 */
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useReadingListStore } from '@store/useReadingListStore';
import { useReadingStateStore } from '@store/useReadingStateStore';
import { useBookStore } from '@store/useLibraryStore';
import { maintenanceService } from '@lib/MaintenanceService';
import { backupService } from '@lib/BackupService';
import { WipeBlockedError, wipeAllData } from '@data/wipe';
import { restoreWillUseNewCloudLibrary, runWithRestoreFork } from '@app/sync/restoreFork';
import { exportReadingListToCSV, parseReadingListCSV } from '@lib/csv';
import { exportFile } from '@lib/export';
import { Button } from '@components/ui/Button';
import { ReadingListDialog } from '@components/ReadingListDialog';
import { DataManagementTab } from '@components/settings';
import { useConfirm } from '@components/ui/ConfirmDialog';
import { useToastStore } from '@store/useToastStore';
import { useNavigationGuard } from '@hooks/useNavigationGuard';
import { BackButtonPriority } from '@store/useBackNavigationStore';
import { createLogger } from '@lib/logger';
import { rescanCovers } from '@app/boot/coverBackfill';

const logger = createLogger('DataPanel');

/** How long a failed CSV import's message stays up before the overlay closes. */
const CSV_FAILURE_DISMISS_MS = 2000;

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

  const [orphanScanResult, setOrphanScanResult] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [regenerationProgress, setRegenerationProgress] = useState<string | null>(null);
  const [regenerationPercent, setRegenerationPercent] = useState(0);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  // One backup or restore at a time: a second export only downloads the file
  // twice, but a restore over a running restore (or a wipe under it) races
  // two replacements of the same database.
  const [isBackupBusy, setIsBackupBusy] = useState(false);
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
      logger.error('Export reading list failed', e);
      showToast('data.exportReadingList.failed', 'error');
    }
  };

  const handleReturnToLibrary = async () => {
    setIsCsvImporting(false);
    setCsvImportComplete(false);
    setCsvImportMessage('');
    navigate('/');
  };

  /** Show a failure message on the import overlay, then dismiss it. */
  const failCsvImport = (message = 'Failed to import CSV.') => {
    setCsvImportMessage(message);
    setTimeout(() => setIsCsvImporting(false), CSV_FAILURE_DISMISS_MS);
  };

  const handleImportReadingListFile = async (file: File) => {
    setIsCsvImporting(true);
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
      const text = ev.target?.result as string;
      if (!text) {
        failCsvImport();
        return;
      }
      try {
        setCsvImportMessage('Parsing CSV...');
        await new Promise(r => setTimeout(r, 500));
        const entries = parseReadingListCSV(text);
        if (entries.length === 0) {
          failCsvImport('No reading list entries found in this file.');
          return;
        }
        const entryCount = `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`;

        setCsvImportMessage(`Importing ${entryCount} and syncing with library...`);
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

        setCsvImportMessage(`Successfully imported ${entryCount}.`);
        setCsvImportComplete(true);
      } catch (err) {
        logger.error('CSV import failed', err);
        failCsvImport();
      }
    };
    reader.readAsText(file);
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
    setOrphanScanResult('Scanning...');
    try {
      const report = await maintenanceService.scanForOrphans();
      const total = report.files + report.locations + report.tts_prep;
      if (total > 0) {
        const proceed = await confirm({
          titleKey: 'data.orphans.title',
          bodyKey: 'data.orphans.body',
          params: { files: report.files, locations: report.locations, ttsPrep: report.tts_prep },
          danger: true,
        });
        if (proceed) {
          await maintenanceService.pruneOrphans();
          setOrphanScanResult('Repair complete. Orphans removed.');
        } else {
          setOrphanScanResult('Repair cancelled.');
        }
      } else {
        setOrphanScanResult('Database is healthy. No orphans found.');
      }
    } catch (e) {
      logger.error('Repair DB failed', e);
      setOrphanScanResult('Error during repair check console.');
    } finally {
      setIsScanning(false);
    }
  };

  const handleRegenerateMetadata = async () => {
    if (!(await confirm({ titleKey: 'data.regenerate.title', bodyKey: 'data.regenerate.body', confirmKey: 'common.continue' }))) {
      return;
    }

    setIsRegenerating(true);
    setRegenerationProgress('Starting...');
    setRegenerationPercent(0);

    try {
      const { failed } = await maintenanceService.regenerateAllMetadata((current, total, message) => {
        setRegenerationProgress(message);
        setRegenerationPercent(total > 0 ? Math.round((current / total) * 100) : 0);
      });
      setRegenerationPercent(100);
      if (failed > 0) {
        // Stays up: a book that could not be regenerated needs attention.
        setRegenerationProgress(
          `Regeneration finished, but ${failed} book${failed === 1 ? '' : 's'} could not be regenerated.`,
        );
        setIsRegenerating(false);
        return;
      }
      setRegenerationProgress('Regeneration complete.');
      setTimeout(() => {
        setIsRegenerating(false);
        setRegenerationProgress(null);
      }, 3000);
    } catch (e) {
      logger.error('Regenerate metadata failed', e);
      setRegenerationProgress('Failed to regenerate metadata.');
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
      const problem = failed > 0 ? `${failed} book${failed === 1 ? '' : 's'} could not be checked.` : '';
      setCoverRescanResult([summary, problem].filter(Boolean).join(' '));
    } catch (e) {
      logger.error('Cover re-scan failed', e);
      setCoverRescanResult('Cover re-scan failed.');
    } finally {
      setIsRescanningCovers(false);
    }
  };

  const handleExportLight = async () => {
    setIsBackupBusy(true);
    try {
      setBackupStatus('Exporting metadata...');
      await backupService.createLightBackup();
      setBackupStatus('Metadata export complete.');
    } catch (error) {
      logger.error('Export light failed', error);
      setBackupStatus('Export failed.');
    } finally {
      setIsBackupBusy(false);
    }
  };

  const handleExportFull = async () => {
    setIsBackupBusy(true);
    try {
      setBackupStatus('Starting full backup...');
      const { omittedFiles } = await backupService.createFullBackup((percent, msg) => {
        setBackupStatus(`Backup: ${percent}% - ${msg} `);
      });
      // A book whose file is offloaded or unreadable is in the backup as
      // metadata only. Saying "complete" hid that until a restore.
      const outcome = omittedFiles > 0
        ? `Full backup saved, but ${omittedFiles} book file${omittedFiles === 1 ? ' was' : 's were'} not included (offloaded or missing).`
        : 'Full backup complete.';
      setBackupStatus(outcome);
    } catch (error) {
      logger.error('Export full failed', error);
      setBackupStatus('Full backup failed. Check console.');
    } finally {
      setIsBackupBusy(false);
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
    if (!(await confirm({ titleKey: 'data.restoreBackup.title', bodyKey, confirmKey: 'common.continue' }))) {
      return;
    }

    setIsBackupBusy(true); // stays set after a success: the page is about to reload
    try {
      setBackupStatus('Starting restore...');
      const newCloudLibrary = await runWithRestoreFork(() =>
        backupService.restoreBackup(file, (percent, msg) => {
          setBackupStatus(`Restore: ${percent}% - ${msg} `);
        }),
      );
      setBackupStatus(
        newCloudLibrary
          ? `Restore complete! Now syncing to a new cloud library, "${newCloudLibrary}". Reloading...`
          : 'Restore complete! Reloading...',
      );
      setTimeout(() => window.location.reload(), newCloudLibrary ? 2500 : 500);
    } catch (error) {
      logger.error('Restore failed', error);
      setBackupStatus(`Restore failed: ${error instanceof Error ? error.message : 'Unknown error'} `);
      setIsBackupBusy(false);
    }
  };

  return (
    <>
      {isCsvImporting && (
        <div className="absolute inset-0 bg-background/95 backdrop-blur-sm z-50 flex flex-col items-center justify-center p-8 text-center">
          <Loader2 className={`h-12 w-12 text-primary mb-4 ${!csvImportComplete ? 'animate-spin' : ''}`} aria-hidden="true" />
          <h3 className="text-xl font-semibold mb-2">{csvImportComplete ? 'Import Complete' : 'Importing Reading List'}</h3>
          <p className="text-muted-foreground mb-6">{csvImportMessage}</p>

          {csvImportComplete && (
            <Button size="lg" onClick={handleReturnToLibrary}>
              Return to Library
            </Button>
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
