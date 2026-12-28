import { isRecord, type EnrolTakes, type MeshDeviceKind } from '@claudio/shared';

/*
 * The JSON-RPC surface of the `claudio-mesh` daemon (docs/mesh-daemon.md, "The JSON-RPC API"), as
 * types, and the guards the client checks every answer and event against before it hands them on
 * as those types. The daemon is the source of truth: these mirror what
 * `crates/claudio-mesh/src/daemon.rs` answers, and a field it adds later is simply not read here
 * until a type names it.
 */

export type MeshIdentityState = 'new' | 'locked' | 'unenrolled' | 'enrolling' | 'enrolled' | 'revoked';

export type MeshEnrolProgress = { state: 'idle' } | { state: 'waiting'; code: string; target: string } | { state: 'failed'; reason: string };

/** `identity.status`: who this device is, as far as the daemon knows */
export interface MeshIdentityStatus {
  state: MeshIdentityState;
  deviceId: string | null;
  deviceName: string | null;
  person: string | null;
  personName: string | null;
  holdsPersonKey: boolean;
  addrs: string[];
  relay: string | null;
  /** The payload the UI renders as a QR code for a new device to read; null before the endpoint binds */
  qr: string | null;
  enrol: MeshEnrolProgress;
  /** Whether the daemon holds the profile key: without it the person's profile can be neither read nor written here */
  holdsProfileKey: boolean;
}

/**
 * `identity.readKeys`: the keys the vault keeps, read with the capability after `identity.keys`
 * said they changed. The person key itself never leaves the daemon: it is sealed in the daemon's
 * data directory, and `personWrapKey` (answered once, right after it was made) is what opens it,
 * sent back only with a confirmation (`signing.confirm`).
 */
export interface MeshKeys {
  deviceKey: string | null;
  /** The key that opens the sealed person key; null when no new one waits for the vault */
  personWrapKey: string | null;
  /** The symmetric key the person's profile values are sealed with, at rest and on the wire */
  profileKey: string | null;
  holdsPersonKey: boolean;
}

/**
 * A signature with the person key waiting for the person's confirmation on this device: what
 * would be signed, in words (`summary`, English, for logs and a fallback) and as data the screen
 * renders in the person's language. Kinds: `enrol` (`{device, name, withPersonKey, replaces,
 * replacesName}`), `revoke` (`{device, name, reason}`), `rename` (`{device, from, to}`),
 * `recovery-export` (`{}`), `project-create` (`{name, remote}`), `project-invite` (`{project,
 * projectName, person, name, role}`) and `project-owner` (`{project, projectName, ops}`).
 */
export interface MeshSignatureRequest {
  id: string;
  kind: string;
  summary: string;
  data: Record<string, unknown>;
  atMs: number;
  expiresMs: number;
}

export type MeshSignatureOutcome = 'approved' | 'denied' | 'expired';

export interface MeshDevice {
  device: string;
  name: string;
  enrolledMs: number;
  holdsPersonKey: boolean;
  /** Set once the device was revoked; a revocation is final */
  revoked: { atMs: number; reason: string } | null;
  self: boolean;
  online: boolean;
}

export interface MeshDeviceList {
  person: string | null;
  personName: string | null;
  devices: MeshDevice[];
}

/** A request waiting on the approving device. It carries no code: the person types the one the new device shows */
export interface MeshEnrolRequest {
  device: string;
  name: string;
  address: string | null;
  atMs: number;
  expiresMs: number;
}

/** The API versions a core answers correctly: `API_VERSION_MIN..=API_VERSION` (docs/mesh-devices.md, "The version range") */
export interface MeshApiRange {
  current: number;
  min: number;
}

/** What a core reports of its machine (`capacity.report`); the daemon stamps it and sends it to the person's other devices */
export interface MeshCapacityReading {
  cpus: number;
  /** The one-minute load average */
  load1: number;
  memTotalBytes: number;
  memAvailableBytes: number;
  /** How many runs the core lets run at once, and how many run now */
  runSlots: number;
  runsActive: number;
}

export interface MeshCapacity extends MeshCapacityReading {
  runSlotsFree: number;
  /** When the device took it, on its own clock */
  atMs: number;
}

export interface MeshPresence {
  device: string;
  name: string;
  online: boolean;
  sinceMs: number | null;
  lastSeenMs: number | null;
  rttMs: number | null;
  addrs: string[];
  /** The range the device's core serves forwarded requests with; null while it does not (or the device is off) */
  apiVersion?: MeshApiRange | null;
  /** The device's latest capacity reading, while it is on */
  capacity?: MeshCapacity | null;
  /** How the device is reached now, while it is on: through a relay it is slow (plan §7.6d) */
  via?: MeshVia | null;
  /** What kind of machine it said it is, now or when it was last on; a kind of a later build is passed as written */
  kind?: string | null;
  /**
   * The version of the private space its daemon announced (`Status.mine`); null or absent for a daemon
   * that does not take part in it, which is sent none of its frames (docs/my-devices-channel.md)
   */
  mine?: number | null;
}

/** How a device is reached: straight, or through a relay, which carries little and is paced */
export type MeshVia = 'relay' | 'direct';

// ---------- The person's profile (plan §7.6) ----------

/** Who wrote a version: through Claudio, a terminal `claude` the watcher saw, or the CLI's own rewrite of something applied */
export type MeshProfileOrigin = 'claudio' | 'terminal' | 'applied';

/** One signed operation of the profile, as the projection reads it */
export interface MeshProfileVersion {
  /** The operation's hash */
  op: string;
  /** The device that wrote it */
  device: string;
  atMs: number;
  origin: MeshProfileOrigin;
  removed: boolean;
  value: unknown;
  /** The operation the writer saw for the item when it wrote this one */
  base: string | null;
}

export interface MeshProfileItem {
  /** `<kind>:<name>` */
  item: string;
  kind: string;
  /** This device's switch for the item */
  on: boolean;
  /** What applies here: this device's override if any, else the shared value; null when removed */
  value: unknown;
  source: 'shared' | 'override' | null;
  shared: MeshProfileVersion | null;
  overrides: (MeshProfileVersion & { forDevice: string })[];
  /** A concurrent shared write of another device that lost: shown to the person, never applied */
  conflict: MeshProfileVersion | null;
}

/** This device's switches: one per kind that travels, and each secret on its own (absent is off) */
export interface MeshProfileSwitches {
  plugins: boolean;
  mcpServers: boolean;
  userFiles: boolean;
  settings: boolean;
  claudioSettings: boolean;
  secrets: Record<string, boolean>;
  /** Guard item to the operation the person confirmed on this device */
  confirmed: Record<string, string>;
}

export interface MeshProfile {
  items: MeshProfileItem[];
  switches: MeshProfileSwitches;
}

export interface MeshProfileWrite {
  item: string;
  value?: unknown;
  remove?: boolean;
  /** `device`: an override for this device only; a removal there clears the override */
  scope?: 'shared' | 'device';
  base?: string | null;
  origin?: MeshProfileOrigin;
}

export type MeshProfileRefusal = 'switched-off' | 'too-large' | 'bad-item';

export interface MeshProfileWriteResult {
  written: { item: string; op: string }[];
  /** Equal to the current winner of their scope: nothing was written */
  unchanged: string[];
  refused: { item: string; reason: MeshProfileRefusal | (string & {}) }[];
}

