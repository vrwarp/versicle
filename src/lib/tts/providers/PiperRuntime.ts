/**
 * PiperRuntime — the owned, instance-scoped runtime for the vendored Piper WASM
 * synthesis worker. All mutable state (worker, pending request, model tiers) lives
 * on the instance; there are no module globals.
 *
 * Responsibilities:
 *  - Worker lifecycle: one worker, created lazily, terminated on {@link dispose}
 *    or fatal error; a crashed worker is replaced on the next request instead of
 *    poisoning the queue.
 *  - Request-id protocol: every `init` message carries a `requestId` the vendored
 *    worker echoes on its terminal messages (`output`/`complete`/`error` — patch 7
 *    in third-party/piper/PROVENANCE.md); late messages with a stale id are
 *    DROPPED, so a late reply can never cross-talk into a newer request.
 *  - Model store: the Cache API (`piper-voices-v1`, keys = HuggingFace URLs —
 *    a stable format, so existing downloads keep working) is the durable tier;
 *    an in-memory LRU (budget {@link maxModelsInMemory}) keeps the hot model
 *    blobs out of repeated Cache API reads.
 *  - Asset URLs: every runtime asset (worker, phonemizer js/wasm/data, the local
 *    onnxruntime build) is served same-origin from `/piper/**`; synthesis
 *    performs zero third-party egress.
 *
 * Main-thread only (Worker construction + Cache API + XHR inside the worker).
 */
import { egress } from '@kernel/net';

/** Same-origin asset layout (the vendored assets under /piper/**). */
const DEFAULT_ASSETS_BASE = '/piper/';
const DEFAULT_ONNX_BASE = '/piper/onnxruntime/';
/** The durable model store. DO NOT rename: existing user downloads live here. */
const DEFAULT_CACHE_NAME = 'piper-voices-v1';
/**
 * How long the synthesis worker may sit idle before it is torn down. `dispose()` only runs
 * on a PROVIDER SWAP (TTSProviderManager), so without this a user who simply stopped
 * listening would keep the nested Piper worker — the ort WASM heap (~10 MB), the loaded
 * model and the espeak MEMFS image (~18 MB) — alive for the rest of the session.
 */
const DEFAULT_IDLE_TEARDOWN_MS = 5 * 60_000;
/**
 * How long a request may go without a single message from the worker before the worker is
 * taken for wedged. Far longer than a slow device needs for one chunk, model load included.
 */
const SILENT_WORKER_TIMEOUT_MS = 2 * 60_000;

export interface PiperRuntimeOptions {
    /** Base URL for piper_worker.js + piper_phonemize.{js,wasm,data}. */
    assetsBaseUrl?: string;
    /** Base URL for the local onnxruntime-web dist (ort.min.js + ort-wasm*.wasm). */
    onnxBaseUrl?: string;
    /** Cache API store for model/config blobs (and the voices.json catalog). */
    cacheName?: string;
    /** In-memory model LRU budget (model+config pairs). */
    maxModelsInMemory?: number;
    /**
     * Idle window (ms) after which the worker is terminated and the hot model blobs are
     * dropped; the next {@link PiperRuntime.generate} rebuilds both. `0` disables the timer.
     * Uses the ambient `setTimeout`, so vitest fake timers drive it.
     */
    idleTeardownMs?: number;
}

export interface PiperGenerateRequest {
    text: string;
    modelUrl: string;
    configUrl: string;
    speakerId?: number;
    onProgress?: (percent: number) => void;
}

export interface PiperGenerateResult {
    file: Blob;
    duration: number;
}

/**
 * The vendored piper_worker.js message protocol (the upstream shape plus the
 * patched `error` reports and the request-id envelope — see
 * third-party/piper/PROVENANCE.md). All fields optional: each `kind` populates
 * its own subset.
 */
interface PiperWorkerMessage {
    kind?: 'fetch' | 'stderr' | 'output' | 'error' | 'complete' | 'isAlive';
    url?: string;
    blob?: Blob;
    loaded?: number;
    total?: number;
    message?: string;
    requestId?: number;
    file?: Blob;
    duration?: number;
    error?: unknown;
}

