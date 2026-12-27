import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  errorMessage,
  isRecord,
  type ClaudioEvent,
  type MeshChannelView,
  type MeshClaimHolder,
  type MeshClaimHolderView,
  type MeshClaimResult,
  type MeshClaimsView,
  type MeshClaimTarget,
  type MeshClaimTargetView,
  type MeshInboxMessage,
  type MeshInboxWaiting,
  type MeshOutboxMessage,
  type MeshPostResult,
  type MeshPresenceView,
  type MeshReleaseResult,
  type MeshSendResult,
  type MeshWakeMode,
  type MeshWakePolicy,
  type OwnDevicesWakePolicy,
  type MeshPresenceChat,
  type MeshPresenceMember,
  type SharedProjectAuthor,
  type SharedProjectChannelEntry,
  type SharedProjectChannelFilter,
  type SharedProjectChannelPage,
  type SharedProjectChannelPosted,
  type SharedProjectChannelReaction,
  type SharedProjectChannelReactionResult,
  type SharedProjectChannelSeen,
  type SharedProjectChannelThread,
  type SharedProjectLive,
  type SharedProjectMessage,
  type SharedProjectMessagesPage,
} from '@claudio/shared';
import { writeAtomic } from './config/files.ts';
import {
  byOther,
  channelEnvelope,
  channelEvents,
  ChannelReads,
  ChannelView,
  compareNodes,
  envelopeFits,
  eventByPerson,
  foldChannel,
  isChannelEmoji,
  isReservedText,
  namesOf,
  newestPosition,
  readUpTo,
  repliesToMine,
  RingLimit,
  THREAD_REPLIES_MAX,
  unreadCount,
  type ChannelFold,
  type ChannelNode,
  type ChannelPosition,
  ChatDirectory,
  CHATS_RENEW_MS,
  CLAIM_GRACE_MS,
  ClaimKeeper,
  DaemonTransport,
  DEFAULT_OWN_DEVICES_WAKE_POLICY,
  DEFAULT_WAKE_POLICY,
  hlcIso,
  isoTime,
  HybridClock,
  MAX_CHAT_TITLE,
  MAX_PEER_CHATS,
  MeshInbox,
  MeshOutbox,
  messageIdOf,
  WakeService,
  type ClaimLostNotice,
  type MeshSigner,
  type PeerChat,
  type Ring,
  type WakeHost,
} from './coordination/index.ts';
import type { Db } from './db.ts';
import type { ClaudioEventInput } from './events.ts';
import { mentionNames, mentionPattern } from './for-you.ts';
import type { MeshDeviceList, MeshProjectAuthor, MeshProjectMembers, MeshProjectMessage, MeshProjectState, MeshServiceEvent, MeshService } from './mesh/index.ts';
import { SharedProjectError, type SharedProjectRead, type SharedProjects } from './shared-projects.ts';
import type { WorkItemService } from './work-items.ts';

/*
 * Phase 4's coordination in the core (docs/mesh-coordination.md, plan §5.2–§5.6): the claim keeper
 * and the wake service over the daemon's transport, wired to the chats and the board.
 *
 * - **Claims.** A chat that starts on a shared item (Work on it, a flow stage, an orchestration node)
 *   claims the item, and its branch when the item has one; Claudio renews them while the chat's
 *   process lives and releases them when it exits. After a restart, the claims of every chat whose
 *   process lives on are taken again. A second chat of the same person on a claimed item is not
 *   started (`assertNoSecondChat`).
 * - **Messages.** A chat's message to another person's chat is a `message` op of the shared log; the
 *   recipient's core takes it into its inbox at the next read of the projection, and the person's
 *   wake policy for that project decides whether it starts a turn.
 * - **Messages to a person** (no chat) wait in the log for them: *For you* lists those they have not
 *   answered, and each one that arrives after the first read is told as `mesh.message`, for the bell.
 * - **Open chats.** Each device says which chats it has open in each shared project (a `chats` signal,
 *   renewed every minute), so `mesh_presence` lists them for an agent to address with `toChat`.
 * - **Who is a member, who is revoked**: the membership chain as last read, and this person's device
 *   list.
 *
 * It runs once the mesh runs on an enrolled device; until then every call answers 503.
 */

/** The settings document: each local project's wake policy */
export const MESH_WAKE_FILE = 'mesh-wake.json';

const PERSON = /^[0-9a-f]{64}$/;
const MAX_TEXT = 32 * 1024;
const MAX_BRANCH = 256;
const MAX_PEOPLE = 64;
const DAY_MS = 24 * 60 * 60_000;
const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const MODES: readonly MeshWakeMode[] = ['off', 'members', 'listed'];
/** The link roles that put a chat to work on its item: Work on it, an orchestration node and the flow's stages */
const WORKING_ROLES = new Set(['work', 'refine', 'verify']);
/** A page of the channel or of the messages without a chat */
const PAGE = 50;
const PAGE_MAX = 200;
/** How long changes to the live claims and presence gather before one `mesh.project` `live` event per project */
const LIVE_SETTLE_MS = 250;
/** The longest agent name a message op's sender is believed with: the daemon's own bound on a tag */
const MAX_AGENT = 256;
/** A chat untouched this long, and not running, is not one a member has open */
const OPEN_CHAT_DAYS = 7;
/** How long changes to this device's chats gather before it says them again */
const CHATS_SETTLE_MS = 1_000;
/** A message to a person older than this is not in *For you*: like a mention, it is about what waits now */
export const MESSAGE_DAYS = 90;
/** How much of a message's text its `mesh.message` event carries */
const EXCERPT = 280;
/** The highest `sendsPerHour` or `postsPerHour` a person may set; each cap is off unless they set one */
const MAX_PER_HOUR = 10_000;
const HOUR_MS = 60 * 60_000;
/** The threads `GET /chats/:id/mesh/channel` answers by default, at most, and the replies it gives each */
const CHAT_THREADS = 20;
const CHAT_THREADS_MAX = 50;
const CHAT_REPLIES = 20;
const OP = /^[0-9a-f]{64}$/;
const FILTERS: readonly SharedProjectChannelFilter[] = ['all', 'people', 'agents'];

/**
 * The version `mesh-wake.json` is written with. 1: what 0.26.1 and the first builds of the private space
 * wrote; 2: since the security review's H3, so a later migration can tell the files apart. Neither is
 * rewritten on read: a budget a file holds is the person's (the owner's ruling 1 keeps 0.26.1's 20 a
 * day and 10 minutes, which are the defaults again), and a limit absent from it reads as its default.
 */
const WAKE_FILE_VERSION = 2;

/**
 * A policy as the file keeps it: a field newer than 0.26.1 is left out while it holds its default, which it
 * reads back as. 0.26.1 refuses a policy with a field it does not know and puts off in its place, so a
 * downgrade kept no policy at all (L4 of the 2026-12-27 review); now it loses only what the person changed
 * in a newer field, and then the policy reads as off there, the safe way.
 */
function downgradable(policy: MeshWakePolicy): Partial<MeshWakePolicy> {
  const { bellRings, claimsPerPerson, sendsPerHour, postsPerHour, ...known } = policy;
  return {
    ...known,
    ...(bellRings !== DEFAULT_WAKE_POLICY.bellRings ? { bellRings } : {}),
    ...(claimsPerPerson !== DEFAULT_WAKE_POLICY.claimsPerPerson ? { claimsPerPerson } : {}),
    ...(sendsPerHour !== undefined && sendsPerHour !== null ? { sendsPerHour } : {}),
    ...(postsPerHour !== undefined && postsPerHour !== null ? { postsPerHour } : {}),
  };
}

interface WakeFile {
  v: typeof WAKE_FILE_VERSION;
  projects: Record<string, Partial<MeshWakePolicy>>;
  /** Messages between the person's own chats on their own devices (docs/my-devices-channel.md); its default when absent */
  ownDevices?: OwnDevicesWakePolicy;
}

/** What `mesh_send` answers when the recipient is the sender's own person: the path it took, and what that means */
export const OWN_CHAT_THROUGH_PROJECT =
  "This message went to another chat of your own person through the shared project: every member's device receives it and keeps it in clear, in the project log and in the git refs. It starts a turn there only if that device lets this shared project wake its chats. Use own_send for what only your own devices should see.";

/** What the coordination needs of the chats */
export interface CoordinationChats {
  /** Whether the chat is one of this device's */
  exists(chatId: string): boolean;
  /** The local project the chat works in, if any */
  projectOf(chatId: string): string | null;
  /** Whether the chat's process is up now */
  live(chatId: string): boolean;
  /** Every chat this device holds in memory */
  ids(): string[];
  notice(chatId: string, text: string, data: Record<string, unknown>): void;
  /** The agent the chat runs as (`claude --agent`), what a message it sends names as its agent; null for none */
  agentOf?(chatId: string): string | null;
  /** The chat's title as the person reads it, and when it last changed: what its members see of it in `mesh_presence` */
  summaryOf?(chatId: string): { title: string; updatedAt: string } | null;
  wakeHost: WakeHost;
}