export type MeshProfileSwitchesPatch = Partial<Omit<MeshProfileSwitches, 'confirmed'>>;

// ---------- Shared projects (plan §7.2, docs/mesh-projects.md) ----------

export type MeshProjectRole = 'owner' | 'member' | 'viewer';

/** The roles an invite or a `member.role` gives: there is one owner */
export type MeshProjectGivenRole = Exclude<MeshProjectRole, 'owner'>;

/** The statuses the daemon checks (`WorkItemStatus`); only a person, never a chat, sets `done` */
export type MeshProjectStatus = 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'done';

/** A project as `project.list`, `project.create` and `project.join` answer it */
export interface MeshProjectSummary {
  project: string;
  name: string;
  owner: string;
  ownerName: string;
  /** This person's role now; null once removed */
  role: MeshProjectRole | null;
  remote: string | null;
  ops: number;
  /** The projection's hash: equal on two devices exactly when they show the same */
  hash: string;
}

/** Who wrote an op: a person through one of their devices, and the chat when an agent did */
export interface MeshProjectAuthor {
  person: string;
  device: string;
  chat: string | null;
}

/** A comment, a post of the channel */
export interface MeshProjectPost {
  op: string;
  by: MeshProjectAuthor;
  atMs: number;
  text: string;
}

export interface MeshProjectMessage extends MeshProjectPost {
  to: string;
  toChat: string | null;
  /** The sending chat's agent, as the sender's Claudio named it; null (or absent, from an older daemon) when none */
  agent?: string | null;
}

/** An active claim; `expiresMs` is shown, not applied: a reader past it treats the claim as gone */
export interface MeshProjectClaim {
  device: string;
  chat: string | null;
  branch: string | null;
  atMs: number;
  expiresMs: number;
  op: string;
}

/** Another device's write of a field within about 2 s of the winner's, with another value */
export interface MeshProjectConflict {
  field: string;
  value: unknown;
  by: MeshProjectAuthor;
  atMs: number;
  op: string;
}

export interface MeshProjectItem {
  /** The id of the `item.create` op */
  id: string;
  rank: string;
  /** Each field's winning value (last writer wins on the hybrid clock, ties by device id) */
  fields: Record<string, unknown>;
  createdBy: MeshProjectAuthor;
  createdMs: number;
  updatedMs: number;
  conflicts: MeshProjectConflict[];
  comments: MeshProjectPost[];
  claims: MeshProjectClaim[];
}

export interface MeshProjectHead {
  seq: number;
  op: string;
}

/** A milestone of the shared board: the id of its `milestone.create` op, and each field's winning value */
export interface MeshProjectMilestone {
  id: string;
  fields: Record<string, unknown>;
  createdBy: MeshProjectAuthor;
  createdMs: number;
  updatedMs: number;
}

/** A person's intake (plan §3.1), set by that person: what their Claudio does with an item assigned to them */
export interface MeshProjectIntake {
  mode: 'manual' | 'flow' | 'agent';
  agent: string | null;
  /** The device of theirs that acts on it */
  device: string | null;
  atMs: number;
  op: string;
}

/** The owner's intake policy, an entry of the membership chain: who creates items, who they arrive assigned to */
export interface MeshProjectPolicy {
  create: 'members' | 'owner' | 'people';
  creators: string[];
  agents: boolean;
  arrival: 'nobody' | 'creator' | 'people';
  arrivalPeople: string[];
}

/** The owner's approval rule for the project's memory, an entry of the membership chain (plan §6.2) */
export interface MeshProjectApproval {
  /** Who approves: every member who writes, the owner only, or the owner and `people` */
  approvers: 'members' | 'owner' | 'people';
  people: string[];
  /** Approvals that make a decision or a memory entry binding, its author's own included when they approve */
  required: number;
}

/** One approval of a memory entry: its author's, when they approve, or an `entry.approve` op's */
export interface MeshProjectApprovalMark {
  person: string;
  device: string;
  atMs: number;
  op: string;
}

/**
 * A memory entry of the shared project (plan §6.2): the id of its `entry.create` op, its fields as
 * written (`kind`, `title`, `text`, `context`, `decided`, `rejected`, `item`, `items`, `chats`, `files`,
 * `documentPath`, `supersedes`), and its status as the projection works it out.
 */
export interface MeshProjectMemoryEntry {
  id: string;
  fields: Record<string, unknown>;
  createdBy: MeshProjectAuthor;
  createdMs: number;
  status: 'proposed' | 'approved' | 'superseded' | 'withdrawn';
  /** Approvals the rule at its entry asks for; 0 for a note */
  required: number;
  approvals: MeshProjectApprovalMark[];
  /** The approved decisions that supersede it */
  supersededBy: string[];
  /** Who withdrew it, when its status is `withdrawn` */
  withdrawal: MeshProjectApprovalMark | null;
}

/** `project.state`: the projection, the same on every device that holds the same ops */
export interface MeshProjectState {
  project: string;
  name: string;
  owner: string;
  role: MeshProjectRole | null;
  /** The head of the membership chain */
  members: string;
  heads: Record<string, MeshProjectHead>;
  hash: string;
  /** In board order: rank, then id */
  items: MeshProjectItem[];
  channel: MeshProjectPost[];
  messages: MeshProjectMessage[];
  /** In the order they were created */
  milestones: MeshProjectMilestone[];
  /** Each person's intake, by person id */
  intake: Record<string, MeshProjectIntake>;
  /** The owner's intake policy at the head of the membership chain */
  policy: MeshProjectPolicy;
  /** The project's memory entries, in the order they were written */
  memory: MeshProjectMemoryEntry[];
  /** The owner's approval rule at the head of the membership chain */
  approval: MeshProjectApproval;
  counts: { ops: number; effective: number; excluded: number; waiting: number; pending: number };
}

export interface MeshProjectMember {
  person: string;
  name: string;
  /** Null once removed */
  role: MeshProjectRole | null;
  addedMs: number;
  removedMs: number | null;
  /**
   * `revoked`: the member revoked this device, by a revocation this daemon holds and enforces (its
   * sessions refused, its later operations left out, nothing sealed to it). A daemon of 0.26.1 sends
   * no such field: it enforces no other person's revocations.
   */
  devices: { device: string; name: string; seq: number; revoked?: boolean }[];
}

/** One entry of the membership chain, signed by the owner */
export interface MeshProjectEntry {
  entry: string;
  type: 'genesis' | 'member.add' | 'member.remove' | 'member.role' | 'project.policy' | 'project.approval';
  prev: string | null;
  atMs: number;
  person?: string;
  name?: string;
  role?: MeshProjectGivenRole;
  ownerName?: string;
  heads?: { device: string; seq: number }[];
}

export interface MeshProjectMembers {
  project: string;
  owner: string;
  head: string;
  members: MeshProjectMember[];
  /** The canonical chain, genesis first */
  entries: MeshProjectEntry[];
  /** Entries held off the canonical chain: the losers of forks */
  offChain: number;
}

export type MeshProjectOpType =
  | 'device'
  | 'item.create'
  | 'item.set'
  | 'item.move'
  | 'item.comment'
  | 'claim'
  | 'release'
  | 'post'
  | 'message'
  | 'milestone.create'
  | 'milestone.set'
  | 'intake';

