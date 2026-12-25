/**
 * useQuotaMeters (A7): live quota meters for the GenAI settings panel.
 *
 * Polls the store-injected `getQuotaSnapshot` (the `governor.snapshot()` mirror
 * wired in src/app/google/wireGoogle.ts) on an interval — the DiagnosticsTab
 * `exportDiagnostics` polling pattern. The project-wide RPD adds the A6
 * cross-device sibling sum to THIS device's own bg.rpd; the reconciler already
 * EXCLUDES this device (its spend lives in the governor counter), so there is no
 * double-count. Every figure derives from the snapshot — nothing fabricated.
 *
 * Co-located (not inlined in GenAIPanel.tsx) so the panel exports only its
 * component (`react-refresh/only-export-components` stays clean in
 * app/settings).
 */
import { useState, useEffect } from 'react';
import { useGenAIStore, DEFAULT_QUOTA_LIMITS } from '@store/useGenAIStore';
import { useDeviceStore } from '@store/useDeviceStore';
import { getDeviceId } from '@lib/device-id';
import { sumActiveDeviceSpend } from '@app/quota/embedSpendReconciler';
import { msUntilNextPtDay } from '@kernel/quota';
import type { QuotaMeters } from '@components/settings';

/** How often the live meters re-poll the injected snapshot. */
const METER_POLL_MS = 1000;
/** A rolling minute, for the RPM/TPM fill-rate ETA. */
const WINDOW_MS = 60_000;
const HOUR_MS = 3_600_000;

/**
 * ms until a metric exhausts at the current fill rate: remaining headroom
 * divided by the per-ms fill (`used / windowMs`). Returns null when idle (no
 * fill) or already at the limit — the tab renders that as a dash. Pure: derived
 * from the snapshot alone, so the ETA is reproducible from the meters.
 */
function fillEta(used: number, limit: number, windowMs = WINDOW_MS): number | null {
  if (used <= 0 || used >= limit) return null;
  const ratePerMs = used / windowMs;
  if (ratePerMs <= 0) return null;
  return (limit - used) / ratePerMs;
}

const EMPTY_METERS: QuotaMeters = {
  fg: { rpm: 0, tpm: 0, rpd: 0, limits: { rpd: 0 } },
  bg: { rpm: 0, tpm: 0, rpd: 0 },
  projectRpd: 0,
  activePools: [],
  etas: {
    rpmMs: null,
    rpmPool: null,
    tpmMs: null,
    tpmPool: null,
    rpdMs: null,
    rpdPool: null,
  },
};

/**
 * True when two meter snapshots carry the same numbers. The poll runs every
 * second while the GenAI tab is open and the figures are usually IDENTICAL
 * (nothing spent since the last tick), but a fresh object was set every time —
 * re-rendering GenAIPanel, and with it the ~900-line GenAISettingsTab, which is
 * a plain unmemoized child. Comparing here lets the hook return the PREVIOUS
 * object, which React treats as no change.
 *
 * What that removes is the PANEL's per-second render and the duplicate tab
 * render it caused: two tab renders a second become one. It does NOT leave the
 * settings tab idle — GenAISettingsTab runs its own 1 s `setTick` interval to
 * refresh its per-pool rows, so it still commits once a second on its own.
 * Ending that costs a change in the tab, not here.
 */
function sameMeters(a: QuotaMeters, b: QuotaMeters): boolean {
  return (
    a.fg.rpm === b.fg.rpm &&
    a.fg.tpm === b.fg.tpm &&
    a.fg.rpd === b.fg.rpd &&
    a.fg.limits.rpd === b.fg.limits.rpd &&
    a.bg.rpm === b.bg.rpm &&
    a.bg.tpm === b.bg.tpm &&
    a.bg.rpd === b.bg.rpd &&
    a.projectRpd === b.projectRpd &&
    a.etas.rpmMs === b.etas.rpmMs &&
    a.etas.rpmPool === b.etas.rpmPool &&
    a.etas.tpmMs === b.etas.tpmMs &&
    a.etas.tpmPool === b.etas.tpmPool &&
    a.etas.rpdMs === b.etas.rpdMs &&
    a.etas.rpdPool === b.etas.rpdPool &&
    a.activePools.length === b.activePools.length &&
    a.activePools.every((pool, i) => pool === b.activePools[i])
  );
}

