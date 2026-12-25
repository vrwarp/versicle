import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseCloudProvider } from './BaseCloudProvider';
import { FakeAudioSink } from '../engine/FakeAudioSink';
import type { TTSCache } from '../TTSCache';
import type { TTSOptions, SpeechSegment } from './types';

// Injected fakes instead of module mocks (vi.mock is banned in providers/):
// the sink and cache go in through the BaseCloudProvider constructor.
const mockGet = vi.fn();
const mockPut = vi.fn();
const mockDelete = vi.fn().mockResolvedValue(undefined);
const mockGenerateKey = vi.fn((text) => Promise.resolve(`key-${text}`));
const spyCache = { get: mockGet, put: mockPut, delete: mockDelete, generateKey: mockGenerateKey } as unknown as TTSCache;

// Concrete implementation of BaseCloudProvider for testing
class TestProvider extends BaseCloudProvider {
  id = 'test-provider';

  // Expose protected method for testing
  public async getOrFetchPublic(text: string, options: TTSOptions): Promise<SpeechSegment> {
      return this.getOrFetch(text, options);
  }

  init = vi.fn().mockResolvedValue(undefined);

  // Use a separate mock property to track calls
  public fetchAudioDataMock = vi.fn();

  protected async fetchAudioData(text: string, options: TTSOptions): Promise<SpeechSegment> {
      const result = this.fetchAudioDataMock(text, options);
      return result;
  }

  // Expose registry for verification
  get requestRegistrySize() {
      return this.requestRegistry.size;
  }
}

describe('BaseCloudProvider Request Registry', () => {
  let provider: TestProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new TestProvider(new FakeAudioSink(), spyCache);
  });

  afterEach(() => {
      vi.clearAllMocks();
  });

  describe('regression: a failed cache write does not discard the synthesized audio', () => {
    it('returns the audio when storage is full', async () => {
      const result: SpeechSegment = { audio: new Blob(['audio'], { type: 'audio/mp3' }) };
      provider.fetchAudioDataMock.mockResolvedValue(result);
      mockGet.mockResolvedValue(undefined);
      mockPut.mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(provider.getOrFetchPublic('paid for', { voiceId: 'v1', speed: 1 })).resolves.toBe(result);

      expect(provider.fetchAudioDataMock).toHaveBeenCalledTimes(1);
      expect(provider.requestRegistrySize).toBe(0);
      warn.mockRestore();
    });
  });

  it('should deduplicate concurrent requests for the same text', async () => {
    const text = 'concurrent test';
    const options: TTSOptions = { voiceId: 'v1', speed: 1.0 };
    const mockAudioBlob = new Blob(['audio'], { type: 'audio/mp3' });
    const mockResult: SpeechSegment = { audio: mockAudioBlob };

    // Setup fetch to take some time
    let resolveFetch: (value: SpeechSegment) => void;
    const fetchPromise = new Promise<SpeechSegment>((resolve) => {
      resolveFetch = resolve;
    });

    // Configure the mock on the provider
    provider.fetchAudioDataMock.mockReturnValue(fetchPromise);
    mockGet.mockResolvedValue(undefined); // Cache miss

    // Initiate two concurrent requests
    const p1 = provider.getOrFetchPublic(text, options);
    const p2 = provider.getOrFetchPublic(text, options);

    // Yield to event loop to allow async generatorKey and cache.get to complete
    await new Promise(resolve => setTimeout(resolve, 0));

    // Verify only one fetch was initiated
    expect(provider.fetchAudioDataMock).toHaveBeenCalledTimes(1);

    // Verify registry has 1 entry
    expect(provider.requestRegistrySize).toBe(1);

    // Resolve the fetch
    resolveFetch!(mockResult);

    const [r1, r2] = await Promise.all([p1, p2]);

    // Both requests should return the same result
    expect(r1).toBe(mockResult);
    expect(r2).toBe(mockResult);

    // Registry should be empty after resolution
    expect(provider.requestRegistrySize).toBe(0);

    // Cache should be updated
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  it('should cleanup registry even if fetch fails', async () => {
      const text = 'fail test';
      const options: TTSOptions = { voiceId: 'v1', speed: 1.0 };

      mockGet.mockResolvedValue(undefined);

      const error = new Error('Network error');
      provider.fetchAudioDataMock.mockRejectedValue(error);

      try {
          const p = provider.getOrFetchPublic(text, options);
          // Attach no-op catch to prevent unhandled rejection warning during timeout
          p.catch(() => {});

          await new Promise(resolve => setTimeout(resolve, 0));
          await p;
      } catch (e) {
          expect(e).toBe(error);
      }

      // Registry should be empty
      expect(provider.requestRegistrySize).toBe(0);

      // Cache put should not have been called
      expect(mockPut).not.toHaveBeenCalled();
  });

  it('should return cached result if available and not fetch', async () => {
      const text = 'cached test';
      const options: TTSOptions = { voiceId: 'v1', speed: 1.0 };

      mockGet.mockResolvedValue({ audio: new ArrayBuffer(0), alignment: [] });

      const p = provider.getOrFetchPublic(text, options);
      await new Promise(resolve => setTimeout(resolve, 0));
      await p;

      expect(provider.fetchAudioDataMock).not.toHaveBeenCalled();
      expect(provider.requestRegistrySize).toBe(0);
  });
});