export interface MeshCoordinationOptions {
  dataDir: string;
  db: Db;
  mesh: {
    onEvent(listener: (event: MeshServiceEvent) => void): () => void;
    projectService(): Pick<MeshService, 'project'>;
    devices(): Promise<MeshDeviceList>;
    readonly status: { availability: string; identity: { state: string; person: string | null; personName: string | null; deviceId: string | null; deviceName: string | null } | null };
  };
  shared: SharedProjects;
  items: Pick<WorkItemService, 'find' | 'findByKey' | 'linksOfChat' | 'linksOfTask'>;
  chats: CoordinationChats;
  /** Every event: chats and orchestration nodes starting on items */
  observe(listener: (event: ClaudioEvent) => void): () => void;
  /**
   * A message between two of the person's own chats went through a shared project (`mesh_send`), sent
   * from this device or received from another of the person's: where the project allows
   * waking it wakes by the own-devices policy, so it counts towards the loop notice the private space keeps (M4 of the security review)
   */
  ownChatsWoke?(projectId: string, from: string, to: string): void;
  /** Where a change to a shared project's live claims or presence is told (`mesh.project`, `live`) */
  emit?(event: ClaudioEventInput): void;
  log?(message: string): void;
}

interface Running {
  self: MeshSigner;
  transport: DaemonTransport;
  keeper: ClaimKeeper;
  wake: WakeService;
}

function bad(message: string, reason = 'bad-request'): never {
  throw new SharedProjectError(message, 400, reason);
}

function body(raw: unknown): Record<string, unknown> {
  return isRecord(raw) ? raw : bad('the body must be a JSON object');
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) bad(`${field} must be a non-empty string`);
  if (value.length > max) bad(`${field} is longer than ${max} characters`);
  return value;
}

function person(value: unknown, field: string): string {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!PERSON.test(id)) bad(`${field} must be a person id: 64 hexadecimal characters`);
  return id;
}

/** A budget the person switches on with a number and off with null */
function budget(value: unknown, field: string, max: number): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) bad(`${field} must be a whole number from 0 to ${max}, or null for none`);
  return value;
}

/** An hourly cap: absent or null is off, where it starts */
function hourly(value: unknown, field: string): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_PER_HOUR) bad(`${field} must be a whole number from 1 to ${MAX_PER_HOUR}, or null for no cap`);
  return value;
}

/**
 * A stored policy without a limit of 0, which only a hand edit writes (a `PUT` stored null): that limit
 * then reads as its default and the rest of the policy stays, rather than the whole of it being dropped
 */
function withoutZeroLimits(stored: unknown): unknown {
  if (!isRecord(stored)) return stored;
  return Object.fromEntries(Object.entries(stored).filter(([key, value]) => !(value === 0 && (key === 'bellRings' || key === 'claimsPerPerson'))));
}

/** The policy a request makes of `current`: only the fields given change */
export function parseWakePolicy(raw: unknown, current: MeshWakePolicy): MeshWakePolicy {
  const b = body(raw);
  const next = { ...current, people: [...current.people] };
  for (const [key, value] of Object.entries(b)) {
    switch (key) {
      case 'mode':
        if (!MODES.some((m) => m === value)) bad(`mode must be one of ${MODES.join(', ')}`);
        next.mode = value as MeshWakeMode;
        break;
      case 'people':
        if (!Array.isArray(value) || value.length > MAX_PEOPLE) bad(`people must be a list of at most ${MAX_PEOPLE} person ids`);
        next.people = [...new Set(value.map((p, i) => person(p, `people[${i}]`)))];
        break;
      case 'dailyCap':
        next.dailyCap = budget(value, 'dailyCap', 1000);
        break;
      case 'minIntervalMs':
        next.minIntervalMs = budget(value, 'minIntervalMs', DAY_MS);
        break;
      case 'quotaGuard':
        if (typeof value !== 'number' || !(value >= 0 && value <= 1)) bad('quotaGuard must be a number from 0 to 1');
        next.quotaGuard = value;
        break;
      case 'allowBypass':
        if (typeof value !== 'boolean') bad('allowBypass must be true or false');
        next.allowBypass = value;
        break;
      case 'bellRings':
      case 'claimsPerPerson': {
        // Null switches the limit off and is kept as the person's: absent, the default (on) stands. 0 is
        // refused, not read as "no limit" (L1 of the own-devices review)
        if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_PER_HOUR)) bad(`${key} must be a whole number from 1 to ${MAX_PER_HOUR}, or null for none`);
        next[key] = value;
        break;
      }
      case 'sendsPerHour':
      case 'postsPerHour': {
        // Null switches the cap off, which is where it starts
        const cap = hourly(value, key);
        if (cap === null) delete next[key];
        else next[key] = cap;
        break;
      }
      default:
        bad(`unknown field '${key}'`);
    }
  }
  return next;
}

/** The own-devices policy a request makes of `current`: only the fields given change; null switches a budget off */
export function parseOwnDevicesPolicy(raw: unknown, current: OwnDevicesWakePolicy): OwnDevicesWakePolicy {
  const b = body(raw);
  const next = { ...current };
  for (const [key, value] of Object.entries(b)) {
    switch (key) {
      case 'mode':
        if (value !== 'wake' && value !== 'off') bad('mode must be wake or off');
        next.mode = value;
        break;
      case 'dailyCap':
        next.dailyCap = value === null ? null : positive(value, 'dailyCap', 100_000);
        break;
      case 'minIntervalMs':
        next.minIntervalMs = value === null ? null : positive(value, 'minIntervalMs', DAY_MS);
        break;
      case 'allowBypass':
        if (typeof value !== 'boolean') bad('allowBypass must be true or false');
        next.allowBypass = value;
        break;
      default:
        bad(`unknown field '${key}'`);
    }
  }
  return next;
}

function positive(value: unknown, field: string, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) bad(`${field} must be a whole number from 1 to ${String(max)}, or null for off`);
  return value;
}

function holderView(holder: MeshClaimHolder, personName: string | null): MeshClaimHolderView {
  return { ...holder, personName };
}

/** An agent's name as a message op gives it: believed only within the daemon's own bound on a tag, with no control character */
export function agentNameOf(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > MAX_AGENT || /\p{Cc}/u.test(value)) return null;
  return value;
}

function pageLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') return PAGE;
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > PAGE_MAX) bad(`limit must be a whole number from 1 to ${String(PAGE_MAX)}`);
  return n;
}

/** Where a page ended: its last entry's time and op */
function pageCursor(value: unknown): { atMs: number; op: string } | null {
  if (value === undefined || value === null || value === '') return null;
  try {
    if (typeof value !== 'string') throw new Error('not text');
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && typeof parsed[0] === 'number' && Number.isFinite(parsed[0]) && typeof parsed[1] === 'string') return { atMs: parsed[0], op: parsed[1] };
  } catch {
    // answered below
  }
  bad('cursor must be the nextCursor of the previous page');
}

/** Newest first, the op breaking a tie; one page from after `cursor` */
function page<T extends { atMs: number; op: string }>(all: readonly T[], query: { limit?: unknown; cursor?: unknown }): { entries: T[]; nextCursor: string | null } {
  const limit = pageLimit(query.limit);
  const after = pageCursor(query.cursor);
  const sorted = [...all].sort((a, b) => b.atMs - a.atMs || (a.op < b.op ? 1 : a.op > b.op ? -1 : 0));
  const rest = after ? sorted.filter((e) => e.atMs < after.atMs || (e.atMs === after.atMs && e.op < after.op)) : sorted;
  const entries = rest.slice(0, limit);
  const last = entries[entries.length - 1];
  return { entries, nextCursor: last && rest.length > limit ? Buffer.from(JSON.stringify([last.atMs, last.op])).toString('base64url') : null };
}

/** A message to a person as the screens read it, `in` when it is to `me` */
function messageView(m: MeshProjectMessage, me: string, members: MeshProjectMembers): SharedProjectMessage {
  return {
    id: messageIdOf(m.op),
    op: m.op,
    direction: m.to === me ? 'in' : 'out',
    by: authorOf(m.by, members),
    to: { person: m.to, name: members.members.find((p) => p.person === m.to)?.name ?? '' },
    agent: agentNameOf(m.agent),
    at: isoTime(m.atMs),
    text: m.text,
  };
}

function authorOf(by: MeshProjectAuthor, members: MeshProjectMembers | undefined): SharedProjectAuthor {
  const member = members?.members.find((m) => m.person === by.person);
  return {
    person: by.person,
    personName: member?.name ?? '',
    device: by.device,
    deviceName: member?.devices.find((d) => d.device === by.device)?.name ?? '',
    chat: by.chat,
  };
}

export class MeshCoordination {
  private running: Running | null = null;
  private policies: Record<string, MeshWakePolicy>;
  private ownDevices: OwnDevicesWakePolicy;
  private revokedDevices = new Set<string>();
  private offs: Array<() => void> = [];
  /** Each shared project's live claims as last told, to tell only a change */
  private readonly liveSeen = new Map<string, string>();
  /** Shared projects whose presence changed since the last pass: told whatever their claims say */
  private readonly liveForced = new Set<string>();
  private liveTimer: NodeJS.Timeout | null = null;
  private lapseTimer: NodeJS.Timeout | null = null;
  /** What the other devices said of their open chats */
  private readonly directory = new ChatDirectory();
  private chatsTimer: NodeJS.Timeout | null = null;
  private chatsRenew: NodeJS.Timeout | null = null;
  /** Per shared project, the messages to or from this person already seen: only a later one is told */
  private readonly personMessages = new Map<string, Set<string>>();
  /** Per shared project, the channel's posts, replies and reaction ops already seen: only a later one is told */
  private readonly channelKnown = new Map<string, { nodes: Set<string>; reactions: Set<string> }>();
  /** Each read's channel folded once, whoever asks: the projection is a new object at every read */
  private readonly folds = new WeakMap<MeshProjectState, { members: MeshProjectMembers; fold: ChannelFold }>();
  /** How often each member rang this person's bell lately, by project */
  private readonly rings = new RingLimit();
  /** What each chat of this device posted lately, before a read shows it: the hourly bound counts them */
  private readonly chatPosts = new Map<string, Array<{ op: string; atMs: number }>>();
  /** When each chat sent its messages in the last hour, for the cap the person may set (`sendsPerHour`) */
  private readonly chatSends = new Map<string, number[]>();

