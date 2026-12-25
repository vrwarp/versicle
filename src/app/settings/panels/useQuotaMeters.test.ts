/**
 * useQuotaMeters suite: the 1 s live-meter poll over the store-injected
 * `getQuotaSnapshot` (the governor mirror). Runs the REAL hook against the REAL
 * GenAI/device stores with a seeded snapshot — no module mocks.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useGenAIStore, DEFAULT_QUOTA_LIMITS } from '@store/useGenAIStore';
import { useDeviceStore } from '@store/useDeviceStore';
import type { LaneUsage } from '@kernel/quota';
import { useQuotaMeters } from './useQuotaMeters';

const LIMITS = { rpm: 100, tpm: 30_000, rpd: 1000 };

/** The hook sums the snapshot across EVERY known rate pool. */
const POOLS = Object.keys(DEFAULT_QUOTA_LIMITS).length;

const snapshot = (): Record<'fg' | 'fgd' | 'bg', LaneUsage> => ({
  fg: { rpm: 40, tpm: 12_000, rpd: 300, limits: LIMITS },
  fgd: { rpm: 2, tpm: 500, rpd: 300, limits: LIMITS },
  bg: { rpm: 5, tpm: 2_000, rpd: 120, limits: LIMITS },
});

describe('useQuotaMeters', () => {
  beforeEach(() => {
    act(() => {
      useDeviceStore.setState({ devices: {} });
      // A NEW snapshot object per call — the governor mirror behaves this way,
      // and it is why identity comparison alone could never settle.
      useGenAIStore.setState({ getQuotaSnapshot: () => snapshot() });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    act(() => {
      useGenAIStore.setState({ getQuotaSnapshot: undefined });
    });
  });

  it('derives the meters from the injected snapshot', () => {
    const { result } = renderHook(() => useQuotaMeters());

    // fg meter covers BOTH foreground lanes (fg + fgd); rpd is not summed
    // across lanes, but every figure IS summed across pools.
    expect(result.current.fg).toMatchObject({
      rpm: 42 * POOLS,
      tpm: 12_500 * POOLS,
      rpd: 300 * POOLS,
    });
    expect(result.current.bg).toMatchObject({ rpm: 5 * POOLS, tpm: 2_000 * POOLS, rpd: 120 * POOLS });
    expect(result.current.activePools.length).toBeGreaterThan(0);
  });

  describe('regression: the daily time-to-exhaustion is a daily figure', () => {
    const HOUR_MS = 3_600_000;
    const usage = (rpd: number, limits = LIMITS) => ({
      fg: { rpm: 0, tpm: 0, rpd, limits },
      fgd: { rpm: 0, tpm: 0, rpd, limits },
      bg: { rpm: 0, tpm: 0, rpd, limits },
    });

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(Date.UTC(2026, 5, 13, 19, 0, 0)); // 12:00 in Los Angeles
    });

    it('rates the day so far, not the last minute', () => {
      act(() => {
        useGenAIStore.setState({
          getQuotaSnapshot: (pool) => usage(pool === 'gemini-3.5-flash-lite' ? 750 : 0),
        });
      });
      const { result } = renderHook(() => useQuotaMeters());

      // 750 of 1000 in 12 hours leaves 250, or 4 hours — not 20 seconds.
      expect(result.current.etas.rpdMs).toBe(4 * HOUR_MS);
      expect(result.current.etas.rpdPool).toBe('gemini-3.5-flash-lite');
    });

    it("counts the other devices' embedding against the embedding pool only", () => {
      const now = Date.now();
      act(() => {
        useDeviceStore.setState({
          devices: {
            sibling: {
              id: 'sibling',
              name: 'Sibling',
              platform: 'iOS',
              browser: 'Safari',
              model: 'iPhone',
              userAgent: 'test',
              appVersion: '1.0.0',
              lastActive: now,
              created: now,
              profile: { theme: 'light', fontSize: 16, ttsVoiceURI: null, ttsRate: 1, ttsPitch: 1 },
              embedSpend: { day: '2026-06-13', rpd: 600, tpm: 0 },
            },
          },
        });
        // Every other pool has a ceiling the sibling's 600 requests would be close to.
        useGenAIStore.setState({
          getQuotaSnapshot: (pool) =>
            usage(0, pool === 'gemini-embedding-2' ? LIMITS : { rpm: 5, tpm: 250_000, rpd: 700 }),
        });
      });
      const { result } = renderHook(() => useQuotaMeters());

      expect(result.current.projectRpd).toBe(600);
      expect(result.current.etas.rpdPool).toBe('gemini-embedding-2');
      expect(result.current.etas.rpdMs).toBe((400 * 12 * HOUR_MS) / 600);
    });
  });

  /**
   * A poll that built a fresh meters object every second, whether or not a
   * single number had moved, would re-render GenAIPanel — and with it the
   * ~900-line GenAISettingsTab (every meter bar in it), which is an unmemoized
   * child. That is the render the bail-out removes. The tab keeps its OWN 1 s
   * `setTick` interval and still commits once a second, so what this buys is
   * one tab render a second instead of two, not an idle tab.
   */
  describe('regression: an unchanged meter does not re-render the panel', () => {
    it('keeps the same meters object across ticks while the snapshot is unchanged', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-15T19:10:00Z'));
      const { result } = renderHook(() => useQuotaMeters());

      const first = result.current;
      act(() => {
        vi.advanceTimersByTime(5000);
      });

      expect(result.current).toBe(first);
    });

    it('still updates when a number actually moves', () => {
      vi.useFakeTimers();
      let rpm = 40;
      act(() => {
        useGenAIStore.setState({
          getQuotaSnapshot: () => ({ ...snapshot(), fg: { rpm, tpm: 12_000, rpd: 300, limits: LIMITS } }),
        });
      });
      const { result } = renderHook(() => useQuotaMeters());
      const before = result.current;

      rpm = 55;
      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(result.current).not.toBe(before);
      expect(result.current.fg.rpm).toBe(57 * POOLS); // (55 fg + 2 fgd) per pool
    });
  });

  describe('regression: the daily estimate uses the daily rate', () => {
    const rpdEtaAt = (iso: string, used: number) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(iso));
      act(() => {
        useGenAIStore.setState({
          getQuotaSnapshot: () => ({ ...snapshot(), bg: { rpm: 0, tpm: 0, rpd: used, limits: LIMITS } }),
        });
      });
      return renderHook(() => useQuotaMeters()).result.current.etas.rpdMs;
    };
    const HOUR = 3_600_000;

    it('estimates hours, not minutes, from what the day has used so far', () => {
      // Noon Pacific with 800 of 1000 used: about 3 more hours at that rate.
      const eta = rpdEtaAt('2026-06-15T19:00:00Z', 800);
      expect(eta).toBeGreaterThan(2.5 * HOUR);
      expect(eta).toBeLessThan(3.5 * HOUR);
    });

    it('gives no estimate when the counter resets before the limit is reached', () => {
      expect(rpdEtaAt('2026-06-15T19:00:00Z', 120)).toBeNull();
    });
  });
});