/** One op of `project.log`, with its verdict: an excluded op is kept, and never counts */
export interface MeshProjectOp {
  op: string;
  type: MeshProjectOpType;
  person: string;
  device: string;
  seq: number;
  prev: string | null;
  atMs: number;
  c: number;
  /** The membership entry its writer knew */
  members: string;
  chat: string | null;
  status: 'effective' | 'excluded' | 'waiting';
  /** Why it does not count: `not-a-member`, `after-removal`, `viewer`, `done-by-a-chat`, `unknown-members-entry` */
  reason: string | null;
  item?: string;
  field?: string;
  value?: unknown;
  fields?: Record<string, unknown>;
  rank?: string;
  after?: string | null;
  text?: string;
  branch?: string | null;
  ttlMs?: number;
  to?: string;
  toChat?: string | null;
}

export interface MeshProjectHistoryEntry {
  op: string;
  field: string;
  value: unknown;
  by: MeshProjectAuthor;
  atMs: number;
}

export interface MeshProjectLog {
  project: string;
  ops: MeshProjectOp[];
  /** More ops matched than `limit` */
  more: boolean;
  heads: Record<string, MeshProjectHead>;
  /** Every write of the item, oldest first, when the call named one */
  history: MeshProjectHistoryEntry[] | null;
}

/** What one round of a project's git refs did (`project.sync`) */
export interface MeshProjectSyncReport {
  project: string;
  /** Other devices' refs that moved and were read */
  refs: number;
  batches: number;
  /** Batches not sealed to this device: written before it was known, or after its person left */
  unreadable: number;
  /** Batches that did not open or decode */
  bad: number;
  /** Ops and membership entries new here */
  ops: number;
  entries: number;
  refused: number;
  /** This device's ref got a new batch */
  pushed: boolean;
  /** The ref was started over, its whole log sealed to a larger audience */
  rerooted: boolean;
  /** The devices this device's batches are sealed to */
  sealedTo: number;
  tip: string | null;
  hash: string;
}

/** A live session with a member's device (`project.syncStatus`) */
export interface MeshProjectPeer {
  device: string;
  person: string;
  name: string;
  sinceMs: number;
  dialledUs: boolean;
}

export interface MeshProjectSyncStatus {
  project: string;
  remote: string | null;
  live: MeshProjectPeer[];
  git: {
    tip: string | null;
    sealedTo: number;
    /** Devices of members this device has heard of */
    known: number;
    /** The last round since the daemon started: its report when `ok`, else `{reason, message}` */
    last: { atMs: number; ok: boolean; report: unknown } | null;
  };
}

/** One request of `project.append`; `member.*` need the owner's person key and no chat */
export type MeshProjectAppend =
  | { type: 'item.create'; fields?: Record<string, unknown> }
  | { type: 'item.set'; item: string; field: string; value: unknown }
  | { type: 'item.move'; item: string; after?: string | null; status?: MeshProjectStatus }
  | { type: 'item.comment'; item: string; text: string }
  | { type: 'claim'; item: string; branch?: string; ttlMs?: number }
  | { type: 'release'; item: string }
  | { type: 'post'; text: string }
  | { type: 'message'; to: string; toChat?: string; text: string; agent?: string }
  | { type: 'member.remove'; person: string }
  | { type: 'member.role'; person: string; role: MeshProjectGivenRole }
  | { type: 'milestone.create'; fields: Record<string, unknown> }
  | { type: 'milestone.set'; milestone: string; field: string; value: unknown }
  | { type: 'intake'; mode: MeshProjectIntake['mode']; agent?: string; device?: string }
  | ({ type: 'project.policy' } & Partial<MeshProjectPolicy> & Pick<MeshProjectPolicy, 'create'>)
  | { type: 'entry.create'; fields: Record<string, unknown> }
  | { type: 'entry.approve'; entry: string }
  | { type: 'entry.withdraw'; entry: string }
  | ({ type: 'project.approval' } & Partial<MeshProjectApproval> & Pick<MeshProjectApproval, 'approvers'>);

/** `project.ticket`: what an invite holds, checked as `project.join` checks it, without joining */
export interface MeshProjectTicket {
  project: string;
  name: string;
  owner: string;
  ownerName: string;
  invitee: string;
  inviteeName: string;
  /** `owner` for the owner's own ticket, for the owner's other devices */
  role: MeshProjectRole;
  /** The owner's remote, without the user info of a URL */
  remote: string | null;
  issuedMs: number;
  expiresMs: number;
  expired: boolean;
  /** Whether this device's person is the invitee; null before this device is enrolled */
  forMe: boolean | null;
  /** This device holds the project already */
  joined: boolean;
}

/** What one request became: an op (and the item it is about) or a membership entry */
export interface MeshProjectAppended {
  type: MeshProjectAppend['type'];
  op?: string;
  item?: string;
  milestone?: string;
  entry?: string;
}

// ---------- My devices: the private space between the person's own devices (docs/my-devices-channel.md) ----------

/**
 * An op of the space as the daemon hands it to the core: verified (its signature, its author's chain, a
 * revoked author left out) and opened. The daemon never interprets `payload`: it is one JSON object of the
 * core's (`{v, kind, …}`), so a new kind is a core change and an older daemon stores and forwards it.
 * Every `mine.*` shape here is the contract of docs/plans/my-devices-channel.md §4.6, which the daemon
 * and the fake daemon (test/fixtures/fake-mesh-mine.mjs) answer too.
 */
export interface MeshMineOp {
  /** The scope id: a keyed hash of the repository's share key, which names no repository */
  scope: string;
  /** The author device */
  device: string;
  seq: number;
  /** The op's hash, hex: its id */
  op: string;
  /** The author's hybrid clock when it wrote the op */
  at: { atMs: number; c: number };
  /** The chat that wrote it, an agent's; null for the person's own hand */
  chat: string | null;
  /** One JSON object, the core's, as it was sealed */
  payload: Record<string, unknown>;
}

/** `mine.read`: a page above the cursor, in clock order across authors */
export interface MeshMineRead {
  scope: string;
  ops: MeshMineOp[];
  /**
   * Each author's position after this page, to send back as `after`: it passes what this device does not
   * hold (a gap, an op that did not open, a revoked author's ops are not in it)
   */
  cursor: Record<string, number>;
  /** Each author's floor on this device: the lowest seq it still holds, above 1 once ops were cleared or dropped */
  floors: Record<string, number>;
  /** More ops wait above what this page gave */
  more: boolean;
  /** The seqs the cursor passed that this device does not hold */
  gaps: Array<{ device: string; from: number; to: number }>;
  /** A revoked author's ops, kept and left out */
  hidden: Array<{ device: string; ops: number }>;
  /** Ops that did not open (not sealed under this space key) */
  unreadable: number;
}

/** What `mine.configure` hands the daemon: each null, keep everything, unless the person switched it on */
export interface MeshMineRetention {
  maxAgeDays: number | null;
  maxOpsPerScope: number | null;
  maxScopes: number | null;
}

export interface MeshMineScopeStatus {
  scope: string;
  /** What the scope's log takes on this device's disk */
  bytes: number;
  ops: number;
  /** When an op of the scope was last stored here; 0 for none */
  lastWriteMs: number;
  /** Each author's floor (the lowest seq held; head + 1 when none is) and head (the highest ever held) here */
  authors: Array<{ device: string; floor: number; head: number; ops: number }>;
  /** Catch-ups running now: from which device, whose ops, and what this device holds of what it offered */
  catchingUp: Array<{ device: string; author: string; have: number; of: number }>;
  /**
   * Per author, the first seq at which it signed two ops (`here` the hash held on this device, `there` the
   * other), found when it arrived: a device restored from a backup, or a copied data directory, that wrote
   * anyway. Empty when there is none; absent from a daemon older than space version 2
   */
  forks?: Array<{ device: string; seq: number; here: string | null; there: string | null; atMs: number }>;
}

