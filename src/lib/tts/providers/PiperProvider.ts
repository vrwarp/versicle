import { egress } from '@kernel/net';
import { BaseCloudProvider } from './BaseCloudProvider';
import { toTTSErrorPayload } from './types';
import type { TTSOptions, TTSVoice, SpeechSegment } from './types';
import type { AudioSink } from '../engine/AudioSink';
import type { TTSCache } from '../TTSCache';
import { PiperRuntime, fetchWithBackoff, stitchWavs } from './PiperRuntime';
import type { PiperGenerateRequest, PiperGenerateResult } from './PiperRuntime';
import { TextSegmenter } from '../TextSegmenter';

const HF_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/";
const VOICES_CATALOG_URL = `${HF_BASE}voices.json`;

interface PiperVoiceInfo {
  key: string;
  name: string;
  language: {
    code: string;
    family: string;
    region: string;
    name_native: string;
    name_english: string;
  };
  quality: string;
  num_speakers: number;
  speaker_id_map: Record<string, number>;
  files: Record<string, { size_bytes: number; md5_digest: string }>;
}

function splitLongSentence(text: string, maxLen: number): string[] {
    if (text.length <= maxLen) return [text];

    const chunks: string[] = [];
    let currentText = text;

    while (currentText.length > maxLen) {
        let splitIndex = -1;

        // 1. Clause Boundary Scan
        // A comma or colon between digits belongs to a number or a time ("12,500", "10:30").
        const clauseRegex = /(?<!\d)[,:]|[,:](?!\d)|[;—–，；：、。！？]/g;
        let match;
        while ((match = clauseRegex.exec(currentText)) !== null && match.index < maxLen) {
            if (match[0].length === 0) {
                clauseRegex.lastIndex++;
                continue;
            }

            splitIndex = match.index + 1; // Inclusive of punctuation
        }

        // 2. Lexical Boundary Scan
        if (splitIndex === -1) {
            splitIndex = currentText.lastIndexOf(' ', maxLen);
        }

        // 3. Pathological Hard Split
        if (splitIndex <= 0) {
            splitIndex = maxLen;
        }

        chunks.push(currentText.substring(0, splitIndex).trim());
        currentText = currentText.substring(splitIndex).trim();
    }

    if (currentText) {
        chunks.push(currentText);
    }

    return chunks;
}

