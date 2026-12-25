/**
 * DriveMetadataService — the orchestrator behind partial-fetch Drive previews.
 * It turns a Drive `{fileId, size, md5}` into a metadata+cover preview through
 * ranged reads (@lib/epub/remoteEpub), a read-through device-local cache keyed
 * on {fileId, md5}, and a priority scheduler so interactive taps preempt
 * background hydration and the whole thing stays under Drive's per-user quota.
 *
 * No store/data imports: the cache and the index are injected ports (app/
 * wires the drivePreviews repo + useDriveStore adapters), mirroring
 * DriveLibrarySync. The service consumes the PERSISTED index only — it never
 * triggers a Drive scan.
 *
 * Failure policy (each maps to a DrivePreviewOutcome status the UI can act on):
 *  - UnextractableEpubError → negative-cache the file (status 'unextractable')
 *    so the trickle crawler never retries a broken file forever.
 *  - DriveRangeUnsupportedError → 'unsupported' (environmental, not cached).
 *  - GoogleAuthRequiredError → 'auth' (UI shows a reconnect affordance; the
 *    silent boot policy means no popup ever originates here).
 *  - NET_OFFLINE → 'offline' (serve cache only).
 *  - Drive 404 → evict the stale preview + notify the index; 'gone'.
 */
import { AppError } from '~types/errors';
import { sanitizeMetadata } from '@lib/sanitizer';
import { readRemoteEpubPreview, UnextractableEpubError, type RangeReader } from '@lib/epub/remoteEpub';
import { GoogleAuthRequiredError } from '../auth/errors';
import type { DriveClient, DriveRequestOptions } from './DriveClient';
import { DriveApiError, DriveRangeUnsupportedError } from './errors';
import type {
  DriveEpubPreview,
  DrivePreviewOutcome,
  DrivePreviewPriority,
} from './types';

/** A cached preview as returned by the injected cache port (cover as a Blob). */
export interface CachedDrivePreview {
  fileId: string;
  md5Checksum?: string;
  status: 'ok' | 'unextractable';
  title?: string;
  author?: string;
  description?: string;
  language?: string;
  identifiers?: string[];
  cover?: Blob;
}

/** What the service writes back to the cache on a successful/negative fetch. */
export interface DrivePreviewCacheInput {
  fileId: string;
  md5Checksum?: string;
  status: 'ok' | 'unextractable';
  title?: string;
  author?: string;
  description?: string;
  language?: string;
  identifiers?: string[];
  cover?: Blob;
}

/** A minimal index entry the service needs (size drives tail math; md5 keys the cache). */
export interface DriveIndexEntry {
  id: string;
  size: number;
  md5Checksum?: string;
  modifiedTime?: string;
}

export interface DriveMetadataServicePorts {
  client: Pick<DriveClient, 'downloadFileRange'>;
  cache: {
    get(fileId: string): Promise<CachedDrivePreview | undefined>;
    put(input: DrivePreviewCacheInput): Promise<void>;
    delete(fileId: string): Promise<void>;
    listFileIds(): Promise<string[]>;
    runEviction(validFileIds?: Set<string>): Promise<unknown>;
  };
  index: {
    getEntry(fileId: string): DriveIndexEntry | undefined;
    getIndex(): DriveIndexEntry[];
    /** Optional: called when a file 404s so the store can drop it from the index. */
    onFileGone?(fileId: string): void;
  };
  /** Max concurrent ranged fetches across all priorities (quota-safety cap). */
  concurrency?: number;
  log?: {
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
  };
}

const noopLog = { info: () => {}, warn: () => {}, error: () => {} };

interface GetPreviewOptions {
  priority?: DrivePreviewPriority;
  interactive?: boolean;
  signal?: AbortSignal;
}

const PRIORITY_ORDER: DrivePreviewPriority[] = ['interactive', 'viewport', 'trickle'];

interface QueuedTask {
  priority: DrivePreviewPriority;
  start: () => void;
}

/** A scheduled task: its result, plus a way to move it up while it waits. */
interface ScheduledTask<T> {
  result: Promise<T>;
  /** Raise the task's priority. No effect once it runs, or for a lower one. */
  promote(priority: DrivePreviewPriority): void;
}