export interface MeshMineStatus {
  /** False for a daemon without the space, which answers this same shape, empty */
  enabled: boolean;
  /**
   * This device holds its writes to the space (`mine.append` answers `held`) until it has caught up with
   * another of the person's devices, as every start does (the owner's ruling 4). Absent from a daemon
   * older than space version 2
   */
  held?: boolean;
  /** The version of the space this daemon speaks; null without the space */
  version: number | null;
  /** The space key is here (it comes with the person's profile key) */
  holdsKey: boolean;
  /** The scope the call named, by id or by share key */
  scope?: string;
  scopes: MeshMineScopeStatus[];
  retention: MeshMineRetention;
  /** The person's other devices: whether each is on, and whether it announced the space */
  peers: Array<{ device: string; name: string; online: boolean; space: boolean }>;
  /** `Mine*` frames received: a daemon without the space, or another person's, counts them here */
  framesReceived: number;
}

/** `mine.configure`: what the retention dropped, or with `dryRun` what it would drop now, changing nothing */
export interface MeshMineConfigured {
  retention: MeshMineRetention;
  dropped?: number;
  wouldDrop?: number;
}

/** Every method: its params and its result, as the daemon takes and answers them */
export interface MeshMethods {
  'identity.status': { params: Record<string, never>; result: MeshIdentityStatus };
  'identity.load': { params: { deviceKey: string; personKey?: string; profileKey?: string; deviceName?: string }; result: MeshIdentityStatus };
  'identity.createPerson': { params: { personName: string; deviceName: string }; result: MeshIdentityStatus };
  'identity.recoverFromFile': { params: { file: string; passphrase: string; deviceName: string }; result: MeshIdentityStatus };
  /** The core's alone: `proof` is the capability's HMAC of `claudio-mesh/read-keys\0<seq>`, `seq` larger than any used before */
  'identity.readKeys': { params: { seq: number; proof: string }; result: MeshKeys };
  'signing.list': { params: Record<string, never>; result: { requests: MeshSignatureRequest[] } };
  /** The core's alone: `proof` is the capability's HMAC of `claudio-mesh/confirm\0<id>\0<decision>`; `wrapKey` opens the person key to approve */
  'signing.confirm': { params: { id: string; decision: 'approve' | 'deny'; proof: string; wrapKey?: string }; result: Record<string, never> };
  'identity.exportRecoveryFile': { params: { passphrase: string }; result: { file: string } };
  'devices.list': { params: Record<string, never>; result: MeshDeviceList };
  'devices.enrolStart': { params: { qr: string; deviceName: string }; result: { code: string; deviceId: string; target: string } };
  /** The person started "add a device": requests are taken until `expiresMs` (5 minutes by default, 10 at most) */
  'devices.enrolOpen': { params: { ttlMs?: number }; result: { expiresMs: number } };
  /** The person left it: no more requests, and those waiting are refused */
  'devices.enrolClose': { params: Record<string, never>; result: Record<string, never> };
  'devices.enrolPending': { params: Record<string, never>; result: { requests: MeshEnrolRequest[] } };
  /** `code` is what the person typed from the new device's screen; three wrong ones refuse the request */
  'devices.enrolApprove': { params: { device: string; code: string; withPersonKey?: boolean; replaces?: string; takes?: EnrolTakes }; result: { device: string; name: string } };
  'devices.enrolDeny': { params: { device: string }; result: Record<string, never> };
  'devices.revoke': { params: { device: string; reason?: string }; result: Record<string, never> };
  'devices.rename': { params: { device: string; name: string }; result: Record<string, never> };
  'presence.list': { params: Record<string, never>; result: { devices: MeshPresence[] } };
  'presence.ping': { params: { device: string }; result: { rttMs: number } };
  /** This device's kind, sent to the person's other devices with its status; an older daemon does not know the method */
  'presence.setKind': { params: { kind: MeshDeviceKind }; result: Record<string, never> };
  'events.subscribe': { params: Record<string, never>; result: Record<string, never> };
  'profile.read': { params: Record<string, never>; result: MeshProfile };
  'profile.write': { params: { writes: MeshProfileWrite[] }; result: MeshProfileWriteResult };
  'profile.switches': { params: Record<string, never>; result: MeshProfileSwitches };
  'profile.setSwitches': { params: MeshProfileSwitchesPatch; result: MeshProfileSwitches };
  /** The person confirmed a guard's value (`op`) on this device; null withdraws it */
  'profile.confirm': { params: { item: string; op: string | null }; result: MeshProfileSwitches };
  /** This device's capacity, for the person's other devices; sent with the next heartbeat */
  'capacity.report': { params: MeshCapacityReading; result: Record<string, never> };
  /**
   * The core serves requests forwarded from the person's other devices: each arrives on this
   * connection as a `forward.incoming {id}` notification, taken with `forward.accept` (forward.ts)
   */
  'forward.serve': { params: { apiVersion: MeshApiRange }; result: Record<string, never> };
  /** Reads answer while the device is locked; writes need it enrolled */
  'project.list': { params: Record<string, never>; result: { projects: MeshProjectSummary[] } };
  /** Needs the person key: the owner signs the membership chain */
  'project.create': { params: { name: string; remote?: string }; result: MeshProjectSummary };
  /**
   * The owner adds the person to the chain and signs a ticket for them only. The owner's own person,
   * with no role: a ticket for the owner's other devices, which adds nothing to the chain
   */
  'project.invite': {
    params: { project: string; person: string; name: string; role?: MeshProjectGivenRole; ttlMs?: number };
    result: { ticket: string; expiresMs: number; entry: string | null };
  };
  /** Any device of the invited person; `remote` when its clone reaches the git remote by another URL */
  'project.join': { params: { ticket: string; remote?: string }; result: MeshProjectSummary };
  /** Reads an invite without joining: the core finds the local checkout of its repository first */
  'project.ticket': { params: { ticket: string }; result: MeshProjectTicket };
  /**
   * This device forgets a project it is a member of: its replica and its refs' repository. An owner's
   * device leaves only when it does not hold the person key and another live device of the owner holds
   * the project (`forbidden` otherwise)
   */
  'project.leave': { params: { project: string }; result: { project: string } };
  /** `chat` tags every op as an agent's: it never sets Done or writes membership */
  'project.append': { params: { project: string; ops: MeshProjectAppend[]; chat?: string }; result: { ops: MeshProjectAppended[]; hash: string } };
  'project.state': { params: { project: string }; result: MeshProjectState };
  'project.members': { params: { project: string }; result: MeshProjectMembers };
  'project.log': { params: { project: string; device?: string; item?: string; afterSeq?: number; limit?: number }; result: MeshProjectLog };
  /** One round of the project's git refs now: fetch, read, then push this device's new batch */
  'project.sync': { params: { project: string }; result: MeshProjectSyncReport };
  'project.syncStatus': { params: { project: string }; result: MeshProjectSyncStatus };
  /**
   * An ephemeral message of the core's (a claim, its renewal or release, a refusal) to the live
   * sessions of the project's current members, or of one person's devices: never logged, never
   * relayed. Answers the devices it was queued to; a member who writes only (`forbidden` for a viewer)
   */
  'project.signal': { params: { project: string; payload: string; to?: string }; result: { devices: string[] } };
  /** Seals, signs and appends one op of this device's to the scope's log, and sends it to every admitted device */
  'mine.append': { params: { scope: string; payload: Record<string, unknown>; chat?: string }; result: MeshMineOp };
  /** The ops above `after` (author device → the cursor the last page gave), at most `limit` (500 by default, 1 to 2,048) */
  'mine.read': { params: { scope: string; after?: Record<string, number>; limit?: number }; result: MeshMineRead };
  /** An ephemeral message to the person's other devices that announced the space: never logged, never relayed */
  'mine.signal': { params: { scope: string; payload: string; to?: string }; result: { scope: string; devices: string[] } };
  /**
   * Each scope's size, authors and catch-ups on this device; one scope when named. A `shareKey` is hashed
   * under the space key, which only the daemon holds, into the `scope` it answers: how the core learns a
   * repository's scope, and the daemon keeps no key it was given
   */
  'mine.status': { params: { scope?: string; shareKey?: string }; result: MeshMineStatus };
  /** The retention in force on this device, applied locally; null values keep everything. `dryRun` changes nothing */
  'mine.configure': { params: { retention: MeshMineRetention; dryRun?: boolean }; result: MeshMineConfigured };
  /** Drops the scope's ops on this device, and keeps each author's head so nothing is asked again */
  'mine.clear': { params: { scope: string }; result: { scope: string; dropped: number } };
}

