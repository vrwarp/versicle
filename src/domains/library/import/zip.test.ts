/**
 * Batch import via ZIP. The interesting behaviour is not the unzipping —
 * jszip does that — but the filtering, flattening, cancellation and error
 * translation around it. A cancellation that is swallowed leaves the user
 * unable to stop a large import; a directory entry treated as a book puts
 * a zero-byte "book" in the library.
 */
import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CancellationError } from '@lib/cancellable-task-runner';
import { extractEpubsFromZip, listZipEpubEntries } from './zip';

/** Builds a real ZIP File containing the given entries. */
const makeZip = async (entries: Record<string, string>): Promise<File> => {
  const zip = new JSZip();

  for (const [name, content] of Object.entries(entries)) {
    zip.file(name, content);
  }

  const blob = await zip.generateAsync({ type: 'blob' });

  return new File([blob], 'batch.zip', { type: 'application/zip' });
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('extractEpubsFromZip', () => {
  it('extracts every epub entry', async () => {
    const zip = await makeZip({ 'a.epub': 'one', 'b.epub': 'two' });
    const files = await extractEpubsFromZip(zip);

    expect(files.map((f) => f.name).sort()).toEqual(['a.epub', 'b.epub']);
  });

  it('tags extracted files with the epub mime type', async () => {
    const files = await extractEpubsFromZip(await makeZip({ 'a.epub': 'one' }));

    expect(files[0].type).toBe('application/epub+zip');
  });

  it('skips non-epub entries', async () => {
    const zip = await makeZip({ 'a.epub': 'one', 'readme.txt': 'x', 'cover.jpg': 'y' });
    const files = await extractEpubsFromZip(zip);

    expect(files.map((f) => f.name)).toEqual(['a.epub']);
  });

  describe('regression: macOS resource-fork stubs', () => {
    it('skips __MACOSX AppleDouble entries that carry the .epub suffix', async () => {
      const zip = await makeZip({ 'a.epub': 'one', '__MACOSX/._a.epub': 'stub' });
      const files = await extractEpubsFromZip(zip);

      expect(files.map((f) => f.name)).toEqual(['a.epub']);
    });

    it('skips them next to the book too, where tools other than Finder put them', async () => {
      const zip = await makeZip({ 'books/a.epub': 'one', 'books/._a.epub': 'stub', '._b.epub': 'stub' });
      const files = await extractEpubsFromZip(zip);

      expect(files.map((f) => f.name)).toEqual(['a.epub']);
    });
  });

  it('matches the extension case-insensitively', async () => {
    const files = await extractEpubsFromZip(await makeZip({ 'A.EPUB': 'one', 'b.EpUb': 'two' }));

    expect(files).toHaveLength(2);
  });

  it('does not match a name that merely contains epub', async () => {
    const files = await extractEpubsFromZip(await makeZip({ 'epub-notes.txt': 'x' }));

    expect(files).toEqual([]);
  });

  /* Nested paths flatten to basenames; collisions surface downstream. */
  it('flattens nested paths to their basename', async () => {
    const zip = await makeZip({ 'books/fiction/deep.epub': 'one' });
    const files = await extractEpubsFromZip(zip);

    expect(files[0].name).toBe('deep.epub');
  });

  it('keeps both entries when two nested paths share a basename', async () => {
    const zip = await makeZip({ 'a/dup.epub': 'one', 'b/dup.epub': 'two' });
    const files = await extractEpubsFromZip(zip);

    expect(files).toHaveLength(2);
    expect(files.every((f) => f.name === 'dup.epub')).toBe(true);
  });

  it('returns an empty list for a zip with no epubs', async () => {
    expect(await extractEpubsFromZip(await makeZip({ 'notes.txt': 'x' }))).toEqual([]);
  });

  it('handles more entries than the concurrency limit', async () => {
    const entries: Record<string, string> = {};

    for (let i = 0; i < 12; i += 1) entries[`book-${i}.epub`] = `content-${i}`;

    const files = await extractEpubsFromZip(await makeZip(entries));

    expect(files).toHaveLength(12);
  });

  it('preserves entry content', async () => {
    const files = await extractEpubsFromZip(await makeZip({ 'a.epub': 'hello world' }));

    expect(await files[0].text()).toBe('hello world');
  });

  describe('progress reporting', () => {
    it('reports progress when a callback is supplied', async () => {
      const onProgress = vi.fn();

      await extractEpubsFromZip(await makeZip({ 'a.epub': 'one' }), onProgress);

      // jsdom's FileReader may or may not emit progress events for a small
      // buffer; what must hold is that the read path still yields the file.
      expect(onProgress.mock.calls.every(([p]) => p >= 0 && p <= 100)).toBe(true);
    });

    it('produces the same result with and without a progress callback', async () => {
      const zip = await makeZip({ 'a.epub': 'one', 'b.epub': 'two' });

      const withCb = await extractEpubsFromZip(zip, vi.fn());
      const without = await extractEpubsFromZip(zip);

      expect(withCb.map((f) => f.name).sort()).toEqual(without.map((f) => f.name).sort());
    });
  });

  describe('cancellation', () => {
    it('throws CancellationError when already aborted', async () => {
      const controller = new AbortController();

      controller.abort();

      await expect(extractEpubsFromZip(await makeZip({ 'a.epub': 'one' }), undefined, controller.signal))
        .rejects.toBeInstanceOf(CancellationError);
    });

    /*
     * Cancellation must propagate as CancellationError, NOT be rewritten
     * into the generic "corrupted zip" message — the caller distinguishes
     * a user abort from a real failure.
     */
    it('does not disguise cancellation as a corrupt-zip error', async () => {
      const controller = new AbortController();

      controller.abort();

      await expect(extractEpubsFromZip(await makeZip({ 'a.epub': 'one' }), undefined, controller.signal))
        .rejects.not.toThrow('Failed to process ZIP file');
    });

    it('completes normally when the signal never aborts', async () => {
      const controller = new AbortController();
      const files = await extractEpubsFromZip(
        await makeZip({ 'a.epub': 'one' }),
        undefined,
        controller.signal,
      );

      expect(files).toHaveLength(1);
    });
  });

  describe('failure handling', () => {
    it('translates a corrupt archive into a readable error', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const notAZip = new File([new Uint8Array([1, 2, 3, 4, 5])], 'broken.zip');

      await expect(extractEpubsFromZip(notAZip)).rejects.toThrow('Failed to process ZIP file');
    });

    it('translates an empty file the same way', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(extractEpubsFromZip(new File([], 'empty.zip')))
        .rejects.toThrow('Failed to process ZIP file');
    });
  });
});

