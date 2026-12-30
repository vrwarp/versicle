import { describe, it, expect, vi, beforeEach } from 'vitest';
import { KantiProvider, type KantiSynthesizer } from './KantiProvider';
import { FakeAudioSink } from '../engine/FakeAudioSink';
import { InMemoryTTSCache } from './describeProviderContract';

function fakeWavBlob(tag = 'pcm'): Blob {
  // Minimal RIFF header so BaseCloudProvider detects 'audio/wav' on cache read-back.
  return new Blob([`RIFF\x00\x00\x00\x00WAVE${tag}`], { type: 'audio/wav' });
}

describe('KantiProvider', () => {
  let sink: FakeAudioSink;
  let cache: InMemoryTTSCache;
  let synthesizeSpy: ReturnType<typeof vi.fn<(text: string) => Promise<Blob>>>;
  let synthesizer: KantiSynthesizer;
  let provider: KantiProvider;

  beforeEach(() => {
    sink = new FakeAudioSink();
    cache = new InMemoryTTSCache();
    synthesizeSpy = vi.fn(async (text: string) => fakeWavBlob(text));
    synthesizer = { synthesize: synthesizeSpy };
    provider = new KantiProvider(sink, cache, synthesizer);
  });

  it('exposes the built-in Kanti Tiny English voice without network or downloads', async () => {
    await provider.init();
    const voices = await provider.getVoices();
    expect(voices).toEqual([
      { id: 'kanti:tiny', name: 'Kanti Tiny (English)', lang: 'en-US', provider: 'kanti' },
    ]);
  });

  it('synthesizes audio, caches it speed-independently, and applies speed at the sink', async () => {
    await provider.init();
    await provider.play('Hello, I am Kanti.', { voiceId: '', speed: 1.5 });

    expect(synthesizeSpy).toHaveBeenCalledTimes(1);
    expect(synthesizeSpy).toHaveBeenCalledWith('Hello, I am Kanti.');
    expect(sink.playedBlobs).toHaveLength(1);
    expect(sink.playedBlobs[0].type).toBe('audio/wav');
    expect(sink.rate).toBe(1.5);

    // Playing the same sentence at a different speed hits the cache with zero re-synthesis.
    await provider.play('Hello, I am Kanti.', { voiceId: 'kanti:tiny', speed: 2.0 });
    expect(synthesizeSpy).toHaveBeenCalledTimes(1);
    expect(sink.playedBlobs).toHaveLength(2);
    expect(sink.playedBlobs[1].type).toBe('audio/wav');
    expect(sink.rate).toBe(2.0);
  });

  it('strips NUL characters before calling the synthesizer and rejects blank text', async () => {
    await provider.play('  Hello\0 world  ', { voiceId: 'kanti:tiny', speed: 1.0 });
    expect(synthesizeSpy).toHaveBeenCalledWith('Hello world');

    await expect(
      provider.play(' \0  ', { voiceId: 'kanti:tiny', speed: 1.0 }),
    ).rejects.toThrow(/No speakable text/i);
    expect(synthesizeSpy).toHaveBeenCalledTimes(1);
  });

  it('aborts an in-flight synthesis immediately on stop() with AbortError', async () => {
    let resolveSynth!: (blob: Blob) => void;
    let markEntered!: () => void;
    const synthEntered = new Promise<void>((resolve) => { markEntered = resolve; });
    synthesizeSpy.mockImplementationOnce(
      () => new Promise<Blob>((resolve) => {
        resolveSynth = resolve;
        markEntered();
      }),
    );

    const playPromise = provider.play('Long sentence', { voiceId: 'kanti:tiny', speed: 1.0 });
    await synthEntered;

    provider.stop();

    await expect(playPromise).rejects.toMatchObject({ name: 'AbortError' });
    // Resolving the orphaned worker promise later must not touch the sink or throw.
    resolveSynth(fakeWavBlob());
    await Promise.resolve();
    expect(sink.playedBlobs).toHaveLength(0);
  });

  it('propagates synthesis failures as a single rejection without emitting an error event', async () => {
    synthesizeSpy.mockRejectedValueOnce(new Error('No speech. Enter English text.'));
    const errors: unknown[] = [];
    provider.on((e) => {
      if (e.type === 'error') errors.push(e);
    });

    await expect(
      provider.play('...', { voiceId: 'kanti:tiny', speed: 1.0 }),
    ).rejects.toThrow('No speech. Enter English text.');
    expect(errors).toEqual([]);
  });

  it('integrates with the real kanti-tts package to produce valid 24 kHz RIFF WAV audio', async () => {
    // Runs the actual kanti-tts WASM engine (Node worker_threads) to prove the
    // dependency is wired end-to-end and emits a valid WAV header.
    const realProvider = new KantiProvider(sink, cache);
    await realProvider.init();
    await realProvider.play('Hello.', { voiceId: 'kanti:tiny', speed: 1.0 });

    expect(sink.playedBlobs).toHaveLength(1);
    const blob = sink.playedBlobs[0];
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBeGreaterThan(44);

    const header = new Uint8Array(await blob.arrayBuffer());
    const riff = String.fromCharCode(...header.slice(0, 4));
    const wave = String.fromCharCode(...header.slice(8, 12));
    const sampleRate = new DataView(header.buffer).getUint32(24, true);
    expect(riff).toBe('RIFF');
    expect(wave).toBe('WAVE');
    expect(sampleRate).toBe(24000);
  }, 15_000);
});