/** A concurrency-capped, priority-ordered task runner. */
class PriorityScheduler {
  private running = 0;
  private readonly queues: Record<DrivePreviewPriority, QueuedTask[]> = {
    interactive: [],
    viewport: [],
    trickle: [],
  };

  constructor(private readonly concurrency: number) {}

  run<T>(priority: DrivePreviewPriority, task: () => Promise<T>): ScheduledTask<T> {
    let queued: QueuedTask | undefined;
    const result = new Promise<T>((resolve, reject) => {
      queued = {
        priority,
        start: () => {
          this.running += 1;
          task()
            .then(resolve, reject)
            .finally(() => {
              this.running -= 1;
              this.pump();
            });
        },
      };
      this.queues[priority].push(queued);
      this.pump();
    });
    return {
      result,
      promote: (next) => {
        if (!queued || PRIORITY_ORDER.indexOf(next) >= PRIORITY_ORDER.indexOf(queued.priority)) return;
        const position = this.queues[queued.priority].indexOf(queued);
        if (position < 0) return; // Already running (or done).
        this.queues[queued.priority].splice(position, 1);
        queued.priority = next;
        this.queues[next].push(queued);
      },
    };
  }

  private pump(): void {
    while (this.running < this.concurrency) {
      const next = this.dequeue();
      if (!next) break;
      next.start();
    }
  }

  private dequeue(): QueuedTask | undefined {
    for (const p of PRIORITY_ORDER) {
      const q = this.queues[p];
      if (q.length > 0) return q.shift();
    }
    return undefined;
  }
}

/**
 * One ranged fetch, shared by every caller that asked for the same file while
 * it was pending. It has its OWN abort signal: a caller that leaves only drops
 * its claim, and the network work stops when the last one has gone. (Running
 * the fetch on the first caller's signal let a shelf tile scrolling away fail
 * the preview sheet that had joined it.)
 */
interface Flight {
  outcome: Promise<DrivePreviewOutcome>;
  promote(priority: DrivePreviewPriority): void;
  controller: AbortController;
  claims: number;
  md5Checksum?: string;
  /** Whether this fetch may open sign-in UI (the starting caller's choice). */
  interactive: boolean;
}

export class DriveMetadataService {
  private readonly log: NonNullable<DriveMetadataServicePorts['log']>;
  private readonly scheduler: PriorityScheduler;
  private readonly inflight = new Map<string, Flight>();

  constructor(private readonly ports: DriveMetadataServicePorts) {
    this.log = ports.log ?? noopLog;
    this.scheduler = new PriorityScheduler(ports.concurrency ?? 4);
  }

  /**
   * Resolve a preview for a Drive file: fresh cache hit → returned instantly;
   * otherwise a scheduled ranged fetch (deduped per fileId). A cached row whose
   * md5 no longer matches the live index is treated as stale and re-fetched.
   *
   * Aborting `signal` withdraws only this caller; a fetch it shares with others
   * carries on for them. Joining a queued fetch raises it to this caller's
   * priority, so a tap on a tile still preempts the background queue.
   */
  async getPreview(fileId: string, opts: GetPreviewOptions = {}): Promise<DrivePreviewOutcome> {
    const entry = this.ports.index.getEntry(fileId);
    if (!entry) return { status: 'gone' };

    const cached = await this.ports.cache.get(fileId).catch(() => undefined);
    if (cached && cached.md5Checksum === entry.md5Checksum) {
      if (cached.status === 'unextractable') return { status: 'unextractable' };
      return { status: 'ok', preview: this.toPreview(fileId, entry.md5Checksum, cached) };
    }

    const pending = this.inflight.get(fileId);
    if (!pending || pending.md5Checksum !== entry.md5Checksum) {
      return this.claim(this.startFlight(fileId, entry, opts), opts.signal);
    }
    pending.promote(opts.priority ?? 'viewport');
    const outcome = await this.claim(pending, opts.signal);
    // A silent fetch was refused for want of a token; this caller is a user
    // gesture that is allowed to ask for one, so ask instead of giving up.
    if (outcome.status === 'auth' && opts.interactive && !pending.interactive && !opts.signal?.aborted) {
      return this.getPreview(fileId, opts);
    }
    return outcome;
  }

