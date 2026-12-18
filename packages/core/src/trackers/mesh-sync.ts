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

// ---------- Who syncs ----------

export type OwnerAction = 'own' | 'release';

/** The text of a post that takes (`own`) or gives up (`release`) the sync of a tracker */
export function ownerPost(tracker: TrackerId, action: OwnerAction): string {
  return `${TRACKER_SYNC_MARK}\n${JSON.stringify({ tracker, action })}`;
}

/** Whether a post of the channel is one of these records, which a screen of the channel leaves out */
export const isTrackerSyncPost = (text: string): boolean => text.startsWith(`${TRACKER_SYNC_MARK}\n`);

/** A record's tracker and action; null for any other post, or one that does not parse */
export function parseOwnerPost(text: string): { tracker: TrackerId; action: OwnerAction } | null {
  if (!isTrackerSyncPost(text)) return null;
  try {
    const body: unknown = JSON.parse(text.slice(TRACKER_SYNC_MARK.length + 1));
    if (!isRecord(body) || !isTrackerId(body.tracker) || (body.action !== 'own' && body.action !== 'release')) return null;
    return { tracker: body.tracker, action: body.action };
  } catch {
    return null;
  }
}

/** The device that syncs one tracker, as the newest record that counts says */
export interface SyncOwner {
  tracker: TrackerId;
  device: string;
  person: string;
  /** When it last said so: its record, or its latest renewal */
  atMs: number;
  /** Older than the threshold: it names nobody any more */
  stale: boolean;
}

/**
 * Who syncs each tracker, from the channel in its order (the projection's, by clock). A record counts
 * only when a person made it (an agent's post is a chat's, never the device's own say), and only while
 * its person writes in the project: a member removed, or made a viewer, hands the sync over at once.
 * A `release` leaves the tracker with nobody. `revoked` names devices known to be revoked.
 */