export type MeshMethod = keyof MeshMethods;

/** Every event the daemon sends to a subscribed connection */
export interface MeshEvents {
  /** The keys changed: the service reads them (`identity.readKeys`) into the vault. It carries none */
  'identity.keys': Record<string, never>;
  /** A signature with the person key waits for the person's confirmation */
  'signing.pending': MeshSignatureRequest;
  /** A pending signature was confirmed, refused or expired */
  'signing.resolved': { id: string; kind: string; outcome: MeshSignatureOutcome };
  'identity.revoked': Record<string, never>;
  'devices.changed': Record<string, never>;
  'enrol.request': { device: string; name: string; address: string | null; expiresMs: number };
  'enrol.resolved': { device: string; name: string; outcome: string };
  'enrol.completed': { person: string; personName: string | null; device: string; holdsPersonKey: boolean };
  'enrol.failed': { reason: string };
  'presence.online': { device: string; name: string };
  'presence.offline': { device: string; name: string; reason: string };
  'presence.refused': { device: string; reason: string };
  /** The subscriber fell behind and missed some: re-read the lists */
  'events.lagged': { missed: number };
  /** Operations from another device changed these items here */
  'profile.changed': { items: string[]; from: string };
  /** A project's projection or membership changed here; `rebuilt` when a membership change re-read every op */
  'project.changed': { project: string; hash: string; items: string[]; rebuilt: boolean };
  /** A member's device sent a `project.signal`; who sent it is the session's, as its handshake and certificate proved */
  'project.signal': { project: string; person: string; personName: string; device: string; deviceName: string; payload: string };
  /** A live session with a member's device opened (`up`) or closed */
  'project.peer': { device: string; person: string; name: string; up: boolean };
  /** New ops of these authors were stored in the scope here (written here, arrived live, or caught up); `from` sent them */
  'mine.changed': { scope: string; devices: string[]; from: string };
  /** Another device of the person sent a `mine.signal`; who sent it is the session's, as its admission proved */
  'mine.signal': { scope: string; device: string; deviceName: string; payload: string };
  /** This run caught up with `from`: the writes it held go now */
  'mine.held': { held: boolean; from: string };
}

export type MeshEventName = keyof MeshEvents;

export type MeshEvent = { [K in MeshEventName]: { event: K; params: MeshEvents[K] } }[MeshEventName];

/** The `data.reason` of the daemon's application errors, plus the client's own */
export type MeshErrorReason =
  | 'bad-params'
  | 'bad-state'
  | 'locked'
  | 'state-mismatch'
  | 'not-enrolled'
  | 'no-person-key'
  | 'no-such-request'
  | 'wrong-code'
  | 'no-such-device'
  | 'device-offline'
  | 'wrong-passphrase'
  | 'bad-file'
  | 'enrol-unreachable'
  | 'enrol-failed'
  | 'bind-failed'
  | 'no-profile-key'
  // Signatures with the person key: no capability or not from the core's process, none waits with
  // this id, a wrap key that does not open the key, refused, expired, failed, or too many waiting
  | 'no-capability'
  | 'not-the-core'
  | 'no-such-signature'
  | 'wrong-wrap-key'
  | 'signature-denied'
  | 'signature-expired'
  | 'signature-failed'
  | 'too-many-pending'
  // Shared projects
  | 'no-such-project'
  | 'no-such-item'
  | 'not-owner'
  | 'not-a-member'
  | 'forbidden'
  | 'bad-ticket'
  | 'ticket-expired'
  | 'not-invitee'
  | 'no-remote'
  | 'bad-remote'
  | 'git-failed'
  // The host refused a push of the refs for a reason of its own (a size limit, a rule), with its
  // words; a sealed batch that cannot be written under the cap (plan §7.6d)
  | 'push-refused'
  | 'batch-too-large'
  // Forwarding (forward.ts): before the request leaves, or as the answer's error frame
  | 'device-revoked'
  | 'bad-path'
  | 'version-mismatch'
  | 'not-serving'
  | 'too-large'
  // A body over the relay's limit, on a relay path (plan §7.6d)
  | 'too-large-for-relay'
  | 'busy'
  | 'refused'
  | 'bad-frame'
  | 'forward-failed'
  // The connection to the device went away under the answer (asked once more when a GET)
  | 'connection-lost'
  | 'target-failed'
  | 'not-upgraded'
  | 'aborted'
  // The client's: the connection dropped or never came up, the answer took too long, or its shape
  // is not the protocol's
  | 'disconnected'
  | 'timeout'
  | 'bad-answer'
  // The service's: no daemon runs here (see `MeshUnavailableReason`)
  | 'unavailable'
  // A JSON-RPC error without a reason (a malformed request, an unknown method)
  | 'rpc';

export class MeshError extends Error {
  constructor(
    readonly reason: MeshErrorReason | (string & {}),
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'MeshError';
  }
}

// ---------- Shape guards ----------
//
// Every answer and event is checked against these before the client hands it on as its type, so a
// daemon of another version, or anything else on the socket, cannot slip a value of the wrong
// shape past the types. Fields the protocol does not name are let through and never read.

export type MeshGuard<T> = (value: unknown) => value is T;

const isString: MeshGuard<string> = (value): value is string => typeof value === 'string';
const isNumber: MeshGuard<number> = (value): value is number => typeof value === 'number' && Number.isFinite(value);
const isBoolean: MeshGuard<boolean> = (value): value is boolean => typeof value === 'boolean';
const isObject: MeshGuard<Record<string, never>> = (value): value is Record<string, never> => isRecord(value);

function nullable<T>(guard: MeshGuard<T>): MeshGuard<T | null> {
  return (value): value is T | null => value === null || guard(value);
}

function optional<T>(guard: MeshGuard<T>): MeshGuard<T | undefined> {
  return (value): value is T | undefined => value === undefined || guard(value);
}

