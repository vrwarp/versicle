import { describe, it, expect, vi, afterEach } from 'vitest';
import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate';
import { gzipString, readMaybeGzippedText } from './gzip';

afterEach(() => vi.unstubAllGlobals());

const TEXT = 'é漢😀 hello hello hello';
const gzFile = (bytes: Uint8Array) => new Blob([bytes as BlobPart]);

describe('gzipString', () => {
  it('round-trips and tags the blob as gzip', async () => {
    const gz = await gzipString(TEXT);
    expect(gz!.type).toBe('application/gzip');
    expect(strFromU8(gunzipSync(new Uint8Array(await gz!.arrayBuffer())))).toBe(TEXT);
  });

  it('yields null (never throws) where CompressionStream or ReadableStream is missing', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    await expect(gzipString('x')).resolves.toBeNull();
    vi.unstubAllGlobals();

    vi.stubGlobal('ReadableStream', undefined);
    await expect(gzipString('x')).resolves.toBeNull();
  });
});

describe('readMaybeGzippedText', () => {
  it('unpacks gzipped text', async () => {
    await expect(readMaybeGzippedText(gzFile(gzipSync(strToU8(TEXT))))).resolves.toBe(TEXT);
  });

  it('returns plain and empty text unchanged', async () => {
    await expect(readMaybeGzippedText(new Blob([TEXT]))).resolves.toBe(TEXT);
    await expect(readMaybeGzippedText(new Blob([]))).resolves.toBe('');
  });

  it('rejects a truncated gzip file with a readable message', async () => {
    const bytes = gzipSync(strToU8(TEXT));
    await expect(readMaybeGzippedText(gzFile(bytes.slice(0, bytes.length - 10)))).rejects.toThrow('damaged or incomplete');
  });

  it('says so where the platform cannot gunzip, but still reads plain text', async () => {
    vi.stubGlobal('DecompressionStream', undefined);
    await expect(readMaybeGzippedText(gzFile(gzipSync(strToU8(TEXT))))).rejects.toThrow('cannot open .gz files');
    await expect(readMaybeGzippedText(new Blob([TEXT]))).resolves.toBe(TEXT);
  });
});
