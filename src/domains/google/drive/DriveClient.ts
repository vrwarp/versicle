/**
 * DriveClient — the Drive v3 REST client.
 *
 *  - All HTTP through `NetworkGateway.egress('drive', …)` (C9 boundary).
 *  - Typed errors: DriveApiError{status, reason} instead of message-prose
 *    (GG-7); auth failures surface as GoogleAuthRequiredError.
 *  - Token acquisition via GoogleAuthClient with an explicit
 *    interactive/silent split per call: background callers (scanner boot
 *    policy) stay silent; user-gesture callers may escalate to connect().
 *  - 401 → invalidate cached token, re-acquire, retry ONCE; a 403 with
 *    insufficient scope retries the same way (GG-1's failure mode was an
 *    opaque non-retried 403).
 *  - NO force-disconnect on errors (GG-2): this client never touches
 *    persisted connection state.
 *  - Drive query values are escaped (GG-11).
 */
import { egress, type EgressFn } from '@kernel/net';
import type { GoogleAuthClient } from '../auth/GoogleAuthClient';
import { DriveApiError, DriveRangeUnsupportedError, handleDriveError } from './errors';
import type { DriveFile } from './types';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';

/** Folders listed at once during a recursive scan (two requests each). */
const LISTING_CONCURRENCY = 4;

/** Run at most `max` of the submitted tasks at a time, in submission order. */
function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running < max) running += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}

/** Default truncated-exponential-backoff ceiling for server 429/403 rate limits. */
const RATE_LIMIT_MAX_BACKOFF_MS = 32_000;
/** Default number of backoff retries before a rate-limit response is returned as-is. */
const RATE_LIMIT_MAX_RETRIES = 4;

/** Abortable sleep used between rate-limit retries (injectable for tests). */
function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export interface DriveRequestOptions {
  /**
   * True when an explicit user gesture drove this call: token acquisition
   * may open login UI (getTokenInteractive). Defaults to false — silent.
   */
  interactive?: boolean;
  signal?: AbortSignal;
}

/** Escape a value for embedding in a Drive `q` query string (GG-11). */
export function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

interface DriveErrorBody {
  error?: { message?: string; errors?: { reason?: string }[] };
}

export class DriveClient {
  /** Counts token invalidations, so one rejected token is dropped once. */
  private invalidations = 0;

  constructor(
    private readonly deps: {
      auth: GoogleAuthClient;
      /** Injected for tests; production passes the kernel gateway. */
      egress?: EgressFn;
      /** Injected for tests so backoff waits are instant; production sleeps for real. */
      sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
      /** Backoff retry budget for server 429/403 rate-limit responses. */
      maxRateLimitRetries?: number;
    },
  ) {}

  private get egress(): EgressFn {
    return this.deps.egress ?? egress;
  }

  private get sleep(): (ms: number, signal?: AbortSignal) => Promise<void> {
    return this.deps.sleep ?? defaultSleep;
  }

  private acquireToken(opts: DriveRequestOptions): Promise<string> {
    return opts.interactive
      ? this.deps.auth.getTokenInteractive('drive')
      : this.deps.auth.getToken('drive');
  }