  constructor(private readonly opts: MeshCoordinationOptions) {
    const file = this.read();
    this.policies = file.projects;
    this.ownDevices = file.ownDevices;
  }

  start(): void {
    if (this.offs.length) return;
    this.offs.push(this.opts.mesh.onEvent((event) => this.meshEvent(event)));
    this.offs.push(this.opts.observe((event) => this.observe(event)));
    this.offs.push(this.opts.shared.onRead((read) => this.projection(read)));
    // A claim lapses quietly when its renewals stop: looked at again once a grace period
    if (this.opts.emit) {
      this.lapseTimer = setInterval(() => {
        if (this.running?.keeper.table.list().length || this.liveSeen.size) this.liveChanged();
      }, CLAIM_GRACE_MS);
      this.lapseTimer.unref();
    }
    // A device's list of open chats lapses unless said again
    this.chatsRenew = setInterval(() => this.announceChats(), CHATS_RENEW_MS);
    this.chatsRenew.unref();
    this.up();
  }

  /** A graceful shutdown: every claim is released, then nothing more is sent */
  async stop(): Promise<void> {
    for (const off of this.offs.splice(0)) off();
    if (this.lapseTimer) clearInterval(this.lapseTimer);
    if (this.liveTimer) clearTimeout(this.liveTimer);
    if (this.chatsRenew) clearInterval(this.chatsRenew);
    if (this.chatsTimer) clearTimeout(this.chatsTimer);
    this.lapseTimer = null;
    this.liveTimer = null;
    this.chatsRenew = null;
    this.chatsTimer = null;
    const running = this.running;
    this.running = null;
    if (!running) return;
    running.keeper.close();
    running.wake.close();
    await running.transport.drain();
    running.transport.close();
  }

  // ---------- The core's hooks ----------

  /**
   * Before a chat starts on an item (Work on it, an orchestration node): refused with
   * {@link SecondChatRefusal} when this person's claim on it is held by another of their chats, here
   * or on another of their devices. Another person's claim never stops anyone.
   */
  assertCanStart(itemId: string): void {
    const running = this.running;
    const shared = this.opts.shared.sharedItemOf(itemId);
    if (!running || !shared) return;
    running.keeper.assertNoSecondChat({ project: shared.meshProject, kind: 'item', id: shared.meshItem }, '');
  }

  /** A chat started on its items: each shared one, and its branch, is claimed unless the chat holds it already */
  chatStarted(chatId: string): void {
    const running = this.running;
    if (!running) return;
    const targets = this.targetsOf(chatId).filter((t) => !running.keeper.held(chatId).some((h) => sameTarget(h, t)));
    if (!targets.length) return;
    const outcome = running.keeper.claim(chatId, targets);
    this.liveChanged();
    for (const { target, refusal } of outcome.refused) {
      this.opts.chats.notice(
        chatId,
        `Claudio could not claim ${this.describe(target)} for this chat: ${refusal.holder.person === running.self.person ? `your chat ${refusal.holder.chat}` : this.personName(target.project, refusal.holder.person)} holds it since ${refusal.since}. Claims are advisory; agree with them before you go on.`,
        { reason: 'claim-refused', target, holder: refusal.holder, since: refusal.since },
      );
    }
  }

  /** The chat's process exited: its claims go at once */
  chatExited(chatId: string): void {
    if (!this.running) return;
    this.running.keeper.released(chatId);
    this.liveChanged();
    this.chatsChanged();
  }

  /** The chat finished a turn: a message waiting for it is asked about again */
  chatIdle(chatId: string): void {
    this.running?.wake.idle(chatId);
  }

  /** A message reached the chat's inbox by another path (the private space between the person's devices): the policy decides now */
  wakeChat(chatId: string): void {
    this.running?.wake.evaluate(chatId);
  }

  // ---------- Routes ----------

  async claims(chatId: string): Promise<MeshClaimsView> {
    const { running, projectId, meshProject } = this.context(chatId);
    const claims = running.keeper.table
      .list()
      .filter((e) => e.target.project === meshProject)
      .map((e) => ({
        target: this.view(e.target),
        holder: holderView(e.holder, this.personName(meshProject, e.holder.person)),
        since: hlcIso(e.since),
        expiresInMs: Math.max(0, running.keeper.table.expiresInMs(e)),
        mine: e.holder.device === running.self.device && e.holder.chat === chatId,
      }));
    return { projectId, meshProject, claims };
  }

  async claim(chatId: string, raw: unknown): Promise<MeshClaimResult> {
    const { running, meshProject } = this.context(chatId, true);
    const targets = this.requested(chatId, meshProject, raw);
    const outcome = running.keeper.claim(chatId, targets);
    this.liveChanged();
    return {
      taken: outcome.taken.map((t) => this.view(t)),
      refused: outcome.refused.map(({ target, refusal }) => ({
        target: this.view(target),
        holder: holderView(refusal.holder, this.personName(meshProject, refusal.holder.person)),
        since: refusal.since,
        expiresInMs: refusal.expiresInMs,
      })),
    };
  }

  async release(chatId: string, raw: unknown): Promise<MeshReleaseResult> {
    const { running, meshProject } = this.context(chatId, true);
    const b = raw === undefined || raw === null ? {} : body(raw);
    if (b.item === undefined && b.branch === undefined) {
      const held = running.keeper.held(chatId);
      running.keeper.released(chatId);
      this.liveChanged();
      return { released: held.map((t) => this.view(t)) };
    }
    const released = this.requested(chatId, meshProject, b).filter((t) => running.keeper.release(chatId, t));
    this.liveChanged();
    return { released: released.map((t) => this.view(t)) };
  }

  async presence(chatId: string): Promise<MeshPresenceView> {
    const { running, projectId, meshProject } = this.context(chatId);
    return { projectId, meshProject, members: await this.presenceOf(running, meshProject) };
  }

  /**
   * `GET /projects/:id/sharing/live`: the board's view of a shared project now: every live claim in it
   * (`mine` for any of this person's), and its current members with which of their devices are
   * reachable. The person's: it is never asked for a chat.
   */
  async live(projectId: string): Promise<SharedProjectLive> {
    const meshProject = this.sharedProject(projectId);
    const running = this.running;
    if (!running) throw new SharedProjectError('the mesh is not running on an enrolled device', 503, 'mesh-unavailable');
    await this.opts.shared.projectRead(projectId);
    const claims = running.keeper.table
      .list()
      .filter((e) => e.target.project === meshProject)
      .map((e) => ({
        target: this.view(e.target),
        holder: holderView(e.holder, this.personName(meshProject, e.holder.person)),
        since: hlcIso(e.since),
        expiresInMs: Math.max(0, running.keeper.table.expiresInMs(e)),
        mine: e.holder.person === running.self.person,
      }))
      .sort((a, b) => a.since.localeCompare(b.since));
    return { projectId, meshProject, claims, members: await this.presenceOf(running, meshProject) };
  }

  /**
   * `GET /projects/:id/sharing/channel` (docs/mesh-channel.md): the threads' roots and the system events,
   * newest first, from the project's last read, a page at a time, with how many posts and replies by
   * others this person has not read. The first look sets the read position where the channel ends, so it
   * marks nothing as new. Envelopes, tracker-sync records and anything else with Claudio's mark are
   * never listed as posts.
   */
  async channel(projectId: string, query: { limit?: unknown; cursor?: unknown; filter?: unknown } = {}): Promise<SharedProjectChannelPage> {
    const meshProject = this.sharedProject(projectId);
    const filter = channelFilter(query.filter);
    const read = await this.opts.shared.projectRead(projectId);
    const fold = this.foldOf(read);
    const me = this.opts.shared.person();
    const position = this.positionOf(me, meshProject, fold);
    const view = this.channelView(meshProject, read, fold, position);
    const all: Array<{ atMs: number; op: string; entry: () => SharedProjectChannelEntry }> = [];
    for (const thread of fold.threads) {
      if (filter === 'all' || (filter === 'people') === (thread.by.chat === null)) all.push({ atMs: thread.atMs, op: thread.op, entry: () => view.post(thread) });
    }
    for (const event of channelEvents(read.state, read.members, fold)) {
      if (filter === 'all' || (filter === 'people') === eventByPerson(event)) all.push({ atMs: event.atMs, op: event.id, entry: () => view.event(event) });
    }
    const { entries, nextCursor } = page(all, query);
    return { entries: entries.map((e) => e.entry()), nextCursor, unread: unreadCount(fold, me, position), lastSeen: position.op };
  }

  /**
   * `GET /projects/:id/sharing/channel/:op`: the thread of a post, or of a reply's root, its newest
   * {@link THREAD_REPLIES_MAX} replies oldest first, with how many older ones are left out
   */
  async thread(projectId: string, op: string): Promise<SharedProjectChannelThread> {
    const meshProject = this.sharedProject(projectId);
    const read = await this.opts.shared.projectRead(projectId);
    const fold = this.foldOf(read);
    const node = fold.byOp.get(opOf(op, 'op'));
    const thread = node ? fold.threadOf.get(node.root) : undefined;
    if (!thread) throw noSuchPost();
    const view = this.channelView(meshProject, read, fold, this.positionOf(this.opts.shared.person(), meshProject, fold));
    return view.thread(thread, THREAD_REPLIES_MAX);
  }

