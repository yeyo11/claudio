import i18n from 'i18next';
import { intlLocale } from '../i18n/language';
import { errorMessage as baseErrorMessage } from '@claudio/shared';

// Everything here follows the active UI language through Intl. The English output is the text
// these helpers produced by hand before (5s ago, 2h 5m, $0.12, 1.5 KB), which the e2e specs and
// the tests in test/format.test.ts pin down.

// Lists call these once per row: building an Intl formatter is far dearer than using one.
type Formatter = Intl.NumberFormat | Intl.RelativeTimeFormat | Intl.DateTimeFormat | Intl.ListFormat;
const formatters = new Map<string, Formatter>();
function cached<T extends Formatter>(key: string, make: (locale: string) => T): T {
  const locale = intlLocale();
  const id = `${locale}|${key}`;
  let formatter = formatters.get(id);
  if (!formatter) {
    formatter = make(locale);
    formatters.set(id, formatter);
  }
  return formatter as T;
}

type Unit = 'second' | 'minute' | 'hour' | 'day';

// The fields `toLocaleDateString`, `toLocaleTimeString` and `toLocaleString` print by default,
// through one formatter each instead of the one those methods build on every call
const DATE: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'numeric', day: 'numeric' };
const TIME: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: 'numeric', second: 'numeric' };
const dateTime = (key: string, options: Intl.DateTimeFormatOptions) => cached(`dt:${key}`, (l) => new Intl.DateTimeFormat(l, options));

// English keeps its narrow `2h 5m`; Spanish's narrow units run into the number (`5min`), so it
// gets the short ones, which are just as brief there (`2 h 5 min`).
const unit = (value: number, u: Unit) =>
  cached(`unit:${u}`, (l) =>
    new Intl.NumberFormat(l, { style: 'unit', unit: u, unitDisplay: l.startsWith('en') ? 'narrow' : 'short' }),
  ).format(value);

const ago = (value: number, u: Unit) =>
  cached('ago', (l) => new Intl.RelativeTimeFormat(l, { style: 'narrow', numeric: 'always' })).format(-value, u);

export function toMs(value: string | number | null | undefined): number | null {
  if (value == null) return null;
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * A finished duration, in words: `3 min 40 s`, `11 min`, `2 h 5 min`. Two units at most, and the
 * second left out when it is zero ("11 min", not "11 min 0 s"). A running clock is `formatElapsed`.
 */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return unit(s, 'second');
  const pair = (big: number, bigUnit: Unit, small: number, smallUnit: Unit) =>
    small === 0 ? unit(big, bigUnit) : `${unit(big, bigUnit)} ${unit(small, smallUnit)}`;
  const m = Math.floor(s / 60);
  if (m < 60) return pair(m, 'minute', s % 60, 'second');
  const h = Math.floor(m / 60);
  if (h < 24) return pair(h, 'hour', m % 60, 'minute');
  return pair(Math.floor(h / 24), 'day', h % 24, 'hour');
}

export function timeAgo(value: string | number | null | undefined): string {
  const ms = toMs(value);
  if (ms == null) return '—';
  const diff = Date.now() - ms;
  if (diff < 5000) return i18n.t('common:time.justNow');
  const s = Math.round(diff / 1000);
  if (s < 60) return ago(s, 'second');
  const m = Math.floor(s / 60);
  if (m < 60) return ago(m, 'minute');
  const h = Math.floor(m / 60);
  if (h < 24) return ago(h, 'hour');
  const d = Math.floor(h / 24);
  if (d < 30) return ago(d, 'day');
  return dateTime('date', DATE).format(ms);
}

export function timeUntil(epochSeconds: number | undefined): string {
  if (!epochSeconds) return '—';
  const diff = epochSeconds * 1000 - Date.now();
  return diff <= 0 ? i18n.t('common:time.now') : i18n.t('common:time.in', { duration: formatDuration(diff) });
}

export function durationBetween(start: string | number | null, end: string | number | null): string {
  const a = toMs(start);
  if (a == null) return '—';
  return formatDuration((toMs(end) ?? Date.now()) - a);
}

export function formatDate(value: string | number | null | undefined): string {
  const ms = toMs(value);
  return ms == null ? '—' : dateTime('date', DATE).format(ms);
}

export function formatDateTime(value: string | number | null | undefined): string {
  const ms = toMs(value);
  return ms == null ? '—' : dateTime('datetime', { ...DATE, ...TIME }).format(ms);
}

/** The zone this browser reads clocks in, `Europe/Madrid`; `UTC` where Intl cannot say */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/**
 * A moment to the minute, on the clock of `timeZone` rather than the browser's: a schedule's next
 * fires read in the zone its expression is written for, so `0 3 * * *` in Europe/Madrid says 3:00
 * whatever zone the person's device is in. A zone Intl does not know falls back to the browser's.
 */
export function formatDateTimeIn(value: string | number | null | undefined, timeZone: string): string {
  const ms = toMs(value);
  if (ms == null) return '—';
  const options: Intl.DateTimeFormatOptions = { ...DATE, hour: 'numeric', minute: 'numeric' };
  try {
    return cached(`dt:minute:${timeZone}`, (l) => new Intl.DateTimeFormat(l, { ...options, timeZone })).format(ms);
  } catch {
    return dateTime('minute', options).format(ms);
  }
}

/**
 * The bare hour of a moment, `17:44`: only inside a list grouped by day (the team's activity), where
 * the day's heading says which day it is. Anywhere else a past moment is `timeAgo`.
 */
