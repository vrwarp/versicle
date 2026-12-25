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

describe('regression: a superseded play never reaches the shared sink', () => {
  let sink: FakeAudioSink;
  let provider: TestProvider;
  const options: TTSOptions = { voiceId: 'v1', speed: 1 };
  const segment = (text = 'audio'): SpeechSegment => ({ audio: new Blob([text], { type: 'audio/mp3' }) });

  beforeEach(() => {
    vi.resetAllMocks();
    mockGenerateKey.mockImplementation((text) => Promise.resolve(`key-${text}`));
    mockGet.mockResolvedValue(undefined);
    sink = new FakeAudioSink();
    provider = new TestProvider(sink, spyCache);
  });

  it.each(['stop', 'pause', 'dispose'] as const)('rejects as an interruption when %s() lands during the cache read', async (command) => {
    let finishRead!: (row: { audio: ArrayBuffer }) => void;
    mockGet.mockReturnValue(new Promise((resolve) => { finishRead = resolve; }));
    const outcome = provider.play('old', options).then(() => 'started', (e) => e);
    await new Promise((resolve) => setTimeout(resolve, 0));
    provider[command]();
    finishRead({ audio: new ArrayBuffer(4) });

    expect(await outcome).toMatchObject({ name: 'AbortError' });
    expect(sink.playedBlobs).toHaveLength(0);
  });

  it('starts no paid synthesis for a request stopped during its cache read', async () => {
    let finishRead!: () => void;
    mockGet.mockReturnValue(new Promise<void>((resolve) => { finishRead = resolve; }));
    provider.fetchAudioDataMock.mockResolvedValue(segment());
    const outcome = provider.play('old', options).then(() => 'started', (e) => e);
    await new Promise((resolve) => setTimeout(resolve, 0));
    provider.stop();
    finishRead();

    expect(await outcome).toMatchObject({ name: 'AbortError' });
    expect(provider.fetchAudioDataMock).not.toHaveBeenCalled();
  });

  it('plays only the newest of two overlapping plays, whichever loads last', async () => {
    let finishOld!: (value: SpeechSegment) => void;
    const newest = segment('new');
    provider.fetchAudioDataMock.mockImplementation((text: string) =>
      text === 'old' ? new Promise((resolve) => { finishOld = resolve; }) : Promise.resolve(newest));
    const old = provider.play('old', options).then(() => 'started', (e) => e);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await provider.play('new', options);
    finishOld(segment('old'));

    expect(await old).toMatchObject({ name: 'AbortError' });
    expect(sink.playedBlobs).toEqual([newest.audio]);
  });

  it('emits no start when stopped while the sink is still starting', async () => {
    provider.fetchAudioDataMock.mockResolvedValue(segment());
    let sinkStarted!: () => void;
    sink.playBlob = () => new Promise<void>((resolve) => { sinkStarted = resolve; });
    const events: string[] = [];
    provider.on((event) => events.push(event.type));
    const outcome = provider.play('old', options).then(() => 'started', (e) => e);
    await vi.waitFor(() => expect(sinkStarted).toBeDefined());
    provider.stop();
    sinkStarted();

    expect(await outcome).toMatchObject({ name: 'AbortError' });
    expect(events).toEqual([]);
  });
});

describe('regression: sink events while the next sentence loads are not its own', () => {
  let sink: FakeAudioSink;
  let provider: TestProvider;
  const options: TTSOptions = { voiceId: 'v1', speed: 1 };
  const segment = (text = 'audio'): SpeechSegment => ({ audio: new Blob([text], { type: 'audio/mp3' }) });

  beforeEach(() => {
    vi.resetAllMocks();
    mockGenerateKey.mockImplementation((text) => Promise.resolve(`key-${text}`));
    mockGet.mockResolvedValue(undefined);
    sink = new FakeAudioSink();
    provider = new TestProvider(sink, spyCache);
  });

  it('does not report the outgoing sentence ending as the end of the new one', async () => {
    provider.fetchAudioDataMock.mockResolvedValueOnce(segment('first'));
    await provider.play('first', options);
    const events: string[] = [];
    provider.on((event) => events.push(event.type));

    let finish!: (value: SpeechSegment) => void;
    provider.fetchAudioDataMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const second = provider.play('second', options);
    await new Promise((resolve) => setTimeout(resolve, 0));
    sink.fireEnded();
    finish(segment('second'));
    await second;
    sink.fireEnded();

    expect(events).toEqual(['start', 'end']);
  });

  it('signals a failure to start by the rejection only, never also as an error event', async () => {
    provider.fetchAudioDataMock.mockResolvedValue(segment());
    // A media element fires `error` as well as rejecting play() for an undecodable source.
    sink.playBlob = async () => {
      sink.fireError();
      throw new DOMException('no supported source', 'NotSupportedError');
    };
    const events: string[] = [];
    provider.on((event) => events.push(event.type));

    await expect(provider.play('bad audio', options)).rejects.toMatchObject({ name: 'NotSupportedError' });
    expect(events).toEqual([]);
  });
});