describe('regression: speed policy — speed-independent cache, rate at the sink', () => {
  let provider: TestProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new TestProvider(new FakeAudioSink(), spyCache);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('generates the cache key without the playback speed', async () => {
    mockGet.mockResolvedValue({ audio: new ArrayBuffer(0), alignment: [] });

    await provider.getOrFetchPublic('same text', { voiceId: 'v1', speed: 1.0 });
    await provider.getOrFetchPublic('same text', { voiceId: 'v1', speed: 2.0 });

    // The key is derived from text + voice only — never the speed.
    expect(mockGenerateKey).toHaveBeenNthCalledWith(1, 'same text', 'v1');
    expect(mockGenerateKey).toHaveBeenNthCalledWith(2, 'same text', 'v1');
    // Same text + voice at different speeds resolves to the same cache entry.
    expect(mockGet.mock.calls[0][0]).toBe(mockGet.mock.calls[1][0]);
  });

  it('deduplicates concurrent requests for the same text across different speeds', async () => {
    mockGet.mockResolvedValue(undefined); // Cache miss
    const mockResult: SpeechSegment = { audio: new Blob(["audio"], { type: "audio/mp3" }) };
    provider.fetchAudioDataMock.mockResolvedValue(mockResult);

    const [r1, r2] = await Promise.all([
      provider.getOrFetchPublic('dedupe across speeds', { voiceId: 'v1', speed: 1.0 }),
      provider.getOrFetchPublic('dedupe across speeds', { voiceId: 'v1', speed: 1.5 }),
    ]);

    expect(provider.fetchAudioDataMock).toHaveBeenCalledTimes(1);
    expect(r1).toBe(mockResult);
    expect(r2).toBe(mockResult);
  });

  it('applies the playback rate at the sink AFTER the source is loaded', async () => {
    mockGet.mockResolvedValue({ audio: new ArrayBuffer(4) });

    const sink = new FakeAudioSink();
    const order: string[] = [];
    const origPlayBlob = sink.playBlob.bind(sink);
    sink.playBlob = async (blob: Blob) => { order.push('playBlob'); return origPlayBlob(blob); };
    const origSetRate = sink.setRate.bind(sink);
    sink.setRate = (rate: number) => { order.push(`setRate:${rate}`); origSetRate(rate); };

    const sinkProvider = new TestProvider(sink, spyCache);
    await sinkProvider.play('rated text', { voiceId: 'v1', speed: 1.5 });

    // Synthesis is always 1.0; the user's speed reaches the sink as a playback rate,
    // applied after src assignment so the media load algorithm cannot reset it.
    expect(order).toEqual(['playBlob', 'setRate:1.5']);
    expect(sink.rate).toBe(1.5);
  });
});

describe('regression: cached alignment survives the cache-read path', () => {
  let provider: TestProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new TestProvider(new FakeAudioSink(), spyCache);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('surfaces alignment from the cached row', async () => {
    const timepoints = [{ timeSeconds: 0.25, charIndex: 5, type: 'word' }];
    mockGet.mockResolvedValue({ audio: new ArrayBuffer(4), alignment: timepoints });

    const result = await provider.getOrFetchPublic('aligned text', { voiceId: 'v1', speed: 1.0 });
    expect(result.alignment).toEqual(timepoints);
    expect(provider.fetchAudioDataMock).not.toHaveBeenCalled();
  });
});

