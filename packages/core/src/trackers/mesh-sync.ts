import { createHash } from 'node:crypto';
import type { HostReason, IssueRef, IssueSyncState, TrackerId } from '@claudio/shared';
import { isRecord } from '@claudio/shared';
import type { MeshProjectMember, MeshProjectPost } from '../mesh/protocol.ts';
import { TITLE_MAX } from '../work-item-validation.ts';
import { isTrackerId } from './ids.ts';

/*
 * The rules of an external tracker synced against a shared project's items (docs/mesh-trackers.md),
 * as pure functions over what the op log holds, so every device reads the same answer from the same
 * projection:
 *
 * - **Who syncs.** Each tracker of a shared project has one sync owner: a device of a member that has
 *   the tracker configured. It says so with a post of the project's channel, signed by its device like
 *   every op; the newest such post that still counts names the owner. A record older than the
 *   threshold counts for nothing, so a device that stays off hands the sync over.
 * - **What an item carries.** Each issue linked to a shared item is one field of the item, named after
 *   the issue, so two links never overwrite each other: its tracker, scope, key, external id, URL and
 *   title, and where the owner's last sync of it stands. Null once it is unlinked.
 * - **What a member asks of the owner.** A merged change request and "Sync again" done on another
 *   device are one field, `trackerask`; each owner answers it in its own field, so an ask is done once
 *   whoever owns the sync when it is read.
 */

/** The first line of a post that records who syncs a tracker; the rest is JSON */
export const TRACKER_SYNC_MARK = 'claudio:tracker-sync/v1';

/** A record this old no longer names an owner: any configured device may take the sync over */
export const OWNER_STALE_MS = 24 * 60 * 60_000;

/** The owner says again that it syncs once its record is this old, well inside the threshold */
export const OWNER_RENEW_MS = 8 * 60 * 60_000;

/** The field a member's ask travels in */
export const ASK_FIELD = 'trackerask';

/** Fields that carry a linked issue: `ext` and 16 hexadecimal digits of the issue's identity */
const EXTERNAL_FIELD = /^ext[0-9a-f]{16}$/;

/** A plain key that never reads as a flag */
const KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SCOPE_MAX = 200;
const STATE_MAX = 64;
const EXTERNAL_ID_MAX = 128;
const URL_MAX = 2048;
const ASK_ID = /^[0-9a-f]{16,64}$/;

/** Every reason a sync can end with: a reason another device wrote is one of these or nothing */
const SYNC_REASONS: Record<HostReason, true> = {
  'cli-missing': true,
  'cli-incompatible': true,
  'cli-signed-out': true,
  'unsupported-host': true,
  'no-default-branch': true,
  timeout: true,
  'output-too-large': true,
  'unexpected-output': true,
  'auth-failed': true,
  forbidden: true,
  'not-found': true,
  'rate-limited': true,
  'slowed-down': true,
  'server-error': true,
  unreachable: true,
  busy: true,
  'write-unconfirmed': true,
  'already-open': true,
  'create-failed': true,
  'nothing-to-propose': true,
  'log-unavailable': true,
  'rerun-refused': true,
  'check-not-rerunnable': true,
  'nothing-to-fix': true,
  'fix-in-progress': true,
  'fix-attempts-spent': true,
  'own-change-request': true,
  'pending-review-exists': true,
  'line-not-in-diff': true,
  'not-resolvable': true,
  'review-partly-posted': true,
  'head-moved': true,
  'method-not-allowed': true,
  'merge-failed': true,
  'auto-merge-not-allowed': true,
  'auto-merge-not-needed': true,
  'waiting-for-pipeline': true,
  'tracker-signed-out': true,
  'tracker-disabled': true,
  'transition-unknown': true,
  'issue-is-pull-request': true,
  'issue-scope-unknown': true,
  'closing-unchecked': true,
  'issue-closed-unlinked': true,
  'hook-no-permission': true,
  'hook-unreachable': true,
  'not-recorded': true,
};

const isSyncReason = (value: unknown): value is HostReason => typeof value === 'string' && Object.hasOwn(SYNC_REASONS, value);

// ---------- Tags ----------

/** The tag an op carries when it came from the tracker: an import, a link the owner read, a sync's outcome */
export const trackerTag = (tracker: TrackerId): string => `tracker:${tracker}`;