export function formatHour(value: string | number | null | undefined): string {
  const ms = toMs(value);
  return ms == null ? '' : dateTime('hour', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
}

/**
 * The day a moment falls on, counted in the local calendar from `now`: 0 today, 1 yesterday. What a
 * list grouped by day heads each group with ("Hoy", "Ayer", then the date).
 */
export function daysAgo(value: string | number | null | undefined, now: number = Date.now()): number | null {
  const ms = toMs(value);
  if (ms == null) return null;
  const midnight = (at: number) => {
    const d = new Date(at);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  return Math.round((midnight(now) - midnight(ms)) / 86_400_000);
}

export function formatClock(value: string | null | undefined): string {
  const ms = toMs(value);
  return ms == null ? '' : dateTime('time', TIME).format(ms);
}

const MIN_SHOWN_COST = 0.0001;

export function formatCost(usd: number | null | undefined): string {
  // A real cost must never read as zero: under the last digit shown it says so
  if (usd && usd > 0 && usd < MIN_SHOWN_COST) return i18n.t('common:cost.lessThan', { amount: formatCost(MIN_SHOWN_COST) });
  const digits = usd && usd < 0.01 ? 4 : 2;
  return cached(`usd:${digits}`, (l) =>
    new Intl.NumberFormat(l, { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits }),
  ).format(usd || 0);
}

/**
 * An amount where only a few characters fit (a phone's figure tile), without its currency: the
 * words beside it say it, since "1,3 mil US$" does not fit a third of a phone in Spanish. Whole
 * units, the language's short form past a thousand (1.3K, 1,3 mil), and cents only under one,
 * where they are the whole figure.
 */
export function formatAmountShort(amount: number | null | undefined): string {
  const value = amount || 0;
  const digits = value > 0 && value < 1 ? 2 : value < 1000 ? 0 : 1;
  return cached(`amount-short:${digits}`, (l) =>
    new Intl.NumberFormat(l, { notation: 'compact', minimumFractionDigits: value > 0 && value < 1 ? 2 : 0, maximumFractionDigits: digits }),
  ).format(value);
}

/** A plain number in the active language: 1,500 in English, 1.500 in Spanish. */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return cached(`number:${JSON.stringify(options ?? {})}`, (l) => new Intl.NumberFormat(l, options)).format(value);
}

/**
 * A countdown as a clock reads it, minutes and two-digit seconds: `4:32`, `0:07`. Its width does not
 * change as it ticks (with `tabular-nums`), unlike the words of `formatDuration`.
 */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const minutes = formatNumber(Math.floor(s / 60), { useGrouping: false });
  const rest = formatNumber(s % 60, { minimumIntegerDigits: 2, useGrouping: false });
  return `${minutes}:${rest}`;
}

export function formatBytes(bytes: number): string {
  // Ungrouped, as before: 2048.0 MB, never 2,048.0 MB
  const decimal = (value: number, digits: number) =>
    formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });
  if (bytes < 1024) return `${decimal(bytes, 0)} B`;
  if (bytes < 1024 * 1024) return `${decimal(bytes / 1024, 1)} KB`;
  return `${decimal(bytes / 1024 / 1024, 1)} MB`;
}

/**
 * A size on disk the person weighs against a cap of gigabytes (the copies of my other devices'
 * chats): `formatBytes`, and from a gigabyte up in GB, so 1 GiB reads "1.0 GB" and not "1024.0 MB".
 */
export function formatStorage(bytes: number): string {
  const gib = 1024 * 1024 * 1024;
  if (bytes < gib) return formatBytes(bytes);
  return `${formatNumber(bytes / gib, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })} GB`;
}

export function shortPath(path: string, max = 48): string {
  if (path.length <= max) return path;
  const parts = path.split('/').filter(Boolean);
  let out = parts.pop() ?? path;
  while (parts.length > 0) {
    const next = `${parts[parts.length - 1]}/${out}`;
    if (next.length + 2 > max) break;
    out = next;
    parts.pop();
  }
  return `…/${out}`;
}

/**
 * A literal cut in the middle, so its start and its end both stay: what tells two paths, ids or
 * emails apart is usually at the end. Two fifths of the room go to the start.
 */
export function middleEllipsis(text: string, max = 48): string {
  if (text.length <= max) return text;
  const head = Math.floor((max - 1) * 0.4);
  return `${text.slice(0, head)}…${text.slice(text.length - (max - 1 - head))}`;
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * What an error says to a person: the shared {@link baseErrorMessage}, with the `detail` an API
 * error carries after it; empty when nothing was thrown.
 */
export function errorMessage(error: unknown): string {
  if (!error) return '';
  const detail = error instanceof Error ? (error as { detail?: unknown }).detail : undefined;
  const message = baseErrorMessage(error);
  return typeof detail === 'string' && detail ? `${message} — ${detail}` : message;
}

/**
 * A percentage in the active language, from percentage points: 27 → "27%" in English, "27 %" in
 * Spanish. Copy never carries the sign itself (docs/plans/claudio-designer.md §1.5): it receives this.
 */
export function formatPercent(points: number, digits = 0): string {
  return cached(`percent:${digits}`, (l) => new Intl.NumberFormat(l, { style: 'percent', maximumFractionDigits: digits })).format(points / 100);
}

/** Words joined the way the UI language joins them ("a, b and c", "a, b y c") */
export function formatList(items: readonly string[]): string {
  return cached('list', (l) => new Intl.ListFormat(l, { style: 'long', type: 'conjunction' })).format(items);
}
