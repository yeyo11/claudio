import {
  errorMessage,
  isRecord,
  type MyDevicesAuthor,
  type MyDevicesChat,
  type MyDevicesChatView,
  type MyDevicesClaim,
  type MyDevicesClaimResult,
  type MyDevicesCleared,
  type MyDevicesDevice,
  type MyDevicesFilter,
  type MyDevicesFork,
  type MyDevicesMessage,
  type MyDevicesPage,
  type MyDevicesPost,
  type MyDevicesPosted,
  type MyDevicesPresence,
  type MyDevicesReleaseResult,
  type MyDevicesSeen,
  type MyDevicesSent,
  type MyDevicesSentMessage,
  type MyDevicesSettings,
  type MyDevicesSettingsPreview,
  type MyDevicesThread,
  type SharedProjectMessage,
} from '@claudio/shared';
import { CHATS_RENEW_MS, CHATS_TTL_MS, MAX_CHAT_TITLE } from '../coordination/chat-directory.ts';
import { CLAIM_RENEW_MS, CLAIM_TTL_MS } from '../coordination/claims.ts';
import { messageIdOf } from '../coordination/daemon-transport.ts';
import { ClockSkewError, HybridClock, isHlc, isoTime, type Hlc } from '../coordination/hlc.ts';
import { MeshInbox } from '../coordination/inbox.ts';
import { COORDINATION_VERSION, MY_SPACE_PROJECT } from '../coordination/transport.ts';
import type { Db } from '../db.ts';
import type { ClaudioEventInput } from '../events.ts';
import { shareKeyFor } from '../share-key.ts';
import { SharedProjectError } from '../shared-projects.ts';
import { MyDevicesSettingsStore, parseMyDevicesSettings } from './my-devices-settings.ts';
import { TopicClaims, type TopicEntry } from './my-devices-claims.ts';
import { isTopic, MAX_CHAT_ID, MAX_PAYLOAD_BYTES, MAX_TEXT, MAX_TOPIC, MyDevicesStore, PAYLOAD_VERSION, type MinePosition, type MineRow } from './my-devices-store.ts';
import { MeshError, type MeshDeviceList, type MeshMethods, type MeshMineOp, type MeshPresence } from './protocol.ts';
import type { MeshMineMethod, MeshServiceEvent } from './service.ts';
import { LOOP_WAKES, LOOP_WINDOW_MS, WakeLoopDetector } from '../coordination/wake-loop.ts';

/*
 * The private space between one person's own devices, in the core (docs/my-devices-channel.md). The daemon
 * keeps each repository's log, sealed, and carries it only to the person's own admitted devices; the core
 * reads it into rows from a cursor, and builds on them what the person and their agents read:
 *
 * - **The stream** of a repository: posts and replies, the person's own hand or an agent's, with the
 *   read position of this device, the gap a cleared device left, and one line for a revoked device's posts.
 * - **Messages** between the person's chats: a `message` op is the outbox; the device it names puts it in
 *   the chat's inbox once, acks it with an `ack` op, and the `ownDevices` wake policy decides the turn.
 * - **Notes** to the person (`own_send` without a chat): For you and the bell.
 * - **Presence and topic claims**, as ephemeral `mine.signal`s, one per repository with every open chat
 *   and claim of this device, renewed every minute; a claim and a release are also ops, for a device that
 *   comes back.
 *
 * No limit is on by default: retention and the caps on what a chat writes are the person's settings
 * (`my-devices.json`); the bounds that stay are on one item's size.
 */

/** A page of the person's stream, and the replies each thread shows with it */
const PAGE = 30;
const PAGE_MAX = 200;
const PAGE_REPLIES = 3;
/** `own_read`: threads by default and at most, and the replies each brings */
const CHAT_THREADS = 20;
const CHAT_THREADS_MAX = 50;
const CHAT_REPLIES = 20;
/** The replies a thread opened in the side panel shows */
const THREAD_REPLIES = 200;
/** What one `mine.read` asks for: the daemon's page */
const READ_PAGE = 512;
/** A signal's payload, as the daemon bounds it: more than this goes in several */
const SIGNAL_MAX_BYTES = 16 * 1024;
/** How long changes to this device's chats gather before it says them again */
const SETTLE_MS = 1_000;
/** A topic claim's life, as an agent may set it: a shape check, the renewals keep it while the chat lives */
const TTL_MIN_MS = 30_000;
const TTL_MAX_MS = 60 * 60_000;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** A note to the person older than this is not in For you, as a message to a person */
const NOTE_DAYS = 90;
const EXCERPT = 280;
/**
 * How long `own_send` waits for the ack of a device that is online. The ack is the receiving core's op, so
 * it crosses the network twice and a fold on each side; two real daemons on one host answer in about
 * 60 ms, machines apart take longer. Past it, the answer says `queued`
 */
const ACK_WAIT_MS = 8_000;
/** The messages a chat sent that `own_read` lists with their state */
const CHAT_SENT = 20;
const FILTERS: readonly MyDevicesFilter[] = ['all', 'me', 'agents'];
const OP = /^[0-9a-f]{64}$/;
/**
 * How long a project's scope is trusted before its share key is read again: a remote changed since (L3 of
 * the security review) moves the project to its new repository's space within this
 */
const SCOPE_TTL_MS = 60_000;

/** What the space needs of the chats */
export interface MyDevicesChats {
  exists(chatId: string): boolean;
  projectOf(chatId: string): string | null;
  live(chatId: string): boolean;
  ids(): string[];
  notice(chatId: string, text: string, data: Record<string, unknown>): void;
  agentOf?(chatId: string): string | null;
  summaryOf?(chatId: string): { title: string; updatedAt: string } | null;
  /** A turn runs in it now */
  working?(chatId: string): boolean;
  /**
   * Whether a person drives the chat (one they opened), or a run Claudio started by itself does: what a
   * message it sends says, so the receiving device never wakes an interactive chat for the latter (M2)
   */
  drivenByPerson?(chatId: string): boolean;
  /** What it works on: the item's key, its branch, and for a worker its orchestration and task */
  workOf?(chatId: string): { item: string | null; branch: string | null; orchestration: string | null; task: string | null };
}

export interface MyDevicesSpaceOptions {
  dataDir: string;
  db: Db;
  mesh: {
    onEvent(listener: (event: MeshServiceEvent) => void): () => void;
    mine<M extends MeshMineMethod>(method: M, params: MeshMethods[M]['params']): Promise<MeshMethods[M]['result']>;
    devices(): Promise<MeshDeviceList>;
    presence(): Promise<MeshPresence[]>;
    readonly status: { availability: string; identity: { state: string; person: string | null; personName: string | null; deviceId: string | null; deviceName: string | null } | null };
  };
  /** A local project's directory, or null */
  projectPath(projectId: string): string | null;
  /** The repository's share key, or null when it has no remote; `shareKeyFor` by default */
  keyOf?: (path: string) => Promise<string | null>;
  chats: MyDevicesChats;
  /** A message reached a chat's inbox: the wake service asks the `ownDevices` policy now */
  wake(chatId: string): void;
  /** Whether messages between the person's own chats wake them now (`ownDevices.mode`); the loop notice only counts then */
  waking?(): boolean;
  emit?(event: ClaudioEventInput): void;
  log?(message: string): void;
  /** Wall clock in ms */
  now?: () => number;
  /** This device's monotonic clock in ms */
  monotonic?: () => number;
  renewMs?: number;
  /** How long `own_send` waits for the receiving device's ack while that device is online; 0 to not wait */
  ackWaitMs?: number;
}

interface Self {
  person: string;
  personName: string;
  device: string;
  deviceName: string;
}

/** What another device said of its chats and claims in a repository */
interface Heard {
  round: number;
  receivedAt: number;
  chats: MyDevicesChat[];
}

interface OwnClaim {
  scope: string;
  topic: string;
  chat: string;
  since: Hlc;
  ttlMs: number;
}

interface SignalClaim {
  topic: string;
  chat: string;
  since: Hlc;
  ttlMs: number;
}

interface PresenceSignal {
  v: 1;
  kind: 'presence';
  round: number;
  part: number;
  chats: MyDevicesChat[];
  claims: SignalClaim[];
  released: Array<{ topic: string; chat: string }>;
}

function bad(message: string, reason = 'bad-request'): never {
  throw new SharedProjectError(message, 400, reason);
}

function body(raw: unknown): Record<string, unknown> {
  return isRecord(raw) ? raw : bad('the body must be a JSON object');
}