/** The tracker an op's tag names, when it came from one */
export function trackerOfTag(tag: string | null | undefined): TrackerId | null {
  if (!tag?.startsWith('tracker:')) return null;
  const id = tag.slice('tracker:'.length);
  return isTrackerId(id) ? id : null;
}

// ---------- Scopes and keys ----------

/** A GitHub repository: the owner (a user or an organisation) and the repository's name */
const GITHUB_SCOPE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
/** A GitLab project path: a group, any subgroups, then the project */
const GITLAB_SCOPE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}){1,19}$/;
/** A YouTrack project's short name */
const YOUTRACK_SCOPE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const NUMBER_KEY = /^[1-9]\d{0,9}$/;
const YOUTRACK_KEY = /^([A-Za-z][A-Za-z0-9_]{0,63})-[1-9]\d{0,9}$/;

/** Whether a scope is one the tracker could have: a repository for GitHub and GitLab, a short name for YouTrack */
export function validScope(tracker: TrackerId, scope: string): boolean {
  if (scope.length > SCOPE_MAX || scope.includes('..')) return false;
  if (tracker === 'github-issues') return GITHUB_SCOPE.test(scope);
  if (tracker === 'gitlab-issues') return GITLAB_SCOPE.test(scope);
  return YOUTRACK_SCOPE.test(scope);
}

/**
 * Whether a key names an issue inside the scope, as the tracker's adapter reaches it. GitHub and GitLab
 * read `<scope>#<number>`, so any number is inside. YouTrack reads `/api/issues/<key>` whatever the
 * scope says, so the key's own project short name must be the scope: otherwise the link would reach an
 * issue of another YouTrack project.
 */
export function keyInScope(tracker: TrackerId, scope: string, key: string): boolean {
  if (tracker !== 'youtrack') return NUMBER_KEY.test(key);
  const match = YOUTRACK_KEY.exec(key);
  return match?.[1] !== undefined && match[1].toUpperCase() === scope.toUpperCase();
}

/** An issue's address, from where it lives: never a member's word for it */
export function issueUrl(tracker: TrackerId, scope: string, key: string, origin: string | null): string | null {
  if (tracker === 'github-issues') return `${origin ?? 'https://github.com'}/${scope}/issues/${key}`;
  if (origin === null) return null;
  if (tracker === 'gitlab-issues') return `${origin}/${scope}/-/issues/${key}`;
  return `${origin}/issue/${key}`;
}

/** An origin a record may name: an http or https address with no user, query or fragment, kept without a trailing slash */
export function cleanOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > URL_MAX) return null;
  try {
    const url = new URL(raw);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash) return null;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

// ---------- Who syncs ----------

export type OwnerAction = 'own' | 'release';

/** One record of the channel: who takes or gives up a tracker, for which scope and instance */
export interface OwnerRecord {
  tracker: TrackerId;
  action: OwnerAction;
  /** The scope the owner syncs: the only one it writes to */
  scope: string;
  /** Where the tracker lives (YouTrack's address, the code host's origin); links' addresses are built on it */
  host: string | null;
  /** A person took it by hand */
  manual: boolean;
}

/** The text of a post that takes (`own`) or gives up (`release`) the sync of a tracker */
export function ownerPost(record: OwnerRecord): string {
  return `${TRACKER_SYNC_MARK}\n${JSON.stringify(record)}`;
}

/** Whether a post of the channel is one of these records, which a screen of the channel leaves out */
export const isTrackerSyncPost = (text: string): boolean => text.startsWith(`${TRACKER_SYNC_MARK}\n`);

/** A record, checked; null for any other post, or one that does not hold together */
export function parseOwnerPost(text: string): OwnerRecord | null {
  if (!isTrackerSyncPost(text)) return null;
  try {
    const body: unknown = JSON.parse(text.slice(TRACKER_SYNC_MARK.length + 1));
    if (!isRecord(body) || !isTrackerId(body.tracker) || (body.action !== 'own' && body.action !== 'release')) return null;
    if (typeof body.scope !== 'string' || !validScope(body.tracker, body.scope)) return null;
    const host = body.host === null || body.host === undefined ? null : cleanOrigin(body.host);
    if (host === null && body.host !== null && body.host !== undefined) return null;
    return { tracker: body.tracker, action: body.action, scope: body.scope, host, manual: body.manual === true };
  } catch {
    return null;
  }
}

