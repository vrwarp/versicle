import React, { useState } from 'react';
import * as Y from 'yjs';
import { readSnapshot } from '@data/snapshot/YjsSnapshotService';
import { Button } from '../ui/Button';
import { createLogger } from '@lib/logger';
import { Download, RefreshCw, AlertCircle } from 'lucide-react';
import { exportGzipped } from '@lib/exportGzipped';
import { useToastStore } from '@store/useToastStore';

const logger = createLogger('DataRecoveryView');

interface DataRecoveryViewProps {
    /** The surrounding dialog already shows the title. */
    hideTitle?: boolean;
}

export const DataRecoveryView: React.FC<DataRecoveryViewProps> = ({ hideTitle = false }) => {
    const [isDownloading, setIsDownloading] = useState(false);
    const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [rawData, setRawData] = useState<Record<string, unknown> | null>(null);

    const loadData = async () => {
        setStatus('loading');
        setErrorMsg(null);
        setRawData(null);

        const tempDoc = new Y.Doc();
        try {
            // Read the persisted state through the data layer's snapshot
            // primitive (one merged update via the exclusive write gate) —
            // the storage-layout knowledge lives in exactly one module (the
            // y-idb fork).
            const update = await readSnapshot();
            if (!update) {
                setErrorMsg('No saved data was found on this device.');
                setStatus('error');
                return;
            }

            Y.applyUpdate(tempDoc, update);

            // Extract all root types (assuming maps and arrays)
            const extractedData: Record<string, unknown> = {};

            // To get all root level shared types in a Y.Doc, we can iterate over doc.share
            for (const [key, type] of tempDoc.share.entries()) {
                if (type instanceof Y.AbstractType) {
                    extractedData[key] = type.toJSON();
                }
            }

            // Also try to get known keys if doc.share doesn't iterate perfectly
            const knownKeys = ['library', 'readingState', 'preferences', 'readerUI', 'readingList', 'tts', 'devices', 'genai', 'backNavigation'];
            for (const key of knownKeys) {
                if (!extractedData[key]) {
                    extractedData[key] = tempDoc.getMap(key).toJSON();
                }
            }

            setRawData(extractedData);
            setStatus('success');
        } catch (err: unknown) {
            logger.error('Failed to load raw Yjs data for recovery', err);
            setErrorMsg('The saved data could not be read. Try Load Data again, or reload the app first.');
            setStatus('error');
        } finally {
            // Also reached when decoding/serialising throws mid-way.
            tempDoc.destroy();
        }
    };

    const handleDownload = async () => {
        if (!rawData) return;
        setIsDownloading(true);
        try {
            const jsonString = JSON.stringify(rawData);
            const filename = `versicle_raw_yjs_recovery_${new Date().toISOString().split('T')[0]}.json`;

            await exportGzipped({
                filename,
                data: jsonString,
                mimeType: 'application/json'
            });
        } catch (e) {
            logger.error('Failed to download raw data', e);
            useToastStore.getState().showToast('data.downloadRecovery.failed', 'error');
        } finally {
            setIsDownloading(false);
        }
    };

    return (
        <div className="flex flex-col h-full bg-background rounded-md border p-4 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-center">
                <div>
                    {!hideTitle && <h2 className="text-xl font-semibold">Raw Data Recovery</h2>}
                    <p className="text-sm text-muted-foreground">
                        Extract your raw synchronized data directly from the local database.
                        This can be used if the application state is corrupted.
                    </p>
                </div>
                <div className="flex flex-wrap gap-2 shrink-0">
                    <Button onClick={loadData} disabled={status === 'loading'} size="sm" variant="outline">
                        <RefreshCw className={`h-4 w-4 mr-2 ${status === 'loading' ? 'animate-spin' : ''}`} />
                        {status === 'loading' ? 'Loading...' : status === 'success' ? 'Reload Data' : 'Load Data'}
                    </Button>
                    <Button onClick={handleDownload} disabled={!rawData || isDownloading} size="sm">
                        <Download className="h-4 w-4 mr-2" />
                        {isDownloading ? 'Downloading…' : 'Download JSON'}
                    </Button>
                </div>
            </div>

            {status === 'error' && (
                <div role="alert" className="bg-destructive/10 text-destructive p-4 rounded-md flex items-center space-x-3">
                    <AlertCircle className="h-5 w-5" />
                    <div>
                        <h4 className="font-semibold">Failed to read database</h4>
                        <p className="text-sm mt-1">{errorMsg}</p>
                    </div>
                </div>
            )}

            <div className="flex-1 min-h-0 overflow-auto border rounded-md bg-muted/30 p-4">
                {status === 'idle' ? (
                    <div className="h-full flex items-center justify-center text-muted-foreground flex-col space-y-2">
                        <p>Click "Load Data" to read the local IndexedDB database.</p>
                        <p className="text-xs">This operation connects directly to the 'versicle-yjs' IndexedDB store.</p>
                    </div>
                ) : status === 'loading' ? (
                    <div className="h-full flex items-center justify-center text-muted-foreground text-sm" role="status" aria-live="polite">
                        Reading local database...
                    </div>
                ) : rawData ? (
                    <pre className="text-xs font-mono overflow-auto whitespace-pre-wrap break-words">
                        {JSON.stringify(rawData, null, 2)}
                    </pre>
                ) : null}
            </div>
        </div>
    );
};