function arrayOf<T>(guard: MeshGuard<T>): MeshGuard<T[]> {
  return (value): value is T[] => Array.isArray(value) && value.every(guard);
}

function oneOf<const T extends string>(...values: readonly T[]): MeshGuard<T> {
  return (value): value is T => typeof value === 'string' && values.some((v) => v === value);
}

function either<A, B>(a: MeshGuard<A>, b: MeshGuard<B>): MeshGuard<A | B> {
  return (value): value is A | B => a(value) || b(value);
}

function shape<T>(fields: { [K in keyof T]-?: MeshGuard<T[K]> }): MeshGuard<T> {
  return (value): value is T => {
    if (!isRecord(value)) return false;
    for (const key in fields) {
      const guard: MeshGuard<unknown> = fields[key];
      if (!guard(value[key])) return false;
    }
    return true;
  };
}

const isKeys = shape<MeshKeys>({ deviceKey: nullable(isString), personWrapKey: nullable(isString), profileKey: nullable(isString), holdsPersonKey: isBoolean });

const isSignatureRequest = shape<MeshSignatureRequest>({ id: isString, kind: isString, summary: isString, data: isRecord, atMs: isNumber, expiresMs: isNumber });

const isEnrolProgress: MeshGuard<MeshEnrolProgress> = either(
  shape<{ state: 'idle' }>({ state: oneOf('idle') }),
  either(shape<{ state: 'waiting'; code: string; target: string }>({ state: oneOf('waiting'), code: isString, target: isString }), shape<{ state: 'failed'; reason: string }>({ state: oneOf('failed'), reason: isString })),
);

const isIdentityStatus = shape<MeshIdentityStatus>({
  state: oneOf('new', 'locked', 'unenrolled', 'enrolling', 'enrolled', 'revoked'),
  deviceId: nullable(isString),
  deviceName: nullable(isString),
  person: nullable(isString),
  personName: nullable(isString),
  holdsPersonKey: isBoolean,
  addrs: arrayOf(isString),
  relay: nullable(isString),
  qr: nullable(isString),
  enrol: isEnrolProgress,
  holdsProfileKey: isBoolean,
});


const isDevice = shape<MeshDevice>({
  device: isString,
  name: isString,
  enrolledMs: isNumber,
  holdsPersonKey: isBoolean,
  revoked: nullable(shape<{ atMs: number; reason: string }>({ atMs: isNumber, reason: isString })),
  self: isBoolean,
  online: isBoolean,
});

const isEnrolRequest = shape<MeshEnrolRequest>({ device: isString, name: isString, address: nullable(isString), atMs: isNumber, expiresMs: isNumber });

const isApiRange = shape<MeshApiRange>({ current: isNumber, min: isNumber });

const isCapacity = shape<MeshCapacity>({
  cpus: isNumber,
  load1: isNumber,
  memTotalBytes: isNumber,
  memAvailableBytes: isNumber,
  runSlots: isNumber,
  runsActive: isNumber,
  runSlotsFree: isNumber,
  atMs: isNumber,
});

const isPresence = shape<MeshPresence>({
  device: isString,
  name: isString,
  online: isBoolean,
  sinceMs: nullable(isNumber),
  lastSeenMs: nullable(isNumber),
  rttMs: nullable(isNumber),
  addrs: arrayOf(isString),
  apiVersion: optional(nullable(isApiRange)),
  capacity: optional(nullable(isCapacity)),
  via: optional(nullable(oneOf('relay', 'direct'))),
  kind: optional(nullable(isString)),
  mine: optional(nullable(isNumber)),
});

const isUnknown: MeshGuard<unknown> = (_value): _value is unknown => true;
const isBooleanMap: MeshGuard<Record<string, boolean>> = (value): value is Record<string, boolean> => isRecord(value) && Object.values(value).every(isBoolean);
const isStringMap: MeshGuard<Record<string, string>> = (value): value is Record<string, string> => isRecord(value) && Object.values(value).every(isString);

const versionFields = {
  op: isString,
  device: isString,
  atMs: isNumber,
  origin: oneOf('claudio', 'terminal', 'applied'),
  removed: isBoolean,
  value: isUnknown,
  base: nullable(isString),
};

const isProfileVersion = shape<MeshProfileVersion>(versionFields);
const isProfileOverride = shape<MeshProfileVersion & { forDevice: string }>({ ...versionFields, forDevice: isString });

const isProfileItem = shape<MeshProfileItem>({
  item: isString,
  kind: isString,
  on: isBoolean,
  value: isUnknown,
  source: nullable(oneOf('shared', 'override')),
  shared: nullable(isProfileVersion),
  overrides: arrayOf(isProfileOverride),
  conflict: nullable(isProfileVersion),
});

const isProfileSwitches = shape<MeshProfileSwitches>({
  plugins: isBoolean,
  mcpServers: isBoolean,
  userFiles: isBoolean,
  settings: isBoolean,
  claudioSettings: isBoolean,
  secrets: isBooleanMap,
  confirmed: isStringMap,
});

const isProfileWriteResult = shape<MeshProfileWriteResult>({
  written: arrayOf(shape<{ item: string; op: string }>({ item: isString, op: isString })),
  unchanged: arrayOf(isString),
  refused: arrayOf(shape<{ item: string; reason: string }>({ item: isString, reason: isString })),
});

const isUnknownMap: MeshGuard<Record<string, unknown>> = (value): value is Record<string, unknown> => isRecord(value);
const isProjectRole = oneOf<MeshProjectRole>('owner', 'member', 'viewer');

const isProjectSummary = shape<MeshProjectSummary>({
  project: isString,
  name: isString,
  owner: isString,
  ownerName: isString,
  role: nullable(isProjectRole),
  remote: nullable(isString),
  ops: isNumber,
  hash: isString,
});

const isProjectAuthor = shape<MeshProjectAuthor>({ person: isString, device: isString, chat: nullable(isString) });
const isProjectPost = shape<MeshProjectPost>({ op: isString, by: isProjectAuthor, atMs: isNumber, text: isString });
const isProjectHeads: MeshGuard<Record<string, MeshProjectHead>> = (value): value is Record<string, MeshProjectHead> =>
  isRecord(value) && Object.values(value).every(shape<MeshProjectHead>({ seq: isNumber, op: isString }));

const isProjectItem = shape<MeshProjectItem>({
  id: isString,
  rank: isString,
  fields: isUnknownMap,
  createdBy: isProjectAuthor,
  createdMs: isNumber,
  updatedMs: isNumber,
  conflicts: arrayOf(shape<MeshProjectConflict>({ field: isString, value: isUnknown, by: isProjectAuthor, atMs: isNumber, op: isString })),
  comments: arrayOf(isProjectPost),
  claims: arrayOf(
    shape<MeshProjectClaim>({ device: isString, chat: nullable(isString), branch: nullable(isString), atMs: isNumber, expiresMs: isNumber, op: isString }),
  ),
});