/** The device that syncs one tracker, as the records that count say */
export interface SyncOwner {
  tracker: TrackerId;
  device: string;
  person: string;
  scope: string;
  host: string | null;
  /** When it last said so: its record, or its latest renewal */
  atMs: number;
  /** Older than the threshold, or it left an ask unanswered too long: it names nobody any more */
  stale: boolean;
  manual: boolean;
}

export interface SyncOwnersOptions {
  staleMs?: number;
  revoked?: (device: string) => boolean;
  /** The shared project's owner: their devices may take or give up any sync */
  projectOwner?: string;
  /** Whether the owner left an ask unanswered past `ASK_TIMEOUT_MS`: a forged owner that syncs nothing loses the sync */
  unanswered?: (owner: SyncOwner) => boolean;
}

/**
 * Who syncs each tracker, from the channel in its order (the projection's, by clock). A record counts
 * only when a person made it (an agent's post is a chat's, never the device's own say), from a device
 * not known revoked, while its person writes in the project.
 *
 * While a tracker is held (its last counted record is within the threshold of the next one):
 * - an `own` counts from the holding device, from the shared project's owner, or for the same scope and
 *   instance (a handover between devices that sync the same thing); another member cannot take it
 *   away, nor point it at another scope;
 * - a `release` counts only from the holding device or the shared project's owner.
 *
 * `everOwned` is every device a counted `own` named: an owner's answer to an ask is trusted from them.
 */
export function syncOwners(
  channel: readonly MeshProjectPost[],
  members: readonly MeshProjectMember[],
  now: number,
  opts: SyncOwnersOptions = {},
): Map<TrackerId, SyncOwner> & { everOwned: Map<TrackerId, Set<string>> } {
  const staleMs = opts.staleMs ?? OWNER_STALE_MS;
  const writers = new Set(members.filter((m) => m.role === 'owner' || m.role === 'member').map((m) => m.person));
  const current = new Map<TrackerId, SyncOwner>();
  const everOwned = new Map<TrackerId, Set<string>>();
  for (const post of channel) {
    if (post.by.chat !== null || !writers.has(post.by.person) || opts.revoked?.(post.by.device)) continue;
    const record = parseOwnerPost(post.text);
    if (!record) continue;
    const held = current.get(record.tracker);
    const live = held !== undefined && post.atMs - held.atMs <= staleMs;
    const authority = held?.device === post.by.device || (opts.projectOwner !== undefined && post.by.person === opts.projectOwner);
    if (record.action === 'release') {
      if (live && authority) current.delete(record.tracker);
      continue;
    }
    if (live && !authority && !(held.scope === record.scope && held.host === record.host)) continue;
    current.set(record.tracker, { tracker: record.tracker, device: post.by.device, person: post.by.person, scope: record.scope, host: record.host, atMs: post.atMs, stale: false, manual: record.manual });
    const ever = everOwned.get(record.tracker) ?? new Set<string>();
    ever.add(post.by.device);
    everOwned.set(record.tracker, ever);
  }
  for (const owner of current.values()) owner.stale = now - owner.atMs > staleMs || (opts.unanswered?.(owner) ?? false);
  return Object.assign(current, { everOwned });
}

/** What this device does about one tracker of a shared project, given who syncs it now */
export type OwnerStep = 'none' | 'take' | 'renew' | 'release';

/**
 * `take` when nobody syncs (or the record went stale) and this device could; `renew` when this device
 * syncs and its record is getting old; `release` when it syncs and no longer could (the tracker was
 * switched off or changed here).
 */
export function ownerStep(owner: SyncOwner | undefined, me: string, candidate: boolean, now: number, renewMs = OWNER_RENEW_MS): OwnerStep {
  const mine = owner !== undefined && owner.device === me;
  if (mine && !candidate) return 'release';
  if (!candidate) return 'none';
  if (!owner || owner.stale) return 'take';
  if (mine && now - owner.atMs > renewMs) return 'renew';
  return 'none';
}

// ---------- Linked issues as fields ----------