/**
 * Entries are inflated on demand so the batch importer never holds every
 * decompressed EPUB of the archive for the entire run — otherwise a 40-book
 * archive would mean 40 decompressed EPUBs resident at once.
 */
describe('regression: entries are handed off one at a time', () => {
  it('enumerates without decompressing anything', async () => {
    const zip = await makeZip({ 'a.epub': 'one', 'b.epub': 'two', 'notes.txt': 'x' });

    const entries = await listZipEpubEntries(zip);

    expect(entries.map((e) => e.name).sort()).toEqual(['a.epub', 'b.epub']);
    // Nothing is a File yet — `read()` is what inflates.
    expect(entries.every((e) => typeof e.read === 'function')).toBe(true);
  });

  it('inflates only the entry that is read', async () => {
    const zip = await makeZip({ 'a.epub': 'one', 'b.epub': 'two' });
    const entries = await listZipEpubEntries(zip);
    const first = entries.find((e) => e.name === 'a.epub')!;

    const file = await first.read();

    expect(file).toBeInstanceOf(File);
    expect(file.type).toBe('application/epub+zip');
    expect(await file.text()).toBe('one');
  });

  it('flattens nested paths on the lazy path too', async () => {
    const entries = await listZipEpubEntries(await makeZip({ 'books/deep/x.epub': 'one' }));

    expect(entries[0].name).toBe('x.epub');
    expect(await (await entries[0].read()).text()).toBe('one');
  });

  it('throws CancellationError from read() once the signal aborts', async () => {
    const controller = new AbortController();
    const entries = await listZipEpubEntries(await makeZip({ 'a.epub': 'one' }), undefined, controller.signal);

    controller.abort();

    await expect(entries[0].read()).rejects.toBeInstanceOf(CancellationError);
  });

  it('translates a corrupt archive the same way on the lazy path', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(listZipEpubEntries(new File([new Uint8Array([1, 2, 3])], 'broken.zip')))
      .rejects.toThrow('Failed to process ZIP file');
  });

  it('reads the archive once, whether or not progress is watched', async () => {
    const zip = await makeZip({ 'a.epub': 'one' });
    const readAsArrayBuffer = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer');

    try {
      const entries = await listZipEpubEntries(zip);
      await entries[0].read();
      const withoutProgress = readAsArrayBuffer.mock.calls.length;
      readAsArrayBuffer.mockClear();

      const watched = await listZipEpubEntries(zip, vi.fn());
      await watched[0].read();

      // Watching the read does NOT add a pass.
      expect(readAsArrayBuffer.mock.calls.length).toBe(withoutProgress);
    } finally {
      readAsArrayBuffer.mockRestore();
    }
  });
});

