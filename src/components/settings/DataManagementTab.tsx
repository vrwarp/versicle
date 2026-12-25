import React, { useRef } from 'react';
import { Button } from '../ui/Button';
import { Loader2 } from 'lucide-react';
import { Progress } from '../ui/Progress';
import { formatNumber } from '@kernel/locale/format';
import { StorageUsageSummary } from './StorageUsageSummary';

export interface DataManagementTabProps {
    // Reading List
    readingListCount: number;
    onViewReadingList: () => void;
    onExportReadingList: () => void;
    onImportReadingList: (file: File) => void;
    // Backup
    backupStatus: string | null;
    /** An export or a restore is running: its buttons wait and the status shows it is working. */
    isBackupBusy?: boolean;
    /** The last export or restore failed, and `backupStatus` says why. */
    backupFailed?: boolean;
    onExportFull: () => void;
    onExportLight: () => void;
    onRestoreBackup: (file: File) => void;
    // Maintenance
    isScanning: boolean;
    orphanScanResult: string | null;
    onRepairDB: () => void;
    isRegenerating: boolean;
    regenerationProgress: string | null;
    regenerationPercent: number;
    onRegenerateMetadata: () => void;
    /** Re-run cover finding for local books that have none (hardening plan §5). */
    onRescanCovers?: () => void;
    isRescanningCovers?: boolean;
    coverRescanResult?: string | null;
    // Danger Zone
    onClearAllData: () => void;
    isClearing?: boolean;
}

