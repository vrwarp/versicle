/**
 * gzip helpers over the platform Compression Streams API (no library cost).
 */

/** Drain bytes through a (de)compression stream into a Blob. */
async function pipeBytes(
  input: Uint8Array<ArrayBuffer>,
  transform: ReadableWritablePair<Uint8Array, BufferSource>,
  type: string,
): Promise<Blob> {
  const reader = new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(input);
      controller.close();
    },
  })
    .pipeThrough(transform)
    .getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return new Blob(chunks as BlobPart[], { type });
}

/** gzip a string; null where the platform cannot (pre-16.4 Safari). */
export async function gzipString(text: string): Promise<Blob | null> {
  if (typeof CompressionStream === 'undefined' || typeof ReadableStream === 'undefined') return null;
  return pipeBytes(new TextEncoder().encode(text), new CompressionStream('gzip'), 'application/gzip');
}

/**
 * Read a text file that may be gzipped. Decided by the gzip magic bytes, not
 * the name: browsers and file managers rename downloads, and some unpack a
 * `.gz` while keeping its name.
 */
export async function readMaybeGzippedText(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes);

  if (typeof DecompressionStream === 'undefined' || typeof ReadableStream === 'undefined') {
    throw new Error('This browser cannot open .gz files. Unpack the file and try again.');
  }
  let unpacked: Blob;
  try {
    unpacked = await pipeBytes(bytes, new DecompressionStream('gzip'), 'text/plain');
  } catch (cause) {
    throw new Error('The .gz file is damaged or incomplete.', { cause });
  }
  return new TextDecoder().decode(await unpacked.arrayBuffer());
}