/** Linked issues one item carries at most: what a member shares past it is not read */
export const MAX_ISSUES_PER_ITEM = 20;

/** A linked issue as a shared item carries it */
export interface ExternalValue {
  tracker: TrackerId;
  scope: string;
  key: string;
  externalId: string | null;
  /** The address: read, it is built from the tracker, scope and key on the owner's instance, never taken from the value */
  url: string | null;
  title: string;
  /** The state the tracker last reported, in its own words */
  state: string;
  syncState: IssueSyncState;
  syncReason: HostReason | null;
}

/** The field one issue travels in: the same on every device for the same tracker, repository and key */
export function externalField(tracker: TrackerId, scope: string, key: string): string {
  return `ext${createHash('sha256').update(`${tracker}\n${scope.toLowerCase()}\n${key}`).digest('hex').slice(0, 16)}`;
}

export const isExternalField = (field: string): boolean => EXTERNAL_FIELD.test(field);

/** An issue linked here, as it travels; null for a link that never recorded its repository, or one no tracker could hold */
export function externalOf(issue: IssueRef): { field: string; value: ExternalValue } | null {
  if (issue.scope === null || !validScope(issue.tracker, issue.scope) || !keyInScope(issue.tracker, issue.scope, issue.key)) return null;
  return {
    field: externalField(issue.tracker, issue.scope, issue.key),
    value: {
      tracker: issue.tracker,
      scope: issue.scope,
      key: issue.key,
      externalId: issue.externalId,
      url: issue.url,
      title: issue.title,
      state: issue.state,
      syncState: issue.syncState,
      syncReason: issue.syncState === 'failed' ? issue.syncReason : null,
    },
  };
}

/** Two values say the same, address aside (each device builds it): the comparison that decides whether anything is sent or written */
export function sameExternal(a: ExternalValue | null | undefined, b: ExternalValue | null | undefined): boolean {
  const plain = (v: ExternalValue | null | undefined): string => JSON.stringify(v ? { ...v, url: null } : null);
  return plain(a) === plain(b);
}

/**
 * The issues a shared item carries, checked, by field: a value is another member's, so anything that
 * does not hold together (a field named after another issue, a scope the tracker could not have, a
 * YouTrack key of another project, a reason no sync gives) is left out, and the address is built from
 * `origin` (the instance the tracker's owner records) rather than taken. Null is an issue that was
 * unlinked. At most `MAX_ISSUES_PER_ITEM` issues are read, by field name.
 */
export function readExternals(fields: Readonly<Record<string, unknown>>, origin: (tracker: TrackerId) => string | null = () => null): Map<string, ExternalValue | null> {
  const out = new Map<string, ExternalValue | null>();
  let linked = 0;
  for (const field of Object.keys(fields).filter(isExternalField).sort()) {
    const raw = fields[field];
    if (raw === null) {
      out.set(field, null);
      continue;
    }
    const value = externalValue(raw);
    if (!value || externalField(value.tracker, value.scope, value.key) !== field || linked >= MAX_ISSUES_PER_ITEM) continue;
    linked += 1;
    out.set(field, { ...value, url: issueUrl(value.tracker, value.scope, value.key, origin(value.tracker)) });
  }
  return out;
}

function externalValue(raw: unknown): ExternalValue | null {
  if (!isRecord(raw) || !isTrackerId(raw.tracker)) return null;
  const { scope, key, externalId, title, state, syncState, syncReason } = raw;
  if (typeof scope !== 'string' || !validScope(raw.tracker, scope)) return null;
  if (typeof key !== 'string' || !KEY.test(key) || !keyInScope(raw.tracker, scope, key)) return null;
  if (externalId !== null && (typeof externalId !== 'string' || externalId.length > EXTERNAL_ID_MAX)) return null;
  if (typeof title !== 'string' || title.length > TITLE_MAX) return null;
  if (typeof state !== 'string' || state.length > STATE_MAX) return null;
  if (syncState !== 'none' && syncState !== 'synced' && syncState !== 'failed') return null;
  if (syncReason !== null && !isSyncReason(syncReason)) return null;
  return { tracker: raw.tracker, scope, key, externalId, url: null, title, state, syncState, syncReason: syncState === 'failed' ? syncReason : null };
}

// ---------- Asks ----------