  /**
   * Authenticated fetch with two layered retry policies:
   *  - 401 (and 403 insufficient scope) invalidates the cached token,
   *    re-acquires, and retries ONCE.
   *  - server 429 / 403 rate-limit (rateLimitExceeded / userRateLimitExceeded)
   *    backs off with truncated exponential backoff and retries, up to the
   *    configured budget. This is the client half of the quota-safety design:
   *    ranged-preview traffic can burst against Drive's per-user ceiling, and
   *    Google's prescribed handling for a 429 is exactly this backoff.
   */
  async fetchWithAuth(
    url: string,
    options: RequestInit = {},
    opts: DriveRequestOptions = {},
  ): Promise<Response> {
    const makeRequest = (authToken: string) =>
      this.egress(
        'drive',
        url,
        {
          ...options,
          headers: { ...options.headers, Authorization: `Bearer ${authToken}` },
        },
        { signal: opts.signal },
      );

    const maxRetries = this.deps.maxRateLimitRetries ?? RATE_LIMIT_MAX_RETRIES;
    let rateLimitAttempt = 0;

    for (;;) {
      let token = await this.acquireToken(opts);
      const seenInvalidations = this.invalidations;
      let response = await makeRequest(token);

      if (
        response.status === 401 ||
        (response.status === 403 && (await this.isInsufficientScope(response)))
      ) {
        // Token rejected server-side: drop the cache and re-acquire. Silent
        // callers get GoogleAuthRequiredError from getToken() here — the
        // typed reconnect signal (NEVER a popup, NEVER a forced disconnect).
        // A concurrent request rejected alongside this one may have dropped
        // the token already; dropping again would discard its replacement.
        if (seenInvalidations === this.invalidations) {
          this.invalidations += 1;
          this.deps.auth.invalidateToken('drive');
        }
        token = await this.acquireToken(opts);
        response = await makeRequest(token);
      }

      if (
        rateLimitAttempt < maxRetries &&
        !opts.signal?.aborted &&
        (await this.isRateLimited(response))
      ) {
        rateLimitAttempt += 1;
        // min(2^n * 1s + jitter, 32s) — Google's truncated exponential backoff.
        const base = Math.min(2 ** rateLimitAttempt * 1000, RATE_LIMIT_MAX_BACKOFF_MS);
        const delay = Math.min(base + Math.floor(Math.random() * 1000), RATE_LIMIT_MAX_BACKOFF_MS);
        await this.sleep(delay, opts.signal);
        continue;
      }

      return response;
    }
  }

  /**
   * True for a server-sent rate-limit response the client should back off on:
   * any 429, or a 403 whose reason is rateLimitExceeded / userRateLimitExceeded
   * (distinct from a 403 insufficient-scope, which the token-refresh path owns).
   */
  private async isRateLimited(response: Response): Promise<boolean> {
    if (response.status === 429) return true;
    if (response.status !== 403) return false;
    try {
      const body = (await response.clone().json()) as DriveErrorBody;
      const reasons = body.error?.errors?.map((e) => e.reason) ?? [];
      return reasons.includes('rateLimitExceeded') || reasons.includes('userRateLimitExceeded');
    } catch {
      return false;
    }
  }

  private async isInsufficientScope(response: Response): Promise<boolean> {
    try {
      const body = (await response.clone().json()) as DriveErrorBody;
      const reasons = body.error?.errors?.map((e) => e.reason) ?? [];
      return (
        reasons.includes('insufficientPermissions') ||
        (body.error?.message ?? '').toLowerCase().includes('insufficient')
      );
    } catch {
      return false;
    }
  }

  private async throwResponseError(response: Response, operation: string): Promise<never> {
    const body = (await response
      .json()
      .catch(() => ({ error: { message: response.statusText } }))) as DriveErrorBody;
    throw new DriveApiError(
      body.error?.message || `Failed to ${operation}: ${response.status}`,
      response.status,
      body.error?.errors?.[0]?.reason,
    );
  }

