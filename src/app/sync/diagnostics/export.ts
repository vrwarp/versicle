/**
 * Export the sync diagnostics report as a gzip-compressed JSON file
 * (`.json.gz`), via the shared exportGzipped path: the native share sheet on
 * Android/iOS, a browser download on the web. Falls back to plain `.json`
 * where the platform has no CompressionStream (pre-16.4 Safari).
 */
import { getDeviceId } from '@lib/device-id';
import type { GzippedExportResult } from '@lib/exportGzipped';
import { collectSyncDiagnostics } from './collect';

export async function exportSyncDiagnostics(): Promise<GzippedExportResult> {
  const report = await collectSyncDiagnostics();
  const env = report.environment as { platform?: string } | undefined;
  const stamp = new Date(report.generatedAt).toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const base = `versicle-sync-${env?.platform ?? 'unknown'}-${getDeviceId().replace(/^device-/, '').slice(0, 8)}-${stamp}`;

  const { exportGzipped } = await import('@lib/exportGzipped');
  return exportGzipped({ filename: `${base}.json`, data: JSON.stringify(report), mimeType: 'application/json' });
}
