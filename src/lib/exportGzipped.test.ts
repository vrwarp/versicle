import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { gunzipSync, strFromU8 } from 'fflate';

const exportFile = vi.hoisted(() => vi.fn());
vi.mock('./export', () => ({ exportFile }));

import { exportGzipped } from './exportGzipped';

describe('exportGzipped', () => {
  const data = 'line\n'.repeat(500);

  beforeEach(() => exportFile.mockClear());
  afterEach(() => vi.unstubAllGlobals());

  it('exports <filename>.gz and reports the sizes', async () => {
    const result = await exportGzipped({ filename: 'log.txt', data, mimeType: 'text/plain' });

    const call = exportFile.mock.calls[0][0] as { filename: string; data: Blob; mimeType: string };
    expect(call).toMatchObject({ filename: 'log.txt.gz', mimeType: 'application/gzip' });
    expect(strFromU8(gunzipSync(new Uint8Array(await call.data.arrayBuffer())))).toBe(data);
    expect(result).toEqual({ filename: 'log.txt.gz', rawBytes: 2500, exportedBytes: call.data.size, compressed: true });
    expect(result.exportedBytes).toBeLessThan(result.rawBytes);
  });

  it('exports the plain file where the platform cannot gzip', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    const result = await exportGzipped({ filename: 'log.txt', data, mimeType: 'text/plain' });

    expect(exportFile).toHaveBeenCalledExactlyOnceWith({ filename: 'log.txt', data, mimeType: 'text/plain' });
    expect(result).toEqual({ filename: 'log.txt', rawBytes: 2500, exportedBytes: 2500, compressed: false });
  });
});