/** An ask the owner has not answered this long makes it stale: it syncs nothing */
export const ASK_TIMEOUT_MS = 30 * 60_000;

/** What a member on another device asks the sync owner to do once */
export interface TrackerAsk {
  id: string;
  /** The column the tracker is told about */
  column: 'in_progress' | 'in_review' | 'done';
  /** A merged change request: the host it lives on and its number, which the owner reads back from the host */
  merge: { host: string; number: number | null } | null;
  /** "Sync again" of one issue; null for every issue of the item (a merge) */
  issue: { tracker: TrackerId; scope: string; key: string } | null;
  /** When it was asked, by the asker's clock */
  atMs: number;
}

/** The field each tracker's owner answers asks in: the id of the last one it did */
export const ackField = (tracker: TrackerId): string => `trackerack${tracker.replace(/[^a-z0-9]/g, '')}`;

/** An ask another member wrote, checked; null for none or one that does not hold together */
export function readAsk(raw: unknown): TrackerAsk | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !ASK_ID.test(raw.id)) return null;
  const column = raw.column;
  if (column !== 'in_progress' && column !== 'in_review' && column !== 'done') return null;
  if (typeof raw.atMs !== 'number' || !Number.isSafeInteger(raw.atMs) || raw.atMs < 0) return null;
  let merge: TrackerAsk['merge'] = null;
  if (raw.merge !== null && raw.merge !== undefined) {
    const m = raw.merge;
    if (!isRecord(m) || (m.host !== 'github' && m.host !== 'gitlab')) return null;
    if (m.number !== null && (typeof m.number !== 'number' || !Number.isSafeInteger(m.number) || m.number < 1)) return null;
    merge = { host: m.host, number: m.number };
  }
  let issue: TrackerAsk['issue'] = null;
  if (raw.issue !== null && raw.issue !== undefined) {
    const i = raw.issue;
    if (!isRecord(i) || !isTrackerId(i.tracker) || typeof i.scope !== 'string' || !validScope(i.tracker, i.scope) || typeof i.key !== 'string' || !KEY.test(i.key) || !keyInScope(i.tracker, i.scope, i.key)) return null;
    issue = { tracker: i.tracker, scope: i.scope, key: i.key };
  }
  if ((merge === null) === (issue === null)) return null;
  if (merge !== null && column !== 'done') return null;
  return { id: raw.id, column, merge, issue, atMs: raw.atMs };
}

/**
 * Whether an owner left an ask about its tracker unanswered past the timeout. An ask counts from the
 * later of when it was asked and when the owner took the sync, so an old ask does not unseat a new owner.
 */
export function leftUnanswered(items: ReadonlyArray<{ fields: Readonly<Record<string, unknown>> }>, owner: SyncOwner, now: number, timeoutMs = ASK_TIMEOUT_MS): boolean {
  const acked = ackField(owner.tracker);
  return items.some((item) => {
    const ask = readAsk(item.fields[ASK_FIELD]);
    if (!ask || item.fields[acked] === ask.id) return false;
    if (ask.issue && ask.issue.tracker !== owner.tracker) return false;
    if (ask.merge && !Object.entries(item.fields).some(([f, v]) => isExternalField(f) && isRecord(v) && v.tracker === owner.tracker)) return false;
    return now - Math.max(ask.atMs, owner.atMs) > timeoutMs;
  });
}

// ---------- Budgets ----------

/**
 * At most `limit` takes per key in any `windowMs`: what other members may make the owner's account
 * spend on their behalf. Forgets keys that went quiet.
 */
export class RateBudget {
  private readonly taken = new Map<string, number[]>();

  constructor(
    private readonly limit: number | null,
    private readonly windowMs: number,
  ) {}

  /** Takes one for `key` at `now` under `limit` (the constructor's by default; null is none); false when its window is full */
  take(key: string, now: number, limit: number | null = this.limit): boolean {
    if (limit === null) return true;
    const recent = (this.taken.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= limit) {
      this.taken.set(key, recent);
      return false;
    }
    recent.push(now);
    this.taken.set(key, recent);
    if (this.taken.size > 4096) {
      for (const [k, times] of this.taken) if (!times.some((t) => now - t < this.windowMs)) this.taken.delete(k);
    }
    return true;
  }
}