interface PendingRequest {
    id: number;
    modelUrl: string;
    configUrl: string;
    /** The last percent handed to {@link onProgress}; repeats are not reported. */
    lastPercent?: number;
    resolve(result: PiperGenerateResult): void;
    reject(error: Error): void;
    onProgress?: (percent: number) => void;
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Fetches a voice-model URL with exponential backoff retry logic.
 * Useful for downloading large model files over unstable connections.
 * Routes through `NetworkGateway.egress('hf-piper-models')`: the destination
 * is unbounded-but-abortable (timeoutMs null) so large downloads are never
 * killed by a gateway timer.
 */
export const fetchWithBackoff = async (url: string, retries = 3, delay = 1000): Promise<Blob> => {
    try {
        const response = await egress('hf-piper-models', url);
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
        return await response.blob();
    } catch (error) {
        if (retries > 0) {
            console.warn(`Fetch failed for ${url}, retrying in ${delay}ms...`, error);
            await wait(delay);
            return fetchWithBackoff(url, retries - 1, delay * 2);
        } else {
            throw error;
        }
    }
};

/**
 * Concatenates multiple WAV blobs into a single WAV blob.
 * Assumes blobs are standard WAV files (RIFF header + data chunk).
 * It extracts the raw PCM data from each blob and stitches them together,
 * creating a new valid WAV header.
 */
export async function stitchWavs(blobs: Blob[]): Promise<Blob> {
    if (blobs.length === 0) return new Blob([], { type: 'audio/wav' });
    if (blobs.length === 1) return blobs[0];

    // Helper to find data chunk
    function findDataChunk(view: DataView): { offset: number, size: number } | null {
        // Start after RIFF header (12 bytes)
        let offset = 12;
        while (offset < view.byteLength) {
            // Read 4 chars
            const chunkId = String.fromCharCode(
                view.getUint8(offset),
                view.getUint8(offset + 1),
                view.getUint8(offset + 2),
                view.getUint8(offset + 3)
            );
            const chunkSize = view.getUint32(offset + 4, true); // little endian

            if (chunkId === 'data') {
                return { offset: offset + 8, size: chunkSize };
            }
            offset += 8 + chunkSize;
        }
        return null;
    }

    const buffers = await Promise.all(blobs.map(b => b.arrayBuffer()));
    const firstBuffer = buffers[0];
    const firstView = new DataView(firstBuffer);

    const firstData = findDataChunk(firstView);
    if (!firstData) {
         console.warn("Could not find data chunk in first WAV, assuming 44 byte header.");
    }

    // Header size (everything before data)
    const headerSize = firstData ? firstData.offset : 44;
    const header = firstBuffer.slice(0, headerSize);

    // Views, not slices: a copy here would briefly double a long passage's PCM.
    const dataParts: Uint8Array<ArrayBuffer>[] = [];
    let totalDataSize = 0;

    for (let i = 0; i < buffers.length; i++) {
        const buffer = buffers[i];
        const view = new DataView(buffer);
        const dataInfo = findDataChunk(view);

        if (dataInfo) {
            dataParts.push(new Uint8Array(buffer).subarray(dataInfo.offset, dataInfo.offset + dataInfo.size));
            totalDataSize += dataInfo.size;
        } else {
             // Fallback: strip 44 bytes
             dataParts.push(new Uint8Array(buffer).subarray(44));
             totalDataSize += (buffer.byteLength - 44);
        }
    }

    // Update Header
    const newHeader = new DataView(header.slice(0)); // copy
    // RIFF ChunkSize (at 4) = 4 + (8 + subchunks) + (8 + dataSize)
    // Simplified: FileSize - 8
    newHeader.setUint32(4, headerSize - 8 + totalDataSize, true);
    // Data SubchunkSize
    if (firstData) {
        newHeader.setUint32(firstData.offset - 4, totalDataSize, true);
    } else {
        newHeader.setUint32(40, totalDataSize, true);
    }

    return new Blob([newHeader, ...dataParts], { type: 'audio/wav' });
}

export class PiperRuntime {
    private readonly assetsBaseUrl: string;
    private readonly onnxBaseUrl: string;
    private readonly cacheName: string;
    private readonly maxModelsInMemory: number;
    private readonly idleTeardownMs: number;

    private worker: Worker | null = null;
    /** The model of the last request posted to {@link worker}, whose ort session it keeps. */
    private workerModelUrl: string | null = null;
    private requestSeq = 0;
    private pending: PendingRequest | null = null;
    /** Serializes generate() calls; reset (not poisoned) when a request fails. */
    private queueTail: Promise<void> = Promise.resolve();
    /** Small shared assets the worker fetched and reported back (phonemizer, ort.min.js). */
    private assetBlobs: Record<string, Blob> = {};
    /**
     * Model/config blobs the worker fetched itself (a voice played without being
     * downloaded), keyed by modelUrl. They exist in no durable tier, so they survive the
     * idle teardown; each is tens of MB, so they share the LRU's budget.
     */
    private fetchedModels = new Map<string, Record<string, Blob>>();
    /** Hot model/config pairs, keyed by modelUrl, LRU-evicted beyond the budget. */
    private modelLru = new Map<string, { model: Blob; config: Blob; configUrl: string }>();
    /** Armed at the end of every generate(); fires the idle teardown. */
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    /** Runs while a request is pending; every worker message restarts it. */
    private silenceTimer: ReturnType<typeof setTimeout> | null = null;
    private disposed = false;

