import { FOR_YOU_MESSAGE_PARAM, forYouMessageHref, type ForYouEntry, type ForYouReason, type SharedProjectMessage } from '@claudio/shared';

/*
 * *For you*'s pure rules (docs/for-you-screen.md; decisions 7.2, 7.3, 7.4 and 9.2 C): which reason
 * an entry is labelled with, how the list groups, and until when "Snooze" hides a row.
 */

export type ForYouReasonKind = ForYouReason['kind'];

/**
 * The order a person owes things in: a decision to approve, a decision, a person who wrote to them, a
 * review, a mention, an assignment (7.3 A). A message sits by the decisions: someone waits for an answer
 */
export const REASON_PRIORITY: readonly ForYouReasonKind[] = ['approve', 'decision', 'message', 'review', 'mention', 'assigned'];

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

const projectIdOf = (entry: ForYouEntry): string => entry.projectId;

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

/** The address parameter that opens a message of *For you*: the bell and the Home widget link to it */
export const MESSAGE_PARAM = FOR_YOU_MESSAGE_PARAM;

/** Where a message to the person opens: *For you*, with its dialog */
export const messagePath = forYouMessageHref;

/** The row's title for a message: its first line that says something */
export const messageTitle = (text: string): string => text.split('\n').map((line) => line.trim()).find(Boolean) ?? '';

/**
 * The first prompt of a chat opened about a message: the person's framing, then the sender's words
 * quoted. Every `@` in their words is written `\u0040`, as Claudio writes any third-party text it
 * hands the CLI, so sending it unread expands no `@path` (docs/decisions/escape-at-mentions.md).
 */
export function quotedForChat(text: string): string {
  return text
    .replaceAll('@', '\\u0040')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

/** Who wrote a message, as the row and the dialog name them: their name, or the start of their person id */
export const senderName = (message: Pick<SharedProjectMessage, 'by'>): string => message.by.personName || message.by.person.slice(0, 8);
