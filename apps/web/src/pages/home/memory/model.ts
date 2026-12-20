import type { JournalEntry, MemoryFile } from '@claudio/shared';

/** A local calendar day, `YYYY-MM-DD`: the journal groups by the person's day, not UTC's. */
export function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export interface DayGroup<T> {
  /** `today`, `yesterday`, or the local day `YYYY-MM-DD` */
  day: string;
  entries: T[];
}

/** Entries, already newest first, cut into days: today, yesterday, then each earlier day. */
export function dayGroups<T extends Pick<JournalEntry, 'createdAt'>>(entries: readonly T[], now: Date): DayGroup<T>[] {
  const today = localDay(now);
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  const yesterday = localDay(before);
  const groups: DayGroup<T>[] = [];
  for (const entry of entries) {
    const local = localDay(new Date(entry.createdAt));
    const day = local === today ? 'today' : local === yesterday ? 'yesterday' : local;
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.entries.push(entry);
    else groups.push({ day, entries: [entry] });
  }
  return groups;
}

/** The size of a text as written to disk, in UTF-8 bytes. */
export const byteSize = (text: string): number => new TextEncoder().encode(text).length;

/** The CLI's memory directory, from the path of any of its files; null with none. */
export function memoryDir(files: readonly Pick<MemoryFile, 'path'>[]): string | null {
  const first = files[0];
  if (!first) return null;
  const cut = first.path.lastIndexOf('/');
  return cut > 0 ? first.path.slice(0, cut) : null;
}

/** The index first, then the rest by name: the order the CLI's memory reads in. */
export function sortMemoryFiles<T extends Pick<MemoryFile, 'name' | 'isIndex'>>(files: readonly T[]): T[] {
  return [...files].sort((a, b) => Number(b.isIndex) - Number(a.isIndex) || a.name.localeCompare(b.name));
}

/**
 * The journal's timeline (decisions 9.1 C, 9.2 C and 9.3 B): what waits for approvals goes to its own
 * section above; a superseded decision folds under the one that replaced it when that one is on the
 * page, and stays in place, marked, when it is not; everything else is the timeline.
 */
export function journalShape<T extends Pick<JournalEntry, 'id' | 'status' | 'decision'>>(entries: readonly T[]): { proposed: T[]; timeline: T[]; replaced: Map<string, T[]> } {
  const ids = new Set(entries.map((e) => e.id));
  const replaced = new Map<string, T[]>();
  const proposed: T[] = [];
  const timeline: T[] = [];
  for (const entry of entries) {
    if (entry.status === 'proposed') {
      proposed.push(entry);
      continue;
    }
    const by = entry.status === 'superseded' ? entry.decision?.supersededBy.find((id) => ids.has(id)) : undefined;
    if (by) replaced.set(by, [...(replaced.get(by) ?? []), entry]);
    else timeline.push(entry);
  }
  return { proposed, timeline, replaced };
}
