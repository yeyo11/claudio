import type { ReleaseEntry } from './parse.ts';

const DAY = 86_400_000;
/** The most weeks one histogram draws: a year */
export const MAX_WEEKS = 52;

export interface Week {
  /** The Monday of the week, as an ISO day */
  start: string;
  /** The entries of the releases published that week */
  entries: number;
  releases: { version: string; date: string }[];
}

export interface Histogram {
  weeks: Week[];
  /** The most entries any week holds, for the scale */
  max: number;
  releases: number;
  entries: number;
  /** The days of the oldest and the newest release drawn */
  from: string;
  to: string;
}

const toTime = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const toIso = (time: number) => new Date(time).toISOString().slice(0, 10);

/** The Monday on or before a day, in UTC so a build in any timezone draws the same bars */
export function mondayOf(iso: string): string {
  const time = toTime(iso);
  const sinceMonday = (new Date(time).getUTCDay() + 6) % 7;
  return toIso(time - sinceMonday * DAY);
}

/**
 * One bar per week, up to a year, ending at the week of the newest release. The file only dates
 * a release, so its entries count in the week it was published; a week with no release is a bar
 * of zero, not a gap. A history shorter than a year is drawn whole rather than padded with empty
 * weeks that never existed.
 */
export function weeklyEntries(releases: readonly ReleaseEntry[]): Histogram {
  if (releases.length === 0) return { weeks: [], max: 0, releases: 0, entries: 0, from: '', to: '' };
  const days = releases.map((r) => toTime(r.date));
  const last = toTime(mondayOf(toIso(Math.max(...days))));
  const first = Math.max(toTime(mondayOf(toIso(Math.min(...days)))), last - (MAX_WEEKS - 1) * 7 * DAY);

  const weeks: Week[] = [];
  for (let time = first; time <= last; time += 7 * DAY) weeks.push({ start: toIso(time), entries: 0, releases: [] });
  const byStart = new Map(weeks.map((w) => [w.start, w]));

  let counted = 0;
  let entries = 0;
  let from = '';
  let to = '';
  for (const release of releases) {
    const week = byStart.get(mondayOf(release.date));
    // A release older than the window is not in the year being drawn
    if (!week) continue;
    week.entries += release.count;
    week.releases.push({ version: release.version, date: release.date });
    counted += 1;
    entries += release.count;
    if (!from || release.date < from) from = release.date;
    if (release.date > to) to = release.date;
  }
  return { weeks, max: Math.max(...weeks.map((w) => w.entries)), releases: counted, entries, from, to };
}