  /** Schedule the ranged fetch for a file and register it for later callers to join. */
  private startFlight(fileId: string, entry: DriveIndexEntry, opts: GetPreviewOptions): Flight {
    const controller = new AbortController();
    const { result, promote } = this.fetchAndCache(fileId, entry, {
      ...opts,
      signal: controller.signal,
    });
    const flight: Flight = {
      outcome: result.finally(() => this.retireFlight(fileId, flight)),
      promote,
      controller,
      claims: 0,
      md5Checksum: entry.md5Checksum,
      interactive: opts.interactive ?? false,
    };
    this.inflight.set(fileId, flight);
    return flight;
  }

  private retireFlight(fileId: string, flight: Flight): void {
    if (this.inflight.get(fileId) === flight) this.inflight.delete(fileId);
  }

  /** Wait for a flight on behalf of one caller, until that caller's signal aborts. */
  private claim(flight: Flight, signal?: AbortSignal): Promise<DrivePreviewOutcome> {
    flight.claims += 1;
    return new Promise((resolve, reject) => {
      const leave = () => {
        flight.claims -= 1;
        if (flight.claims === 0) {
          // Nobody is waiting any more: stop the download, and retire the
          // flight NOW so the next caller starts a fresh one instead of
          // joining a fetch that can only fail.
          for (const [fileId, current] of this.inflight) {
            if (current === flight) this.inflight.delete(fileId);
          }
          flight.controller.abort();
        }
        resolve({ status: 'error' });
      };
      if (signal?.aborted) {
        leave();
        return;
      }
      signal?.addEventListener('abort', leave, { once: true });
      flight.outcome.then(resolve, reject).finally(() => signal?.removeEventListener('abort', leave));
    });
  }

  /** Cache-only read (no network). Used by ambient surfaces that must not fetch. */
  async getCached(fileId: string): Promise<DriveEpubPreview | undefined> {
    const entry = this.ports.index.getEntry(fileId);
    const cached = await this.ports.cache.get(fileId).catch(() => undefined);
    if (!cached) return undefined;
    // Only serve a cache hit that still matches the index md5 (or when md5 is
    // unknown on both sides). Stale rows are hidden rather than shown wrong.
    if (entry && cached.md5Checksum !== entry.md5Checksum) return undefined;
    if (cached.status === 'unextractable') return undefined;
    return this.toPreview(fileId, cached.md5Checksum, cached);
  }

  private toPreview(
    fileId: string,
    md5Checksum: string | undefined,
    cached: CachedDrivePreview,
  ): DriveEpubPreview {
    return {
      fileId,
      md5Checksum,
      status: 'ok',
      title: cached.title,
      author: cached.author,
      description: cached.description,
      language: cached.language,
      identifiers: cached.identifiers,
      cover: cached.cover,
    };
  }

  private fetchAndCache(
    fileId: string,
    entry: DriveIndexEntry,
    opts: GetPreviewOptions,
  ): ScheduledTask<DrivePreviewOutcome> {
    const priority = opts.priority ?? 'viewport';
    return this.scheduler.run(priority, async (): Promise<DrivePreviewOutcome> => {
      // Every caller left while this waited its turn: don't touch the network.
      if (opts.signal?.aborted) return { status: 'error' };
      const reqOpts: DriveRequestOptions = { interactive: opts.interactive, signal: opts.signal };
      const port: RangeReader = {
        size: entry.size,
        readRange: (start, end) => this.ports.client.downloadFileRange(fileId, start, end, reqOpts),
      };
      try {
        const raw = await readRemoteEpubPreview(port);
        const cover = raw.cover
          ? new Blob([raw.cover.bytes], { type: raw.cover.mediaType })
          : undefined;
        const preview: DriveEpubPreview = {
          fileId,
          md5Checksum: entry.md5Checksum,
          status: 'ok',
          title: raw.title ? sanitizeMetadata(raw.title) : undefined,
          author: raw.author ? sanitizeMetadata(raw.author) : undefined,
          description: raw.description ? sanitizeMetadata(raw.description) : undefined,
          language: raw.language,
          identifiers: raw.identifiers,
          cover,
        };
        await this.ports.cache
          .put({
            fileId,
            md5Checksum: entry.md5Checksum,
            status: 'ok',
            title: preview.title,
            author: preview.author,
            description: preview.description,
            language: preview.language,
            identifiers: preview.identifiers,
            cover,
          })
          .catch((err) => this.log.warn(`Preview cache write failed for ${fileId}:`, err));
        return { status: 'ok', preview };
      } catch (error) {
        return this.classifyError(fileId, entry, error, opts.signal);
      }
    });
  }

