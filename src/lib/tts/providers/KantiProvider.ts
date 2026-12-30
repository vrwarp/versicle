import { BaseCloudProvider } from './BaseCloudProvider';
import type { TTSOptions, SpeechSegment } from './types';
import type { AudioSink } from '../engine/AudioSink';
import type { TTSCache } from '../TTSCache';

/**
 * Synthesis seam for {@link KantiProvider}. Injectable so unit and contract
 * tests can drive a deterministic fake without touching Web Workers or `vi.mock`.
 */
export interface KantiSynthesizer {
  /** Synthesize English text into a 24 kHz mono WAV audio blob. */
  synthesize(text: string): Promise<Blob>;
}

type KantiModule = typeof import('kanti-tts');

let kantiModulePromise: Promise<KantiModule> | null = null;

function loadKantiModule(): Promise<KantiModule> {
  if (!kantiModulePromise) {
    // Dynamic import keeps kanti-tts (~327 KB embedded gzipped WASM worker) in
    // its own lazy chunk, completely out of the main entry bundle.
    kantiModulePromise = import('kanti-tts').catch((err) => {
      kantiModulePromise = null;
      throw err;
    });
  }
  return kantiModulePromise;
}

function createDefaultKantiSynthesizer(): KantiSynthesizer {
  return {
    async synthesize(text: string): Promise<Blob> {
      const kanti = await loadKantiModule();
      const pcm = await kanti.say(text);
      const wavBytes = kanti.wav(pcm);
      return new Blob([new Uint8Array(wavBytes)], { type: 'audio/wav' });
    },
  };
}

/** Settles like `work`, except that an abort rejects at once instead of waiting for it. */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * Local offline WASM TTS provider backed by Kanti Tiny (`kanti-tts`).
 *
 * Kanti Tiny runs a 254 KB C99/WASM English voice engine (24 kHz mono PCM)
 * inside a dedicated Web Worker with zero network fetches, zero API keys, and
 * zero model downloads. Playback rate is applied at the shared {@link AudioSink}
 * by {@link BaseCloudProvider}, keeping synthesized WAV segments speed-free in
 * {@link TTSCache}.
 */
export class KantiProvider extends BaseCloudProvider {
  id = 'kanti';
  protected override readonly defaultVoiceId = 'kanti:tiny';
  private readonly synthesizer: KantiSynthesizer;

  constructor(
    audioSink?: AudioSink,
    cache?: TTSCache,
    synthesizer: KantiSynthesizer = createDefaultKantiSynthesizer(),
  ) {
    super(audioSink, cache);
    this.synthesizer = synthesizer;
    this.voices = [
      { id: 'kanti:tiny', name: 'Kanti Tiny (English)', lang: 'en-US', provider: 'kanti' },
    ];
  }

  async init(): Promise<void> {
    // Voice is built into the WASM bundle and requires no catalog fetch or download.
  }

  protected async fetchAudioData(
    text: string,
    _options: TTSOptions,
    signal?: AbortSignal,
  ): Promise<SpeechSegment> {
    if (signal?.aborted) {
      throw signal.reason;
    }

    // kanti-tts rejects NUL characters and blank strings with KantiError("TEXT").
    const sanitized = text.replace(/\0/g, '').trim();
    if (!sanitized) {
      throw new Error('No speakable text for Kanti Tiny');
    }

    // Speed policy: always synthesize at 1.0. Playback rate is applied at the
    // audio sink by BaseCloudProvider.play(), so cached WAVs serve every speed.
    const audio = await untilAborted(this.synthesizer.synthesize(sanitized), signal);
    return {
      audio,
      alignment: undefined,
    };
  }
}