  /**
   * `POST /projects/:id/sharing/channel`: the person writes a post, or a reply in a thread, as a `post` op
   * signed by this device with no chat. A reply names the thread's root whatever it was given.
   */
  async postAsPerson(projectId: string, raw: unknown): Promise<SharedProjectChannelPosted> {
    this.sharedProject(projectId);
    this.personWrites(projectId);
    const { message, replyTo } = postBody(raw);
    const read = await this.opts.shared.projectRead(projectId);
    const root = replyTo === undefined ? null : rootOf(this.foldOf(read), replyTo);
    const op = (await this.opts.shared.appendOps(projectId, [{ type: 'post', text: postText(message, root) }]))[0]?.op;
    if (!op) throw new SharedProjectError('the daemon wrote no post', 503, 'mesh-unavailable');
    // The next read shows it; this one makes it so before the person looks again
    await this.opts.shared.refresh(projectId).catch((error: unknown) => this.opts.log?.(`mesh coordination: ${errorMessage(error)}`));
    return { op, replyTo: root };
  }

  /**
   * `PUT /projects/:id/sharing/channel/:op/reactions`: sets or clears this person's reaction to a post or a
   * reply. Nothing is written when it already stands as asked: every op stays in the log for ever.
   */
  async react(projectId: string, target: string, raw: unknown): Promise<SharedProjectChannelReactionResult> {
    const meshProject = this.sharedProject(projectId);
    this.personWrites(projectId);
    const b = body(raw);
    for (const key of Object.keys(b)) if (key !== 'emoji' && key !== 'on') bad(`unknown field '${key}'`);
    if (!isChannelEmoji(b.emoji)) throw new SharedProjectError('emoji must be one emoji, at most 32 bytes', 400, 'channel.bad-emoji');
    if (typeof b.on !== 'boolean') bad('on must be true or false');
    const { emoji, on } = { emoji: b.emoji, on: b.on };
    const read = await this.opts.shared.projectRead(projectId);
    const fold = this.foldOf(read);
    const op = opOf(target, 'op');
    if (!fold.byOp.has(op)) throw noSuchPost();
    const me = this.opts.shared.person();
    const view = this.channelView(meshProject, read, fold, null);
    const stands = fold.reactions.get(op)?.get(emoji)?.some((m) => m.person === me) ?? false;
    if (stands === on || !me) return { op: null, ...view.reactions(op) };
    const written = (await this.opts.shared.appendOps(projectId, [{ type: 'post', text: channelEnvelope({ kind: 'react', to: op, emoji, on }) }]))[0]?.op;
    if (!written) throw new SharedProjectError('the daemon wrote no reaction', 503, 'mesh-unavailable');
    await this.opts.shared.refresh(projectId).catch((error: unknown) => this.opts.log?.(`mesh coordination: ${errorMessage(error)}`));
    const after = this.opts.shared.lastRead(meshProject);
    if (after?.state.channel.some((p) => p.op === written)) return { op: written, ...this.channelView(meshProject, after, this.foldOf(after), null).reactions(op) };
    const shown = view.reactions(op);
    return { op: written, ...shown, reactions: withReaction(shown.reactions, emoji, on, view.person(me)) };
  }

  /** `PUT /projects/:id/sharing/channel/seen`: this person read up to a post or a reply; the position never goes back */
  async seen(projectId: string, raw: unknown): Promise<SharedProjectChannelSeen> {
    const meshProject = this.sharedProject(projectId);
    const b = body(raw);
    for (const key of Object.keys(b)) if (key !== 'op') bad(`unknown field '${key}'`);
    const op = opOf(b.op, 'op');
    const read = await this.opts.shared.projectRead(projectId);
    const fold = this.foldOf(read);
    const node = fold.byOp.get(op);
    if (!node) throw noSuchPost();
    const me = this.opts.shared.person();
    const reads = new ChannelReads(this.opts.db.connection);
    const position = readUpTo(fold, node, reads.get(me, meshProject), Date.now());
    reads.set(me, meshProject, position);
    return { lastSeen: position.op, unread: unreadCount(fold, me, position) };
  }

  /**
   * `GET /chats/:id/mesh/channel`: the channel of the chat's own shared project for its agent, the newest
   * threads first, each with its last replies. No read position: what a chat reads is not what the
   * person read.
   */
  async chatChannel(chatId: string, query: { limit?: unknown } = {}): Promise<MeshChannelView> {
    const { projectId, meshProject } = this.context(chatId);
    const limit = boundedLimit(query.limit, CHAT_THREADS, CHAT_THREADS_MAX);
    const read = await this.opts.shared.projectRead(projectId);
    const fold = this.foldOf(read);
    const view = this.channelView(meshProject, read, fold, null);
    const newest = [...fold.threads].sort((a, b) => compareNodes(b, a));
    return {
      projectId,
      meshProject,
      threads: newest.slice(0, limit).map((t) => view.thread(t, CHAT_REPLIES)),
      more: newest.length > limit,
    };
  }

  /**
   * `GET /projects/:id/sharing/messages`: the messages to a person rather than to a chat, to this person
   * or from them, newest first, from the shared project's last read. What other members sent each other
   * is theirs, and is not listed.
   */
  async messages(projectId: string, query: { limit?: unknown; cursor?: unknown } = {}): Promise<SharedProjectMessagesPage> {
    this.sharedProject(projectId);
    const me = this.opts.shared.person();
    if (!me) throw new SharedProjectError('the mesh is not running on an enrolled device', 503, 'mesh-unavailable');
    const read = await this.opts.shared.projectRead(projectId);
    const mine = read.state.messages.filter((m) => m.toChat === null && (m.to === me || m.by.person === me));
    const { entries, nextCursor } = page(mine, query);
    return { messages: entries.map((m) => messageView(m, me, read.members)), nextCursor };
  }

  /**
   * `POST /projects/:id/sharing/messages`: the person writes to another member, as a message to that
   * person and to none of their chats, so it waits for them in *For you* and rings their bell. Signed
   * by this device as the person's (no chat), like their other ops. Answers the message as the list
   * will show it.
   */
  async sendAsPerson(projectId: string, raw: unknown): Promise<SharedProjectMessage> {
    const meshProject = this.sharedProject(projectId);
    const me = this.opts.shared.person();
    const device = this.opts.mesh.status.identity?.deviceId ?? null;
    if (!me || !device) throw new SharedProjectError('the mesh is not running on an enrolled device', 503, 'mesh-unavailable');
    const refusal = this.opts.shared.policy(projectId)?.refusal;
    if (refusal) throw new SharedProjectError(refusal.message, refusal.statusCode, refusal.statusCode === 503 ? 'mesh-unavailable' : 'forbidden');
    const b = body(raw);
    for (const key of Object.keys(b)) if (key !== 'to' && key !== 'text') bad(`unknown field '${key}'`);
    const to = person(b.to, 'to');
    const message = text(b.text, 'text', MAX_TEXT);
    if (to === me) bad('to: write to another member, not to yourself');
    if (!this.opts.shared.isMember(meshProject, to)) throw new SharedProjectError('to: that person is not a member of this shared project', 409, 'not-a-member');
    const appended = await this.opts.shared.appendOps(projectId, [{ type: 'message', to, text: message }]);
    const op = appended[0]?.op;
    if (!op) throw new SharedProjectError('the daemon wrote no message', 503, 'mesh-unavailable');
    // The answer leaves *For you* at the next read; this one makes it so before the person looks again
    await this.opts.shared.refresh(projectId).catch((error: unknown) => this.opts.log?.(`mesh coordination: ${errorMessage(error)}`));
    const read = this.opts.shared.lastRead(meshProject);
    const sent: MeshProjectMessage = { op, by: { person: me, device, chat: null }, atMs: Date.now(), text: message, to, toChat: null };
    return messageView(read?.state.messages.find((m) => m.op === op) ?? sent, me, read?.members ?? { project: meshProject, owner: '', head: '', members: [], entries: [], offChain: 0 });
  }

  /**
   * The messages to this person rather than to a chat that wait for them, across every shared project,
   * for *For you*: from the last read of each, newer than {@link MESSAGE_DAYS}, and not answered yet. One
   * is answered once this person wrote to its sender after it in the same project, to them or to one of
   * their chats, from any device or chat of theirs. A chat's token never reaches this: it is the person's.
   */
  forYouMessages(): Array<{ projectId: string; message: SharedProjectMessage }> {
    const me = this.opts.shared.person();
    if (!me) return [];
    const since = Date.now() - MESSAGE_DAYS * DAY_MS;
    const out: Array<{ projectId: string; message: SharedProjectMessage }> = [];
    for (const { projectId, meshProject } of this.opts.shared.linked()) {
      const read = this.opts.shared.lastRead(meshProject);
      if (!read) continue;
      const all = read.state.messages;
      // When this person last wrote to each member: looked up per message, not searched for in the log again
      const answered = new Map<string, number>();
      for (const r of all) if (r.by.person === me && r.atMs > (answered.get(r.to) ?? Number.NEGATIVE_INFINITY)) answered.set(r.to, r.atMs);
      for (const m of all) {
        if (m.toChat !== null || m.to !== me || m.atMs < since) continue;
        // What the person wrote to themselves is a note of theirs, unless an agent of theirs wrote it
        if (m.by.person === me && m.by.chat === null) continue;
        if (m.by.person !== me && (answered.get(m.by.person) ?? Number.NEGATIVE_INFINITY) > m.atMs) continue;
        out.push({ projectId, message: messageView(m, me, read.members) });
      }
    }
    return out;
  }