function only(b: Record<string, unknown>, keys: readonly string[]): void {
  for (const key of Object.keys(b)) if (!keys.includes(key)) bad(`unknown field '${key}'`);
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) bad(`${field} must be a non-empty string`);
  if (value.length > MAX_TEXT) throw new SharedProjectError(`${field} is longer than ${String(MAX_TEXT)} characters: split it in several`, 400, 'my-devices.too-large');
  return value;
}

function opOf(value: unknown, field: string): string {
  const op = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!OP.test(op)) bad(`${field} must be an op id: 64 hexadecimal characters`);
  return op;
}

function limitOf(value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`limit must be a whole number from 1 to ${String(max)}`);
  return n;
}

function cursorOf(value: unknown, field: string): MinePosition | null {
  if (value === undefined || value === null || value === '') return null;
  try {
    if (typeof value !== 'string') throw new Error('not text');
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && typeof parsed[0] === 'number' && Number.isFinite(parsed[0]) && typeof parsed[1] === 'string') return { atMs: parsed[0], op: parsed[1] };
  } catch {
    // answered below
  }
  bad(`${field} must be the cursor of the previous page`);
}

const cursorText = (row: { atMs: number; op: string }): string => Buffer.from(JSON.stringify([row.atMs, row.op])).toString('base64url');

function filterOf(value: unknown): MyDevicesFilter {
  if (value === undefined || value === null || value === '') return 'all';
  return FILTERS.find((f) => f === value) ?? bad(`filter must be one of ${FILTERS.join(', ')}`);
}

function noSuchPost(): SharedProjectError {
  return new SharedProjectError('no such post or reply in this repository on your devices', 404, 'my-devices.no-such-post');
}

function unavailable(): SharedProjectError {
  return new SharedProjectError('the mesh is not running on an enrolled device', 503, 'mesh-unavailable');
}

function noSpace(): SharedProjectError {
  return new SharedProjectError("this device's mesh daemon has no private space between your devices: update Claudio on this device", 503, 'my-devices.no-space');
}

function forked(): SharedProjectError {
  return new SharedProjectError(
    "this device's own history in this repository forked (it was restored from a backup, or its data was copied to another machine, and wrote before it caught up): it writes no more here. Enrol it again as a new device in Devices",
    409,
    'my-devices.forked',
  );
}

/** A peer's chat as a signal gives it: believed within each field's bound, or dropped */
function chatOf(value: unknown, device: string): MyDevicesChat | null {
  if (!isRecord(value)) return null;
  const id = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= MAX_CHAT_ID ? v : null);
  const chat = id(value.chat);
  if (!chat || typeof value.title !== 'string' || typeof value.live !== 'boolean') return null;
  return {
    chat,
    device,
    title: value.title.slice(0, MAX_CHAT_TITLE),
    live: value.live,
    working: value.working === true,
    item: id(value.item),
    branch: id(value.branch),
    orchestration: id(value.orchestration),
    task: id(value.task),
  };
}

function signalOf(payload: string, device: string): PresenceSignal | null {
  let raw: unknown;
  try {
    raw = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.v !== 1 || raw.kind !== 'presence' || typeof raw.round !== 'number' || typeof raw.part !== 'number') return null;
  const chats = Array.isArray(raw.chats) ? raw.chats.flatMap((c) => chatOf(c, device) ?? []) : [];
  const claims = Array.isArray(raw.claims)
    ? raw.claims.flatMap((c): SignalClaim[] =>
        isRecord(c) && isTopic(c.topic) && typeof c.chat === 'string' && c.chat.length > 0 && c.chat.length <= MAX_CHAT_ID && isHlc(c.since) && typeof c.ttlMs === 'number' && c.ttlMs >= TTL_MIN_MS && c.ttlMs <= TTL_MAX_MS
          ? [{ topic: c.topic, chat: c.chat, since: c.since, ttlMs: c.ttlMs }]
          : [],
      )
    : [];
  const released = Array.isArray(raw.released)
    ? raw.released.flatMap((r): Array<{ topic: string; chat: string }> => (isRecord(r) && isTopic(r.topic) && typeof r.chat === 'string' ? [{ topic: r.topic, chat: r.chat }] : []))
    : [];
  return { v: 1, kind: 'presence', round: raw.round, part: raw.part, chats, claims, released };
}

/** Splits what a device says of a repository into signals the daemon carries, each under its bound */
function signalParts(round: number, chats: MyDevicesChat[], claims: SignalClaim[], released: Array<{ topic: string; chat: string }>): string[] {
  const parts: string[] = [];
  let current: PresenceSignal = { v: 1, kind: 'presence', round, part: 0, chats: [], claims: [], released };
  const size = (s: PresenceSignal) => Buffer.byteLength(JSON.stringify(s), 'utf8');
  const flush = () => {
    parts.push(JSON.stringify(current));
    current = { v: 1, kind: 'presence', round, part: parts.length, chats: [], claims: [], released: [] };
  };
  for (const chat of chats) {
    current.chats.push(chat);
    if (size(current) > SIGNAL_MAX_BYTES && current.chats.length > 1) {
      current.chats.pop();
      flush();
      current.chats.push(chat);
    }
  }
  for (const claim of claims) {
    current.claims.push(claim);
    if (size(current) > SIGNAL_MAX_BYTES && current.chats.length + current.claims.length > 1) {
      current.claims.pop();
      flush();
      current.claims.push(claim);
    }
  }
  parts.push(JSON.stringify(current));
  return parts;
}

export class MyDevicesSpace {
  readonly settings: MyDevicesSettingsStore;
  private readonly store: MyDevicesStore;
  private readonly topics: TopicClaims;
  private readonly monotonic: () => number;
  private self: Self | null = null;
  private clock: HybridClock | null = null;
  private devices: MeshDeviceList['devices'] = [];
  private offs: Array<() => void> = [];
  /** Each local project's scope, the share key it was read from and when; a project without a remote is asked again next time */
  private readonly scopes = new Map<string, { scope: string; key: string; at: number }>();
  /** The daemon has the space: null until a status says, false for a daemon without it (L2) */
  private spaceEnabled: boolean | null = null;
  /** The daemon holds this device's writes until it caught up with another device (the owner's ruling 4) */
  private held = false;
  /** Sending the writes kept while held, one pass at a time */
  private flushing: Promise<void> | null = null;
  /** Delivering stored messages that have no ack yet, one pass at a time */
  private redelivering: Promise<void> | null = null;
  /** A second pass asked for while one runs, by kind */
  private readonly queued = new Map<'flushing' | 'redelivering', Promise<void>>();
  /** `own_send` calls waiting for the receiving device's ack, by message op: each looks again at every ack read */
  private readonly ackWaiters = new Map<string, Set<{ check: () => void; end: () => void }>>();
  /** Message ops this core acked in this run: their ack may not be read back yet */
  private readonly ackedHere = new Set<string>();
  /** What the other devices said, by scope and then device */
  private readonly heard = new Map<string, Map<string, Heard>>();
  /** This device's topic claims, by scope and topic */
  private readonly own = new Map<string, OwnClaim>();
  /** Releases to say in the next signal of each scope */
  private readonly released = new Map<string, Array<{ topic: string; chat: string }>>();
  private readonly folding = new Map<string, Promise<void>>();
  /** The last presence round said. Taken from the wall clock, so a restarted core is heard at once (L2) */
  private round = 0;
  /** Two of the person's chats waking each other back and forth: told once, never cut */
  private readonly loops: WakeLoopDetector;
  private renewTimer: NodeJS.Timeout | null = null;
  private settleTimer: NodeJS.Timeout | null = null;

  constructor(private readonly opts: MyDevicesSpaceOptions) {
    this.settings = new MyDevicesSettingsStore(opts.dataDir);
    this.store = new MyDevicesStore(opts.db.connection);
    this.monotonic = opts.monotonic ?? (() => performance.now());
    this.topics = new TopicClaims(this.monotonic);
    this.loops = new WakeLoopDetector({ now: this.monotonic });
  }

  start(): void {
    if (this.offs.length) return;
    this.offs.push(this.opts.mesh.onEvent((event) => this.meshEvent(event)));
    this.renewTimer = setInterval(() => {
      this.announceAll();
      // What waits is tried again now and then: a message whose delivery failed, a write the daemon held
      void this.redeliver();
      void this.flushHeld();
    }, this.opts.renewMs ?? Math.min(CHATS_RENEW_MS, CLAIM_RENEW_MS));
    this.renewTimer.unref();
    this.up();
  }