export const DataManagementTab: React.FC<DataManagementTabProps> = ({
    readingListCount,
    onViewReadingList,
    onExportReadingList,
    onImportReadingList,
    backupStatus,
    isBackupBusy = false,
    backupFailed = false,
    onExportFull,
    onExportLight,
    onRestoreBackup,
    isScanning,
    orphanScanResult,
    onRepairDB,
    isRegenerating,
    regenerationProgress,
    regenerationPercent,
    onRegenerateMetadata,
    onRescanCovers,
    isRescanningCovers = false,
    coverRescanResult = null,
    onClearAllData,
    isClearing = false
}) => {
    const csvInputRef = useRef<HTMLInputElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const handleCsvChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            onImportReadingList(file);
        }
        e.target.value = '';
    };

    const handleBackupChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            onRestoreBackup(file);
        }
        e.target.value = '';
    };

    return (
        <div className="space-y-6">
            {/* Reading List Section */}
            <div className="space-y-4">
                <h3 className="text-lg font-medium">Reading List & Sync</h3>
                <p className="text-sm text-muted-foreground">
                    Your reading history, kept separately from your book files. Exports to and imports from CSV files that Goodreads can also use.
                </p>
                <div className="p-3 bg-muted/50 rounded-md flex items-center justify-between mb-2">
                    <span className="text-sm font-medium">Entries in Reading List</span>
                    <span className="text-sm">{formatNumber(readingListCount)}</span>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                    <Button onClick={onViewReadingList} variant="default" className="flex-1">
                        View List
                    </Button>
                    <Button onClick={onExportReadingList} variant="outline" className="flex-1">
                        Export to CSV
                    </Button>
                    <Button onClick={() => csvInputRef.current?.click()} variant="outline" className="flex-1">
                        Import CSV
                    </Button>
                    <input
                        type="file"
                        ref={csvInputRef}
                        className="hidden"
                        accept=".csv,text/csv,text/comma-separated-values"
                        onChange={handleCsvChange}
                        data-testid="reading-list-csv-input"
                        aria-label="Import reading list CSV"
                    />
                </div>
            </div>

            {/* Backup & Restore Section */}
            <div className="border-t pt-4 space-y-4">
                <h3 className="text-lg font-medium">Backup & Restore</h3>
                <p className="text-sm text-muted-foreground">
                    Export your library and settings to a file, or restore from a previous backup.
                    The full export includes your book files. The quick export is much smaller and leaves them out.
                </p>
                <div className="flex flex-col gap-2">
                    <div className="flex flex-col sm:flex-row gap-2">
                        <Button onClick={onExportFull} variant="outline" disabled={isBackupBusy} className="flex-1">
                            Full ZIP Export
                        </Button>
                        <Button onClick={onExportLight} variant="outline" disabled={isBackupBusy} className="flex-1">
                            Quick JSON Export
                        </Button>
                    </div>
                    <Button onClick={() => fileInputRef.current?.click()} variant="default" disabled={isBackupBusy} className="w-full">
                        Restore Backup
                    </Button>
                    <input
                        type="file"
                        ref={fileInputRef}
                        className="hidden"
                        accept=".zip,.json,.gz,.vbackup,application/gzip"
                        onChange={handleBackupChange}
                        data-testid="backup-file-input"
                        aria-label="Restore backup file"
                    />
                    {/* Always mounted, so the outcome is announced. The percentage
                        ticks are for the eye only: read aloud they never stop. */}
                    <div role="status" className="text-sm font-medium break-words min-w-0">
                        {isBackupBusy ? (
                            <>
                                <span className="sr-only">Working on your backup...</span>
                                <p className="flex items-center gap-2" aria-hidden="true">
                                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                    <span className="min-w-0 break-words">{backupStatus}</span>
                                </p>
                            </>
                        ) : backupStatus && (
                            <p className={backupFailed ? 'text-destructive' : undefined}>{backupStatus}</p>
                        )}
                    </div>
                </div>
            </div>

            {/* Maintenance Section */}
            <div className="border-t pt-4 space-y-4">
                <h3 className="text-lg font-medium">Maintenance</h3>
                <p className="text-sm text-muted-foreground">
                    Tools to keep the database healthy.
                </p>
                <StorageUsageSummary refreshKey={`${isScanning}-${isRegenerating}-${isRescanningCovers}`} />
                <div className="flex flex-col gap-2">
                    <div className="flex flex-col">
                        <Button onClick={onRepairDB} variant="outline" disabled={isScanning} className="gap-2">
                            {isScanning && (
                                <>
                                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                    <span className="sr-only" aria-live="polite">Scanning...</span>
                                </>
                            )}
                            <span aria-hidden={isScanning}>{isScanning ? "Scanning..." : "Check & Repair Database"}</span>
                        </Button>
                        <div role="status">
                            {orphanScanResult && (
                                <p className="mt-1 text-sm text-muted-foreground">{orphanScanResult}</p>
                            )}
                        </div>
                    </div>
                    <div className="flex flex-col">
                        <Button onClick={onRegenerateMetadata} variant="outline" disabled={isRegenerating} className="gap-2">
                            {isRegenerating && (
                                <span className="sr-only" aria-live="polite">Regenerating...</span>
                            )}
                            <span aria-hidden={isRegenerating}>{isRegenerating ? "Regenerating..." : "Regenerate All Metadata"}</span>
                        </Button>
                        {isRegenerating && (
                            <div className="w-full flex flex-col items-center space-y-1 mt-2">
                                <p className="max-w-full text-xs text-center text-muted-foreground break-words">{regenerationProgress}</p>
                                <Progress value={regenerationPercent} className="w-full" aria-label="Regeneration progress" />
                            </div>
                        )}
                        <div role="status">
                            {regenerationProgress && !isRegenerating && (
                                <p className="mt-1 text-sm text-muted-foreground">{regenerationProgress}</p>
                            )}
                        </div>
                    </div>
                    <div className="flex flex-col">
                        {onRescanCovers && (
                            <Button
                                onClick={onRescanCovers}
                                variant="outline"
                                disabled={isRescanningCovers}
                                className="gap-2"
                                data-testid="rescan-covers-button"
                            >
                                {isRescanningCovers && (
                                    <>
                                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                        <span className="sr-only" aria-live="polite">Scanning covers...</span>
                                    </>
                                )}
                                <span aria-hidden={isRescanningCovers}>{isRescanningCovers ? "Scanning covers..." : "Re-scan Missing Covers"}</span>
                            </Button>
                        )}
                        <div role="status">
                            {coverRescanResult && (
                                <p className="mt-1 text-sm text-muted-foreground" data-testid="rescan-covers-result">{coverRescanResult}</p>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* Danger Zone */}
            <div className="border-t pt-4 space-y-4">
                <h3 className="text-lg font-medium text-destructive">Danger Zone</h3>
                <p id="clear-all-data-desc" className="text-sm text-muted-foreground">
                    Removes every book, note and setting from this device. Export a backup first if you may want them again.
                </p>
                <Button variant="destructive" aria-describedby="clear-all-data-desc" onClick={onClearAllData} disabled={isClearing || isBackupBusy} className="gap-2">
                    {isClearing && (
                        <>
                            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                            <span className="sr-only" aria-live="polite">Clearing...</span>
                        </>
                    )}
                    <span aria-hidden={isClearing}>{isClearing ? "Clearing..." : "Clear All Data"}</span>
                </Button>
            </div>
        </div>
    );
};