    constructor(opts: PiperRuntimeOptions = {}) {
        this.assetsBaseUrl = opts.assetsBaseUrl ?? DEFAULT_ASSETS_BASE;
        this.onnxBaseUrl = opts.onnxBaseUrl ?? DEFAULT_ONNX_BASE;
        this.cacheName = opts.cacheName ?? DEFAULT_CACHE_NAME;
        this.maxModelsInMemory = opts.maxModelsInMemory ?? 2;
        this.idleTeardownMs = opts.idleTeardownMs ?? DEFAULT_IDLE_TEARDOWN_MS;
    }

    // -----------------------------------------------------------------------
    // Cache API helpers (durable tier; keys are full URLs).
    // -----------------------------------------------------------------------

    private async openCache(): Promise<Cache | null> {
        if (typeof caches === 'undefined') return null;
        try {
            return await caches.open(this.cacheName);
        } catch (e) {
            console.warn('Failed to open cache', e);
            return null;
        }
    }

    /** Look a cached response up by URL (models, configs, the voices catalog). */
    async cacheMatch(url: string): Promise<Response | null> {
        const cache = await this.openCache();
        if (!cache) return null;
        try {
            return (await cache.match(url)) ?? null;
        } catch (e) {
            console.warn('Failed to read from cache:', url, e);
            return null;
        }
    }

    /** Store a response/blob under a URL key. AWAITED — callers see commit failures. */
    async cachePut(url: string, body: Blob | Response): Promise<void> {
        const cache = await this.openCache();
        if (!cache) return;
        await cache.put(url, body instanceof Response ? body : new Response(body));
    }

    /** Whether the model blob is durably stored (the "is downloaded" check). */
    async isModelDownloaded(modelUrl: string): Promise<boolean> {
        return (await this.cacheMatch(modelUrl)) !== null;
    }

    /**
     * Commit a staged model/config blob to the durable store (the hot tier is
     * filled lazily by the next generate()). Awaited, so a failed commit surfaces
     * to the caller.
     */
    async saveModel(url: string, blob: Blob): Promise<void> {
        await this.cachePut(url, blob);
    }

    /**
     * Delete a model from every tier. AWAITS the Cache API deletes (a
     * fire-and-forget delete would race re-downloads) and drops the worker
     * when its ort session holds this model. A worker speaking another voice
     * is left alone: tidying up downloads must not interrupt playback.
     */
    async deleteModel(modelUrl: string, configUrl: string): Promise<void> {
        this.modelLru.delete(modelUrl);
        this.fetchedModels.delete(modelUrl);
        const cache = await this.openCache();
        if (cache) {
            try {
                await cache.delete(modelUrl);
                await cache.delete(configUrl);
            } catch (e) {
                console.warn('Failed to delete from cache:', modelUrl, e);
            }
        }
        if (this.workerModelUrl === modelUrl) {
            this.terminateWorker(new Error('Model deleted'));
        }
    }

    /**
     * Enumerate the model URLs present in the durable store — the offline voices
     * source when the HuggingFace catalog is unreachable.
     */
    async listDownloadedModelUrls(): Promise<string[]> {
        const cache = await this.openCache();
        if (!cache) return [];
        try {
            const keys = await cache.keys();
            return keys.map((req) => req.url).filter((url) => url.endsWith('.onnx'));
        } catch (e) {
            console.warn('Failed to enumerate model cache', e);
            return [];
        }
    }

    /** Hot-tier read with durable fallback; bumps LRU recency. */
    private async getModelPair(modelUrl: string, configUrl: string): Promise<{ model: Blob; config: Blob } | null> {
        const hot = this.modelLru.get(modelUrl);
        if (hot) {
            // Re-insert to refresh recency (Map preserves insertion order).
            this.modelLru.delete(modelUrl);
            this.modelLru.set(modelUrl, hot);
            return hot;
        }
        const [modelResp, configResp] = await Promise.all([
            this.cacheMatch(modelUrl),
            this.cacheMatch(configUrl),
        ]);
        if (!modelResp || !configResp) return null;
        const pair = {
            model: await modelResp.blob(),
            config: await configResp.blob(),
            configUrl,
        };
        this.modelLru.set(modelUrl, pair);
        while (this.modelLru.size > this.maxModelsInMemory) {
            const oldest = this.modelLru.keys().next().value as string;
            this.modelLru.delete(oldest);
        }
        return pair;
    }