  stop(): void {
    for (const off of this.offs.splice(0)) off();
    if (this.renewTimer) clearInterval(this.renewTimer);
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.renewTimer = null;
    this.settleTimer = null;
    for (const waiters of [...this.ackWaiters.values()]) for (const waiter of [...waiters]) waiter.end();
    // A graceful shutdown says the claims go, rather than leave them to lapse
    for (const claim of [...this.own.values()]) this.dropOwn(claim, true);
    this.announceAll();
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  // ---------- The core's hooks ----------

  /** This device's chats changed (one started, ended or changed state): once the changes settle, they are said again */
  chatsChanged(): void {
    if (this.settleTimer) return;
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      this.announceAll();
    }, SETTLE_MS);
    this.settleTimer.unref();
  }

  /** The chat's process exited: its topic claims go at once */
  chatExited(chatId: string): void {
    for (const claim of [...this.own.values()]) if (claim.chat === chatId) this.dropOwn(claim, true);
    this.chatsChanged();
  }

  /**
   * The notes the person's agents left for them, newer than {@link NOTE_DAYS}, for *For you*: each under a
   * local project of its repository, and only when one is open here
   */
  notesForYou(): Array<{ projectId: string; message: SharedProjectMessage }> {
    const self = this.self;
    if (!self) return [];
    const byScope = new Map<string, string>();
    for (const [projectId, { scope }] of this.scopes) if (!byScope.has(scope)) byScope.set(scope, projectId);
    return this.store.notes(this.now() - NOTE_DAYS * DAY_MS).flatMap((row) => {
      const projectId = byScope.get(row.scope);
      if (!projectId || row.payload.kind !== 'note' || this.revoked().includes(row.device)) return [];
      return [{ projectId, message: this.noteView(row, self) }];
    });
  }

  // ---------- The person's routes ----------

  /** `GET /projects/:id/my-devices` */
  async page(projectId: string, query: { limit?: unknown; cursor?: unknown; filter?: unknown } = {}): Promise<MyDevicesPage> {
    const { scope } = await this.projectContext(projectId);
    const limit = limitOf(query.limit, PAGE, PAGE_MAX);
    const before = cursorOf(query.cursor, 'cursor');
    const filter = filterOf(query.filter);
    await this.fold(scope);
    const revoked = this.revoked();
    const position = this.positionOf(scope);
    const roots = this.store.roots(scope, { before, limit: limit + 1, filter, revoked });
    const shown = roots.slice(0, limit);
    const last = shown[shown.length - 1];
    const status = await this.status(scope);
    return {
      projectId,
      scope,
      threads: shown.map((root) => this.thread(scope, root, PAGE_REPLIES, position)),
      nextCursor: last && roots.length > limit ? cursorText(last) : null,
      unread: this.store.unread(scope, position, revoked),
      lastSeen: position?.op ?? null,
      gaps: this.store.gaps(scope).map((g) => ({ device: g.device, deviceName: this.deviceName(g.device), floor: g.floor, before: g.beforeMs === null ? null : isoTime(g.beforeMs) })),
      hidden: this.store.hidden(scope, revoked).map((h) => ({ device: h.device, deviceName: this.deviceName(h.device), count: h.count })),
      presence: await this.presence(scope, null, status),
      size: { bytes: status?.bytes ?? 0, ops: status?.ops ?? 0 },
      held: this.held,
      waitingWrites: this.store.heldCount(scope),
      forks: (status?.forks ?? []).map((f): MyDevicesFork => ({ device: f.device, deviceName: this.deviceName(f.device), seq: f.seq, at: isoTime(f.atMs) })),
    };
  }

  /** `GET /projects/:id/my-devices/:op`: the thread of a post, or of a reply's root */
  async threadOf(projectId: string, op: string): Promise<MyDevicesThread> {
    const { scope } = await this.projectContext(projectId);
    const node = this.store.node(scope, opOf(op, 'op'));
    const root = node?.kind === 'reply' && node.ref ? this.store.node(scope, node.ref) : node;
    if (!root || root.kind !== 'post' || this.revoked().includes(root.device)) throw noSuchPost();
    return this.thread(scope, root, THREAD_REPLIES, this.positionOf(scope));
  }

  /** `POST /projects/:id/my-devices`: the person's own post, or reply, signed by this device with no chat */
  async postAsPerson(projectId: string, raw: unknown): Promise<MyDevicesPosted> {
    const { scope } = await this.projectContext(projectId);
    return this.write(scope, null, raw);
  }

  /** `PUT /projects/:id/my-devices/seen`: read up to a post or a reply; the position never goes back */
  async seen(projectId: string, raw: unknown): Promise<MyDevicesSeen> {
    const { scope } = await this.projectContext(projectId);
    const b = body(raw);
    only(b, ['op']);
    const node = this.store.node(scope, opOf(b.op, 'op'));
    if (!node || (node.kind !== 'post' && node.kind !== 'reply')) throw noSuchPost();
    this.store.setPosition(scope, { atMs: node.atMs, op: node.op });
    const position = this.positionOf(scope);
    return { lastSeen: position?.op ?? null, unread: this.store.unread(scope, position, this.revoked()) };
  }

  /** `POST /projects/:id/my-devices/clear`: this repository's history goes on this device; the others keep theirs */
  async clear(projectId: string): Promise<MyDevicesCleared> {
    const { scope } = await this.projectContext(projectId);
    const answer = await this.opts.mesh.mine('mine.clear', { scope });
    const rows = this.store.clear(scope);
    this.tell(scope, 'cleared');
    return { dropped: Math.max(answer.dropped, rows) };
  }

  getSettings(): MyDevicesSettings {
    return this.settings.get();
  }

  /** `PUT /me/my-devices/settings`: kept, handed to the daemon, and applied to the rows here */
  async setSettings(raw: unknown): Promise<MyDevicesSettings> {
    const next = await this.settings.set(raw);
    if (this.self) await this.configure().catch((error: unknown) => this.opts.log?.(`my devices: the retention was not handed to the daemon: ${errorMessage(error)}`));
    return next;
  }

  /**
   * `POST /me/my-devices/settings/preview`: how many ops the retention of these settings would delete on this
   * device now, counted by the daemon's `mine.configure` dry run, so the person sees it before confirming
   */
  async previewSettings(raw: unknown): Promise<MyDevicesSettingsPreview> {
    const { retention } = parseMyDevicesSettings(raw, this.settings.get());
    if (!this.self) throw unavailable();
    const answer = await this.opts.mesh.mine('mine.configure', { retention, dryRun: true });
    return { retention, wouldDrop: answer.wouldDrop ?? 0 };
  }

  // ---------- A chat's routes (the `own_*` tools) ----------

  /** `GET /chats/:id/my-devices` (`own_read`) */
  async chatView(chatId: string, query: { since?: unknown; limit?: unknown } = {}): Promise<MyDevicesChatView> {
    const { scope, projectId, self } = await this.chatContext(chatId);
    const limit = limitOf(query.limit, CHAT_THREADS, CHAT_THREADS_MAX);
    const before = cursorOf(query.since, 'since');
    await this.fold(scope);
    const revoked = this.revoked();
    const roots = this.store.roots(scope, { before, limit: limit + 1, filter: 'all', revoked });
    const shown = roots.slice(0, limit);
    const last = shown[shown.length - 1];
    const waiting: MyDevicesMessage[] = new MeshInbox(this.opts.db.connection)
      .ofScope(chatId, scope)
      .filter((m) => m.state === 'queued')
      .map((m) => ({
        id: m.id,
        from: { device: m.from.device.id, deviceName: this.deviceName(m.from.device.id), self: m.from.device.id === this.self?.device, chat: m.from.chat || null, agent: m.from.agent },
        text: m.text,
        at: m.sentAt,
        state: m.state,
      }));
    return {
      projectId,
      scope,
      // Who is there comes first: it is what an agent picks a chat to write to from
      presence: liveOnly(await this.presence(scope, chatId, await this.status(scope))),
      waiting,
      // What a chat reads is not what the person read: no read position
      threads: shown.map((root) => this.thread(scope, root, CHAT_REPLIES, null)),
      next: last && roots.length > limit ? cursorText(last) : null,
      sent: this.sentBy(scope, chatId, self),
    };
  }

  /** `POST /chats/:id/my-devices/posts` (`own_post`) */
  async chatPost(chatId: string, raw: unknown): Promise<MyDevicesPosted> {
    const { scope } = await this.chatContext(chatId);
    const cap = this.settings.get().limits.postsPerHour;
    this.underCap(chatId, ['post', 'reply'], cap, 'posts', 'limits.postsPerHour');
    return this.write(scope, chatId, raw);
  }

  /**
   * `POST /chats/:id/my-devices/messages` (`own_send`): to one of the person's chats, on the device named or
   * the one that said it has it open; without `toChat`, a note to the person
   */
  async chatSend(chatId: string, raw: unknown): Promise<MyDevicesSent> {
    const { scope, self } = await this.chatContext(chatId);
    const b = body(raw);
    only(b, ['toChat', 'device', 'text']);
    const message = text(b.text, 'text');
    this.underCap(chatId, ['message', 'note'], this.settings.get().limits.messagesPerHour, 'messages', 'limits.messagesPerHour');
    const agent = this.agentOf(chatId);
    if (b.toChat === undefined) {
      if (b.device !== undefined) bad('device names where a chat runs: give toChat with it');
      const op = await this.append(scope, { v: PAYLOAD_VERSION, kind: 'note', text: message, ...(agent ? { agent } : {}) }, chatId);
      // A note is for the person, and waits for nobody's ack
      return op ? { id: op.op, delivered: true, audience: 'my-devices' } : { id: null, delivered: false, audience: 'my-devices', held: true };
    }
    if (typeof b.toChat !== 'string' || !b.toChat || b.toChat.length > MAX_CHAT_ID) bad(`toChat must be a chat id of at most ${String(MAX_CHAT_ID)} characters`);
    const toChat = b.toChat;
    if (toChat === chatId) bad('toChat is this chat: write to another of your chats');
    const toDevice = this.deviceFor(scope, toChat, b.device, self);
    // Who drives this chat travels with the message: the receiving device's wake policy reads it (M2)
    const run = this.opts.chats.drivenByPerson ? (this.opts.chats.drivenByPerson(chatId) ? 'person' : 'claudio') : null;
    const op = await this.append(scope, { v: PAYLOAD_VERSION, kind: 'message', toChat, toDevice, text: message, ...(agent ? { agent } : {}), ...(run ? { run } : {}) }, chatId);
    if (!op) return { id: null, delivered: false, audience: 'my-devices', held: true };
    this.wokeEachOther(scope, chatId, toChat);
    await this.fold(scope);
    // The ack is the receiving device's op: it cannot be here yet when another device is to write it
    return (await this.ackOf(scope, op.op, toDevice, self)) ? { id: op.op, delivered: true, audience: 'my-devices' } : { id: op.op, delivered: false, audience: 'my-devices', queued: true };
  }

  /**
   * Whether `device` acked the message, waiting for it a bounded time while that device is online, so
   * `own_send` answers `delivered` for a message the chat there received rather than `queued`
   */
  private async ackOf(scope: string, message: string, device: string, self: Self): Promise<boolean> {
    if (this.store.acked(scope, message, device)) return true;
    const wait = this.opts.ackWaitMs ?? ACK_WAIT_MS;
    if (wait <= 0) return false;
    if (device !== self.device) {
      // A device that is off acks when it is back: own_read's `sent` says so then. Presence unknown is no reason not to wait
      const online = await this.opts.mesh.presence().then(
        (list) => list.some((p) => p.device === device && p.online),
        () => true,
      );
      if (!online) return false;
    }
    return new Promise<boolean>((resolve) => {
      const waiters = this.ackWaiters.get(message) ?? new Set();
      this.ackWaiters.set(message, waiters);
      const end = () => {
        clearTimeout(timer);
        waiters.delete(waiter);
        if (!waiters.size && this.ackWaiters.get(message) === waiters) this.ackWaiters.delete(message);
        resolve(this.store.acked(scope, message, device));
      };
      const waiter = {
        check: () => {
          if (this.store.acked(scope, message, device)) end();
        },
        end,
      };
      const timer = setTimeout(end, wait);
      waiters.add(waiter);
    });
  }

  /** The messages a chat sent in a scope, newest first: those this device holds, then those in the space with their ack */
  private sentBy(scope: string, chatId: string, self: Self): MyDevicesSentMessage[] {
    const held: MyDevicesSentMessage[] = this.store
      .heldWrites()
      .filter((w) => w.scope === scope && w.chat === chatId && w.payload.kind === 'message' && typeof w.payload.toChat === 'string' && typeof w.payload.toDevice === 'string')
      .reverse()
      .map((w) => ({
        id: null,
        toChat: String(w.payload.toChat),
        toDevice: String(w.payload.toDevice),
        toDeviceName: this.deviceName(String(w.payload.toDevice)),
        text: typeof w.payload.text === 'string' ? w.payload.text : '',
        at: w.at,
        state: 'held',
      }));
    const sent = this.store.sentBy(scope, self.device, chatId, CHAT_SENT).flatMap(({ row, acked }): MyDevicesSentMessage[] =>
      row.payload.kind === 'message'
        ? [
            {
              id: row.op,
              toChat: row.payload.toChat,
              toDevice: row.payload.toDevice,
              toDeviceName: this.deviceName(row.payload.toDevice),
              text: row.payload.text,
              at: new Date(row.atMs).toISOString(),
              state: acked ? 'delivered' : 'queued',
            },
          ]
        : [],
    );
    return [...held, ...sent].slice(0, CHAT_SENT);
  }

  /** `POST /chats/:id/my-devices/claims` (`own_claim`) */
  async chatClaim(chatId: string, raw: unknown): Promise<MyDevicesClaimResult> {
    const { scope, self } = await this.chatContext(chatId);
    const b = body(raw);
    only(b, ['topic', 'ttlMs']);
    const topic = topicOf(b.topic);
    const ttlMs = b.ttlMs === undefined ? CLAIM_TTL_MS : b.ttlMs;
    if (typeof ttlMs !== 'number' || !Number.isInteger(ttlMs) || ttlMs < TTL_MIN_MS || ttlMs > TTL_MAX_MS) bad(`ttlMs must be a whole number from ${String(TTL_MIN_MS)} to ${String(TTL_MAX_MS)}`);
    const holder = { device: self.device, chat: chatId };
    const current = this.topics.holder(scope, topic);
    if (current && (current.holder.device !== holder.device || current.holder.chat !== holder.chat)) {
      return { topic, taken: false, holder: this.claimView(current, chatId) };
    }
    if (!current) {
      const cap = this.settings.get().limits.topicClaims;
      if (cap !== null && this.topics.count() >= cap) {
        throw new SharedProjectError(
          `${String(cap)} topic claims are live on your devices, the most your setting allows (limits.topicClaims): release one, or raise or switch off the limit`,
          429,
          'my-devices.too-many',
        );
      }
    }
    const since = current?.since ?? this.clockNow();
    const applied = this.topics.apply({ scope, topic, holder, since, ttlMs });
    const entry = applied.kind === 'refused' ? applied.holder : applied.entry;
    this.own.set(`${scope}\u0000${topic}`, { scope, topic, chat: chatId, since: entry.since, ttlMs });
    if (!current) {
      // The op is for a device that comes back: who started what. The signal is what holds it now
      await this.append(scope, { v: PAYLOAD_VERSION, kind: 'claim', topic }, chatId).catch((error: unknown) => this.opts.log?.(`my devices: the claim was not logged: ${errorMessage(error)}`));
    }
    this.announce(scope);
    this.tell(scope, 'claims');
    return { topic, taken: true, holder: this.claimView(entry, chatId) };
  }

  /** `POST /chats/:id/my-devices/claims/release` (`own_release`) */
  async chatRelease(chatId: string, raw: unknown): Promise<MyDevicesReleaseResult> {
    const { scope } = await this.chatContext(chatId);
    const b = body(raw);
    only(b, ['topic']);
    const topic = topicOf(b.topic);
    const own = this.own.get(`${scope}\u0000${topic}`);
    if (!own || own.chat !== chatId) return { topic, released: false };
    this.dropOwn(own, true);
    await this.append(scope, { v: PAYLOAD_VERSION, kind: 'release', topic }, chatId).catch((error: unknown) => this.opts.log?.(`my devices: the release was not logged: ${errorMessage(error)}`));
    this.announce(scope);
    return { topic, released: true };
  }

  // ---------- Inside ----------

  private up(): void {
    const status = this.opts.mesh.status;
    const id = status.identity;
    if (status.availability !== 'running' || id?.state !== 'enrolled' || !id.person || !id.deviceId) {
      this.self = null;
      return;
    }
    if (this.self?.device === id.deviceId) {
      void this.catchUpAll();
      return;
    }
    this.self = { person: id.person, personName: id.personName ?? '', device: id.deviceId, deviceName: id.deviceName ?? '' };
    this.clock = new HybridClock(id.deviceId, () => this.now());
    void this.refreshDevices();
    void this.configure().catch((error: unknown) => this.opts.log?.(`my devices: the retention was not handed to the daemon: ${errorMessage(error)}`));
    void this.catchUpAll();
    this.chatsChanged();
  }

  private clockNow(): Hlc {
    if (!this.clock) throw unavailable();
    return this.clock.now();
  }

  /** The retention the person set, to the daemon; and to the rows here */
  private async configure(): Promise<void> {
    const { retention } = this.settings.get();
    this.store.prune(retention, this.now());
    await this.opts.mesh.mine('mine.configure', { retention });
  }

  /** Every scope this core or the daemon holds is read up to date */
  private async catchUpAll(): Promise<void> {
    try {
      const status = await this.opts.mesh.mine('mine.status', {});
      this.noteStatus(status);
      const scopes = new Set([...this.store.scopes(), ...status.scopes.map((s) => s.scope)]);
      for (const scope of scopes) await this.fold(scope);
    } catch (error) {
      this.opts.log?.(`my devices: the space was not read: ${errorMessage(error)}`);
    }
    await this.redeliver();
    await this.flushHeld();
  }

  /** What a status says of the space as a whole: whether the daemon has it, and whether it holds writes */
  private noteStatus(status: MeshMethods['mine.status']['result']): void {
    this.spaceEnabled = status.enabled;
    this.held = status.held === true;
  }

  private async refreshDevices(): Promise<void> {
    try {
      const list = await this.opts.mesh.devices();
      this.devices = list.devices;
      for (const device of this.revoked()) this.topics.dropDevice(device);
    } catch (error) {
      this.opts.log?.(`my devices: the device list was not read: ${errorMessage(error)}`);
    }
  }

  private revoked(): string[] {
    return this.devices.filter((d) => d.revoked !== null).map((d) => d.device);
  }

  private deviceName(device: string): string {
    if (device === this.self?.device) return this.self.deviceName;
    return this.devices.find((d) => d.device === device)?.name ?? '';
  }

  private meshEvent(event: MeshServiceEvent): void {
    try {
      switch (event.event) {
        case 'status':
          this.up();
          break;
        case 'devices.changed':
        case 'identity.revoked':
          void this.refreshDevices();
          break;
        case 'mine.changed':
          void this.fold(event.params.scope);
          break;
        case 'mine.signal':
          this.signal(event.params.scope, event.params.device, event.params.payload);
          break;
        case 'mine.held':
          // Caught up with another device: what was written meanwhile goes now, in order
          this.held = event.params.held;
          if (!this.held) {
            void this.flushHeld();
            // and the acks it could not write meanwhile
            void this.redeliver();
          }
          break;
        case 'presence.online':
          // A device that just reached this one hears its chats and claims now, not at the next renewal
          this.chatsChanged();
          break;
        case 'presence.offline':
          for (const heard of this.heard.values()) heard.delete(event.params.device);
          break;
        default:
          break;
      }
    } catch (error) {
      this.opts.log?.(`my devices: ${errorMessage(error)}`);
    }
  }

  /** The scope of a local project: its repository's share key, hashed by the daemon; null without a remote */
  async scopeOf(projectId: string): Promise<string | null> {
    const known = this.scopes.get(projectId);
    const now = this.monotonic();
    if (known && now - known.at < SCOPE_TTL_MS) return known.scope;
    const path = this.opts.projectPath(projectId);
    if (!path) return null;
    const key = await (this.opts.keyOf ?? defaultKeyOf)(path);
    if (!key) {
      this.scopes.delete(projectId);
      return null;
    }
    // The same remote: the same scope, trusted for another while
    if (known && known.key === key) {
      known.at = now;
      return known.scope;
    }
    // Only the daemon holds the space key the scope is hashed under
    if (!this.self) throw unavailable();
    // The status of a share key names its scope (docs/plans/my-devices-channel.md §4.6)
    const answer = await this.opts.mesh.mine('mine.status', { shareKey: key });
    this.noteStatus(answer);
    // A daemon without the space names no scope: the person is told to update it, not to add a remote (L2)
    if (!answer.enabled) throw noSpace();
    const scope = answer.scope ?? null;
    if (scope) this.scopes.set(projectId, { scope, key, at: now });
    else this.scopes.delete(projectId);
    return scope;
  }

  private running(): Self {
    const self = this.self;
    if (!self) throw unavailable();
    return self;
  }

  /**
   * Whether the space is there for this device now, asked without waiting (a process about to spawn
   * cannot): enrolled, running, and the person has another device that is not revoked, as the device
   * list last read says. What decides whether a run is handed the `own_*` tools (`ownAccess`).
   */
  hasOtherDevice(): boolean {
    const self = this.self;
    // A daemon without the space would answer every call `no-space`: nothing is offered until a status says it has it
    return self !== null && this.spaceEnabled === true && this.devices.some((d) => d.device !== self.device && d.revoked === null);
  }

  /** The space appears once this device is enrolled and the person has another device that is not revoked */
  private notAlone(self: Self): void {
    if (!this.devices.some((d) => d.device !== self.device && d.revoked === null)) {
      throw new SharedProjectError('the private space needs another of your devices: add one in Devices', 409, 'my-devices.alone');
    }
  }

  private async projectContext(projectId: string): Promise<{ scope: string; self: Self }> {
    if (!this.opts.projectPath(projectId)) throw new SharedProjectError('project not found', 404, 'no-such-project');
    // A repository with no remote has no scope, whether the mesh runs or not: the person is told what to do
    const scope = await this.scopeOf(projectId);
    if (!scope) throw new SharedProjectError('Add a remote so your other devices find this repository', 404, 'my-devices.no-scope');
    const self = this.running();
    if (!this.devices.length) await this.refreshDevices();
    this.notAlone(self);
    return { scope, self };
  }

  private async chatContext(chatId: string): Promise<{ scope: string; projectId: string; self: Self }> {
    if (!this.opts.chats.exists(chatId)) throw new SharedProjectError('chat not found', 404, 'no-such-chat');
    const projectId = this.opts.chats.projectOf(chatId);
    if (!projectId) throw new SharedProjectError('this chat runs in no project, so it has no repository to share with your devices', 409, 'my-devices.no-project');
    const { scope, self } = await this.projectContext(projectId);
    return { scope, projectId, self };
  }

  private agentOf(chatId: string): string | null {
    const agent = this.opts.chats.agentOf?.(chatId) ?? null;
    return agent && agent.length <= 256 && !/\p{Cc}/u.test(agent) ? agent : null;
  }

  /** Refuses the write when the person switched the cap on and the chat reached it in the last hour; counted from the log */
  private underCap(chatId: string, kinds: readonly string[], cap: number | null, what: string, setting: string): void {
    if (cap === null) return;
    const self = this.running();
    if (this.store.countByChat(self.device, chatId, kinds, this.now() - HOUR_MS) >= cap) {
      throw new SharedProjectError(`this chat wrote ${String(cap)} ${what} in the last hour, the most your setting allows (${setting}): try again later, or raise or switch off the limit`, 429, 'my-devices.too-many');
    }
  }

  /** A post or a reply, by a chat or by the person's hand */
  private async write(scope: string, chatId: string | null, raw: unknown): Promise<MyDevicesPosted> {
    const b = body(raw);
    only(b, ['text', 'replyTo']);
    const message = text(b.text, 'text');
    const agent = chatId ? this.agentOf(chatId) : null;
    if (b.replyTo === undefined) {
      const op = await this.append(scope, { v: PAYLOAD_VERSION, kind: 'post', text: message, ...(agent ? { agent } : {}) }, chatId);
      return op ? { op: op.op, replyTo: null } : { op: null, replyTo: null, held: true };
    }
    await this.fold(scope);
    const node = this.store.node(scope, opOf(b.replyTo, 'replyTo'));
    const root = node?.kind === 'reply' ? node.ref : node?.kind === 'post' ? node.op : null;
    if (!root || !this.store.node(scope, root)) throw noSuchPost();
    const op = await this.append(scope, { v: PAYLOAD_VERSION, kind: 'reply', to: root, text: message, ...(agent ? { agent } : {}) }, chatId);
    return op ? { op: op.op, replyTo: root } : { op: null, replyTo: root, held: true };
  }

  /**
   * Appends an op of this device's, and keeps it here at once. Null when the daemon holds this device's
   * writes (the owner's ruling 4): the write is kept here and sent once it lets go, except an ack, which
   * the next delivery pass writes again. A device whose own chain forked is refused, with what to do
   */
  private async append(scope: string, payload: Record<string, unknown>, chatId: string | null): Promise<MeshMineOp | null> {
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PAYLOAD_BYTES) throw new SharedProjectError(`the op is larger than ${String(MAX_PAYLOAD_BYTES)} bytes: split the text`, 400, 'my-devices.too-large');
    // Behind writes already kept, so they go in the order they were made
    if (payload.kind !== 'ack' && this.store.heldWrites().length > 0) {
      this.keep(scope, chatId, payload);
      return null;
    }
    let op: MeshMineOp;
    try {
      op = await this.opts.mesh.mine('mine.append', { scope, payload, ...(chatId ? { chat: chatId } : {}) });
    } catch (error) {
      if (error instanceof MeshError && error.reason === 'held') {
        this.held = true;
        if (payload.kind !== 'ack') this.keep(scope, chatId, payload);
        return null;
      }
      if (error instanceof MeshError && error.reason === 'forked') throw forked();
      throw error;
    }
    await this.took(scope, op);
    return op;
  }

  /** A write kept while the daemon holds them */
  private keep(scope: string, chatId: string | null, payload: Record<string, unknown>): void {
    this.store.hold(scope, chatId, payload, new Date(this.now()).toISOString());
    this.tell(scope, 'posts');
  }

  /** An op this device wrote: kept as a row at once, and told */
  private async took(scope: string, op: MeshMineOp): Promise<void> {
    // The cursor moves only past ops read in order: with any missing, the op waits for the fold its
    // `mine.changed` starts. Never awaited here, since an ack is written from inside a fold
    const cursor = this.store.cursor(scope)[op.device] ?? 0;
    if (op.seq === cursor + 1) await this.processRows(this.store.insert(scope, [op], {}, {}), false);
    else void this.fold(scope);
    const kind = op.payload.kind;
    if (kind !== 'ack') this.tell(scope, kind === 'claim' || kind === 'release' ? 'claims' : 'posts');
  }

  /** Sends the writes kept while the daemon held them, oldest first; stops at the first it holds again */
  private flushHeld(): Promise<void> {
    if (this.flushing) return this.again('flushing', () => this.flushHeld());
    const run = (async () => {
      try {
        for (const write of this.store.heldWrites()) {
          if (!this.self) return;
          let op: MeshMineOp;
          try {
            op = await this.opts.mesh.mine('mine.append', { scope: write.scope, payload: write.payload, ...(write.chat ? { chat: write.chat } : {}) });
          } catch (error) {
            if (error instanceof MeshError && error.reason === 'held') this.held = true;
            else this.opts.log?.(`my devices: a kept write was not sent: ${errorMessage(error)}`);
            return;
          }
          this.store.dropHeld(write.id);
          await this.took(write.scope, op);
          if (op.payload.kind === 'message') this.wokeEachOther(write.scope, write.chat ?? '', typeof op.payload.toChat === 'string' ? op.payload.toChat : '');
        }
      } catch (error) {
        this.opts.log?.(`my devices: kept writes were not sent: ${errorMessage(error)}`);
      }
    })();
    return this.single('flushing', run);
  }

  /**
   * A pass asked for while one of its kind runs: it runs once more after it, since what it would see (an
   * ack the daemon now lets through, a row just kept) may have changed after the running one read it
   */
  private again(kind: 'flushing' | 'redelivering', next: () => Promise<void>): Promise<void> {
    const queued = this.queued.get(kind);
    if (queued) return queued;
    const running = this[kind] ?? Promise.resolve();
    const after = running.then(() => {
      this.queued.delete(kind);
      return next();
    });
    this.queued.set(kind, after);
    return after;
  }

  /** Keeps one pass of a kind running at a time, and forgets it once it ends */
  private single(kind: 'flushing' | 'redelivering', run: Promise<void>): Promise<void> {
    this[kind] = run;
    void run.finally(() => {
      if (this[kind] === run) this[kind] = null;
    });
    return run;
  }

  /** Reads the scope from the cursor, a page at a time, one fold per scope at a time */
  fold(scope: string): Promise<void> {
    const previous = this.folding.get(scope) ?? Promise.resolve();
    const next = previous.then(() => this.foldNow(scope)).catch((error: unknown) => this.opts.log?.(`my devices: the space was not read: ${errorMessage(error)}`));
    this.folding.set(scope, next);
    void next.finally(() => {
      if (this.folding.get(scope) === next) this.folding.delete(scope);
    });
    return next;
  }

  private async foldNow(scope: string): Promise<void> {
    if (!this.self) return;
    let added = 0;
    for (;;) {
      const page = await this.opts.mesh.mine('mine.read', { scope, after: this.store.cursor(scope), limit: READ_PAGE });
      const rows = this.store.insert(scope, page.ops, page.floors, page.cursor);
      added += rows.length;
      await this.processRows(rows, true);
      if (!page.more || !page.ops.length) break;
    }
    // A message whose delivery did not finish before is tried again with every read
    void this.redeliver();
    if (!added) return;
    const { retention } = this.settings.get();
    if (retention.maxAgeDays !== null || retention.maxOpsPerScope !== null || retention.maxScopes !== null) this.store.prune(retention, this.now());
    this.tell(scope, 'posts');
  }

  /** What new rows ask of this device: a message to one of its chats goes to the inbox, a note rings the bell */
  private async processRows(rows: readonly MineRow[], arrived: boolean): Promise<void> {
    const self = this.self;
    if (!self) return;
    let note: MineRow | null = null;
    for (const row of rows) {
      if (this.revoked().includes(row.device)) continue;
      if (row.payload.kind === 'message' && row.payload.toDevice === self.device) await this.receiveMessage(row, self);
      else if (row.payload.kind === 'ack') for (const waiter of [...(this.ackWaiters.get(row.payload.message) ?? [])]) waiter.check();
      else if (row.payload.kind === 'note' && arrived && row.device !== self.device) note = row;
    }
    if (note) this.ring(note, self);
  }

  /** A message to one of this device's chats in the same repository: into its inbox once, acked, then the wake policy */
  private async receiveMessage(row: MineRow, self: Self): Promise<void> {
    if (row.payload.kind !== 'message') return;
    const toChat = row.payload.toChat;
    if (!this.opts.chats.exists(toChat)) return;
    const projectId = this.opts.chats.projectOf(toChat);
    if (!projectId) return;
    let scope: string | null;
    try {
      scope = await this.scopeOf(projectId);
    } catch (error) {
      // The daemon or git did not answer now: the row stays unacked, and the next delivery pass tries again (M3)
      this.opts.log?.(`my devices: a message waits for its chat's repository to be read: ${errorMessage(error)}`);
      return;
    }
    // Only a chat of the repository the message came through, as a member's message reaches only its project's chats
    if (scope !== row.scope) return;
    const inbox = new MeshInbox(this.opts.db.connection);
    const { duplicate } = inbox.receive(
      {
        v: COORDINATION_VERSION,
        type: 'wake',
        id: messageIdOf(row.op),
        project: `${MY_SPACE_PROJECT}${row.scope}`,
        to: { person: self.person, chat: toChat },
        from: { chat: row.chat ?? '', agent: row.payload.agent, ...(row.payload.run ? { run: row.payload.run } : {}) },
        text: row.payload.text,
        hlc: { wall: row.atMs, counter: 0, node: row.device },
      },
      { person: self.person, personName: self.personName, device: row.device, deviceName: this.deviceName(row.device) },
      new Date(this.now()).toISOString(),
      row.scope,
    );
    if (!this.ackedHere.has(row.op) && !this.store.acked(row.scope, row.op, self.device)) {
      const acked = await this.append(row.scope, { v: PAYLOAD_VERSION, kind: 'ack', message: row.op }, null).catch((error: unknown) => {
        this.opts.log?.(`my devices: the ack was not written: ${errorMessage(error)}`);
        return null;
      });
      if (acked) this.ackedHere.add(row.op);
    }
    if (duplicate) return;
    // A message between two chats of this device was counted when it was sent (M4): once per wake
    if (row.device !== self.device) this.wokeEachOther(row.scope, row.chat ?? '', toChat);
    this.opts.wake(toChat);
    this.opts.emit?.({ type: 'mesh.inbox', title: 'Messages from other agents changed', chatId: toChat });
  }

  /**
   * Delivers the stored messages to this device's chats that it has not acked: a scope that could not be
   * read, a core that stopped between keeping the row and the inbox (M3 of the security review). The
   * inbox keeps each once, so a message already there is only acked
   */
  private redeliver(): Promise<void> {
    if (this.redelivering) return this.again('redelivering', () => this.redeliver());
    const run = (async () => {
      try {
        const self = this.self;
        if (!self) return;
        for (const row of this.store.unacked(self.device)) {
          if (row.payload.kind !== 'message' || this.ackedHere.has(row.op) || this.revoked().includes(row.device) || !this.opts.chats.exists(row.payload.toChat)) continue;
          await this.receiveMessage(row, self);
        }
      } catch (error) {
        this.opts.log?.(`my devices: waiting messages were not delivered: ${errorMessage(error)}`);
      }
    })();
    return this.single('redelivering', run);
  }

  /**
   * A message between two of the person's own chats went through a shared project (`mesh_send`): it wakes
   * by the same own-devices policy, so it counts towards the same loop notice (M4)
   */
  ownChatsWoke(projectId: string, from: string, to: string): void {
    this.wokeEachOther(this.scopes.get(projectId)?.scope ?? '', from, to, projectId);
  }

  /**
   * One chat's message wakes another of the person's: the detector hears both directions on each device
   * (what this device's chats send, and what reaches them). A loop is told once, by the device that holds
   * the first of the two chat ids, so the person gets one notice; nothing is paused.
   */
  private wokeEachOther(scope: string, from: string, to: string, projectId?: string): void {
    if (this.opts.waking && !this.opts.waking()) return;
    const loop = this.loops.record(from, to);
    if (!loop || !this.opts.chats.exists(loop.chats[0])) return;
    const chats = loop.chats.map((chat) => this.chatNamed(scope, chat));
    this.opts.emit?.({ type: 'mesh.wake-loop', title: 'Two of your chats keep waking each other', projectId: projectId ?? this.projectOfScope(scope), chats, wakes: LOOP_WAKES, windowMs: LOOP_WINDOW_MS });
  }

  /** A chat's title and device as this device knows them: its own, or what another device last said */
  private chatNamed(scope: string, chat: string): { chat: string; title: string; device: string } {
    if (this.opts.chats.exists(chat)) return { chat, title: (this.opts.chats.summaryOf?.(chat)?.title ?? '').slice(0, MAX_CHAT_TITLE), device: this.self?.deviceName ?? '' };
    for (const [device, heard] of this.heard.get(scope) ?? []) {
      const found = heard.chats.find((c) => c.chat === chat);
      if (found) return { chat, title: found.title, device: this.deviceName(device) };
    }
    return { chat, title: '', device: '' };
  }

  /** A note from one of the person's agents: For you, and the bell */
  private ring(row: MineRow, self: Self): void {
    if (row.payload.kind !== 'note') return;
    this.opts.emit?.({
      type: 'mesh.message',
      title: 'An agent on another of your devices wrote to you',
      projectId: this.projectOfScope(row.scope) ?? '',
      meshProject: `${MY_SPACE_PROJECT}${row.scope}`,
      direction: 'in',
      messageId: messageIdOf(row.op),
      from: { person: self.person, name: self.personName },
      agent: row.payload.agent,
      excerpt: row.payload.text.slice(0, EXCERPT),
    });
  }

  private noteView(row: MineRow, self: Self): SharedProjectMessage {
    const note = row.payload.kind === 'note' ? row.payload : { text: '', agent: null };
    return {
      id: messageIdOf(row.op),
      op: row.op,
      direction: 'in',
      by: { person: self.person, personName: self.personName, device: row.device, deviceName: this.deviceName(row.device), chat: row.chat },
      to: { person: self.person, name: self.personName },
      agent: note.agent,
      at: isoTime(row.atMs),
      text: note.text,
    };
  }

  private projectOfScope(scope: string): string | null {
    for (const [projectId, known] of this.scopes) if (known.scope === scope) return projectId;
    return null;
  }

  private tell(scope: string, change: 'posts' | 'presence' | 'claims' | 'cleared'): void {
    this.opts.emit?.({ type: 'mesh.my-devices', title: 'Your devices wrote in a repository', projectId: this.projectOfScope(scope), scope, change });
  }

  /** The device a message to `toChat` goes to: the one named, or the one that said it has the chat open */
  private deviceFor(scope: string, toChat: string, named: unknown, self: Self): string {
    const devices = this.devices.filter((d) => d.revoked === null);
    if (named !== undefined) {
      if (typeof named !== 'string' || !named) bad('device must be a device id');
      if (named !== self.device && !devices.some((d) => d.device === named)) throw new SharedProjectError('device: that is not one of your devices', 404, 'my-devices.no-such-device');
      return named;
    }
    if (this.opts.chats.exists(toChat)) return self.device;
    for (const [device, heard] of this.heard.get(scope) ?? []) {
      if (this.alive(heard) && heard.chats.some((c) => c.chat === toChat)) return device;
    }
    throw new SharedProjectError('toChat: no open chat with that id on your devices in this repository; name its device', 404, 'my-devices.no-such-chat');
  }

  private alive(heard: Heard): boolean {
    return this.monotonic() - heard.receivedAt < CHATS_TTL_MS;
  }

  private positionOf(scope: string): MinePosition | null {
    const kept = this.store.position(scope);
    if (kept) return kept.position;
    // The first look puts it where the stream ends, so it marks nothing as new
    const newest = this.store.newest(scope);
    this.store.setPosition(scope, newest);
    return newest;
  }

  private author(row: MineRow): MyDevicesAuthor {
    const agent = row.payload.kind === 'post' || row.payload.kind === 'reply' || row.payload.kind === 'message' || row.payload.kind === 'note' ? row.payload.agent : null;
    return { device: row.device, deviceName: this.deviceName(row.device), self: row.device === this.self?.device, chat: row.chat, agent };
  }

  private postView(row: MineRow, position: MinePosition | null): MyDevicesPost {
    const payload = row.payload.kind === 'post' || row.payload.kind === 'reply' ? row.payload : null;
    const after = position === null || row.atMs > position.atMs || (row.atMs === position.atMs && row.op > position.op);
    return {
      op: row.op,
      by: this.author(row),
      at: isoTime(row.atMs),
      text: payload?.text ?? '',
      root: row.payload.kind === 'reply' ? row.ref : null,
      unread: position !== null && after && row.chat !== null,
    };
  }

  private thread(scope: string, root: MineRow, replies: number, position: MinePosition | null): MyDevicesThread {
    const { replies: shown, count, lastAtMs } = this.store.replies(scope, root.op, replies, this.revoked());
    return {
      post: this.postView(root, position),
      replies: shown.map((r) => this.postView(r, position)),
      replyCount: count,
      olderReplies: Math.max(0, count - shown.length),
      lastActivityAt: isoTime(Math.max(root.atMs, lastAtMs ?? root.atMs)),
    };
  }

  private claimView(entry: TopicEntry, chatId: string | null): MyDevicesClaim {
    const self = this.self;
    const mine = entry.holder.device === self?.device && (chatId === null || entry.holder.chat === chatId);
    return {
      topic: entry.topic,
      device: entry.holder.device,
      deviceName: this.deviceName(entry.holder.device),
      chat: entry.holder.chat,
      since: isoTime(entry.since.wall),
      expiresInMs: Math.max(0, this.topics.expiresInMs(entry)),
      mine,
    };
  }

  private async status(scope: string): Promise<MeshMethods['mine.status']['result']['scopes'][number] | null> {
    try {
      const status = await this.opts.mesh.mine('mine.status', { scope });
      this.noteStatus(status);
      return status.scopes.find((s) => s.scope === scope) ?? null;
    } catch (error) {
      this.opts.log?.(`my devices: the space's status was not read: ${errorMessage(error)}`);
      return null;
    }
  }

  /** The strip: the person's devices and their chats in this repository, the topic claims, and any catch-up */
  private async presence(scope: string, chatId: string | null, status: MeshMethods['mine.status']['result']['scopes'][number] | null): Promise<MyDevicesPresence> {
    const self = this.running();
    const online = await this.opts.mesh.presence().catch(() => [] as MeshPresence[]);
    const heard = this.heard.get(scope);
    const devices: MyDevicesDevice[] = this.devices
      .filter((d) => d.revoked === null)
      .map((d): MyDevicesDevice => {
        if (d.device === self.device) return { device: d.device, name: self.deviceName || d.name, self: true, online: true, takesPart: 'yes', chats: this.localChats(scope) };
        const seen = online.find((p) => p.device === d.device);
        const said = heard?.get(d.device);
        const on = seen?.online ?? false;
        return {
          device: d.device,
          name: d.name,
          self: false,
          online: on,
          takesPart: !on ? 'off' : seen?.mine === null || seen?.mine === undefined ? 'needs-update' : 'yes',
          chats: said && this.alive(said) ? said.chats : [],
        };
      })
      .sort((a, b) => Number(b.self) - Number(a.self));
    if (!devices.some((d) => d.self)) devices.unshift({ device: self.device, name: self.deviceName, self: true, online: true, takesPart: 'yes', chats: this.localChats(scope) });
    return {
      devices,
      claims: this.topics
        .list(scope)
        .sort((a, b) => a.since.wall - b.since.wall)
        .map((e) => this.claimView(e, chatId)),
      catchingUp: (status?.catchingUp ?? []).map((c) => ({ device: c.device, deviceName: this.deviceName(c.device), have: c.have, of: c.of })),
    };
  }

  /** This device's chats open in a repository: each running, or touched in the last 7 days, live ones first, then newest first */
  private localChats(scope: string): MyDevicesChat[] {
    const self = this.self;
    if (!self) return [];
    const chats = this.opts.chats;
    const out: Array<MyDevicesChat & { at: number }> = [];
    const cutoff = this.now() - 7 * DAY_MS;
    for (const id of chats.ids()) {
      const projectId = chats.projectOf(id);
      if (!projectId || this.scopes.get(projectId)?.scope !== scope) continue;
      const summary = chats.summaryOf?.(id) ?? null;
      const live = chats.live(id);
      const at = summary ? Date.parse(summary.updatedAt) : 0;
      if (!live && !(at >= cutoff)) continue;
      const work = chats.workOf?.(id) ?? { item: null, branch: null, orchestration: null, task: null };
      out.push({ chat: id, device: self.device, title: (summary?.title ?? '').slice(0, MAX_CHAT_TITLE), live, working: chats.working?.(id) ?? false, ...work, at });
    }
    return out.sort((a, b) => Number(b.live) - Number(a.live) || b.at - a.at).map(({ at: _at, ...c }) => c);
  }

  /** Says this device's chats and claims in every repository it has either in */
  private announceAll(): void {
    if (!this.self) return;
    void (async () => {
      const scopes = new Set<string>();
      for (const id of this.opts.chats.ids()) {
        const projectId = this.opts.chats.projectOf(id);
        if (!projectId) continue;
        const scope = await this.scopeOf(projectId).catch(() => null);
        if (scope) scopes.add(scope);
      }
      for (const claim of this.own.values()) scopes.add(claim.scope);
      for (const scope of this.released.keys()) scopes.add(scope);
      for (const scope of scopes) this.announce(scope);
    })().catch((error: unknown) => this.opts.log?.(`my devices: the open chats were not said: ${errorMessage(error)}`));
  }

  /** One signal per repository with every chat and claim of this device there; more only past the signal's bound */
  private announce(scope: string): void {
    const self = this.self;
    if (!self) return;
    const claims = [...this.own.values()].filter((c) => c.scope === scope).map((c) => ({ topic: c.topic, chat: c.chat, since: c.since, ttlMs: c.ttlMs }));
    // This device's own claims are renewed in its own table as they are said
    for (const c of claims) this.topics.apply({ scope, topic: c.topic, holder: { device: self.device, chat: c.chat }, since: c.since, ttlMs: c.ttlMs });
    const released = this.released.get(scope) ?? [];
    this.released.delete(scope);
    this.round = Math.max(this.round + 1, this.now());
    for (const payload of signalParts(this.round, this.localChats(scope), claims, released)) {
      this.opts.mesh.mine('mine.signal', { scope, payload }).catch((error: unknown) => this.opts.log?.(`my devices: a signal was not sent: ${errorMessage(error)}`));
    }
  }

  /** A signal from another of the person's devices: its chats, and its claims and releases */
  private signal(scope: string, device: string, payload: string): void {
    const self = this.self;
    if (!self || device === self.device || this.revoked().includes(device)) return;
    const signal = signalOf(payload, device);
    if (!signal) return;
    let byDevice = this.heard.get(scope);
    if (!byDevice) {
      byDevice = new Map();
      this.heard.set(scope, byDevice);
    }
    const before = byDevice.get(device);
    if (!before || signal.round > before.round || !this.alive(before)) byDevice.set(device, { round: signal.round, receivedAt: this.monotonic(), chats: signal.chats });
    else if (signal.round === before.round) {
      // A first part starts the round over; a later one adds to it, each chat once, so a round said again grows nothing
      const kept = signal.part === 0 ? [] : before.chats.filter((c) => !signal.chats.some((n) => n.chat === c.chat));
      byDevice.set(device, { ...before, receivedAt: this.monotonic(), chats: [...kept, ...signal.chats] });
    }
    let claimsChanged = false;
    for (const r of signal.released) claimsChanged = this.topics.release(scope, r.topic, { device, chat: r.chat }) || claimsChanged;
    for (const c of signal.claims) {
      try {
        this.clock?.receive(c.since);
      } catch (error) {
        // A clock that far ahead would win every race
        if (error instanceof ClockSkewError) continue;
        throw error;
      }
      const applied = this.topics.apply({ scope, topic: c.topic, holder: { device, chat: c.chat }, since: c.since, ttlMs: c.ttlMs });
      claimsChanged = true;
      if (applied.kind === 'replaced' && applied.previous.holder.device === self.device) this.lost(applied.previous, applied.entry);
    }
    this.tell(scope, claimsChanged ? 'claims' : 'presence');
  }

  /** An earlier claim of another device's won over one of this device's: its chat is told */
  private lost(previous: TopicEntry, winner: TopicEntry): void {
    const own = this.own.get(`${previous.scope}\u0000${previous.topic}`);
    if (!own || own.chat !== previous.holder.chat) return;
    this.own.delete(`${previous.scope}\u0000${previous.topic}`);
    this.opts.chats.notice(
      own.chat,
      `This chat no longer holds the topic claim ${JSON.stringify(previous.topic)}: your chat ${winner.holder.chat} on ${this.deviceName(winner.holder.device) || winner.holder.device} claimed it first. Claims are advisory; agree with it before you go on.`,
      { reason: 'topic-claim-lost', topic: previous.topic, holder: { ...winner.holder } },
    );
  }

  private dropOwn(claim: OwnClaim, say: boolean): void {
    const self = this.self;
    this.own.delete(`${claim.scope}\u0000${claim.topic}`);
    if (self) this.topics.release(claim.scope, claim.topic, { device: self.device, chat: claim.chat });
    if (say) this.released.set(claim.scope, [...(this.released.get(claim.scope) ?? []), { topic: claim.topic, chat: claim.chat }]);
  }
}

/**
 * The strip as a chat reads it: every device, each with only the chats running now and the others
 * counted. A device lists every chat touched in the last week, dozens once orchestrations ran there,
 * and an agent can only write to the running ones; the list, not the devices, is what grows. A peer on
 * an older release says the same list, so it is cut here, on reading
 */
function liveOnly(presence: MyDevicesPresence): MyDevicesPresence {
  return {
    ...presence,
    devices: presence.devices.map((d) => {
      const chats = d.chats.filter((c) => c.live);
      return { ...d, chats, closedChats: d.chats.length - chats.length };
    }),
  };
}

function topicOf(value: unknown): string {
  if (typeof value !== 'string') bad(`topic must be a key of 1 to ${String(MAX_TOPIC)} characters`);
  const topic = value.trim();
  if (!isTopic(topic)) bad(`topic must be a key of 1 to ${String(MAX_TOPIC)} characters, with no control character`);
  return topic;
}

/** A repository's share key, or null for a project with no remote (whose key is a random `local/…`) */
async function defaultKeyOf(path: string): Promise<string | null> {
  const key = await shareKeyFor(path);
  return key.startsWith('local/') ? null : key;
}