export function useQuotaMeters(): QuotaMeters {
  const getQuotaSnapshot = useGenAIStore((s) => s.getQuotaSnapshot);
  const [meters, setMeters] = useState<QuotaMeters>(EMPTY_METERS);

  useEffect(() => {
    const tick = () => {
      if (!getQuotaSnapshot) {
        return;
      }

      const keys = Array.from(new Set([
        ...Object.keys(DEFAULT_QUOTA_LIMITS),
        ...Object.keys(useGenAIStore.getState().quotaLimitsMap || {})
      ]));

      let totalFgRpm = 0;
      let totalFgTpm = 0;
      let totalFgRpd = 0;
      let totalFgRpdLimit = 0;

      let totalBgRpm = 0;
      let totalBgTpm = 0;
      let totalBgRpd = 0;

      let totalProjectRpd = 0;
      const activePools: string[] = [];

      let minRpmMs: number | null = null;
      let minRpmPool: string | null = null;
      let minTpmMs: number | null = null;
      let minTpmPool: string | null = null;
      let minRpdMs: number | null = null;
      let minRpdPool: string | null = null;

      const activeDevices = useDeviceStore.getState().devices;
      const deviceId = getDeviceId();
      const nowMs = Date.now();
      // Daily counters start again at midnight Pacific, so a daily fill rate is
      // measured over the part of that day already gone. The reset time comes
      // in whole hours, rounded up; half an hour is the middle of that error.
      const msToReset = msUntilNextPtDay(nowMs);
      const dayElapsedMs = Math.max(HOUR_MS / 2, 24.5 * HOUR_MS - msToReset);

      for (const poolKey of keys) {
        const snapshot = getQuotaSnapshot(poolKey);
        if (!snapshot) continue;

        const { fg, fgd, bg } = snapshot;

        // The foreground meter covers ALL foreground work: interactive queries
        // (`fg`) AND embedding of the book being read (`fgd`). RPD is a single
        // shared daily counter (identical across lanes), so it is NOT summed.
        const fgRpm = fg.rpm + fgd.rpm;
        const fgTpm = fg.tpm + fgd.tpm;

        totalFgRpm += fgRpm;
        totalFgTpm += fgTpm;
        totalFgRpd += fg.rpd;
        totalFgRpdLimit += fg.limits.rpd;

        totalBgRpm += bg.rpm;
        totalBgTpm += bg.tpm;
        totalBgRpd += bg.rpd;

        // Sum this device's own background RPD spend
        totalProjectRpd += bg.rpd;

        if (fgRpm > 0 || bg.rpm > 0 || fg.rpd > 0 || bg.rpd > 0) {
          activePools.push(poolKey);
        }

        const rpmEta = fillEta(fgRpm, fg.limits.rpm);
        if (rpmEta !== null) {
          if (minRpmMs === null || rpmEta < minRpmMs) {
            minRpmMs = rpmEta;
            minRpmPool = poolKey;
          }
        }

        const tpmEta = fillEta(fgTpm, fg.limits.tpm);
        if (tpmEta !== null) {
          if (minTpmMs === null || tpmEta < minTpmMs) {
            minTpmMs = tpmEta;
            minTpmPool = poolKey;
          }
        }

        const poolProjectRpd = bg.rpd + sumActiveDeviceSpend(activeDevices, deviceId, nowMs);
        const rpdEta = fillEta(poolProjectRpd, fg.limits.rpd, dayElapsedMs);
        // At this rate the counter resets first: the limit will not be reached.
        if (rpdEta !== null && rpdEta < msToReset) {
          if (minRpdMs === null || rpdEta < minRpdMs) {
            minRpdMs = rpdEta;
            minRpdPool = poolKey;
          }
        }
      }

      // Add the other active devices' spend EXACTLY once
      totalProjectRpd += sumActiveDeviceSpend(activeDevices, deviceId, nowMs);

      const next: QuotaMeters = {
        fg: { rpm: totalFgRpm, tpm: totalFgTpm, rpd: totalFgRpd, limits: { rpd: totalFgRpdLimit } },
        bg: { rpm: totalBgRpm, tpm: totalBgTpm, rpd: totalBgRpd },
        projectRpd: totalProjectRpd,
        activePools,
        etas: {
          rpmMs: minRpmMs,
          rpmPool: minRpmPool,
          tpmMs: minTpmMs,
          tpmPool: minTpmPool,
          rpdMs: minRpdMs,
          rpdPool: minRpdPool,
        },
      };
      // Keep the PREVIOUS object when nothing moved: an unchanged meter must
      // not re-render the panel (React bails out on an identical reference).
      setMeters((prev) => (sameMeters(prev, next) ? prev : next));
    };

    tick();
    const interval = setInterval(tick, METER_POLL_MS);
    return () => clearInterval(interval);
  }, [getQuotaSnapshot]);

  return meters;
}