describe('regression: a 200 answer that is not audio is never cached', () => {
  const options: TTSOptions = { voiceId: 'v1', speed: 1.0 };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockResolvedValue(undefined);
  });

  it.each([
    ['an empty body', new Blob([], { type: 'audio/mpeg' }), 'No audio returned from provider'],
    ['a JSON error', new Blob(['{"error":"busy"}'], { type: 'application/json' }), 'Provider returned application/json instead of audio'],
    ['an HTML page', new Blob(['<html>'], { type: 'text/html; charset=utf-8' }), 'instead of audio'],
  ])('rejects %s before the cache write', async (_name, audio, message) => {
    const sink = new FakeAudioSink();
    const provider = new TestProvider(sink, spyCache);
    provider.fetchAudioDataMock.mockResolvedValue({ audio });

    await expect(provider.play('text', options)).rejects.toThrow(message);

    expect(mockPut).not.toHaveBeenCalled();
    expect(sink.playedBlobs).toEqual([]);
  });

  it('drops a cached clip the browser cannot decode, and only then', async () => {
    mockGet.mockResolvedValue({ audio: new ArrayBuffer(4) });
    const sink = new FakeAudioSink();
    const provider = new TestProvider(sink, spyCache);

    sink.playBlob = () => Promise.reject(new DOMException('not allowed', 'NotAllowedError'));
    await expect(provider.play('text', options)).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(mockDelete).not.toHaveBeenCalled();

    sink.playBlob = () => Promise.reject(new DOMException('no supported source', 'NotSupportedError'));
    await expect(provider.play('text', options)).rejects.toMatchObject({ name: 'NotSupportedError' });
    expect(mockDelete).toHaveBeenCalledExactlyOnceWith('key-text');
  });
});

describe('regression: one signal per failure, even from a real media element', () => {
  const options: TTSOptions = { voiceId: 'v1', speed: 1.0 };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockResolvedValue({ audio: new ArrayBuffer(4) });
  });

  it("the element's 'error' for a clip that never started is not reported again", async () => {
    const sink = new FakeAudioSink();
    const provider = new TestProvider(sink, spyCache);
    const errors: unknown[] = [];
    provider.on((event) => { if (event.type === 'error') errors.push(event.error); });
    // A media element rejects play() and fires 'error', in either order.
    sink.playBlob = () => {
      sink.fireError();
      return Promise.reject(new DOMException('no supported source', 'NotSupportedError'));
    };

    await expect(provider.play('text', options)).rejects.toMatchObject({ name: 'NotSupportedError' });
    sink.fireError();

    expect(errors).toEqual([]);
  });

  it('an error after the clip started is still reported', async () => {
    const sink = new FakeAudioSink();
    const provider = new TestProvider(sink, spyCache);
    const errors: unknown[] = [];
    provider.on((event) => { if (event.type === 'error') errors.push(event.error); });

    await provider.play('text', options);
    sink.fireError();

    expect(errors).toEqual([{ message: 'Media playback error' }]);
  });
});

describe('regression: a clip does not start after stop()', () => {
  it('stop() during the cache read interrupts the play', async () => {
    vi.clearAllMocks();
    let answer: (row: { audio: ArrayBuffer }) => void = () => {};
    mockGet.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const sink = new FakeAudioSink();
    const provider = new TestProvider(sink, spyCache);

    const play = provider.play('text', { voiceId: 'v1', speed: 1.0 });
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalled());
    provider.stop();
    answer({ audio: new ArrayBuffer(4) });

    await expect(play).rejects.toMatchObject({ name: 'AbortError' });
    expect(sink.playedBlobs).toEqual([]);
  });
});

describe('regression: a preloaded segment is not read back from the cache', () => {
  const options: TTSOptions = { voiceId: 'v1', speed: 1.0 };
  let provider: TestProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new TestProvider(new FakeAudioSink(), spyCache);
  });

  it('reads each cached sentence once across preload + play', async () => {
    mockGet.mockImplementation(async () => ({ audio: new ArrayBuffer(4) }));

    await provider.play('s0', options);
    for (let i = 1; i <= 5; i++) {
      await provider.preload(`s${i}`, options);
      await provider.play(`s${i}`, options);
    }

    expect(mockGet).toHaveBeenCalledTimes(6);
    expect(provider.fetchAudioDataMock).not.toHaveBeenCalled();
  });

  it('serves only the matching key, and only the newest preload', async () => {
    let releaseOld: (row: { audio: ArrayBuffer }) => void = () => {};
    mockGet.mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve; }));
    mockGet.mockImplementation(async () => ({ audio: new ArrayBuffer(4) }));

    const old = provider.preload('old', options);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await provider.preload('new', options);
    releaseOld({ audio: new ArrayBuffer(4) });
    await old;

    mockGet.mockClear();
    await provider.play('new', options);
    expect(mockGet).not.toHaveBeenCalled();
    await provider.play('old', options);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