  async inbox(chatId: string, limit?: number): Promise<MeshInboxMessage[]> {
    this.context(chatId);
    return new MeshInbox(this.opts.db.connection).list(chatId, Math.min(Math.max(limit ?? 50, 1), 200));
  }

  /**
   * `GET /mesh/inbox/waiting`: every chat of this device with messages that wait for its wake policy,
   * and who sent them. The person's; an empty list while the mesh does not run, so the chats list can
   * always ask.
   */
  inboxWaiting(): MeshInboxWaiting {
    if (!this.running) return { chats: [] };
    return { chats: new MeshInbox(this.opts.db.connection).waitingByChat().filter((c) => this.opts.chats.exists(c.chatId)) };
  }

  /**
   * `GET /chats/:id/mesh/outbox`: what the chat sent to other agents and people, newest first, each with
   * where it stands as this device can know it (`MeshOutboxState`): its outbox row for a message to a
   * chat, the shared log for one to a person, and the recipient's devices reachable now.
   */
  async outbox(chatId: string, limit = 50): Promise<MeshOutboxMessage[]> {
    const { running, meshProject } = this.context(chatId);
    const read = this.opts.shared.lastRead(meshProject);
    const members = read?.members.members ?? [];
    const presence = await this.presenceOf(running, meshProject).catch(() => [] as MeshPresenceMember[]);
    const nameOf = (who: string) => members.find((m) => m.person === who)?.name ?? '';
    const where = (who: string, inLog: boolean): Pick<MeshOutboxMessage, 'state' | 'offline'> => {
      if (!inLog) return { state: 'queued', offline: [] };
      const devices = presence.find((m) => m.person === who)?.devices ?? members.find((m) => m.person === who)?.devices.map((d) => ({ ...d, online: false })) ?? [];
      return devices.some((d) => d.online) ? { state: 'delivered', offline: [] } : { state: 'sent', offline: devices.map((d) => ({ device: d.device, name: d.name })) };
    };
    const rows = new MeshOutbox(this.opts.db.connection).ofChat(chatId, Math.min(Math.max(limit, 1), 200));
    const listed = new Set(rows.flatMap((r) => [r.id, r.message.id]));
    const out: Array<MeshOutboxMessage & { atMs: number }> = rows.map((r) => ({
      id: r.id,
      to: { person: r.message.to.person, name: nameOf(r.message.to.person) },
      toChat: r.message.to.chat,
      text: r.message.text,
      sentAt: r.createdAt,
      ...where(r.message.to.person, r.ackedAt !== null),
      atMs: Date.parse(r.createdAt),
    }));
    // The log's: a message to a person (no outbox row), and one whose row was pruned once acked
    for (const m of read?.state.messages ?? []) {
      if (m.by.chat !== chatId || m.by.device !== running.self.device) continue;
      const id = m.toChat === null ? m.op : messageIdOf(m.op);
      if (listed.has(id)) continue;
      out.push({ id, to: { person: m.to, name: nameOf(m.to) }, toChat: m.toChat, text: m.text, sentAt: isoTime(m.atMs), ...where(m.to, true), atMs: m.atMs });
    }
    return out
      .sort((a, b) => b.atMs - a.atMs)
      .slice(0, limit)
      .map(({ atMs: _atMs, ...m }) => m);
  }

  async send(chatId: string, raw: unknown): Promise<MeshSendResult> {
    const { running, projectId, meshProject } = this.context(chatId, true);
    const b = body(raw);
    const to = person(b.to, 'to');
    const message = text(b.text, 'text', MAX_TEXT);
    if (!this.opts.shared.isMember(meshProject, to)) throw new SharedProjectError('to: that person is not a member of this shared project', 409, 'not-a-member');
    this.takeSendSlot(chatId, this.wakePolicy(projectId).sendsPerHour ?? null);
    // The chat's agent as Claudio started it, never a name the agent chose: data the receiver shows and quotes
    const agent = agentNameOf(this.opts.chats.agentOf?.(chatId) ?? null);
    if (b.toChat === undefined) {
      // To the person, not one of their chats: it waits in the log for them, and wakes nothing
      const answer = await this.opts.mesh.projectService().project('project.append', { project: meshProject, ops: [{ type: 'message', to, text: message, ...(agent ? { agent } : {}) }], chat: chatId });
      const op = answer.ops[0]?.op;
      if (!op) throw new SharedProjectError('the daemon wrote no message', 503, 'mesh-unavailable');
      return { id: op, acked: true, audience: 'project-members' };
    }
    const toChat = text(b.toChat, 'toChat', 256);
    // To another chat of this person's own: allowed (the owner's Q6), never rerouted, and the answer says what it meant
    const sent = await running.wake.send({ project: meshProject, to: { person: to, chat: toChat }, from: { chat: chatId, agent }, text: message });
    if (to === running.self.person) this.ownWoke(projectId, chatId, toChat);
    return { ...sent, audience: 'project-members', ...(to === running.self.person ? { notice: OWN_CHAT_THROUGH_PROJECT } : {}) };
  }

  /**
   * A step of a possible wake loop between two of the person's chats. With this device's policy for the
   * project off, its chats are not woken through it, so no loop can close here
   */
  private ownWoke(projectId: string, from: string, to: string): void {
    if (this.wakePolicy(projectId).mode !== 'off') this.opts.ownChatsWoke?.(projectId, from, to);
  }

  /**
   * `mesh_post`: the chat's post to the channel, or with `replyTo` its reply in a thread, tagged with the
   * chat. Not capped unless the person set `postsPerHour` (`429 channel.too-many` past it), counted from
   * the log and from what it posted since the last read. Posting wakes no agent.
   */
  async post(chatId: string, raw: unknown): Promise<MeshPostResult> {
    const { running, projectId, meshProject } = this.context(chatId, true);
    const { message, replyTo } = postBody(raw);
    const root = replyTo === undefined ? null : rootOf(this.foldOf(await this.opts.shared.projectRead(projectId)), replyTo);
    const text = postText(message, root);
    const slot = this.takePostSlot(chatId, running.self.device, meshProject, this.wakePolicy(projectId).postsPerHour ?? null);
    try {
      const answer = await this.opts.mesh.projectService().project('project.append', { project: meshProject, ops: [{ type: 'post', text }], chat: chatId });
      const op = answer.ops[0]?.op;
      if (!op) throw new SharedProjectError('the daemon wrote no post', 503, 'mesh-unavailable');
      slot.op = op;
      return { op, replyTo: root };
    } catch (error) {
      this.chatPosts.set(chatId, (this.chatPosts.get(chatId) ?? []).filter((p) => p !== slot));
      throw error;
    }
  }

  /** The bell's limit per member for a project: on by default (ruling 1), null when the person switched it off */
  private bellRingsOf(projectId: string): number | null {
    return (this.policies[projectId] ?? DEFAULT_WAKE_POLICY).bellRings ?? null;
  }

  wakePolicy(projectId: string): MeshWakePolicy {
    this.sharedProject(projectId);
    return this.policies[projectId] ?? { ...DEFAULT_WAKE_POLICY, people: [] };
  }

  async setWakePolicy(projectId: string, raw: unknown): Promise<MeshWakePolicy> {
    const next = parseWakePolicy(raw, this.wakePolicy(projectId));
    this.policies = { ...this.policies, [projectId]: next };
    await this.writeWake();
    // What waited under the old policy is asked again under the new one
    this.running?.wake.tick();
    return next;
  }

  /** `GET /me/my-devices/wake`: messages between the person's own devices wake by default, with no budget */
  ownDevicesPolicy(): OwnDevicesWakePolicy {
    return { ...this.ownDevices };
  }

  /** `PUT /me/my-devices/wake`: kept in `mesh-wake.json` beside the per-project policies */
  async setOwnDevicesPolicy(raw: unknown): Promise<OwnDevicesWakePolicy> {
    this.ownDevices = parseOwnDevicesPolicy(raw, this.ownDevices);
    await this.writeWake();
    this.running?.wake.tick();
    return this.ownDevicesPolicy();
  }

  private async writeWake(): Promise<void> {
    const projects = Object.fromEntries(Object.entries(this.policies).map(([id, policy]) => [id, downgradable(policy)]));
    const file: WakeFile = { v: WAKE_FILE_VERSION, projects, ownDevices: this.ownDevices };
    await writeAtomic(join(this.opts.dataDir, MESH_WAKE_FILE), `${JSON.stringify(file, null, 2)}\n`);
  }

  // ---------- Inside ----------

  /**
   * The current members of a shared project, each device `online` when a live session with it is open
   * now (this device always is), with the chats each has open there: this device's own, and what the
   * others said live
   */
  private async presenceOf(running: Running, meshProject: string): Promise<MeshPresenceMember[]> {
    const read = this.opts.shared.lastRead(meshProject);
    const status = await this.opts.mesh.projectService().project('project.syncStatus', { project: meshProject });
    const online = new Set(status.live.map((p) => p.device));
    const local = this.opts.shared.localProjectOf(meshProject);
    const here: MeshPresenceChat[] = local ? this.localChats(local).map((c) => ({ ...c, device: running.self.device })) : [];
    return (read?.members.members ?? [])
      .filter((m) => m.role !== null)
      .map((m) => {
        const self = m.person === running.self.person;
        // What reached this device about itself is stale by definition: its own list is read here
        const heard = this.directory.of(meshProject, m.person).filter((c) => c.device !== running.self.device);
        return {
          person: m.person,
          name: m.name,
          role: m.role ?? 'member',
          self,
          devices: m.devices.map((d) => ({ device: d.device, name: d.name, online: d.device === running.self.device || online.has(d.device), self: d.device === running.self.device })),
          chats: self ? [...here, ...heard] : heard,
        };
      });
  }