export function syncOwners(
  channel: readonly MeshProjectPost[],
  members: readonly MeshProjectMember[],
  now: number,
  opts: { staleMs?: number; revoked?: (device: string) => boolean } = {},
): Map<TrackerId, SyncOwner> {
  const staleMs = opts.staleMs ?? OWNER_STALE_MS;
  const writers = new Set(members.filter((m) => m.role === 'owner' || m.role === 'member').map((m) => m.person));
  const last = new Map<TrackerId, { post: MeshProjectPost; action: OwnerAction }>();
  for (const post of channel) {
    if (post.by.chat !== null) continue;
    const record = parseOwnerPost(post.text);
    if (!record) continue;
    if (!writers.has(post.by.person)) continue;
    last.set(record.tracker, { post, action: record.action });
  }
  const out = new Map<TrackerId, SyncOwner>();
  for (const [tracker, { post, action }] of last) {
    if (action !== 'own') continue;
    if (opts.revoked?.(post.by.device)) continue;
    out.set(tracker, { tracker, device: post.by.device, person: post.by.person, atMs: post.atMs, stale: now - post.atMs > staleMs });
  }
  return out;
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

/** A linked issue as a shared item carries it */
export interface ExternalValue {
  tracker: TrackerId;
  scope: string;
  key: string;
  externalId: string | null;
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

/** An issue linked here, as it travels; null for a link that never recorded its repository, which stays on this device */
export function externalOf(issue: IssueRef): { field: string; value: ExternalValue } | null {
  if (issue.scope === null) return null;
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

/** Two values say the same: the comparison that decides whether anything is sent or written */
export function sameExternal(a: ExternalValue | null | undefined, b: ExternalValue | null | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * The issues a shared item carries, checked, by field: a value is another member's, so anything that
 * does not hold together (a field named after another issue, an address that is not http or https, a
 * reason no sync gives) is left out. Null is an issue that was unlinked.
 */
export function readExternals(fields: Readonly<Record<string, unknown>>): Map<string, ExternalValue | null> {
  const out = new Map<string, ExternalValue | null>();
  for (const [field, raw] of Object.entries(fields)) {
    if (!isExternalField(field)) continue;
    if (raw === null) {
      out.set(field, null);
      continue;
    }
    const value = externalValue(raw);
    if (value && externalField(value.tracker, value.scope, value.key) === field) out.set(field, value);
  }
  return out;
}

function externalValue(raw: unknown): ExternalValue | null {
  if (!isRecord(raw) || !isTrackerId(raw.tracker)) return null;
  const { scope, key, externalId, url, title, state, syncState, syncReason } = raw;
  if (typeof scope !== 'string' || !scope || scope.length > SCOPE_MAX || /[\u0000-\u001f\u007f]/.test(scope)) return null;
  if (typeof key !== 'string' || !KEY.test(key)) return null;
  if (externalId !== null && (typeof externalId !== 'string' || externalId.length > EXTERNAL_ID_MAX)) return null;
  if (url !== null && (typeof url !== 'string' || url.length > URL_MAX || !webAddress(url))) return null;
  if (typeof title !== 'string' || title.length > TITLE_MAX) return null;
  if (typeof state !== 'string' || state.length > STATE_MAX) return null;
  if (syncState !== 'none' && syncState !== 'synced' && syncState !== 'failed') return null;
  if (syncReason !== null && !isSyncReason(syncReason)) return null;
  return { tracker: raw.tracker, scope, key, externalId, url, title, state, syncState, syncReason: syncState === 'failed' ? syncReason : null };
}

function webAddress(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

// ---------- Asks ----------

/** What a member on another device asks the sync owner to do once */
export interface TrackerAsk {
  id: string;
  /** The column the tracker is told about */
  column: 'in_progress' | 'in_review' | 'done';
  /** A merged change request: the host it lives on and what the host said it closed (null: not read) */
  merge: { host: string; closed: Array<{ scope: string; key: string }> | null } | null;
  /** "Sync again" of one issue; null for every issue of the item (a merge) */
  issue: { tracker: TrackerId; scope: string; key: string } | null;
}

/** The field each tracker's owner answers asks in: the id of the last one it did */
export const ackField = (tracker: TrackerId): string => `trackerack${tracker.replace(/[^a-z0-9]/g, '')}`;

const MAX_CLOSED = 100;

/** An ask another member wrote, checked; null for none or one that does not hold together */
export function readAsk(raw: unknown): TrackerAsk | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !ASK_ID.test(raw.id)) return null;
  const column = raw.column;
  if (column !== 'in_progress' && column !== 'in_review' && column !== 'done') return null;
  let merge: TrackerAsk['merge'] = null;
  if (raw.merge !== null && raw.merge !== undefined) {
    if (!isRecord(raw.merge) || typeof raw.merge.host !== 'string' || raw.merge.host.length > 64) return null;
    let closed: Array<{ scope: string; key: string }> | null = null;
    if (raw.merge.closed !== null) {
      if (!Array.isArray(raw.merge.closed) || raw.merge.closed.length > MAX_CLOSED) return null;
      closed = [];
      for (const c of raw.merge.closed as unknown[]) {
        if (!isRecord(c) || typeof c.scope !== 'string' || c.scope.length > SCOPE_MAX || typeof c.key !== 'string' || !KEY.test(c.key)) return null;
        closed.push({ scope: c.scope, key: c.key });
      }
    }
    merge = { host: raw.merge.host, closed };
  }
  let issue: TrackerAsk['issue'] = null;
  if (raw.issue !== null && raw.issue !== undefined) {
    const i = raw.issue;
    if (!isRecord(i) || !isTrackerId(i.tracker) || typeof i.scope !== 'string' || !i.scope || i.scope.length > SCOPE_MAX || typeof i.key !== 'string' || !KEY.test(i.key)) return null;
    issue = { tracker: i.tracker, scope: i.scope, key: i.key };
  }
  if ((merge === null) === (issue === null)) return null;
  if (merge !== null && column !== 'done') return null;
  return { id: raw.id, column, merge, issue };
}