  /** List folders within a parent folder (paginated). */
  async listFolders(parentId = 'root', opts: DriveRequestOptions = {}): Promise<DriveFile[]> {
    try {
      const query = `'${escapeDriveQueryValue(parentId)}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
      const params = new URLSearchParams({
        q: query,
        fields: 'nextPageToken, files(id, name, mimeType, parents)',
        orderBy: 'folder,name_natural',
        pageSize: '1000',
      });

      let allFolders: DriveFile[] = [];
      let pageToken: string | undefined = undefined;

      do {
        if (pageToken) params.set('pageToken', pageToken);
        else params.delete('pageToken');

        const response = await this.fetchWithAuth(
          `${DRIVE_API_BASE}/files?${params.toString()}`,
          {},
          opts,
        );
        if (!response.ok) await this.throwResponseError(response, 'list folders');

        const data = await response.json();
        allFolders = allFolders.concat(data.files || []);
        pageToken = data.nextPageToken;
      } while (pageToken);

      return allFolders;
    } catch (error) {
      handleDriveError(error, 'listFolders');
    }
  }

  /** Get metadata for a specific folder/file. */
  async getFolderMetadata(folderId: string, opts: DriveRequestOptions = {}): Promise<DriveFile> {
    try {
      const params = new URLSearchParams({
        fields: 'id, name, mimeType, parents, viewedByMeTime',
      });
      const response = await this.fetchWithAuth(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(folderId)}?${params.toString()}`,
        {},
        opts,
      );
      if (!response.ok) await this.throwResponseError(response, 'get folder metadata');
      return await response.json();
    } catch (error) {
      handleDriveError(error, 'getFolderMetadata');
    }
  }

  /** List files within a folder (non-recursive; paginated). */
  async listFiles(
    parentId: string,
    mimeType?: string,
    opts: DriveRequestOptions = {},
  ): Promise<DriveFile[]> {
    try {
      let query = `'${escapeDriveQueryValue(parentId)}' in parents and trashed = false`;
      if (mimeType) {
        query += ` and mimeType = '${escapeDriveQueryValue(mimeType)}'`;
      } else {
        query += ` and mimeType != 'application/vnd.google-apps.folder'`;
      }

      const params = new URLSearchParams({
        q: query,
        fields:
          'nextPageToken, files(id, name, mimeType, parents, size, md5Checksum, modifiedTime, viewedByMeTime)',
        orderBy: 'viewedByMeTime desc',
        pageSize: '1000',
      });

      let allFiles: DriveFile[] = [];
      let pageToken: string | undefined = undefined;

      do {
        if (pageToken) params.set('pageToken', pageToken);
        else params.delete('pageToken');

        const response = await this.fetchWithAuth(
          `${DRIVE_API_BASE}/files?${params.toString()}`,
          {},
          opts,
        );
        if (!response.ok) await this.throwResponseError(response, 'list files');

        const data = await response.json();
        allFiles = allFiles.concat(data.files || []);
        pageToken = data.nextPageToken;
      } while (pageToken);

      return allFiles;
    } catch (error) {
      handleDriveError(error, 'listFiles');
    }
  }

  /**
   * Recursively list all files starting from a parent folder (cycle-guarded).
   * Sibling folders are listed concurrently; results keep depth-first order.
   */
  async listFilesRecursive(
    parentId: string,
    mimeType?: string,
    opts: DriveRequestOptions = {},
  ): Promise<DriveFile[]> {
    const limit = createLimiter(LISTING_CONCURRENCY);
    const visited = new Set<string>();
    let failed = false;

    const walk = async (folderId: string): Promise<DriveFile[]> => {
      if (visited.has(folderId)) {
        console.warn(`Cycle detected in Drive folder structure: ${folderId}`);
        return [];
      }
      visited.add(folderId);

      const [files, folders] = await limit(async () => {
        // A failed scan is discarded whole: queued folders send nothing.
        if (failed) return [[], []] as [DriveFile[], DriveFile[]];
        try {
          return await Promise.all([
            this.listFiles(folderId, mimeType, opts),
            this.listFolders(folderId, opts),
          ]);
        } catch (error) {
          failed = true;
          throw error;
        }
      });

      const children = await Promise.all(folders.map((folder) => walk(folder.id)));
      return [...files, ...children.flat()];
    };

    return walk(parentId);
  }

  /** Download a file by id as a Blob. */
  async downloadFile(fileId: string, opts: DriveRequestOptions = {}): Promise<Blob> {
    try {
      const response = await this.fetchWithAuth(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`,
        {},
        opts,
      );
      if (!response.ok) await this.throwResponseError(response, 'download file');
      return await response.blob();
    } catch (error) {
      handleDriveError(error, 'downloadFile');
    }
  }

  /**
   * Download a byte range of a file (`Range: bytes=start-end`, inclusive) as
   * an ArrayBuffer — the primitive behind partial-fetch EPUB previews. Asserts
   * a `206 Partial Content`: a `200 OK` means the server ignored the Range
   * header and would stream the whole file, so the body is cancelled and
   * {@link DriveRangeUnsupportedError} is thrown for the caller to fall back on
   * (never a silent multi-MB buffer). `end` is inclusive per the HTTP Range
   * spec; callers pass the last wanted byte index.
   */
  async downloadFileRange(
    fileId: string,
    start: number,
    end: number,
    opts: DriveRequestOptions = {},
  ): Promise<ArrayBuffer> {
    try {
      const response = await this.fetchWithAuth(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`,
        { headers: { Range: `bytes=${start}-${end}` } },
        opts,
      );
      if (response.status === 200) {
        // Range ignored: don't buffer the whole file. Cancel and signal.
        await response.body?.cancel().catch(() => {});
        throw new DriveRangeUnsupportedError(fileId);
      }
      if (!response.ok) await this.throwResponseError(response, 'download file range');
      return await response.arrayBuffer();
    } catch (error) {
      handleDriveError(error, 'downloadFileRange');
    }
  }
}