/**
 * An archive that cannot be listed from its directory is read whole, so the
 * lister keeps the FileReader read-progress path: without it the batch importer's upload bar
 * sits frozen for the entire read of a large archive (a 1.2 GB ZIP of many
 * EPUBs is seconds of nothing). Reading into an ArrayBuffer does not put a
 * second full copy of the archive in memory: jszip's `prepareContent` runs the
 * SAME FileReader for a File and then converts the ArrayBuffer with
 * `new Uint8Array(buffer)`, a view over that same buffer.
 */
describe('regression: the lazy lister reports read progress', () => {
  it('reports progress and always finishes at 100', async () => {
    const zip = await makeZip({ 'a.epub': 'one', 'b.epub': 'two' });
    const onProgress = vi.fn();

    const entries = await listZipEpubEntries(zip, onProgress);

    expect(entries.map((e) => e.name).sort()).toEqual(['a.epub', 'b.epub']);
    // jsdom's FileReader may emit no intermediate `progress` events for a
    // small buffer; the contract that the caller's byte-weighted bar needs
    // is that the read ends at this file's full share.
    expect(onProgress).toHaveBeenCalled();
    expect(onProgress.mock.calls.every(([p]) => p >= 0 && p <= 100)).toBe(true);
    expect(onProgress.mock.calls.at(-1)).toEqual([100]);
  });

  it('enumerates the same entries with and without a progress callback', async () => {
    const zip = await makeZip({ 'a/dup.epub': 'one', 'b/dup.epub': 'two', 'notes.txt': 'x' });

    const watched = await listZipEpubEntries(zip, vi.fn());
    const unwatched = await listZipEpubEntries(zip);

    expect(watched.map((e) => e.name)).toEqual(unwatched.map((e) => e.name));
    expect(await (await watched[0].read()).text()).toBe(await (await unwatched[0].read()).text());
  });

  it('still translates a corrupt archive when progress is watched', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(listZipEpubEntries(new File([new Uint8Array([1, 2, 3])], 'broken.zip'), vi.fn()))
      .rejects.toThrow('Failed to process ZIP file');
  });

  it('aborts before reading when the signal is already aborted', async () => {
    const controller = new AbortController();
    const onProgress = vi.fn();
    controller.abort();

    await expect(listZipEpubEntries(await makeZip({ 'a.epub': 'one' }), onProgress, controller.signal))
      .rejects.toBeInstanceOf(CancellationError);
    expect(onProgress).not.toHaveBeenCalled();
  });
});

describe('regression: a batch zipped by Chinese software', () => {
  it('keeps the names of books that are in GBK', async () => {
    const zip = new JSZip();
    const names: Record<string, string> = { '1.epub': 'baa3b1dfb5c4b5c6cbfe2e65707562', '2.epub': 'b5dab6fed5c22e65707562' };
    for (const name of Object.keys(names)) zip.file(name, name);
    const written = await zip.generateAsync({
      type: 'uint8array',
      encodeFileName: (name) => Uint8Array.from((names[name] ?? '').match(/../g) ?? [], (byte) => parseInt(byte, 16)) as unknown as string,
    });
    const files = await extractEpubsFromZip(new File([written as BlobPart], 'batch.zip'));
    expect(files.map((f) => f.name)).toEqual(['海边的灯塔.epub', '第二章.epub']);
    expect(await files[1].text()).toBe('2.epub');
  });
});

describe('regression: an archive is not read whole to import its books', () => {
  const filler = 'x'.repeat(400_000);

  const watchReads = (zip: File) => {
    let bytes = 0;
    const slice = zip.slice.bind(zip);
    vi.spyOn(zip, 'slice').mockImplementation((start = 0, end = zip.size, type) => {
      bytes += Math.min(end, zip.size) - start;
      return slice(start, end, type);
    });
    const whole = vi.spyOn(zip, 'arrayBuffer');
    return { bytes: () => bytes, whole };
  };

  it('reads the tail to list the entries, then one entry per book', async () => {
    const zip = await makeZip({ 'big.epub': filler, 'nested/small.epub': 'two', 'notes.txt': filler });
    const reads = watchReads(zip);

    const entries = await listZipEpubEntries(zip, vi.fn());
    expect(entries.map((e) => e.name)).toEqual(['big.epub', 'small.epub']);
    expect(reads.bytes()).toBeLessThan(70_000);

    expect(await (await entries[1].read()).text()).toBe('two');
    expect(reads.bytes()).toBeLessThan(71_000);
    expect(reads.whole).not.toHaveBeenCalled();
    expect(await (await entries[0].read()).text()).toBe(filler);
  });

  it('inflates a compressed entry', async () => {
    const zip = new JSZip();
    zip.file('a.epub', filler, { compression: 'DEFLATE' });
    const file = new File([await zip.generateAsync({ type: 'blob' })], 'batch.zip');

    const [entry] = await listZipEpubEntries(file);

    expect(await (await entry.read()).text()).toBe(filler);
  });

  it('leaves an archive with an encrypted entry to jszip, which refuses it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bytes = new Uint8Array(await (await makeZip({ 'a.epub': 'one' })).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const directory = view.getUint32(bytes.length - 22 + 16, true);
    view.setUint16(directory + 8, view.getUint16(directory + 8, true) | 1, true);

    await expect(listZipEpubEntries(new File([bytes], 'locked.zip'))).rejects.toThrow('Failed to process ZIP file');
  });
});