  /**
   * R7 trickle: hydrate one batch of not-yet-cached index entries at 'trickle'
   * priority (preempted by any interactive/viewport work). Ordered
   * most-recently-modified first (a proxy for "new on Drive"). This is the pure
   * engine — the boot task owns the guards (online/token/consent) and the
   * cadence; the service just does the work when asked and
   * never triggers a scan (it reads the persisted index only). Stops the batch
   * early on an auth/offline outcome so it doesn't hammer a closed door.
   *
   * Staleness (md5 changed on a re-upload) is deliberately NOT chased here —
   * that refresh happens on demand when the file is next viewed — so a batch is
   * an O(index) set-diff, not a per-file cache read.
   */
  async hydrateBatch(
    opts: { batchSize?: number; signal?: AbortSignal } = {},
  ): Promise<{ attempted: number; hydrated: number; remaining: number }> {
    const batchSize = opts.batchSize ?? 30;
    const index = this.ports.index.getIndex().filter((e) => e.size > 0);
    const cachedIds = new Set(await this.ports.cache.listFileIds().catch(() => []));
    // Only the uncached remainder is ordered: most of a settled index is cached.
    const needing = index
      .filter((e) => !cachedIds.has(e.id))
      .sort((a, b) => (b.modifiedTime ?? '').localeCompare(a.modifiedTime ?? ''));
    const targets = needing.slice(0, batchSize);

    let hydrated = 0;
    let attempted = 0;
    for (const entry of targets) {
      if (opts.signal?.aborted) break;
      attempted += 1;
      const outcome = await this.getPreview(entry.id, {
        priority: 'trickle',
        interactive: false,
        signal: opts.signal,
      });
      if (outcome.status === 'ok' || outcome.status === 'unextractable') hydrated += 1;
      if (outcome.status === 'auth' || outcome.status === 'offline') break;
    }

    // Opportunistic eviction keyed to the live index (drops orphans + LRU).
    await this.ports.cache.runEviction(new Set(index.map((e) => e.id))).catch(() => {});

    return { attempted, hydrated, remaining: Math.max(0, needing.length - attempted) };
  }

  private async classifyError(
    fileId: string,
    entry: DriveIndexEntry,
    error: unknown,
    signal?: AbortSignal,
  ): Promise<DrivePreviewOutcome> {
    if (error instanceof UnextractableEpubError) {
      // Negative cache: don't retry a broken file until its md5 changes.
      await this.ports.cache
        .put({ fileId, md5Checksum: entry.md5Checksum, status: 'unextractable' })
        .catch(() => {});
      return { status: 'unextractable' };
    }
    if (error instanceof DriveRangeUnsupportedError) {
      // Environmental (a proxy stripped Range); not the file's fault — no cache.
      this.log.warn(`Ranged download unsupported for ${fileId}; skipping preview.`);
      return { status: 'unsupported' };
    }
    if (error instanceof GoogleAuthRequiredError) {
      return { status: 'auth' };
    }
    if (error instanceof AppError && error.code === 'NET_OFFLINE') {
      return { status: 'offline' };
    }
    if (error instanceof DriveApiError && error.status === 404) {
      await this.ports.cache.delete(fileId).catch(() => {});
      this.ports.index.onFileGone?.(fileId);
      return { status: 'gone' };
    }
    if (signal?.aborted) return { status: 'error' }; // Cancelled, not a failure to report.
    this.log.warn(`Preview fetch failed for ${fileId}:`, error);
    return { status: 'error' };
  }
}
