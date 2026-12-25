/**
 * Shared helper that turns an epoch time into a midnight-Pacific calendar-day
 * key. Imports nothing internal — only the `Intl` global — so kernel modules can
 * use it without violating the import rule.
 *
 * This key is the single source of truth for two things that must agree: when
 * the daily request budget resets, and the per-day stamp used to sum AI spend
 * across the user's devices. The governor here and the app-side cross-device
 * reconciler MUST produce identical keys — a mismatch would silently drop a
 * sibling device's spend — so both call THIS helper instead of each rolling
 * their own.
 */

/** Pad an integer to two digits for the day string. */
function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * One formatter for the process: constructing it loads locale and time-zone
 * data, and the governor keys every acquire and commit by day.
 */
let ptFormatter: Intl.DateTimeFormat | undefined;

/**
 * The midnight-PT day key (`YYYY-MM-DD` in America/Los_Angeles) for an epoch.
 * Uses `Intl` formatting so the runtime handles daylight-saving transitions,
 * avoiding the off-by-one errors a hand-rolled UTC offset would introduce.
 */
export function ptDayString(epochMs: number): string {
  ptFormatter ??= new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = ptFormatter.formatToParts(new Date(epochMs));
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  // en-CA already yields YYYY-MM-DD, but assemble defensively so locale data
  // changes cannot reorder the key.
  return `${year}-${pad2(Number(month))}-${pad2(Number(day))}`;
}

/**
 * Milliseconds the PT day containing `epochMs` has been running, to the minute —
 * how long a daily counter has been filling. Read off the Pacific wall clock, so
 * on the two days a year the clocks change it is an hour out.
 */
export function msSincePtDayStart(epochMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(epochMs));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return (get('hour') * 60 + get('minute')) * 60_000;
}

/**
 * Milliseconds from `epochMs` to the next midnight-Pacific day boundary — the
 * moment a spent daily budget becomes usable again. Probes forward one hour at
 * a time until the PT day key flips (DST-safe through `ptDayString`), so the
 * value is a coarse upper bound: at most one hour past the true boundary.
 */
export function msUntilNextPtDay(epochMs: number): number {
  const today = ptDayString(epochMs);
  for (let h = 1; h <= 26; h++) {
    const probe = epochMs + h * 3_600_000;
    if (ptDayString(probe) !== today) {
      return h * 3_600_000;
    }
  }
  return 24 * 3_600_000;
}