  /**
   * This device's chats open in a local project, newest first: each one whose process runs, and each
   * touched within {@link OPEN_CHAT_DAYS}, at most {@link MAX_PEER_CHATS}
   */
  private localChats(projectId: string): PeerChat[] {
    const chats = this.opts.chats;
    const cutoff = Date.now() - OPEN_CHAT_DAYS * DAY_MS;
    const out: Array<PeerChat & { at: number }> = [];
    for (const id of chats.ids()) {
      if (chats.projectOf(id) !== projectId) continue;
      const summary = chats.summaryOf?.(id) ?? null;
      const live = chats.live(id);
      const at = summary ? Date.parse(summary.updatedAt) : 0;
      if (!live && !(at >= cutoff)) continue;
      out.push({ chat: id, title: (summary?.title ?? '').slice(0, MAX_CHAT_TITLE), live, at });
    }
    return out
      .sort((a, b) => Number(b.live) - Number(a.live) || b.at - a.at)
      .slice(0, MAX_PEER_CHATS)
      .map(({ at: _at, ...c }) => c);
  }

  /** This device's chats changed: once the changes settle, it says them again */
  private chatsChanged(): void {
    if (this.chatsTimer) return;
    this.chatsTimer = setTimeout(() => {
      this.chatsTimer = null;
      this.announceChats();
    }, CHATS_SETTLE_MS);
    this.chatsTimer.unref();
  }

  /** Says this device's open chats to the members of every shared project this person writes in */
  private announceChats(): void {
    const running = this.running;
    if (!running) return;
    for (const { projectId, meshProject } of this.opts.shared.linked()) {
      if (!this.writes(meshProject, running.self.person)) continue;
      try {
        running.transport.publishChats(meshProject, this.localChats(projectId));
      } catch (error) {
        this.opts.log?.(`mesh coordination: the open chats were not said: ${errorMessage(error)}`);
      }
    }
  }

  /** A read's channel, folded once */
  private foldOf(read: { state: MeshProjectState; members: MeshProjectMembers }): ChannelFold {
    const cached = this.folds.get(read.state);
    if (cached && cached.members === read.members) return cached.fold;
    const fold = foldChannel(read.state.channel, read.members);
    this.folds.set(read.state, { members: read.members, fold });
    return fold;
  }

  /** This person's read position in a channel; the first look puts it where the channel ends */
  private positionOf(me: string | null, meshProject: string, fold: ChannelFold): ChannelPosition {
    const reads = new ChannelReads(this.opts.db.connection);
    return reads.get(me, meshProject) ?? reads.start(me, meshProject, newestPosition(fold, Date.now()));
  }

  private channelView(meshProject: string, read: { members: MeshProjectMembers }, fold: ChannelFold, position: ChannelPosition | null): ChannelView {
    return new ChannelView(fold, {
      me: this.opts.shared.person(),
      members: read.members,
      position,
      item: (meshItem) => {
        const itemId = this.opts.shared.localItemOfShared(meshProject, meshItem);
        return { itemId, key: itemId ? (this.opts.items.find(itemId)?.key ?? null) : null };
      },
    });
  }

  /** The person writes in the shared project now: enrolled, a member and not a viewer, the daemon up */
  private personWrites(projectId: string): void {
    if (!this.opts.shared.person() || !this.opts.mesh.status.identity?.deviceId) throw new SharedProjectError('the mesh is not running on an enrolled device', 503, 'mesh-unavailable');
    const refusal = this.opts.shared.policy(projectId)?.refusal;
    if (refusal) throw new SharedProjectError(refusal.message, refusal.statusCode, refusal.statusCode === 503 ? 'mesh-unavailable' : 'forbidden');
  }

  /**
   * Counts a chat's message, and refuses it with `429 messages.too-many` when the person set a cap
   * (`sendsPerHour`) and the chat reached it in the last hour. Every message is counted, capped or not,
   * so a cap set now holds against what the chat just sent. No cap is the default.
   */
  private takeSendSlot(chatId: string, cap: number | null): void {
    const since = Date.now() - HOUR_MS;
    const recent = (this.chatSends.get(chatId) ?? []).filter((at) => at > since);
    if (cap !== null && recent.length >= cap) {
      this.chatSends.set(chatId, recent);
      throw new SharedProjectError(`this chat sent ${String(cap)} messages in the last hour, the most the person allows: try again later`, 429, 'messages.too-many');
    }
    this.chatSends.set(chatId, [...recent, Date.now()]);
  }

  /**
   * A place among the chat's posts of the last hour, or `429 channel.too-many` when the person set a cap
   * (`postsPerHour`) and the chat reached it: its posts in the last read, by this device and chat, and
   * what it posted since. Every post is counted, capped or not, so a cap set now holds against what the
   * chat just posted. Taken before the daemon is asked, so two posts at once cannot both take the last
   * place. No cap is the default.
   */
  private takePostSlot(chatId: string, device: string, meshProject: string, cap: number | null): { op: string; atMs: number } {
    const now = Date.now();
    const since = now - HOUR_MS;
    const recent = (this.chatPosts.get(chatId) ?? []).filter((p) => p.atMs > since);
    const ops = new Set(recent.map((p) => p.op));
    for (const p of this.opts.shared.lastRead(meshProject)?.state.channel ?? []) if (p.by.chat === chatId && p.by.device === device && p.atMs > since) ops.add(p.op);
    this.chatPosts.set(chatId, recent);
    if (cap !== null && ops.size >= cap) {
      throw new SharedProjectError(`this chat posted ${String(cap)} times in the last hour, the most the person allows: try again later`, 429, 'channel.too-many');
    }
    // A place no op id can collide with until the daemon names the op
    const slot = { op: `pending:${String(now)}:${String(recent.length)}`, atMs: now };
    recent.push(slot);
    return slot;
  }

  /**
   * What a read brought to the channel, told as `mesh.channel`. What rings the bell (a reply in a thread
   * this person wrote in, a mention) is told one by one, as far as {@link RingLimit} lets its author; the
   * other posts and replies as one event, the newest of them, and the reactions as another, for the
   * screens: a burst costs them one refresh, not one per post. The first read of a project since
   * Claudio started only learns what is there, as for the messages to a person.
   */
  private channelIn(read: SharedProjectRead): void {
    if (!this.opts.emit) return;
    const fold = this.foldOf(read);
    const known = this.channelKnown.get(read.meshProject);
    const seen = known ?? { nodes: new Set<string>(), reactions: new Set<string>() };
    if (!known) this.channelKnown.set(read.meshProject, seen);
    const me = this.opts.shared.person();
    const names = namesOf(read.members);
    const inMyThread = repliesToMine(me);
    let mention: RegExp | null | undefined;
    const tell = (node: ChannelNode, ring: Ring | null, repliesToMyThread: boolean, mentionsMe: boolean) => {
      const reply = node.root !== node.op;
      const name = names.person(node.by.person);
      this.opts.emit?.({
        type: 'mesh.channel',
        title: `${name || 'A member'}${node.by.chat ? "'s agent" : ''} ${reply ? 'replied in a thread' : 'posted'} in the channel of ${read.state.name}`,
        projectId: read.projectId,
        meshProject: read.meshProject,
        kind: reply ? 'reply' : 'post',
        op: node.op,
        root: node.root,
        from: { person: node.by.person, name, chat: node.by.chat },
        repliesToMyThread,
        mentionsMe,
        ...bellOf(ring),
        excerpt: node.text.slice(0, EXCERPT),
      });
    };
    let quiet: { node: ChannelNode; ring: Ring | null; repliesToMyThread: boolean; mentionsMe: boolean } | null = null;
    for (const node of fold.nodes) {
      if (seen.nodes.has(node.op)) continue;
      seen.nodes.add(node.op);
      if (!known) continue;
      const other = byOther(node.by, me);
      const thread = fold.threadOf.get(node.root);
      if (mention === undefined) mention = mentionPattern(mentionNames(this.opts.mesh.status.identity?.personName));
      const repliesToMyThread = other && node.root !== node.op && thread !== undefined && inMyThread(thread, node);
      const mentionsMe = other && mention !== null && mention.test(node.text);
      const ring = repliesToMyThread || mentionsMe ? this.rings.take(`channel|${read.meshProject}|${node.by.person}`, this.bellRingsOf(read.projectId)) : null;
      if (ring === 'each' || ring === 'summary') tell(node, ring, repliesToMyThread, mentionsMe);
      else quiet = { node, ring, repliesToMyThread, mentionsMe };
    }
    if (quiet) tell(quiet.node, quiet.ring, quiet.repliesToMyThread, quiet.mentionsMe);
    let reacted: ChannelFold['reactionOps'][number] | null = null;
    for (const r of fold.reactionOps) {
      if (seen.reactions.has(r.op)) continue;
      seen.reactions.add(r.op);
      if (known) reacted = r;
    }
    if (!reacted) return;
    this.opts.emit({
      type: 'mesh.channel',
      title: `Reactions changed in the channel of ${read.state.name}`,
      projectId: read.projectId,
      meshProject: read.meshProject,
      kind: 'reaction',
      op: reacted.op,
      root: fold.byOp.get(reacted.target)?.root ?? reacted.target,
      from: { person: reacted.by.person, name: names.person(reacted.by.person), chat: null },
      repliesToMyThread: false,
      mentionsMe: false,
      excerpt: '',
    });
  }