describe('regression: a play after stop() survives the aborted request it joined', () => {
  let sink: FakeAudioSink;
  let provider: TestProvider;
  const options: TTSOptions = { voiceId: 'v1', speed: 1 };
  const segment = (text = 'audio'): SpeechSegment => ({ audio: new Blob([text], { type: 'audio/mp3' }) });

  beforeEach(() => {
    vi.resetAllMocks();
    mockGenerateKey.mockImplementation((text) => Promise.resolve(`key-${text}`));
    mockGet.mockResolvedValue(undefined);
    sink = new FakeAudioSink();
    provider = new TestProvider(sink, spyCache);
  });

  it('synthesizes again instead of inheriting the old AbortError', async () => {
    let abortOld!: (reason: unknown) => void;
    provider.fetchAudioDataMock
      .mockReturnValueOnce(new Promise((_resolve, reject) => { abortOld = reject; }))
      .mockResolvedValue(segment());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const preload = provider.preload('next', options);
    await new Promise((resolve) => setTimeout(resolve, 0));

    provider.stop();
    const play = provider.play('next', options);
    await new Promise((resolve) => setTimeout(resolve, 0));
    abortOld(new DOMException('TTS playback stopped', 'AbortError'));

    await expect(play).resolves.toBeUndefined();
    await preload;
    expect(sink.playedBlobs).toHaveLength(1);
    expect(provider.fetchAudioDataMock).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

describe('regression: a response without audio is not cached as audio', () => {
  let sink: FakeAudioSink;
  let provider: TestProvider;
  const options: TTSOptions = { voiceId: 'v1', speed: 1 };

  beforeEach(() => {
    vi.resetAllMocks();
    mockGenerateKey.mockImplementation((text) => Promise.resolve(`key-${text}`));
    mockGet.mockResolvedValue(undefined);
    sink = new FakeAudioSink();
    provider = new TestProvider(sink, spyCache);
  });

  it.each([
    ['an empty body', new Blob([], { type: 'audio/mpeg' })],
    ['a JSON error body', new Blob(['{"error":"quota"}'], { type: 'application/json' })],
    ['an HTML page', new Blob(['<html></html>'], { type: 'text/html; charset=utf-8' })],
  ])('rejects %s and leaves the cache empty', async (_name, audio) => {
    provider.fetchAudioDataMock.mockResolvedValue({ audio });

    await expect(provider.play('sentence', options)).rejects.toThrow('No audio returned from provider');
    expect(mockPut).not.toHaveBeenCalled();
    expect(sink.playedBlobs).toHaveLength(0);
  });
});

describe('regression: cached WAV audio keeps a WAV type', () => {
  let sink: FakeAudioSink;
  let provider: TestProvider;
  const options: TTSOptions = { voiceId: 'v1', speed: 1 };

  beforeEach(() => {
    vi.resetAllMocks();
    mockGenerateKey.mockImplementation((text) => Promise.resolve(`key-${text}`));
    mockGet.mockResolvedValue(undefined);
    sink = new FakeAudioSink();
    provider = new TestProvider(sink, spyCache);
  });

  it.each([
    ['RIFF....WAVE', 'audio/wav'],
    ['ID3 mp3 data', 'audio/mp3'],
  ])('types a cached %s row as %s', async (bytes, type) => {
    mockGet.mockResolvedValue({ audio: new TextEncoder().encode(bytes).buffer });
    await provider.play('cached', options);
    expect(sink.playedBlobs[0].type).toBe(type);
  });
});

describe('regression: the first moments of a sentence play at the chosen speed', () => {
  let sink: FakeAudioSink;
  let provider: TestProvider;
  const segment = (text = 'audio'): SpeechSegment => ({ audio: new Blob([text], { type: 'audio/mp3' }) });

  beforeEach(() => {
    vi.resetAllMocks();
    mockGenerateKey.mockImplementation((text) => Promise.resolve(`key-${text}`));
    mockGet.mockResolvedValue(undefined);
    sink = new FakeAudioSink();
    provider = new TestProvider(sink, spyCache);
  });

  it('sets the rate before waiting for playback to start', async () => {
    provider.fetchAudioDataMock.mockResolvedValue(segment());
    let sinkStarted!: () => void;
    sink.playBlob = () => new Promise<void>((resolve) => { sinkStarted = resolve; });
    const play = provider.play('fast', { voiceId: 'v1', speed: 2 });
    await vi.waitFor(() => expect(sinkStarted).toBeDefined());
    const rateAtStart = sink.rate;
    sinkStarted();
    await play;
    expect(rateAtStart).toBe(2);
  });
});

describe('regression: a cached clip that cannot be decoded', () => {
  const options: TTSOptions = { voiceId: 'v1', speed: 1.0 };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockResolvedValue(undefined);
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
