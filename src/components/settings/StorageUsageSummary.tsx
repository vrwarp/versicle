import React, { useEffect, useState } from 'react';
import { formatBytes, formatPercent } from '@kernel/locale/format';

/**
 * Storage usage line for the Data Management settings tab — the
 * `navigator.storage.estimate()` surface (`storage.persist()` itself is
 * requested once after the first successful open by data/connection.ts).
 *
 * Self-contained on purpose: the tab is a props-fed presentational
 * component, and this is a read of a browser API with no app state — it
 * renders nothing when the API is unavailable (older WebViews, jsdom).
 */
export const StorageUsageSummary: React.FC<{
  /** Change this to measure again, e.g. after a repair has freed space. */
  refreshKey?: unknown;
}> = ({ refreshKey }) => {
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const storage = (globalThis as { navigator?: { storage?: StorageManager } }).navigator
      ?.storage;
    if (typeof storage?.estimate !== 'function') return;
    storage
      .estimate()
      .then(({ usage, quota }) => {
        if (!cancelled && typeof usage === 'number' && typeof quota === 'number' && quota > 0) {
          setEstimate({ usage, quota });
        }
      })
      .catch(() => {
        /* unavailable estimate just renders nothing */
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  if (!estimate) return null;
  const ratio = estimate.usage / estimate.quota;

  return (
    <p className="text-xs text-muted-foreground" data-testid="storage-usage-summary">
      Storage used: {formatBytes(estimate.usage)} of {formatBytes(estimate.quota)} (
      {ratio > 0 && ratio < 0.01 ? `less than ${formatPercent(0.01)}` : formatPercent(ratio)})
    </p>
  );
};