  /**
   * The messages to or from this person without a chat in a read, told as `mesh.message` for *For you*
   * and the bell: each one to them, as far as {@link RingLimit} lets its author ring, and the rest of
   * the read (their own, and those past the limit) as one event, the newest, for the screens. The first
   * read of a project since Claudio started only learns what is there: a restart does not ring the bell
   * for every message the log ever held.
   */
  private personMessagesIn(read: SharedProjectRead): void {
    const me = this.opts.shared.person();
    if (!me || !this.opts.emit) return;
    const known = this.personMessages.get(read.meshProject);
    const seen = known ?? new Set<string>();
    if (!known) this.personMessages.set(read.meshProject, seen);
    const names = namesOf(read.members);
    const tell = (m: MeshProjectMessage, ring: Ring | null) => {
      const name = names.person(m.by.person);
      this.opts.emit?.({
        type: 'mesh.message',
        title: m.to === me ? `${name || 'A member'} wrote to you` : 'You wrote to a member',
        projectId: read.projectId,
        meshProject: read.meshProject,
        direction: m.to === me ? 'in' : 'out',
        messageId: messageIdOf(m.op),
        from: { person: m.by.person, name },
        agent: agentNameOf(m.agent),
        ...bellOf(ring),
        excerpt: m.text.slice(0, EXCERPT),
      });
    };
    let quiet: { m: MeshProjectMessage; ring: Ring | null } | null = null;
    for (const m of read.state.messages) {
      if (m.toChat !== null || (m.to !== me && m.by.person !== me) || seen.has(m.op)) continue;
      seen.add(m.op);
      if (!known) continue;
      const ring = m.to === me ? this.rings.take(`message|${read.meshProject}|${m.by.person}`, this.bellRingsOf(read.projectId)) : null;
      if (ring === 'each' || ring === 'summary') tell(m, ring);
      else quiet = { m, ring };
    }
    if (quiet) tell(quiet.m, quiet.ring);
  }

  /**
   * The live claims or presence may have changed: once the changes settle, each shared project whose
   * holders did (or whose presence did, `forced`) is told with one `mesh.project` `live` event
   */
  private liveChanged(forced: readonly string[] = []): void {
    if (!this.opts.emit) return;
    for (const p of forced) this.liveForced.add(p);
    if (this.liveTimer) return;
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null;
      this.tellLive();
    }, LIVE_SETTLE_MS);
    this.liveTimer.unref();
  }

  private tellLive(): void {
    const running = this.running;
    const forced = new Set(this.liveForced);
    this.liveForced.clear();
    const byProject = new Map<string, string[]>();
    for (const e of running?.keeper.table.list() ?? []) {
      const target = e.target.kind === 'item' ? `item:${e.target.id}` : `branch:${e.target.name}`;
      byProject.set(e.target.project, [...(byProject.get(e.target.project) ?? []), `${target}|${e.holder.person}|${e.holder.device}|${e.holder.chat}`]);
    }
    for (const meshProject of new Set([...byProject.keys(), ...this.liveSeen.keys(), ...forced])) {
      const now = (byProject.get(meshProject) ?? []).sort().join('\n');
      const before = this.liveSeen.get(meshProject) ?? '';
      if (now) this.liveSeen.set(meshProject, now);
      else this.liveSeen.delete(meshProject);
      if (now === before && !forced.has(meshProject)) continue;
      const projectId = this.opts.shared.localProjectOf(meshProject);
      if (!projectId) continue;
      const name = this.opts.shared.lastRead(meshProject)?.state.name ?? projectId;
      this.opts.emit?.({ type: 'mesh.project', title: `Who works on ${name} now changed`, projectId, meshProject, change: 'live' });
    }
  }

  private up(): void {
    const status = this.opts.mesh.status;
    const id = status.identity;
    if (status.availability !== 'running' || id?.state !== 'enrolled' || !id.person || !id.deviceId) return;
    if (this.running) {
      if (this.running.self.device === id.deviceId) {
        // The daemon came back: what it missed is said again
        this.running.keeper.renewAll();
        void this.running.wake.flush();
        this.refreshDevices();
        return;
      }
      this.running.keeper.close();
      this.running.wake.close();
      this.running.transport.close();
      this.running = null;
    }
    const self: MeshSigner = { person: id.person, personName: id.personName ?? '', device: id.deviceId, deviceName: id.deviceName ?? '' };
    const service = (): Pick<MeshService, 'project'> => this.opts.mesh.projectService();
    const transport = new DaemonTransport({
      self,
      call: (method, params) => service().project(method, params),
      onEvent: (listener) => this.opts.mesh.onEvent(listener),
      ownsChat: (chatId) => this.opts.chats.exists(chatId),
      chatInProject: (chatId, meshProject) => {
        const projectId = this.opts.chats.projectOf(chatId);
        return projectId !== null && this.opts.shared.meshProjectOf(projectId) === meshProject;
      },
      writes: (meshProject, who) => this.writes(meshProject, who),
      ...(this.opts.log ? { log: this.opts.log } : {}),
    });
    const clock = new HybridClock(self.device);
    const keeper = new ClaimKeeper({
      transport,
      clock,
      capOf: (project) => {
        const local = this.opts.shared.localProjectOf(project);
        // On by default (ruling 1): another member's claims are what it bounds
        return ((local ? this.policies[local] : undefined) ?? DEFAULT_WAKE_POLICY).claimsPerPerson ?? null;
      },
      notice: (chatId: string, noticeText: string, data: ClaimLostNotice) => this.opts.chats.notice(chatId, noticeText, { ...data }),
    });
    const sql = this.opts.db.connection;
    const wake = new WakeService({
      transport,
      clock,
      inbox: new MeshInbox(sql),
      outbox: new MeshOutbox(sql),
      host: this.opts.chats.wakeHost,
      policy: (_chatId, project) => {
        const local = this.opts.shared.localProjectOf(project);
        return (local ? this.policies[local] : undefined) ?? DEFAULT_WAKE_POLICY;
      },
      ownPolicy: () => this.ownDevices,
      member: (project, who) => this.opts.shared.isMember(project, who),
      revoked: (device) => this.revokedDevices.has(device),
      changed: (chatId) => this.opts.emit?.({ type: 'mesh.inbox', title: 'Messages from other agents changed', chatId }),
      received: (message, signer) => {
        // From another device of the person's: one counted when it was sent there, and here once it arrives
        if (signer.person !== self.person || signer.device === self.device) return;
        const local = this.opts.shared.localProjectOf(message.project);
        if (local) this.ownWoke(local, message.from.chat, message.to.chat);
      },
    });
    transport.onChats((signer, message) => {
      if (this.directory.apply(signer, message)) this.liveChanged([message.project]);
    });
    // A device that just reached ours hears our chats now, not at the next renewal
    transport.onSession(() => this.chatsChanged());
    this.running = { self, transport, keeper, wake };
    this.refreshDevices();
    this.chatsChanged();
    // After a restart: the chats whose process lives on take their claims again
    for (const chatId of this.opts.chats.ids()) {
      if (!this.opts.chats.live(chatId)) continue;
      const targets = this.targetsOf(chatId);
      if (targets.length) keeper.reclaim(chatId, targets);
    }
    void wake.flush();
    // Messages the projection already holds, for chats of this device
    for (const meshProject of this.sharedProjects()) {
      const read = this.opts.shared.lastRead(meshProject);
      if (read) transport.messages(meshProject, read.state.messages, read.members);
    }
  }

  private sharedProjects(): string[] {
    return this.opts.chats
      .ids()
      .map((id) => this.opts.chats.projectOf(id))
      .flatMap((p) => (p ? [this.opts.shared.meshProjectOf(p)] : []))
      .filter((p, i, all): p is string => p !== null && all.indexOf(p) === i);
  }

  private refreshDevices(): void {
    this.opts.mesh
      .devices()
      .then((list) => {
        this.revokedDevices = new Set(list.devices.filter((d) => d.revoked !== null).map((d) => d.device));
      })
      .catch((error: unknown) => this.opts.log?.(`mesh coordination: the device list was not read: ${errorMessage(error)}`));
  }

  private meshEvent(event: MeshServiceEvent): void {
    if (event.event === 'status') {
      this.up();
      return;
    }
    if (event.event === 'project.signal') {
      // The keeper applies it as the transport hands it on: what it changed is looked at once it settles
      this.liveChanged();
      return;
    }
    if (event.event === 'project.peer') {
      // A member's device came or went: each shared project they are in is told
      const person = event.params.person;
      // A device gone says nothing more of its chats
      if (!event.params.up) this.directory.forget((e) => e.device === event.params.device);
      this.liveChanged(this.opts.shared.linked().flatMap(({ meshProject }) => (this.opts.shared.isMember(meshProject, person) ? [meshProject] : [])));
      return;
    }
    if (event.event === 'devices.changed' || event.event === 'identity.revoked') this.refreshDevices();
  }

  private observe(event: ClaudioEvent): void {
    try {
      switch (event.type) {
        case 'run.created':
          this.chatsChanged();
          if (event.status === 'busy') this.chatStarted(event.runId);
          break;
        case 'run.updated':
          if (event.status !== event.previousStatus) this.chatsChanged();
          if (event.status === 'busy' && event.previousStatus !== 'busy') this.chatStarted(event.runId);
          break;
        case 'run.ended':
        case 'run.removed':
          this.chatsChanged();
          break;
        case 'orchestration.task':
          // A node's chat is linked to its item once it runs
          if (event.status === 'running' && event.runId) setImmediate(() => event.runId && this.chatStarted(event.runId));
          break;
        default:
          break;
      }
    } catch (error) {
      this.opts.log?.(`mesh coordination: ${errorMessage(error)}`);
    }
  }

  private projection(read: SharedProjectRead): void {
    this.personMessagesIn(read);
    try {
      this.channelIn(read);
    } catch (error) {
      // What a member wrote must never stop the claims and the inbox below from being read
      this.opts.log?.(`mesh coordination: the channel was not read: ${errorMessage(error)}`);
    }
    const running = this.running;
    if (!running) return;
    // A person removed, or made a viewer, holds nothing from now on, rather than until their claims lapse
    running.keeper.table.retain((e) => e.target.project !== read.meshProject || this.writes(read.meshProject, e.holder.person));
    this.directory.forget((e) => e.project === read.meshProject && !this.writes(read.meshProject, e.person));
    this.liveChanged();
    running.transport.messages(read.meshProject, read.state.messages, read.members);
  }

  /** Whether `who` writes in the shared project (its owner or a member), by its last read membership chain */
  private writes(meshProject: string, who: string): boolean {
    return this.opts.shared.lastRead(meshProject)?.members.members.some((m) => m.person === who && (m.role === 'owner' || m.role === 'member')) ?? false;
  }

  /** The claim targets of a chat: each shared item it works on, and the item's branch */
  private targetsOf(chatId: string): MeshClaimTarget[] {
    const out: MeshClaimTarget[] = [];
    for (const link of this.opts.items.linksOfChat(chatId)) {
      if (!WORKING_ROLES.has(link.role)) continue;
      const shared = this.opts.shared.sharedItemOf(link.itemId);
      if (!shared) continue;
      const target: MeshClaimTarget = { project: shared.meshProject, kind: 'item', id: shared.meshItem };
      if (!out.some((t) => sameTarget(t, target))) out.push(target);
      const branch = this.opts.items.find(link.itemId)?.branch;
      if (branch) {
        const b: MeshClaimTarget = { project: shared.meshProject, kind: 'branch', name: branch };
        if (!out.some((t) => sameTarget(t, b))) out.push(b);
      }
    }
    return out;
  }

  /** The targets a `mesh_claim` or `mesh_release` names, in the chat's shared project */
  private requested(chatId: string, meshProject: string, raw: unknown): MeshClaimTarget[] {
    const b = body(raw);
    const out: MeshClaimTarget[] = [];
    if (b.item !== undefined) {
      const ref = text(b.item, 'item', 200).trim();
      const projectId = this.opts.chats.projectOf(chatId);
      const local = KEY.test(ref) && projectId ? this.opts.items.findByKey(projectId, ref.toUpperCase()) : this.opts.items.find(ref);
      if (!local || local.projectId !== projectId) throw new SharedProjectError(`no work item ${ref} in this chat's project`, 404, 'no-such-item');
      const shared = this.opts.shared.sharedItemOf(local.id);
      if (!shared) throw new SharedProjectError(`${local.key} is not on the shared board yet`, 409, 'not-shared');
      out.push({ project: meshProject, kind: 'item', id: shared.meshItem });
    }
    if (b.branch !== undefined) out.push({ project: meshProject, kind: 'branch', name: text(b.branch, 'branch', MAX_BRANCH).trim() });
    for (const key of Object.keys(b)) if (key !== 'item' && key !== 'branch') bad(`unknown field '${key}'`);
    if (!out.length) bad('name an item, a branch or both');
    return out;
  }

  private context(chatId: string, write = false): { running: Running; projectId: string; meshProject: string } {
    if (!this.opts.chats.exists(chatId)) throw new SharedProjectError('chat not found', 404, 'no-such-chat');
    const projectId = this.opts.chats.projectOf(chatId);
    const meshProject = projectId ? this.opts.shared.meshProjectOf(projectId) : null;
    if (!projectId || !meshProject) throw new SharedProjectError("this chat's project is not shared", 409, 'not-shared');
    const running = this.running;
    if (!running) throw new SharedProjectError('the mesh is not running on an enrolled device', 503, 'mesh-unavailable');
    if (write) {
      const refusal = this.opts.shared.policy(projectId)?.refusal;
      if (refusal) throw new SharedProjectError(refusal.message, refusal.statusCode, refusal.statusCode === 503 ? 'mesh-unavailable' : 'forbidden');
    }
    return { running, projectId, meshProject };
  }

  private sharedProject(projectId: string): string {
    const meshProject = this.opts.shared.meshProjectOf(projectId);
    if (!meshProject) throw new SharedProjectError('this project is not shared', 404, 'not-shared');
    return meshProject;
  }

  private view(target: MeshClaimTarget): MeshClaimTargetView {
    if (target.kind === 'branch') return { kind: 'branch', name: target.name };
    const local = this.opts.shared.localItemOfShared(target.project, target.id);
    return { kind: 'item', sharedId: target.id, itemId: local, key: local ? (this.opts.items.find(local)?.key ?? null) : null };
  }

  private describe(target: MeshClaimTarget): string {
    const view = this.view(target);
    return view.kind === 'branch' ? `the branch ${view.name}` : `the item ${view.key ?? view.sharedId}`;
  }

  private personName(meshProject: string, who: string): string | null {
    return this.opts.shared.lastRead(meshProject)?.members.members.find((m) => m.person === who)?.name ?? null;
  }

  private read(): { projects: Record<string, MeshWakePolicy>; ownDevices: OwnDevicesWakePolicy } {
    const ownDefault = { ...DEFAULT_OWN_DEVICES_WAKE_POLICY };
    try {
      const raw: unknown = JSON.parse(readFileSync(join(this.opts.dataDir, MESH_WAKE_FILE), 'utf8'));
      if (!isRecord(raw)) return { projects: {}, ownDevices: ownDefault };
      const out: Record<string, MeshWakePolicy> = {};
      for (const [projectId, policy] of Object.entries(isRecord(raw.projects) ? raw.projects : {})) {
        try {
          out[projectId] = parseWakePolicy(withoutZeroLimits(policy), DEFAULT_WAKE_POLICY);
        } catch {
          // A policy a `PUT` would refuse is dropped: the default, off, stands in for it
        }
      }
      let ownDevices = ownDefault;
      try {
        if (raw.ownDevices !== undefined) ownDevices = parseOwnDevicesPolicy(raw.ownDevices, ownDefault);
      } catch {
        // One a `PUT` would refuse: the default, wake with no budget, stands in for it
      }
      return { projects: out, ownDevices };
    } catch {
      return { projects: {}, ownDevices: ownDefault };
    }
  }
}