    // -----------------------------------------------------------------------
    // Worker + request-id protocol.
    // -----------------------------------------------------------------------

    private ensureWorker(): Worker {
        if (this.worker) return this.worker;
        const worker = new Worker(this.assetsBaseUrl + 'piper_worker.js');
        // Events a replaced worker had already queued must not touch its successor.
        worker.onmessage = (event: MessageEvent<PiperWorkerMessage>) => {
            if (this.worker !== worker) return;
            if (this.pending) this.watchForSilence();
            this.handleWorkerMessage(event.data);
        };
        worker.onerror = (e) => {
            if (this.worker !== worker) return;
            console.error('Piper Worker Error', e);
            this.terminateWorker(new Error('Piper worker crashed during generation'));
        };
        this.worker = worker;
        return worker;
    }

    /** Retain a blob the worker fetched: shared assets for good, models within the budget. */
    private keepFetchedBlob(url: string, blob: Blob): void {
        if (url.startsWith(this.assetsBaseUrl) || url.startsWith(this.onnxBaseUrl)) {
            this.assetBlobs[url] = blob;
            return;
        }
        const current = this.pending;
        if (!current || (url !== current.modelUrl && url !== current.configUrl)) return;
        const entry = this.fetchedModels.get(current.modelUrl) ?? {};
        entry[url] = blob;
        this.touchFetchedModel(current.modelUrl, entry);
    }

    /** Mark a worker-fetched model most recently used and evict beyond the budget. */
    private touchFetchedModel(modelUrl: string, entry: Record<string, Blob>): void {
        this.fetchedModels.delete(modelUrl);
        this.fetchedModels.set(modelUrl, entry);
        while (this.fetchedModels.size > this.maxModelsInMemory) {
            this.fetchedModels.delete(this.fetchedModels.keys().next().value as string);
        }
    }

    private handleWorkerMessage(data: PiperWorkerMessage): void {
        const current = this.pending;
        switch (data?.kind) {
            case 'fetch': {
                // The worker streams asset/model fetch progress and hands the final
                // blob back for main-thread reuse.
                if (data.blob && data.url !== undefined) this.keepFetchedBlob(data.url, data.blob);
                if (current?.onProgress) {
                    const progress = data.blob ? 1 : data.total ? (data.loaded ?? 0) / data.total : 0;
                    const percent = Math.round(progress * 100);
                    // XHR progress fires many times per percent on a multi-MB model.
                    if (percent !== current.lastPercent) {
                        current.lastPercent = percent;
                        current.onProgress(percent);
                    }
                }
                break;
            }
            case 'stderr': {
                console.error(data.message);
                break;
            }
            case 'output': {
                if (!current) return;
                // Stale-request guard: a late reply for a superseded request is dropped.
                if (data.requestId !== undefined && data.requestId !== current.id) return;
                this.pending = null;
                // The worker always sends both on 'output'; defaults keep the
                // typed (all-optional) protocol honest.
                current.resolve({ file: data.file ?? new Blob(), duration: data.duration ?? 0 });
                break;
            }
            case 'error': {
                if (data.requestId === undefined) {
                    // An uncaught exception inside the worker. The browser reports the same
                    // crash again through onerror, so the worker is replaced now, before the
                    // next queued request is posted to it and fails for the old crash.
                    this.terminateWorker(new Error(String(data.error)));
                    return;
                }
                if (!current || data.requestId !== current.id) return;
                this.pending = null;
                current.reject(new Error(String(data.error)));
                break;
            }
            // 'complete' and 'isAlive' need no handling under the id protocol.
        }
    }

    // -----------------------------------------------------------------------
    // Idle teardown: stopping playback must release the worker's memory.
    // -----------------------------------------------------------------------

    private clearIdleTimer(): void {
        if (this.idleTimer !== null) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }

    /** (Re)arm the idle window. Called once per generate(), after it settles. */
    private armIdleTeardown(): void {
        this.clearIdleTimer();
        if (this.disposed || this.idleTeardownMs <= 0) return;
        this.idleTimer = setTimeout(() => {
            this.idleTimer = null;
            this.releaseIdleResources();
        }, this.idleTeardownMs);
    }