const isProjectState = shape<MeshProjectState>({
  project: isString,
  name: isString,
  owner: isString,
  role: nullable(isProjectRole),
  members: isString,
  heads: isProjectHeads,
  hash: isString,
  items: arrayOf(isProjectItem),
  channel: arrayOf(isProjectPost),
  messages: arrayOf(
    shape<MeshProjectMessage>({ op: isString, by: isProjectAuthor, atMs: isNumber, text: isString, to: isString, toChat: nullable(isString), agent: optional(nullable(isString)) }),
  ),
  milestones: arrayOf(shape<MeshProjectMilestone>({ id: isString, fields: isUnknownMap, createdBy: isProjectAuthor, createdMs: isNumber, updatedMs: isNumber })),
  intake: (value): value is Record<string, MeshProjectIntake> =>
    isRecord(value) &&
    Object.values(value).every(
      shape<MeshProjectIntake>({ mode: oneOf('manual', 'flow', 'agent'), agent: nullable(isString), device: nullable(isString), atMs: isNumber, op: isString }),
    ),
  policy: shape<MeshProjectPolicy>({
    create: oneOf('members', 'owner', 'people'),
    creators: arrayOf(isString),
    agents: isBoolean,
    arrival: oneOf('nobody', 'creator', 'people'),
    arrivalPeople: arrayOf(isString),
  }),
  memory: arrayOf(
    shape<MeshProjectMemoryEntry>({
      id: isString,
      fields: isUnknownMap,
      createdBy: isProjectAuthor,
      createdMs: isNumber,
      status: oneOf('proposed', 'approved', 'superseded', 'withdrawn'),
      required: isNumber,
      approvals: arrayOf(shape<MeshProjectApprovalMark>({ person: isString, device: isString, atMs: isNumber, op: isString })),
      supersededBy: arrayOf(isString),
      withdrawal: nullable(shape<MeshProjectApprovalMark>({ person: isString, device: isString, atMs: isNumber, op: isString })),
    }),
  ),
  approval: shape<MeshProjectApproval>({ approvers: oneOf('members', 'owner', 'people'), people: arrayOf(isString), required: isNumber }),
  counts: shape<MeshProjectState['counts']>({ ops: isNumber, effective: isNumber, excluded: isNumber, waiting: isNumber, pending: isNumber }),
});

const isProjectMembers = shape<MeshProjectMembers>({
  project: isString,
  owner: isString,
  head: isString,
  members: arrayOf(
    shape<MeshProjectMember>({
      person: isString,
      name: isString,
      role: nullable(isProjectRole),
      addedMs: isNumber,
      removedMs: nullable(isNumber),
      devices: arrayOf(shape<MeshProjectMember['devices'][number]>({ device: isString, name: isString, seq: isNumber, revoked: optional(isBoolean) })),
    }),
  ),
  entries: arrayOf(
    shape<Pick<MeshProjectEntry, 'entry' | 'type' | 'prev' | 'atMs'>>({
      entry: isString,
      type: oneOf('genesis', 'member.add', 'member.remove', 'member.role', 'project.policy', 'project.approval'),
      prev: nullable(isString),
      atMs: isNumber,
    }),
  ),
  offChain: isNumber,
});

const isProjectOp = shape<Pick<MeshProjectOp, 'op' | 'type' | 'person' | 'device' | 'seq' | 'prev' | 'atMs' | 'c' | 'members' | 'chat' | 'status' | 'reason'>>({
  op: isString,
  type: oneOf('device', 'item.create', 'item.set', 'item.move', 'item.comment', 'claim', 'release', 'post', 'message', 'milestone.create', 'milestone.set', 'intake'),
  person: isString,
  device: isString,
  seq: isNumber,
  prev: nullable(isString),
  atMs: isNumber,
  c: isNumber,
  members: isString,
  chat: nullable(isString),
  status: oneOf('effective', 'excluded', 'waiting'),
  reason: nullable(isString),
});

const isProjectLog = shape<MeshProjectLog>({
  project: isString,
  ops: arrayOf(isProjectOp),
  more: isBoolean,
  heads: isProjectHeads,
  history: nullable(arrayOf(shape<MeshProjectHistoryEntry>({ op: isString, field: isString, value: isUnknown, by: isProjectAuthor, atMs: isNumber }))),
});

const isProjectSyncReport = shape<MeshProjectSyncReport>({
  project: isString,
  refs: isNumber,
  batches: isNumber,
  unreadable: isNumber,
  bad: isNumber,
  ops: isNumber,
  entries: isNumber,
  refused: isNumber,
  pushed: isBoolean,
  rerooted: isBoolean,
  sealedTo: isNumber,
  tip: nullable(isString),
  hash: isString,
});

const isProjectSyncStatus = shape<MeshProjectSyncStatus>({
  project: isString,
  remote: nullable(isString),
  live: arrayOf(shape<MeshProjectPeer>({ device: isString, person: isString, name: isString, sinceMs: isNumber, dialledUs: isBoolean })),
  git: shape<MeshProjectSyncStatus['git']>({
    tip: nullable(isString),
    sealedTo: isNumber,
    known: isNumber,
    last: nullable(shape<{ atMs: number; ok: boolean; report: unknown }>({ atMs: isNumber, ok: isBoolean, report: isUnknown })),
  }),
});

const isProjectAppended = shape<MeshProjectAppended>({
  type: oneOf(
    'item.create',
    'item.set',
    'item.move',
    'item.comment',
    'claim',
    'release',
    'post',
    'message',
    'member.remove',
    'member.role',
    'milestone.create',
    'milestone.set',
    'intake',
    'project.policy',
    'entry.create',
    'entry.approve',
    'entry.withdraw',
    'project.approval',
  ),
  op: optional(isString),
  item: optional(isString),
  milestone: optional(isString),
  entry: optional(isString),
});

const isNumberMap: MeshGuard<Record<string, number>> = (value): value is Record<string, number> => isRecord(value) && Object.values(value).every(isNumber);

const isMineOp = shape<MeshMineOp>({
  scope: isString,
  device: isString,
  seq: isNumber,
  op: isString,
  at: shape<{ atMs: number; c: number }>({ atMs: isNumber, c: isNumber }),
  chat: nullable(isString),
  payload: (value): value is Record<string, unknown> => isRecord(value),
});

const isMineRetention = shape<MeshMineRetention>({ maxAgeDays: nullable(isNumber), maxOpsPerScope: nullable(isNumber), maxScopes: nullable(isNumber) });

const isMineScopeStatus = shape<MeshMineScopeStatus>({
  scope: isString,
  bytes: isNumber,
  ops: isNumber,
  lastWriteMs: isNumber,
  authors: arrayOf(shape<MeshMineScopeStatus['authors'][number]>({ device: isString, floor: isNumber, head: isNumber, ops: isNumber })),
  catchingUp: arrayOf(shape<MeshMineScopeStatus['catchingUp'][number]>({ device: isString, author: isString, have: isNumber, of: isNumber })),
  forks: optional(arrayOf(shape<NonNullable<MeshMineScopeStatus['forks']>[number]>({ device: isString, seq: isNumber, here: nullable(isString), there: nullable(isString), atMs: isNumber }))),
});

