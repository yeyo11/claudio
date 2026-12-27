import type { SharedProjectApprovalRule, SharedProjectMember, SharedProjectRole } from '@claudio/shared';
import type { TFunction } from 'i18next';
import { ApiRequestError } from '../../api';

/*
 * What the members screens read and write that is not the server's: the invitee's request code, how
 * an invite is recognised in pasted text, who is listed, and the words for every refusal
 * (docs/mesh-members-screen.md).
 */

/** The daemon's invite: `claudio-invite:1:<hex>`, signed by the owner for one person (crates/claudio-mesh, members.rs) */
export const TICKET_PREFIX = 'claudio-invite:1:';

/** The invitee's request: their person id and name, so the owner copies nothing by hand (decision 8.2 C) */
export const REQUEST_PREFIX = 'claudio-request:v1:';

const PERSON_ID = /^[0-9a-f]{64}$/;

export const isPersonId = (text: string): boolean => PERSON_ID.test(text.trim().toLowerCase());

/** The longest a person's name may be in a request: the daemon's own bound on a member's name */
const MAX_NAME = 64;

export interface JoinRequest {
  person: string;
  name: string;
}

const toBase64Url = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromBase64Url = (text: string): string | null => {
  try {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
};

/** The code the invitee sends the owner: nothing secret, their id and how they want to be called */
export function encodeRequest(request: JoinRequest): string {
  return `${REQUEST_PREFIX}${toBase64Url(JSON.stringify({ person: request.person, name: request.name.trim() }))}`;
}

/**
 * A request code read back, or null for anything that is not one. The name is the invitee's own
 * words, so it is trimmed and bounded; the id must be a person id, or the invite would go nowhere.
 */
export function decodeRequest(text: string): JoinRequest | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith(REQUEST_PREFIX)) return null;
  const json = fromBase64Url(trimmed.slice(REQUEST_PREFIX.length));
  if (json === null) return null;
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value !== 'object' || value === null) return null;
    const { person, name } = value as Record<string, unknown>;
    if (typeof person !== 'string' || typeof name !== 'string') return null;
    const id = person.toLowerCase();
    const clean = name.trim().slice(0, MAX_NAME);
    return isPersonId(id) && clean ? { person: id, name: clean } : null;
  } catch {
    return null;
  }
}

/** An invite in pasted text (the palette, the join page): the ticket alone, whatever surrounds it */
export function ticketIn(text: string): string | null {
  const at = text.indexOf(TICKET_PREFIX);
  if (at < 0) return null;
  const match = /^claudio-invite:1:[0-9a-fA-F]+/.exec(text.slice(at));
  return match && match[0].length > TICKET_PREFIX.length ? match[0] : null;
}

/** Where a pasted invite is opened: the full page that says what joining shares (decision 8.5 B) */
export const joinHref = (ticket?: string): string => (ticket ? `/projects/join?ticket=${encodeURIComponent(ticket)}` : '/projects/join');

/** The people listed: current members, owner first then by name; former ones disappear (decision 8.7 B) */
export function listedMembers(members: readonly SharedProjectMember[]): SharedProjectMember[] {
  const rank = (role: SharedProjectRole | null) => (role === 'owner' ? 0 : 1);
  return members.filter((m) => m.role !== null).sort((a, b) => rank(a.role) - rank(b.role) || a.name.localeCompare(b.name));
}

/** Who may approve under a rule, among the current members: viewers never write, so never approve */
export function approversOf(rule: SharedProjectApprovalRule, members: readonly SharedProjectMember[], owner: string): SharedProjectMember[] {
  const current = members.filter((m) => m.role === 'owner' || m.role === 'member');
  if (rule.approvers === 'owner') return current.filter((m) => m.person === owner);
  if (rule.approvers === 'people') return current.filter((m) => m.person === owner || rule.people.includes(m.person));
  return current;
}

/** The longest the approvals needed may be: the server's bound */
export const MAX_REQUIRED = 16;

const KNOWN = [
  'no-remote',
  'already-shared',
  'owner',
  'not-invitee',
  'ticket-expired',
  'already-joined',
  'no-checkout',
  'ambiguous-checkout',
  'not-a-checkout',
  'invite-redeemed',
  'no-pending-invite',
  'not-a-member',
  'mesh-not-owner',
  'mesh-no-person-key',
  'mesh-not-enrolled',
  'mesh-unavailable',
  'mesh-signature-denied',
  'mesh-signature-expired',
  'mesh-signature-failed',
  'mesh-too-many-pending',
  'mesh-wrong-wrap-key',
  'mesh-no-profile-key',
  'mesh-bad-ticket',
  'update-needed',
  'mesh-bad-answer',
  'mesh-bad-remote',
  'mesh-forbidden',
  'mesh-not-a-member',
  'mesh-ticket-expired',
  'mesh-not-invitee',
  'mesh-no-remote',
  'mesh-git-failed',
  'mesh-no-such-project',
  'mesh-timeout',
  'from-agent',
  'no-such-remote',
  'no-such-project',
  'forbidden',
  'bad-request',
  'not-shared',
  'unread',
  'unmeetable-rule',
] as const;
type Known = (typeof KNOWN)[number];
const isKnown = (code: string): code is Known => (KNOWN as readonly string[]).includes(code);

/**
 * The code of a refusal of the mesh's routes. A write a viewer or a removed member makes may be
 * refused without a code of its own, and a route the mesh does not serve now answers 503.
 */
export function refusalCode(error: unknown): string | null {
  if (!(error instanceof ApiRequestError)) return null;
  if (error.code) return error.code;
  if (error.status === 403) return 'forbidden';
  if (error.status === 503) return 'mesh-unavailable';
  return null;
}

/** A refusal of the sharing routes in the person's words, or null for one this screen does not know */
export function sharingErrorWords(t: TFunction<'sharing'>, error: unknown): string | null {
  const code = refusalCode(error);
  return code && isKnown(code) ? t(`errors.${code}`) : null;
}

/**
 * A refusal of the mesh's routes, always in the person's words: the code's sentence, or a translated
 * one saying nothing changed. The core's message is English and for the log, never for the screen.
 */
export function sharingRefusal(t: TFunction<'sharing'>, error: unknown): string {
  return sharingErrorWords(t, error) ?? t('errors.fallback');
}

/** A ticket that cannot be used, before joining is even tried: it says so instead of a Join button */
export type TicketProblem = 'not-for-me' | 'expired' | 'joined' | 'no-checkout' | 'not-enrolled';

export function ticketProblem(ticket: { forMe: boolean | null; expired: boolean; joinedAs: string | null; checkouts: readonly { shared: boolean }[] }): TicketProblem | null {
  if (ticket.forMe === null) return 'not-enrolled';
  if (ticket.joinedAs !== null) return 'joined';
  if (!ticket.forMe) return 'not-for-me';
  if (ticket.expired) return 'expired';
  if (!ticket.checkouts.some((c) => !c.shared)) return 'no-checkout';
  return null;
}

/** Whole days until a moment, at least one while it has not passed ("caduca en 6 días"), and 0 once it has */
export function daysUntil(at: string, now: number = Date.now()): number {
  const left = new Date(at).getTime() - now;
  return left <= 0 ? 0 : Math.max(1, Math.ceil(left / 86_400_000));
}