    /**
     * Drop everything a resumed session can rebuild: the worker (ort WASM heap + loaded
     * model + espeak MEMFS) and the hot model blobs. `ensureWorker()` re-creates the worker
     * and `getModelPair()` re-reads the pair from the Cache API on the next request, so the
     * only visible cost is a slower FIRST sentence after an idle gap. The small shared
     * assets (`assetBlobs`) are kept deliberately — they are handed to the fresh worker, so
     * it does not re-fetch the 18 MB phonemizer data image.
     */
    private releaseIdleResources(): void {
        // A request that started between the timer firing and this callback keeps the worker.
        if (this.pending) return;
        if (this.worker) {
            this.worker.terminate();
            this.worker = null;
        }
        this.modelLru.clear();
    }

    private clearSilenceTimer(): void {
        if (this.silenceTimer !== null) clearTimeout(this.silenceTimer);
        this.silenceTimer = null;
    }

    /**
     * A wedged worker raises no event at all. Without this its request never settles, and
     * every later one waits behind it until the app is reloaded.
     */
    private watchForSilence(): void {
        this.clearSilenceTimer();
        this.silenceTimer = setTimeout(() => {
            this.terminateWorker(new Error('Piper worker stopped responding'));
        }, SILENT_WORKER_TIMEOUT_MS);
    }

    private terminateWorker(error: Error): void {
        const current = this.pending;
        this.pending = null;
        if (this.worker) {
            this.worker.terminate();
            this.worker = null;
        }
        current?.reject(error);
    }

    /**
     * Synthesize one text chunk. Requests are serialized; a failed request resets
     * the queue instead of poisoning it.
     */
    generate(req: PiperGenerateRequest): Promise<PiperGenerateResult> {
        if (this.disposed) {
            return Promise.reject(new Error('PiperRuntime is disposed'));
        }
        const run = async (): Promise<PiperGenerateResult> => {
            if (this.disposed) throw new Error('PiperRuntime is disposed');
            // No teardown while a request is in flight; re-armed in the finally below.
            this.clearIdleTimer();
            try {
                return await this.runGenerate(req);
            } finally {
                this.clearSilenceTimer();
                this.armIdleTeardown();
            }
        };

        // Serialize behind the tail; reset the tail on failure so the NEXT request
        // starts from a clean chain.
        const settled = this.queueTail.then(run, run);
        this.queueTail = settled.then(() => undefined, () => undefined);
        return settled;
    }

    /** One request: resolve the model pair, (re)create the worker, post `init`, await the reply. */
    private async runGenerate(req: PiperGenerateRequest): Promise<PiperGenerateResult> {
        const pair = await this.getModelPair(req.modelUrl, req.configUrl);
        // dispose() may have run during the read. A worker created now would have no owner
        // left to terminate it.
        if (this.disposed) {
            this.modelLru.clear();
            throw new Error('PiperRuntime is disposed');
        }

        const worker = this.ensureWorker();
        const id = ++this.requestSeq;

        const result = new Promise<PiperGenerateResult>((resolve, reject) => {
            this.pending = {
                id,
                modelUrl: req.modelUrl,
                configUrl: req.configUrl,
                resolve,
                reject,
                onProgress: req.onProgress,
            };
        });

        // Blob map handed to the worker: shared assets it fetched before, plus
        // the hot model pair when we have it (otherwise the worker XHRs the
        // model itself and streams progress).
        const blobs: Record<string, Blob> = { ...this.assetBlobs };
        if (pair) {
            blobs[req.modelUrl] = pair.model;
            blobs[req.configUrl] = pair.config;
            this.fetchedModels.delete(req.modelUrl);
        } else {
            const fetched = this.fetchedModels.get(req.modelUrl);
            if (fetched) {
                Object.assign(blobs, fetched);
                this.touchFetchedModel(req.modelUrl, fetched);
            }
        }

        this.workerModelUrl = req.modelUrl;
        this.watchForSilence();
        worker.postMessage({
            kind: 'init',
            requestId: id,
            input: req.text,
            speakerId: req.speakerId,
            blobs,
            piperPhonemizeJsUrl: this.assetsBaseUrl + 'piper_phonemize.js',
            piperPhonemizeWasmUrl: this.assetsBaseUrl + 'piper_phonemize.wasm',
            piperPhonemizeDataUrl: this.assetsBaseUrl + 'piper_phonemize.data',
            modelUrl: req.modelUrl,
            modelConfigUrl: req.configUrl,
            onnxruntimeUrl: this.onnxBaseUrl,
        });

        return await result;
    }

    /** Terminate the worker, drop hot blobs, and reject anything in flight. */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        // Never leave a live timer behind a disposed runtime.
        this.clearIdleTimer();
        this.terminateWorker(new Error('PiperRuntime is disposed'));
        this.assetBlobs = {};
        this.fetchedModels.clear();
        this.modelLru.clear();
    }
}
