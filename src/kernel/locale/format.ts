/**
 * Locale-aware formatters — the ONE home for user-facing date/time/number
 * formatting.
 *
 * All formatters resolve the UI locale via {@link getUILocale}
 * (kernel/locale/uiLocale.ts — the two-locale rule: these take the UI
 * locale; `book.language` keeps governing segmentation/voices/pinyin and
 * is never passed here). Instances are cached per (locale, options) —
 * the segmenterCache pattern: constructing Intl formatters loads locale
 * data and is expensive.
 *
 * Every function takes an optional trailing `locale` override — used by
 * the unit suite to pin output to known locales, never by production
 * call sites.
 *
 * Lint: `toLocale*` calls are banned outside this directory
 * (eslint no-restricted-syntax).
 */
import { getUILocale, onUILocaleChange } from './uiLocale';

const dateTimeCache = new Map<string, Intl.DateTimeFormat>();
const numberCache = new Map<string, Intl.NumberFormat>();
const rtfCache = new Map<string, Intl.RelativeTimeFormat>();
const collatorCache = new Map<string, Intl.Collator>();

// A locale change invalidates every cached instance.
onUILocaleChange(() => {
  dateTimeCache.clear();
  numberCache.clear();
  rtfCache.clear();
  collatorCache.clear();
});

function dateTimeFormat(options: Intl.DateTimeFormatOptions, locale?: string): Intl.DateTimeFormat {
  const loc = locale ?? getUILocale();
  const key = `${loc}|${JSON.stringify(options)}`;
  let fmt = dateTimeCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(loc, options);
    dateTimeCache.set(key, fmt);
  }
  return fmt;
}

function numberFormat(options: Intl.NumberFormatOptions, locale?: string): Intl.NumberFormat {
  const loc = locale ?? getUILocale();
  const key = `${loc}|${JSON.stringify(options)}`;
  let fmt = numberCache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(loc, options);
    numberCache.set(key, fmt);
  }
  return fmt;
}

type DateInput = Date | number | string;

function toDate(input: DateInput): Date {
  return input instanceof Date ? input : new Date(input);
}

/** Date only — `6/12/26` (en-US). */
export function formatDate(input: DateInput, locale?: string): string {
  return dateTimeFormat({ dateStyle: 'short' }, locale).format(toDate(input));
}

/** Time only, hour+minute — `3:42 PM` (en-US). */
export function formatTime(input: DateInput, locale?: string): string {
  return dateTimeFormat({ timeStyle: 'short' }, locale).format(toDate(input));
}

/** Date + time, both short — `6/12/26, 3:42 PM` (en-US). */
export function formatDateTime(input: DateInput, locale?: string): string {
  return dateTimeFormat({ dateStyle: 'short', timeStyle: 'short' }, locale).format(toDate(input));
}

/**
 * Relative time for a past (or future) timestamp — `5m ago`, `3h ago`,
 * `now` (en). Falls back to {@link formatDate} beyond 7 days.
 */
export function formatRelativeTime(timestamp: number, nowMs: number = Date.now(), locale?: string): string {
  const loc = locale ?? getUILocale();
  let rtf = rtfCache.get(loc);
  if (!rtf) {
    rtf = new Intl.RelativeTimeFormat(loc, { numeric: 'auto', style: 'narrow' });
    rtfCache.set(loc, rtf);
  }

  const diffMs = timestamp - nowMs; // negative = past
  const absMs = Math.abs(diffMs);
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  if (absMs < MINUTE) return rtf.format(0, 'second'); // numeric:'auto' → "now" (en)
  if (absMs < HOUR) return rtf.format(Math.trunc(diffMs / MINUTE), 'minute');
  if (absMs < DAY) return rtf.format(Math.trunc(diffMs / HOUR), 'hour');
  if (absMs < 7 * DAY) return rtf.format(Math.trunc(diffMs / DAY), 'day');
  return formatDate(timestamp, locale);
}

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;

/**
 * Human byte size via Intl unit formatting — `1.5 MB`, `2 kB` (en).
 * Binary-1024 scaling, one decimal at most.
 */
export function formatBytes(bytes: number, locale?: string): string {
  const abs = Math.abs(bytes);
  // `!(abs >= 1)` (not `abs < 1`) so NaN lands on bytes instead of indexing past BYTE_UNITS.
  const exponent = !(abs >= 1) ? 0 : Math.min(Math.floor(Math.log(abs) / Math.log(1024)), BYTE_UNITS.length - 1);
  const value = bytes / 1024 ** exponent;
  return numberFormat(
    { style: 'unit', unit: BYTE_UNITS[exponent], unitDisplay: 'short', maximumFractionDigits: exponent === 0 ? 0 : 1 },
    locale,
  ).format(value);
}