/** What each method's answer must look like */
export const MESH_RESULT_GUARDS: { [M in MeshMethod]: MeshGuard<MeshMethods[M]['result']> } = {
  'identity.status': isIdentityStatus,
  'identity.load': isIdentityStatus,
  'identity.createPerson': isIdentityStatus,
  'identity.recoverFromFile': isIdentityStatus,
  'identity.readKeys': isKeys,
  'signing.list': shape<{ requests: MeshSignatureRequest[] }>({ requests: arrayOf(isSignatureRequest) }),
  'signing.confirm': isObject,
  'identity.exportRecoveryFile': shape<{ file: string }>({ file: isString }),
  'devices.list': shape<MeshDeviceList>({ person: nullable(isString), personName: nullable(isString), devices: arrayOf(isDevice) }),
  'devices.enrolStart': shape<MeshMethods['devices.enrolStart']['result']>({ code: isString, deviceId: isString, target: isString }),
  'devices.enrolOpen': shape<{ expiresMs: number }>({ expiresMs: isNumber }),
  'devices.enrolClose': isObject,
  'devices.enrolPending': shape<{ requests: MeshEnrolRequest[] }>({ requests: arrayOf(isEnrolRequest) }),
  'devices.enrolApprove': shape<{ device: string; name: string }>({ device: isString, name: isString }),
  'devices.enrolDeny': isObject,
  'devices.revoke': isObject,
  'devices.rename': isObject,
  'presence.list': shape<{ devices: MeshPresence[] }>({ devices: arrayOf(isPresence) }),
  'presence.ping': shape<{ rttMs: number }>({ rttMs: isNumber }),
  'presence.setKind': isObject,
  'events.subscribe': isObject,
  'profile.read': shape<MeshProfile>({ items: arrayOf(isProfileItem), switches: isProfileSwitches }),
  'profile.write': isProfileWriteResult,
  'profile.switches': isProfileSwitches,
  'profile.setSwitches': isProfileSwitches,
  'profile.confirm': isProfileSwitches,
  'capacity.report': isObject,
  'forward.serve': isObject,
  'project.list': shape<{ projects: MeshProjectSummary[] }>({ projects: arrayOf(isProjectSummary) }),
  'project.create': isProjectSummary,
  'project.invite': shape<MeshMethods['project.invite']['result']>({ ticket: isString, expiresMs: isNumber, entry: nullable(isString) }),
  'project.join': isProjectSummary,
  'project.ticket': shape<MeshProjectTicket>({
    project: isString,
    name: isString,
    owner: isString,
    ownerName: isString,
    invitee: isString,
    inviteeName: isString,
    role: oneOf<MeshProjectRole>('owner', 'member', 'viewer'),
    remote: nullable(isString),
    issuedMs: isNumber,
    expiresMs: isNumber,
    expired: isBoolean,
    forMe: nullable(isBoolean),
    joined: isBoolean,
  }),
  'project.leave': shape<{ project: string }>({ project: isString }),
  'project.append': shape<MeshMethods['project.append']['result']>({ ops: arrayOf(isProjectAppended), hash: isString }),
  'project.state': isProjectState,
  'project.members': isProjectMembers,
  'project.log': isProjectLog,
  'project.sync': isProjectSyncReport,
  'project.syncStatus': isProjectSyncStatus,
  'project.signal': shape<{ devices: string[] }>({ devices: arrayOf(isString) }),
  'mine.append': isMineOp,
  'mine.read': shape<MeshMineRead>({
    scope: isString,
    ops: arrayOf(isMineOp),
    cursor: isNumberMap,
    floors: isNumberMap,
    more: isBoolean,
    gaps: arrayOf(shape<MeshMineRead['gaps'][number]>({ device: isString, from: isNumber, to: isNumber })),
    hidden: arrayOf(shape<MeshMineRead['hidden'][number]>({ device: isString, ops: isNumber })),
    unreadable: isNumber,
  }),
  'mine.signal': shape<{ scope: string; devices: string[] }>({ scope: isString, devices: arrayOf(isString) }),
  'mine.status': shape<MeshMineStatus>({
    enabled: isBoolean,
    held: optional(isBoolean),
    version: nullable(isNumber),
    holdsKey: isBoolean,
    scope: optional(isString),
    scopes: arrayOf(isMineScopeStatus),
    retention: isMineRetention,
    peers: arrayOf(shape<MeshMineStatus['peers'][number]>({ device: isString, name: isString, online: isBoolean, space: isBoolean })),
    framesReceived: isNumber,
  }),
  'mine.configure': shape<MeshMineConfigured>({ retention: isMineRetention, dropped: optional(isNumber), wouldDrop: optional(isNumber) }),
  'mine.clear': shape<{ scope: string; dropped: number }>({ scope: isString, dropped: isNumber }),
};

/**
 * The event a notification carries, when its name is the protocol's and its params have the shape
 * that name promises; null otherwise. Params left out read as `{}`.
 */
export function parseMeshEvent(name: string, raw: unknown): MeshEvent | null {
  const params = raw === undefined || raw === null ? {} : raw;
  switch (name) {
    case 'signing.pending':
      return isSignatureRequest(params) ? { event: name, params } : null;
    case 'signing.resolved':
      return shape<MeshEvents['signing.resolved']>({ id: isString, kind: isString, outcome: oneOf('approved', 'denied', 'expired') })(params) ? { event: name, params } : null;
    case 'identity.keys':
    case 'identity.revoked':
    case 'devices.changed':
      return isObject(params) ? { event: name, params } : null;
    case 'enrol.request':
      return shape<MeshEvents['enrol.request']>({ device: isString, name: isString, address: nullable(isString), expiresMs: isNumber })(params) ? { event: name, params } : null;
    case 'enrol.resolved':
      return shape<MeshEvents['enrol.resolved']>({ device: isString, name: isString, outcome: isString })(params) ? { event: name, params } : null;
    case 'enrol.completed':
      return shape<MeshEvents['enrol.completed']>({ person: isString, personName: nullable(isString), device: isString, holdsPersonKey: isBoolean })(params) ? { event: name, params } : null;
    case 'enrol.failed':
      return shape<MeshEvents['enrol.failed']>({ reason: isString })(params) ? { event: name, params } : null;
    case 'presence.online':
      return shape<MeshEvents['presence.online']>({ device: isString, name: isString })(params) ? { event: name, params } : null;
    case 'presence.offline':
      return shape<MeshEvents['presence.offline']>({ device: isString, name: isString, reason: isString })(params) ? { event: name, params } : null;
    case 'presence.refused':
      return shape<MeshEvents['presence.refused']>({ device: isString, reason: isString })(params) ? { event: name, params } : null;
    case 'profile.changed':
      return shape<MeshEvents['profile.changed']>({ items: arrayOf(isString), from: isString })(params) ? { event: name, params } : null;
    case 'project.changed':
      return shape<MeshEvents['project.changed']>({ project: isString, hash: isString, items: arrayOf(isString), rebuilt: isBoolean })(params) ? { event: name, params } : null;
    case 'project.signal':
      return shape<MeshEvents['project.signal']>({ project: isString, person: isString, personName: isString, device: isString, deviceName: isString, payload: isString })(params)
        ? { event: name, params }
        : null;
    case 'project.peer':
      return shape<MeshEvents['project.peer']>({ device: isString, person: isString, name: isString, up: isBoolean })(params) ? { event: name, params } : null;
    case 'mine.changed':
      return shape<MeshEvents['mine.changed']>({ scope: isString, devices: arrayOf(isString), from: isString })(params) ? { event: name, params } : null;
    case 'mine.signal':
      return shape<MeshEvents['mine.signal']>({ scope: isString, device: isString, deviceName: isString, payload: isString })(params) ? { event: name, params } : null;
    case 'mine.held':
      return shape<MeshEvents['mine.held']>({ held: isBoolean, from: isString })(params) ? { event: name, params } : null;
    case 'events.lagged':
      return shape<MeshEvents['events.lagged']>({ missed: isNumber })(params) ? { event: name, params } : null;
    default:
      return null;
  }
}
