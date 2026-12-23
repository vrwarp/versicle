import { exportFile } from './export';
import { gzipString } from './gzip';

export interface GzippedExportResult {
  filename: string;
  rawBytes: number;
  exportedBytes: number;
  compressed: boolean;
}

/**
 * Export text as `<filename>.gz` through the shared exportFile path, falling
 * back to the plain file where the platform cannot gzip.
 */
export async function exportGzipped(
  { filename, data, mimeType }: { filename: string; data: string; mimeType: string },
): Promise<GzippedExportResult> {
  const rawBytes = new Blob([data]).size;
  const gz = await gzipString(data).catch(() => null);
  if (gz) {
    const gzFilename = `${filename}.gz`;
    await exportFile({ filename: gzFilename, data: gz, mimeType: 'application/gzip' });
    return { filename: gzFilename, rawBytes, exportedBytes: gz.size, compressed: true };
  }
  await exportFile({ filename, data, mimeType });
  return { filename, rawBytes, exportedBytes: rawBytes, compressed: false };
}