/** Settles like `work`, except that an abort rejects at once instead of waiting for it. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export class PiperProvider extends BaseCloudProvider {
  id = 'piper';
  private voiceMap: Map<string, { modelUrl: string; configUrl: string; speakerId?: number }> = new Map();
  /** A network copy of the catalog has reached the cache since construction. */
  private catalogRefreshed = false;
  /** {@link voices} was built from that network copy, so init() has nothing to redo. */
  private catalogCurrent = false;
  private segmenter: TextSegmenter;
  private readonly runtime: PiperRuntime;
  /**
   * Aborted by stop() and dispose(). Separate from the base class's request signal, whose
   * 30 s network timeout would cut off a slow device or a first-use model load.
   */
  private stopController = new AbortController();
  /**
   * Chunks the worker has not finished, by model and text. The worker cannot be interrupted
   * mid-chunk, so a skip onto the sentence it was preloading picks that chunk up again.
   */
  private readonly inFlightChunks = new Map<string, Promise<PiperGenerateResult>>();

  /**
   * @param runtime The Piper WASM runtime (worker + model store). Injectable so the
   *   provider contract suite drives a fake; defaults to the production runtime on
   *   the vendored same-origin `/piper/**` assets.
   */
  constructor(locale?: string, audioSink?: AudioSink, cache?: TTSCache, runtime?: PiperRuntime) {
    super(audioSink, cache);
    this.segmenter = new TextSegmenter(locale);
    this.runtime = runtime ?? new PiperRuntime();
  }

  setLocale(locale: string) {
    this.segmenter = new TextSegmenter(locale);
  }

  /**
   * Voice catalog with offline support:
   *  1. The HuggingFace voices.json is cached stale-while-revalidate in the model
   *     cache — a cached catalog is served immediately and refreshed in the
   *     background for the next init. The URL names a fixed release, so one
   *     refresh per provider instance is enough: init() runs on every reader
   *     mount and is a no-op once the refreshed catalog is applied.
   *  2. If NO catalog is reachable (offline with a cold catalog cache), locally
   *     downloaded voices are enumerated from the model store, so a downloaded
   *     voice is always listed and synthesizable — `fetchAudioData` never
   *     throws 'Voice not found' for it.
   */
  async init(): Promise<void> {
    if (this.catalogCurrent) return;
    try {
      const refreshedBefore = this.catalogRefreshed;
      const { catalog, fromNetwork } = await this.loadVoicesCatalog();
      if (catalog) {
        this.applyCatalog(catalog);
        this.catalogCurrent = fromNetwork || refreshedBefore;
        return;
      }
      this.voices = await this.enumerateDownloadedVoices();
    } catch (e) {
      console.error('Failed to init Piper provider', e);
    }
  }

  /** Cached-first (stale-while-revalidate), network fallback, null when offline. */
  private async loadVoicesCatalog(): Promise<{
    catalog: Record<string, PiperVoiceInfo> | null;
    fromNetwork: boolean;
  }> {
    const cached = await this.runtime.cacheMatch(VOICES_CATALOG_URL);
    if (cached) {
      // Serve stale now; refresh in the background.
      if (!this.catalogRefreshed) {
        void this.refreshVoicesCatalog().catch(() => { /* offline refresh is fine */ });
      }
      try {
        return { catalog: await cached.clone().json(), fromNetwork: false };
      } catch {
        // Corrupt cache entry — fall through to the network.
      }
    }
    try {
      return { catalog: JSON.parse(await this.refreshVoicesCatalog()), fromNetwork: true };
    } catch {
      return { catalog: null, fromNetwork: false };
    }
  }

  /** Fetch the catalog into the cache; returns its raw JSON for a caller that needs it. */
  private async refreshVoicesCatalog(): Promise<string> {
    // 'hf-piper-catalog' is offline:'cache-fallback' — NET_OFFLINE rejects here
    // and loadVoicesCatalog() serves the Cache API copy (the caller contract).
    const response = await egress('hf-piper-catalog', VOICES_CATALOG_URL);
    if (!response.ok) throw new Error('Failed to fetch Piper voices list');
    const text = await response.text();
    // Parse before caching: a captive portal answers 200 with its login page, which must
    // not replace the good catalog that the next offline start depends on.
    JSON.parse(text);
    await this.runtime.cachePut(VOICES_CATALOG_URL, new Response(text, {
      headers: { 'Content-Type': 'application/json' },
    })).then(
      () => { this.catalogRefreshed = true; },
      () => { /* best-effort catalog cache */ },
    );
    return text;
  }

  private applyCatalog(data: Record<string, PiperVoiceInfo>): void {
    const voices: TTSVoice[] = [];

    for (const [key, info] of Object.entries(data)) {
      // Filter for high quality en_US voices (single speaker preferred)
      // This avoids listing hundreds of voices and focuses on the best ones like Ryan.
      if (!key.startsWith('en_US') && !key.startsWith('zh_CN')) continue;
      if (info.num_speakers > 1) continue;

      const fileKeys = Object.keys(info.files);
      const onnxFile = fileKeys.find(f => f.endsWith('.onnx'));
      const jsonFile = fileKeys.find(f => f.endsWith('.onnx.json'));

      if (!onnxFile || !jsonFile) continue;

      const voiceId = `piper:${key}`;
      const name = `${info.name} - ${info.quality}`;

      this.voiceMap.set(voiceId, {
        modelUrl: HF_BASE + onnxFile,
        configUrl: HF_BASE + jsonFile,
        speakerId: 0
      });

      voices.push({
        id: voiceId,
        name: name,
        lang: info.language.code,
        provider: 'piper'
      });
    }

    this.voices = voices;
  }

  /**
   * Offline fallback: rebuild voice entries from the downloaded models in the
   * Cache API store (keys are the HuggingFace URLs ending
   * `…/{family}/{lang}/{name}/{quality}/{lang}-{name}-{quality}.onnx`).
   */
  private async enumerateDownloadedVoices(): Promise<TTSVoice[]> {
    const modelUrls = await this.runtime.listDownloadedModelUrls();
    const voices: TTSVoice[] = [];
    // Deduplicated per call, not against voiceMap: the map outlives an init(), so a second
    // offline init() would skip every voice and leave the list empty.
    const listed = new Set<string>();

    for (const modelUrl of modelUrls) {
      const fileName = modelUrl.split('/').pop() ?? '';
      const key = fileName.replace(/\.onnx$/, '');
      if (!key) continue;

      const voiceId = `piper:${key}`;
      if (listed.has(voiceId)) continue;
      listed.add(voiceId);

      const [langCode, name = key, quality = ''] = key.split('-');
      this.voiceMap.set(voiceId, {
        modelUrl,
        configUrl: `${modelUrl}.json`,
        speakerId: 0,
      });
      voices.push({
        id: voiceId,
        name: quality ? `${name} - ${quality} (downloaded)` : `${name} (downloaded)`,
        lang: (langCode || 'en').replace('_', '-'),
        provider: 'piper',
      });
    }

    return voices;
  }

  async isVoiceDownloaded(voiceId: string): Promise<boolean> {
    const voiceInfo = this.voiceMap.get(voiceId);
    if (!voiceInfo) return false;
    return this.runtime.isModelDownloaded(voiceInfo.modelUrl);
  }

  async deleteVoice(voiceId: string): Promise<void> {
    const voiceInfo = this.voiceMap.get(voiceId);
    if (!voiceInfo) return;

    // Awaited delete (a fire-and-forget cache delete would race re-downloads).
    await this.runtime.deleteModel(voiceInfo.modelUrl, voiceInfo.configUrl);
    this.emit({ type: 'download-progress', percent: 0, status: 'Not Downloaded', voiceId });
  }

  async downloadVoice(voiceId: string): Promise<void> {
    const voiceInfo = this.voiceMap.get(voiceId);
    if (!voiceInfo) throw new Error(`Voice ${voiceId} not found`);

    if (await this.isVoiceDownloaded(voiceId)) {
      this.emit({ type: 'download-progress', percent: 100, status: 'Ready', voiceId });
      return;
    }

    this.emit({ type: 'download-progress', percent: 0, status: 'Starting download...', voiceId });

    const { modelUrl, configUrl } = voiceInfo;

    try {
      // Transactional download:
      // 1. Download files to memory first (Staging)
      this.emit({ type: 'download-progress', percent: 10, status: 'Downloading Model...', voiceId });
      const [modelBlob, configBlob] = await Promise.all([
        fetchWithBackoff(modelUrl),
        fetchWithBackoff(configUrl)
      ]);

      this.emit({ type: 'download-progress', percent: 50, status: 'Verifying...', voiceId });

      // 2. Commit to Cache — awaited, so a failed commit rolls back below.
      // The model goes last because its presence is what marks a voice as downloaded.
      await this.runtime.saveModel(configUrl, configBlob);
      await this.runtime.saveModel(modelUrl, modelBlob);

      // 3. Integrity Check (Test Load): empty input triggers a model load.
      await this.runtime.generate({
        text: "",
        modelUrl,
        configUrl,
        speakerId: voiceInfo.speakerId,
      });

      this.emit({ type: 'download-progress', percent: 100, status: 'Ready', voiceId });
    } catch (e) {
      console.error("Voice download failed:", e);
      // Rollback: clear any partial cache
      await this.runtime.deleteModel(modelUrl, configUrl).catch(() => {});

      this.emit({ type: 'error', error: toTTSErrorPayload(e) });
      this.emit({ type: 'download-progress', percent: 0, status: 'Failed', voiceId });
      throw e;
    }
  }

  override stop(): void {
    super.stop();
    this.interruptSynthesis();
  }

  override dispose(): void {
    // Interrupt first: the runtime rejects its pending request with a plain error, which the
    // engine would take for a Piper failure and answer by falling back to the local voice.
    this.interruptSynthesis();
    this.runtime.dispose();
    super.dispose();
  }

  private interruptSynthesis(): void {
    this.stopController.abort(new DOMException('TTS playback stopped', 'AbortError'));
    this.stopController = new AbortController();
  }

  private generateChunk(req: PiperGenerateRequest): Promise<PiperGenerateResult> {
    const key = `${req.modelUrl}\n${req.text}`;
    const existing = this.inFlightChunks.get(key);
    if (existing) return existing;
    const chunk = this.runtime.generate(req).finally(() => this.inFlightChunks.delete(key));
    this.inFlightChunks.set(key, chunk);
    return chunk;
  }

  protected async fetchAudioData(text: string, options: TTSOptions): Promise<SpeechSegment> {
    const stopSignal = this.stopController.signal;
    const voiceInfo = this.voiceMap.get(options.voiceId);
    if (!voiceInfo) {
      throw new Error(`Voice ${options.voiceId} not found`);
    }

    const { modelUrl, configUrl } = voiceInfo;

    // Input sanitization:
    // Split long requests to prevent worker crashes
    // Chinese characters are semantically denser; use smaller chunks to prevent OOM
    const isCJK = /[一-鿿]/.test(text);
    const MAX_CHARS = isCJK ? 100 : 500;

    let segments: string[] = [];
    if (text.length > MAX_CHARS) {
       // Use TextSegmenter to split safely
       const sentences = this.segmenter.segment(text);
       let currentChunk = "";
       for (const sentence of sentences) {
           if (currentChunk.length + sentence.text.length > MAX_CHARS) {
               if (currentChunk) segments.push(currentChunk);
               currentChunk = sentence.text;
           } else {
               currentChunk += sentence.text;
           }
       }
       if (currentChunk) segments.push(currentChunk);
    } else {
        segments = [text];
    }

    const audioBlobs: Blob[] = [];

    // Process segments sequentially
    let completedSegments = 0;
    const totalSegments = segments.length;

    for (const segment of segments) {
         if (!segment.trim()) continue;

         // Double-check length; if a single sentence is huge, we must split it.
         // This is a safety fallback if TextSegmenter returns a giant chunk.
         const subSegments = splitLongSentence(segment, MAX_CHARS);

         for (const subSegment of subSegments) {
            if (stopSignal.aborted) throw stopSignal.reason;
            const result = await untilAborted(this.generateChunk({
                text: subSegment,
                modelUrl,
                configUrl,
                speakerId: voiceInfo.speakerId,
                onProgress: (progress) => {
                    // Weighted progress: (completed segments + current segment progress) / total segments
                    const currentSegmentProgress = progress / 100;
                    const totalProgress = ((completedSegments + currentSegmentProgress) / totalSegments) * 100;
                    this.emit({ type: 'download-progress', percent: Math.round(totalProgress), status: 'Downloading...', voiceId: options.voiceId });
                }
            }), stopSignal);
            audioBlobs.push(result.file);
         }
         completedSegments++;
    }

    // Stitch blobs if needed
    let audioBlob: Blob;
    if (audioBlobs.length === 1) {
        audioBlob = audioBlobs[0];
    } else {
        audioBlob = await stitchWavs(audioBlobs);
    }

    return {
      audio: audioBlob
    };
  }
}
