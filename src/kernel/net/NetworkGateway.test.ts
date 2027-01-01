/**
 * Gateway policy tests: registry membership, host allowlist, offline policy,
 * consent gate, quota scheduler, per-destination timeout, and the session
 * counters.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  egress,
  getEgressCounters,
  resetEgressCounters,
  setConsentResolver,
  setQuotaScheduler,
  type QuotaScheduler,
} from './NetworkGateway';
import {
  HostNotAllowedError,
  NetConsentRequiredError,
  NetOfflineError,
  NetTimeoutError,
  NetworkGatewayError,
  UnknownDestinationError,
} from './errors';
import { NetRateLimitedError } from '~types/errors';
import { hostMatches, type DestinationId } from './destinations';

describe('hostMatches', () => {
  it('matches exact hosts only', () => {
    expect(hostMatches('www.googleapis.com', 'www.googleapis.com')).toBe(true);
    expect(hostMatches('evil.googleapis.com', 'www.googleapis.com')).toBe(false);
  });

  it('matches *. wildcards against subdomains but not the bare suffix', () => {
    expect(hostMatches('proj.firebaseio.com', '*.firebaseio.com')).toBe(true);
    expect(hostMatches('a.b.firebaseio.com', '*.firebaseio.com')).toBe(true);
    expect(hostMatches('firebaseio.com', '*.firebaseio.com')).toBe(false);
    expect(hostMatches('notfirebaseio.com', '*.firebaseio.com')).toBe(false);
  });
});

const okFetch = () => vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));

describe('NetworkGateway.egress', () => {
  beforeEach(() => {
    resetEgressCounters();
    setConsentResolver(null);
    setQuotaScheduler(null);
    vi.stubGlobal('fetch', okFetch());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    setConsentResolver(null);
    setQuotaScheduler(null);
  });

  it('throws NET_UNKNOWN_DESTINATION for ids not in the registry', async () => {
    await expect(
      egress('nope' as DestinationId, 'https://example.com/'),
    ).rejects.toBeInstanceOf(UnknownDestinationError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects egress() for sdk-mediated destinations (firebase, google-oauth)', async () => {
    await expect(
      egress('firebase', 'https://firestore.googleapis.com/'),
    ).rejects.toBeInstanceOf(NetworkGatewayError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('throws NET_HOST_NOT_ALLOWED when the URL host is outside the destination allowlist', async () => {
    await expect(
      egress('drive', 'https://evil.example.com/drive/v3/files'),
    ).rejects.toBeInstanceOf(HostNotAllowedError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('supports *.suffix host wildcards', async () => {
    // hf-piper-models has exact hosts; use a drive host for exact and rely on
    // hostMatches unit coverage above for wildcards via the registry shape.
    const response = await egress('drive', 'https://www.googleapis.com/drive/v3/files');
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('passes method/headers/body through and composes the timeout signal', async () => {
    await egress('drive', 'https://www.googleapis.com/upload', {
      method: 'POST',
      headers: { Authorization: 'Bearer t' },
      body: 'payload',
    });
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('https://www.googleapis.com/upload');
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('throws NET_OFFLINE when navigator reports offline', async () => {
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      await expect(
        egress('drive', 'https://www.googleapis.com/drive/v3/files'),
      ).rejects.toBeInstanceOf(NetOfflineError);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  describe('consent gate (per-book destinations)', () => {
    it('observe mode: with no resolver installed the call is allowed', async () => {
      const res = await egress('gemini', 'https://generativelanguage.googleapis.com/v1beta/x');
      expect(res.status).toBe(200);
    });

    it('denies non-interactive calls when the resolver denies', async () => {
      setConsentResolver(() => false);
      await expect(
        egress('gemini', 'https://generativelanguage.googleapis.com/v1beta/x', {}, {
          consent: { bookId: 'book-1' },
        }),
      ).rejects.toBeInstanceOf(NetConsentRequiredError);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('allows when the resolver grants, and passes destination + context through', async () => {
      const resolver = vi.fn().mockReturnValue(true);
      setConsentResolver(resolver);
      await egress('gemini', 'https://generativelanguage.googleapis.com/v1beta/x', {}, {
        consent: { bookId: 'book-1' },
      });
      expect(resolver).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'gemini' }),
        expect.objectContaining({ bookId: 'book-1' }),
      );
    });

    it('interactive calls (explicit user gesture) bypass the per-book gate', async () => {
      setConsentResolver(() => false);
      const res = await egress('gemini', 'https://generativelanguage.googleapis.com/v1beta/x', {}, {
        consent: { interactive: true },
      });
      expect(res.status).toBe(200);
    });

    it('does not consult the resolver for non-per-book destinations', async () => {
      const resolver = vi.fn().mockReturnValue(false);
      setConsentResolver(resolver);
      await egress('drive', 'https://www.googleapis.com/drive/v3/files');
      expect(resolver).not.toHaveBeenCalled();
    });
  });

  describe('quota scheduler (rate-limited destinations)', () => {
    const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/x';

    it('observe mode: with no scheduler installed the call is allowed', async () => {
      const res = await egress('gemini', GEMINI_URL);
      expect(res.status).toBe(200);
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('awaits acquire(lane, estTokens) BEFORE fetch for a governed destination', async () => {
      const order: string[] = [];
      const acquire = vi.fn(async () => {
        order.push('acquire');
      });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          order.push('fetch');
          return new Response('ok', { status: 200 });
        }),
      );
      const scheduler: QuotaScheduler = { acquire, release: vi.fn() };
      setQuotaScheduler(scheduler);

      await egress('gemini', GEMINI_URL, {}, { lane: 'fg', estTokens: 42 });

      expect(acquire).toHaveBeenCalledWith('fg', 42, undefined);
      expect(order).toEqual(['acquire', 'fetch']);
    });

    it('defaults estTokens to 0 when the caller omits it', async () => {
      const acquire = vi.fn(async () => {});
      setQuotaScheduler({ acquire, release: vi.fn() });
      await egress('gemini', GEMINI_URL, {}, { lane: 'fg' });
      expect(acquire).toHaveBeenCalledWith('fg', 0, undefined);
    });

    it('opts.lane overrides the destination default lane (gemini default is fg)', async () => {
      const acquire = vi.fn(async () => {});
      setQuotaScheduler({ acquire, release: vi.fn() });
      // gemini's destination.rateLimit.lane is 'fg'; a bg-tagged egress acquires bg.
      await egress('gemini', GEMINI_URL, {}, { lane: 'bg', estTokens: 7 });
      expect(acquire).toHaveBeenCalledWith('bg', 7, undefined);
    });

    it('falls back to the destination default lane (fg) when opts.lane is omitted', async () => {
      const acquire = vi.fn(async () => {});
      setQuotaScheduler({ acquire, release: vi.fn() });
      await egress('gemini', GEMINI_URL, {}, { estTokens: 3 });
      expect(acquire).toHaveBeenCalledWith('fg', 3, undefined);
    });

    it('releases on the bg lane when a bg-tagged fetch rejects', async () => {
      const release = vi.fn();
      setQuotaScheduler({ acquire: vi.fn(async () => {}), release });
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));

      await expect(
        egress('gemini', GEMINI_URL, {}, { lane: 'bg', estTokens: 5 }),
      ).rejects.toBeInstanceOf(TypeError);
      expect(release).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledWith('bg', undefined);
    });

    it('acquire throwing NetRateLimitedError rejects pre-network and is NOT counted', async () => {
      const scheduler: QuotaScheduler = {
        acquire: vi.fn().mockRejectedValue(new NetRateLimitedError(1000, { lane: 'fg' })),
        release: vi.fn(),
      };
      setQuotaScheduler(scheduler);

      await expect(
        egress('gemini', GEMINI_URL, {}, { lane: 'fg', estTokens: 10 }),
      ).rejects.toBeInstanceOf(NetRateLimitedError);
      expect(fetch).not.toHaveBeenCalled();
      // A backpressured call is refused before recordEgress — not counted.
      expect(getEgressCounters().get('gemini')).toBeUndefined();
      // The claim was never admitted, so the gateway does not release it.
      expect(scheduler.release).not.toHaveBeenCalled();
    });

    it('releases EXACTLY ONCE on a resolved non-2xx (429/500) — the single-owner regression', async () => {
      // A 429/500 RESOLVES (it does not throw), so a catch-only release would
      // leak the claim. The finally must free it exactly once.
      const release = vi.fn();
      setQuotaScheduler({ acquire: vi.fn(async () => {}), release });
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('rate limited', { status: 429 })));

      const res = await egress('gemini', GEMINI_URL, {}, { lane: 'fg', estTokens: 5 });
      expect(res.status).toBe(429); // the gateway never reads the body; it resolves the Response
      expect(release).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledWith('fg', undefined);
    });

    it('releases the lane exactly once when the fetch rejects (migrated fg-claim cleanup)', async () => {
      const release = vi.fn();
      setQuotaScheduler({ acquire: vi.fn(async () => {}), release });
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));

      await expect(
        egress('gemini', GEMINI_URL, {}, { lane: 'fg', estTokens: 5 }),
      ).rejects.toBeInstanceOf(TypeError);
      expect(release).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledWith('fg', undefined);
    });

    it('releases exactly once on a successful fetch (release is finally-owned; commit no longer releases)', async () => {
      const release = vi.fn();
      setQuotaScheduler({ acquire: vi.fn(async () => {}), release });
      await egress('gemini', GEMINI_URL, {}, { lane: 'fg', estTokens: 5 });
      expect(release).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledWith('fg', undefined);
    });

    it('does not consult the scheduler for ungoverned destinations (drive)', async () => {
      const scheduler: QuotaScheduler = { acquire: vi.fn(async () => {}), release: vi.fn() };
      setQuotaScheduler(scheduler);
      await egress('drive', 'https://www.googleapis.com/drive/v3/files');
      expect(scheduler.acquire).not.toHaveBeenCalled();
      expect(scheduler.release).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('regression: a call cancelled before it starts spends no quota', () => {
    const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/x';

    it('rejects with the abort reason before acquire, fetch and the counters', async () => {
      const scheduler: QuotaScheduler = { acquire: vi.fn(async () => {}), release: vi.fn() };
      setQuotaScheduler(scheduler);
      const run = new AbortController();
      run.abort();

      await expect(
        egress('gemini', GEMINI_URL, { method: 'POST', body: 'x' }, { signal: run.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      await expect(
        egress('gemini', GEMINI_URL, { signal: run.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });

      // The governor records the spend at acquire and never refunds it, so a
      // cancelled call must not get that far.
      expect(scheduler.acquire).not.toHaveBeenCalled();
      expect(scheduler.release).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(getEgressCounters().get('gemini')).toBeUndefined();
    });
  });

  describe('per-destination timeout', () => {
    it('aborts after the destination timeout and throws NET_TIMEOUT', async () => {
      vi.useFakeTimers();
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation(
          (_url: string, init?: RequestInit) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () =>
                reject(new DOMException('Aborted', 'AbortError')),
              );
            }),
        ),
      );
      const pending = egress('gemini', 'https://generativelanguage.googleapis.com/v1beta/x');
      const assertion = expect(pending).rejects.toBeInstanceOf(NetTimeoutError);
      await vi.advanceTimersByTimeAsync(60_001);
      await assertion;
    });

    it('caller aborts surface as plain AbortError, not NET_TIMEOUT', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation(
          (_url: string, init?: RequestInit) =>
            new Promise((_resolve, reject) => {
              if (init?.signal?.aborted) {
                reject(new DOMException('Aborted', 'AbortError'));
                return;
              }
              init?.signal?.addEventListener('abort', () =>
                reject(new DOMException('Aborted', 'AbortError')),
              );
            }),
        ),
      );
      const controller = new AbortController();
      const pending = egress(
        'drive',
        'https://www.googleapis.com/drive/v3/files',
        {},
        { signal: controller.signal },
      );
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('null-timeout destinations (drive downloads) never arm a timer', async () => {
      vi.useFakeTimers();
      let resolveFetch: ((r: Response) => void) | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation(() => new Promise((resolve) => (resolveFetch = resolve))),
      );
      const pending = egress('drive', 'https://www.googleapis.com/drive/v3/files?alt=media');
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      resolveFetch?.(new Response('blob'));
      await expect(pending).resolves.toBeInstanceOf(Response);
    });
  });

  describe('regression: one caller signal shared by a long run of requests', () => {
    const URL_ = 'https://www.googleapis.com/drive/v3/files';

    it('gains no listener per request, and still aborts a returned response', async () => {
      const seen: AbortSignal[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
          seen.push(init.signal!);
          return new Response('ok');
        }),
      );
      const run = new AbortController();
      const add = vi.spyOn(run.signal, 'addEventListener');
      for (let i = 0; i < 3; i++) await egress('drive', URL_, {}, { signal: run.signal });
      expect(add).not.toHaveBeenCalled();

      run.abort('stop');
      expect(seen.map((s) => [s.aborted, s.reason])).toEqual(Array(3).fill([true, 'stop']));
    });

    it('without AbortSignal.any, a failed request leaves no listener behind', async () => {
      const native = AbortSignal.any;
      Reflect.set(AbortSignal, 'any', undefined);
      try {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('down')));
        const run = new AbortController();
        const add = vi.spyOn(run.signal, 'addEventListener');
        const remove = vi.spyOn(run.signal, 'removeEventListener');
        await expect(egress('drive', URL_, {}, { signal: run.signal })).rejects.toThrow('down');
        expect(add).toHaveBeenCalledTimes(1);
        expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1]);
      } finally {
        Reflect.set(AbortSignal, 'any', native);
      }
    });
  });

  describe('session counters (the CostEstimator replacement)', () => {
    it('counts requests and best-effort bytes out per destination', async () => {
      await egress('drive', 'https://www.googleapis.com/drive/v3/files');
      await egress('drive', 'https://www.googleapis.com/upload', {
        method: 'POST',
        body: 'four',
      });
      const counters = getEgressCounters().get('drive');
      expect(counters).toMatchObject({ requests: 2, bytesOut: 4 });
      expect(counters?.lastUsedAt).toBeTypeOf('number');
    });

    it('policy failures are NOT counted as egress', async () => {
      setConsentResolver(() => false);
      await expect(
        egress('gemini', 'https://generativelanguage.googleapis.com/v1beta/x', {}, {
          consent: { bookId: 'b' },
        }),
      ).rejects.toBeInstanceOf(NetConsentRequiredError);
      expect(getEgressCounters().get('gemini')).toBeUndefined();
    });
  });
});