/** Format a number with commas — `12,500` (en-US). */
export function formatNumber(value: number, locale?: string): string {
  return numberFormat({}, locale).format(value);
}

/** Percentage from a 0..1 ratio — `42%` (en). */
export function formatPercent(ratio: number, locale?: string): string {
  return numberFormat({ style: 'percent', maximumFractionDigits: 0 }, locale).format(ratio);
}

/**
 * Duration from minutes — `2h 5m` / `12m` (en), via Intl unit parts.
 */
export function formatDuration(totalMinutes: number, locale?: string): string {
  const minutes = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const minuteFmt = numberFormat({ style: 'unit', unit: 'minute', unitDisplay: 'narrow' }, locale);
  if (hours <= 0) return minuteFmt.format(rest);
  const hourFmt = numberFormat({ style: 'unit', unit: 'hour', unitDisplay: 'narrow' }, locale);
  return `${hourFmt.format(hours)} ${minuteFmt.format(rest)}`;
}

const HAN_DIGITS: Readonly<Record<string, number>> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const HAN_UNITS: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000 };
const VOLUME_PARTS: Readonly<Record<string, number>> = { 上: 1, 中: 2, 下: 3 };

const HAN_INITIAL_RE = /^\p{Script=Han}/u;
/** 《三体》 files under 三: the bracket is not part of the name. */
const LEADING_BRACKETS_RE = /^[\s《〈「『【]+/;
const NUMERAL = '[零〇一二两兩三四五六七八九十百千]+';
/** 第十卷, 卷二 (at a word end), （三） — with the one character before the numeral. */
const HAN_ORDINAL_RE = new RegExp(
  `第${NUMERAL}|卷${NUMERAL}(?![\\p{L}\\p{N}])|[（(【〔［\\[]${NUMERAL}(?=[）)】〕］\\]])`,
  'gu',
);
/** （上）, 上册, or a lone 上 after a space at the end — not 天下 or 空中. */
const VOLUME_PART_RE = /[（(【〔［[][上中下](?=[）)】〕］\]])|[上中下](?=[册冊卷])|\s[上中下]$/gu;

function hanNumeralValue(numeral: string): number {
  const chars = Array.from(numeral);
  if (!chars.some((c) => c in HAN_UNITS)) {
    return Number(chars.map((c) => HAN_DIGITS[c]).join(''));
  }
  let total = 0;
  let digit = 0;
  for (const c of chars) {
    if (c in HAN_UNITS) {
      total += (digit || 1) * HAN_UNITS[c];
      digit = 0;
    } else {
      digit = HAN_DIGITS[c];
    }
  }
  return total + digit;
}

/**
 * Chinese volume numbering as digits, so numeric collation orders it: by
 * pinyin or code point 第二卷 precedes 第一卷 and 下 precedes 中.
 */
function titleSortKey(title: string): string {
  return title
    .replace(LEADING_BRACKETS_RE, '')
    .replace(HAN_ORDINAL_RE, (match) => match[0] + hanNumeralValue(match.slice(1)))
    .replace(VOLUME_PART_RE, (match) => match.slice(0, -1) + VOLUME_PARTS[match.slice(-1)]);
}

/**
 * Title comparator for sorted lists — cached `Intl.Collator` with numeric
 * collation ("Book 2" before "Book 10"). UI locale on purpose: per the
 * two-locale rule this does NOT switch to pinyin collation by
 * `book.language` (ADR §4) — only two Han titles are ordered by the titles'
 * own script. Chinese volume numbers compare by value.
 */
export function compareTitles(a: string, b: string, locale?: string): number {
  const keyA = titleSortKey(a);
  const keyB = titleSortKey(b);
  let loc = locale ?? getUILocale();
  // Only Chinese collation orders Han by reading; elsewhere it is code-point
  // order. Both titles must BEGIN in Han, or the order stops being transitive.
  if (!loc.startsWith('zh') && HAN_INITIAL_RE.test(keyA) && HAN_INITIAL_RE.test(keyB)) loc = 'zh';
  let collator = collatorCache.get(loc);
  if (!collator) {
    collator = new Intl.Collator(loc, { numeric: true, sensitivity: 'base' });
    collatorCache.set(loc, collator);
  }
  return collator.compare(keyA, keyB);
}