/**
 * Which archives are listed from their directory, and which are left to jszip.
 * Taking one the lister cannot read loses books or imports broken ones; leaving
 * it an ordinary one puts the whole archive in memory again.
 */
describe('listZipEpubEntries — by its directory, or read whole', () => {
  type Compression = 'STORE' | 'DEFLATE';

  const pack = async (entries: [name: string, content: string, compression?: Compression][]) => {
    const zip = new JSZip();
    for (const [name, content, compression = 'STORE'] of entries) zip.file(name, content, { compression });
    return new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' }));
  };

  /** The archive with the directory record of `name` changed by `edit`. */
  const edited = (bytes: Uint8Array, name: string, edit: (record: DataView) => void): Uint8Array => {
    const copy = bytes.slice();
    const view = new DataView(copy.buffer);
    let at = view.getUint32(copy.length - 22 + 16, true);
    while (view.getUint32(at, true) === 0x02014b50) {
      const nameLength = view.getUint16(at + 28, true);
      if (new TextDecoder().decode(copy.subarray(at + 46, at + 46 + nameLength)) === name) {
        edit(new DataView(copy.buffer, at));
        return copy;
      }
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    throw new Error(`No directory record for ${name}`);
  };

  const asFile = (bytes: Uint8Array) => new File([bytes as BlobPart], 'batch.zip');

  /** An archive with one path twice, as the directory lister does not take: jszip keeps the later one. */
  const repeatedPath = async () => {
    const bytes = await pack([['a.epub', 'first'], ['b.epub', 'second'], ['notes.txt', 'x']]);
    // The name stands before the content and again in the directory; the content has no `b.epub` in it.
    const latin = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('').replaceAll('b.epub', 'a.epub');
    return asFile(Uint8Array.from(latin, (character) => character.charCodeAt(0)));
  };

  const listed = async (file: File) => {
    const read = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer');
    const entries = await listZipEpubEntries(file);
    const whole = read.mock.calls.some(([blob]) => blob === file);
    read.mockRestore();
    return { whole, names: entries.map((entry) => entry.name), entries };
  };

  it('lists stored and compressed books without reading the archive', async () => {
    const archives: [string, string, Compression?][][] = [
      [['a.epub', 'one'], ['b.epub', 'two']],
      [['a.epub', 'one', 'DEFLATE'], ['b.epub', 'two', 'DEFLATE']],
      [['a.epub', 'one'], ['b.epub', 'two', 'DEFLATE']],
    ];
    for (const entries of archives) {
      const { whole, names } = await listed(asFile(await pack(entries)));
      expect(whole).toBe(false);
      expect(names).toEqual(['a.epub', 'b.epub']);
    }
  });

  it('reads the archive whole where the platform cannot inflate, but only when a book needs it', async () => {
    vi.stubGlobal('DecompressionStream', class {
      constructor() {
        throw new TypeError('Unsupported compression format');
      }
    });
    try {
      const mixed = await listed(asFile(await pack([['a.epub', 'one'], ['b.epub', 'two', 'DEFLATE']])));
      expect(mixed.whole).toBe(true);
      expect(await (await mixed.entries[1].read()).text()).toBe('two');

      const stored = await listed(asFile(await pack([['a.epub', 'one'], ['notes.txt', 'x', 'DEFLATE']])));
      expect(stored.whole).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('takes one book, and nothing but books, from an archive that repeats a path', async () => {
    const { whole, names, entries } = await listed(await repeatedPath());

    expect(whole).toBe(true);
    expect(names).toEqual(['a.epub']);
    const book = await entries[0].read();
    expect(await book.text()).toBe('second');
    expect(book.type).toBe('application/epub+zip');
  });

  it('does not take a folder named like a book for one', async () => {
    const bytes = await pack([['a.epub', 'one'], ['Shelf.epub', '']]);
    const file = asFile(edited(bytes, 'Shelf.epub', (record) => record.setUint32(38, 1 << 4, true)));

    expect((await listed(file)).names).toEqual(['a.epub']);
  });

  it('refuses a compression method neither reader knows', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bytes = await pack([['a.epub', 'one'], ['b.epub', 'two']]);
    const file = asFile(edited(bytes, 'b.epub', (record) => record.setUint16(10, 12, true)));

    await expect(listZipEpubEntries(file)).rejects.toThrow('Failed to process ZIP file');
  });

  it('cancels the read of a book from an archive that was read whole', async () => {
    const controller = new AbortController();
    const [entry] = await listZipEpubEntries(await repeatedPath(), undefined, controller.signal);
    controller.abort();

    await expect(entry.read()).rejects.toThrow(new CancellationError('ZIP extraction cancelled'));
  });

  describe('a book shorter than its directory says', () => {
    const cutShort = async () =>
      asFile(edited(await pack([['a.epub', 'one'], ['b.epub', 'two']]), 'b.epub', (record) => record.setUint32(24, 999, true)));

    it('is reported by name, and leaves the others readable', async () => {
      const entries = await listZipEpubEntries(await cutShort());

      expect(await (await entries[0].read()).text()).toBe('one');
      await expect(entries[1].read()).rejects.toThrow('"b.epub" is damaged inside the ZIP file.');
    });

    it('fails the eager extraction with the readable error', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(extractEpubsFromZip(await cutShort()))
        .rejects.toThrow('Failed to process ZIP file. It might be corrupted or not a valid ZIP.');
    });
  });

  describe('read progress of an archive that is read whole', () => {
    type Step = Partial<ProgressEvent>;

    /** FileReader with the progress events a large file has; jsdom sends none worth checking. */
    const stubReader = (steps: Step[], outcome: 'load' | 'error' | 'empty') => {
      const Real = FileReader;
      vi.stubGlobal('FileReader', class {
        onload?: (event: unknown) => void;
        onerror?: () => void;
        onprogress?: (event: Step) => void;
        error = new Error('The disk went away');
        readAsArrayBuffer(blob: Blob) {
          const real = new Real();
          real.onload = () => {
            if (!this.onprogress) return this.onload?.({ target: real });
            steps.forEach((step) => this.onprogress?.(step));
            if (outcome === 'error') this.onerror?.();
            else this.onload?.({ target: outcome === 'empty' ? { result: null } : real });
          };
          real.readAsArrayBuffer(blob);
        }
      });
    };

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('is a percentage of the archive, never above 100, and ends there', async () => {
      const file = await repeatedPath();
      stubReader([
        { lengthComputable: true, loaded: 1, total: 4 },
        { lengthComputable: false, loaded: 3, total: 4 },
        { lengthComputable: true, loaded: 0, total: 0 },
        { lengthComputable: true, loaded: 5, total: 4 },
      ], 'load');
      const onProgress = vi.fn();

      await listZipEpubEntries(file, onProgress);

      expect(onProgress.mock.calls).toEqual([[25], [100], [100]]);
    });

    it('turns a read that fails, or brings nothing, into the readable error', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const file = await repeatedPath();

      for (const outcome of ['error', 'empty'] as const) {
        stubReader([], outcome);
        const onProgress = vi.fn();
        await expect(listZipEpubEntries(file, onProgress)).rejects.toThrow('Failed to process ZIP file');
        expect(onProgress).not.toHaveBeenCalled();
      }
    });
  });

  it('counts the eager extraction by books', async () => {
    const onProgress = vi.fn();

    await extractEpubsFromZip(asFile(await pack([['a.epub', 'one'], ['b.epub', 'two']])), onProgress);

    expect(onProgress.mock.calls).toEqual([[50], [100]]);
  });

  it('stops the eager extraction between books, and after the last', async () => {
    const file = asFile(await pack([['a.epub', 'one'], ['b.epub', 'two']]));

    for (const stopAt of [50, 100]) {
      const controller = new AbortController();
      const onProgress = vi.fn((percent: number) => {
        if (percent === stopAt) controller.abort();
      });
      await expect(extractEpubsFromZip(file, onProgress, controller.signal)).rejects.toBeInstanceOf(CancellationError);
      expect(onProgress).toHaveBeenLastCalledWith(stopAt);
    }
  });
});
