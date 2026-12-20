import type { ForYouEntry, ForYouReason } from '@claudio/shared';

/*
 * *For you*'s pure rules (docs/for-you-screen.md; decisions 7.2, 7.3, 7.4 and 9.2 C): which reason
 * an entry is labelled with, how the list groups, and until when "Snooze" hides a row.
 */

export type ForYouReasonKind = ForYouReason['kind'];

/** The order a person owes things in: a decision to approve, a decision, a review, a mention, an assignment (7.3 A) */
export const REASON_PRIORITY: readonly ForYouReasonKind[] = ['approve', 'decision', 'review', 'mention', 'assigned'];

const rank = (kind: ForYouReasonKind): number => REASON_PRIORITY.indexOf(kind);

/** The reason the row is labelled with, and how many more it has ("+n") */
export function leadReason(entry: Pick<ForYouEntry, 'reasons'>): { lead: ForYouReason; more: number } | null {
  const sorted = [...entry.reasons].sort((a, b) => rank(a.kind) - rank(b.kind));
  const lead = sorted[0];
  return lead ? { lead, more: sorted.length - 1 } : null;
}

export type ForYouGrouping = 'reason' | 'time' | 'project';
export const GROUPINGS: readonly ForYouGrouping[] = ['reason', 'time', 'project'];

export const isGrouping = (value: string | null): value is ForYouGrouping => value !== null && (GROUPINGS as readonly string[]).includes(value);

export interface ForYouGroup {
  /** The reason's kind, or the project's id; `all` when the list is one group (by time) */
  id: string;
  kind: 'reason' | 'project' | 'all';
  /** A project's name, or the reason's kind for the caller to name */
  label: string;
  shared: boolean;
  entries: ForYouEntry[];
}

const projectIdOf = (entry: ForYouEntry): string => entry.item?.projectId ?? entry.entry?.projectId ?? '';

/**
 * The groups the list draws, in order, each newest first as the server sends them: by the lead
 * reason in priority order (the default, 7.2), by project in the order the newest of each came, or
 * one group by time.
 */
export function groupEntries(entries: readonly ForYouEntry[], grouping: ForYouGrouping): ForYouGroup[] {
  if (grouping === 'time') return entries.length ? [{ id: 'all', kind: 'all', label: '', shared: false, entries: [...entries] }] : [];
  const groups = new Map<string, ForYouGroup>();
  for (const entry of entries) {
    const id = grouping === 'reason' ? (leadReason(entry)?.lead.kind ?? 'assigned') : projectIdOf(entry);
    const group = groups.get(id) ?? { id, kind: grouping, label: grouping === 'reason' ? id : entry.projectName, shared: grouping === 'project' && entry.shared, entries: [] };
    group.entries.push(entry);
    groups.set(id, group);
  }
  const list = [...groups.values()];
  return grouping === 'reason' ? list.sort((a, b) => rank(a.id as ForYouReasonKind) - rank(b.id as ForYouReasonKind)) : list;
}

export type SnoozeChoice = 'tomorrow' | 'monday' | 'week';
export const SNOOZE_CHOICES: readonly SnoozeChoice[] = ['tomorrow', 'monday', 'week'];

/** The choices worth offering now: on a Sunday, tomorrow is Monday already */
export const snoozeChoices = (now: Date = new Date()): readonly SnoozeChoice[] => (now.getDay() === 0 ? SNOOZE_CHOICES.filter((choice) => choice !== 'monday') : SNOOZE_CHOICES);

/** Where a snooze ends, in the person's own time: tomorrow, next Monday or seven days on, at nine */
export function snoozeUntil(choice: SnoozeChoice, now: Date = new Date()): Date {
  const at = new Date(now);
  at.setHours(9, 0, 0, 0);
  if (choice === 'week') at.setDate(at.getDate() + 7);
  else if (choice === 'tomorrow') at.setDate(at.getDate() + 1);
  else {
    // Monday is 1; on a Monday, the next one
    const ahead = (8 - at.getDay()) % 7 || 7;
    at.setDate(at.getDate() + ahead);
  }
  return at;
}

/** The entries of one project, for a project's Home */
export const inProjectOf = (entries: readonly ForYouEntry[], projectId: string | null): ForYouEntry[] =>
  projectId ? entries.filter((entry) => projectIdOf(entry) === projectId) : [...entries];