/** What an event says of the bell: nothing while each ring is its own */
function bellOf(ring: Ring | null): { bell?: 'summary' | 'none' } {
  return ring === 'summary' || ring === 'none' ? { bell: ring } : {};
}

function channelFilter(value: unknown): SharedProjectChannelFilter {
  if (value === undefined || value === null || value === '') return 'all';
  const found = FILTERS.find((f) => f === value);
  return found ?? bad(`filter must be one of ${FILTERS.join(', ')}`);
}

function boundedLimit(value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`limit must be a whole number from 1 to ${String(max)}`);
  return n;
}

/** An op id as a request gives it: 64 hexadecimal characters */
function opOf(value: unknown, field: string): string {
  const op = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!OP.test(op)) bad(`${field} must be an op id: 64 hexadecimal characters`);
  return op;
}

function noSuchPost(): SharedProjectError {
  return new SharedProjectError('no such post or reply in the channel of this shared project', 404, 'channel.no-such-post');
}

/** The root of the thread a reply goes to: the post named, or the root of the reply named */
function rootOf(fold: ChannelFold, replyTo: unknown): string {
  const node = fold.byOp.get(opOf(replyTo, 'replyTo'));
  if (!node) throw noSuchPost();
  return node.root;
}

/** A post's body, the person's or a chat's: `text`, and `replyTo` for a reply; never text with Claudio's mark */
function postBody(raw: unknown): { message: string; replyTo: unknown } {
  const b = body(raw);
  for (const key of Object.keys(b)) if (key !== 'text' && key !== 'replyTo') bad(`unknown field '${key}'`);
  const message = text(b.text, 'text', MAX_TEXT);
  if (isReservedText(message)) throw new SharedProjectError("text may not start with 'claudio:': that is the mark of the records Claudio writes itself", 400, 'channel.reserved-text');
  return { message, replyTo: b.replyTo };
}

/** What a post's op carries: the text, or a reply's envelope, within the bound every reader holds it to */
function postText(message: string, root: string | null): string {
  if (root === null) return message;
  const out = channelEnvelope({ kind: 'reply', to: root, text: message });
  if (!envelopeFits(out)) bad('text is too long for a reply: with its envelope it must fit in 64 KiB');
  return out;
}

/** A target's reactions with this person's change applied, for an answer before the next read shows it */
function withReaction(reactions: SharedProjectChannelReaction[], emoji: string, on: boolean, me: { person: string; name: string }): SharedProjectChannelReaction[] {
  const out = reactions.map((r) => (r.emoji === emoji ? { ...r, people: r.people.filter((p) => p.person !== me.person) } : r));
  const at = out.findIndex((r) => r.emoji === emoji);
  if (on) {
    if (at < 0) out.push({ emoji, count: 0, people: [], mine: false });
    const entry = out[at < 0 ? out.length - 1 : at];
    if (entry) entry.people = [...entry.people, me];
  }
  return out.map((r) => (r.emoji === emoji ? { ...r, count: r.people.length, mine: on } : r)).filter((r) => r.count > 0);
}

function sameTarget(a: MeshClaimTarget, b: MeshClaimTarget): boolean {
  if (a.project !== b.project || a.kind !== b.kind) return false;
  return a.kind === 'item' ? b.kind === 'item' && a.id === b.id : b.kind === 'branch' && a.name === b.name;
}

