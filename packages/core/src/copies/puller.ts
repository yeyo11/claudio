import { appendFile, mkdir, open, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Readable } from 'node:stream';
import type { ChatSummary, DeviceCopyChat, DeviceCopyFile, DeviceCopyGit, DeviceCopyManifest, DeviceCopyTotals, MyDevice, OrchestrationSummary } from '@claudio/shared';
import { errorMessage, isRecord } from '@claudio/shared';
import type { MeshServiceEvent } from '../mesh/index.ts';
import { CopyHousekeeping } from './housekeeping.ts';
import { COPIES_FREE_FLOOR_BYTES, type CopiesContext } from './index.ts';
import { CHAT_CAP_BYTES, CHECK_BYTES, copyCheck, isCopyChatId, isCopyPath, MANIFEST_CHATS, MANIFEST_ORCHESTRATIONS, PIECE_BYTES } from './source.ts';
import type { DeviceChatRow, FileVersion } from './store.ts';

/*
 * The puller (docs/plans/chats-across-devices.md, D2, D3): each device pulls from each other one of
 * mine that is on its manifest and the files that moved, by byte offset, over the gateway, every 15 s
 * (5 min over a relay). The manifest replaces that device's rows; then, while `keep` is on and the
 * disk is above its floor, each chat that fits in that device's share of the cap is brought up to the
 * sizes the manifest offers, newest first and one file at a time. The offset is the local file's size,
 * so a round cut anywhere resumes by itself; a file the origin rewrote is fetched again beside the copy
 * and renamed over it, so what can be read stays whole meanwhile. Under auth mode `none` nothing is pulled.
 *
 * Another device is hostile input, and an honest one can freeze: each device is pulled on its own, so
 * none waits for another; every request has a deadline, head and body; a device's turn has a time
 * budget; a piece that brings nothing new ends that file's turn; and nothing is written past the size
 * the manifest offered, so neither a liar nor a chat being written makes a copy grow without end.
 */

/** A round with every device that is on, every this often */
export const PULL_EVERY_MS = 15_000;
/** ... and with a device reached through a relay */
export const PULL_EVERY_RELAY_MS = 5 * 60_000;
/** One request, head and body: a piece of 1 MiB over a relay at 64 KiB/s takes 16 s */
export const PULL_REQUEST_TIMEOUT_MS = 60_000;
/** One device's turn, its manifest and its files; what is left goes on at its next turn */
export const PULL_DEVICE_BUDGET_MS = 3 * 60_000;
/** The first round after start: the mesh is usually up by then */
const FIRST_ROUND_MS = 2_000;
/** A manifest is near 1 MB; a relay refuses an answer over 4 MiB anyway */
const MANIFEST_MAX_BYTES = 8 * 1024 * 1024;
/** One piece, with room for nothing more */
const PIECE_MAX_BYTES = PIECE_BYTES + 1024;
/** A refusal's JSON body */
const ERROR_MAX_BYTES = 64 * 1024;

/** Files one chat may list: its subagents and tool results, well past what a real chat has */
export const MANIFEST_FILES_PER_CHAT = 2_000;
/** Any string of another device's manifest, longer ones cut: none reaches a regex, git or a screen unbounded */
export const MANIFEST_STRING_MAX = 8 * 1024;
/** Nesting and list lengths of the parts of a summary this device stores as they came */
const MANIFEST_DEPTH_MAX = 12;
const MANIFEST_ARRAY_MAX = 1_000;

/** One answer of another device, its body read whole */
interface Answer {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/** Why a round with one device stopped: kept as that device's last error */
class PullError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PullError';
  }
}

async function sizeOf(file: string): Promise<number | null> {
  try {
    const info = await stat(file);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

/** The last bytes a copy holds, which `check` is made of */
async function tailOf(file: string, size: number): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const from = Math.max(0, size - CHECK_BYTES);
    const bytes = Buffer.alloc(size - from);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, from);
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Reads a body whole, at most `max` bytes: past it, or once `signal` aborts, the request is given up */
async function readBody(body: Readable, max: number, signal: AbortSignal): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  const onAbort = (): void => void body.destroy(new Error('the pull was stopped'));
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal.aborted) onAbort();
    for await (const chunk of body) {
      const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      bytes += piece.length;
      if (bytes > max) {
        body.destroy();
        throw new PullError('copies.answer-too-large', 'the device answered more than a pull reads');
      }
      chunks.push(piece);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  return Buffer.concat(chunks);
}

/** A promise that rejects once `signal` aborts, whether or not the work behind it heeds the signal */
function raced<T>(work: Promise<T>, signal: AbortSignal, late: (value: T) => void): Promise<T> {
  if (signal.aborted) {
    void work.then(late, () => undefined);
    return Promise.reject(new Error('the pull was stopped'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('the pull was stopped'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        // An answer that came after the request was given up is let go, its body with it
        if (signal.aborted) late(value);
        else resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/** `Content-Range` as the origin sends it, a range or `*` over the total; `end` exclusive */
function contentRange(value: string | undefined): { start: number; end: number; total: number } | null {
  if (value === undefined) return null;
  const whole = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/.exec(value.trim());
  if (whole) {
    const start = Number(whole[1]);
    const end = Number(whole[2]) + 1;
    const total = Number(whole[3]);
    return end > start && end <= total ? { start, end, total } : null;
  }
  const empty = /^bytes \*\/(\d{1,15})$/.exec(value.trim());
  return empty ? { start: 0, end: 0, total: Number(empty[1]) } : null;
}

const refusalOf = (answer: Answer, what: string): PullError => {
  let code = `http.${String(answer.status)}`;
  try {
    const body: unknown = JSON.parse(answer.body.toString('utf8'));
    if (isRecord(body) && typeof body.code === 'string') code = body.code.slice(0, 100);
  } catch {
    // Not JSON: the status says it
  }
  return new PullError(code, `${what}: the device answered ${String(answer.status)} (${code})`);
};

const sameVersion = (a: FileVersion | null, b: FileVersion): boolean => a !== null && a.size === b.size && a.mtimeMs === b.mtimeMs;

// ---------- a manifest, held to what this device takes ----------

/** Any value of another device, bounded: strings cut, lists and nesting held, no key that could reach a prototype */
function bounded(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > MANIFEST_STRING_MAX ? value.slice(0, MANIFEST_STRING_MAX) : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value === null || typeof value === 'boolean') return value;
  if (depth >= MANIFEST_DEPTH_MAX) return null;
  if (Array.isArray(value)) return value.slice(0, MANIFEST_ARRAY_MAX).map((item) => bounded(item, depth + 1));
  if (!isRecord(value)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key.length > 200 || key === '__proto__') continue;
    out[key] = bounded(item, depth + 1);
  }
  return out;
}

/**
 * A time another device sent, as ISO, never later than the pull: a date in 9999 would rank first in
 * every order and never age. Null when it is no time.
 */
function clampedIso(value: unknown, nowMs: number): string | null {
  if (typeof value !== 'string' || value.length > 40) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(Math.min(Math.max(ms, 0), nowMs)).toISOString() : null;
}

const CHAT_STATES: readonly string[] = ['working', 'waiting', 'idle'];
const isNullableString = (value: unknown): boolean => value === undefined || value === null || typeof value === 'string';
const isNullableRecord = (value: unknown): boolean => value === undefined || value === null || isRecord(value);

/**
 * A chat summary of another device, held to the shape the reader and the lists read: what they
 * dereference is there with its type, its times are clamped to the pull, and an entry that would make
 * a read throw is dropped (null) rather than stored and served.
 */
function summaryFrom(raw: unknown, nowMs: number): ChatSummary | null {
  if (!isRecord(raw)) return null;
  const s = bounded(raw) as Record<string, unknown>;
  if (typeof s.id !== 'string' || !isCopyChatId(s.id)) return null;
  if (typeof s.title !== 'string' || typeof s.cwd !== 'string' || typeof s.provider !== 'string') return null;
  if (typeof s.state !== 'string' || !CHAT_STATES.includes(s.state)) return null;
  if (s.origin !== undefined && typeof s.origin !== 'string') return null;
  for (const key of ['providerSessionId', 'firstPrompt', 'startedAt', 'updatedAt', 'model', 'cliVersion'] as const) if (!isNullableString(s[key])) return null;
  for (const key of ['project', 'worktree', 'orchestration', 'derivedFrom', 'context', 'execution', 'claudioAssistant', 'policy'] as const) if (!isNullableRecord(s[key])) return null;
  if (!Array.isArray(s.executions) || !s.executions.every((e) => isRecord(e) && isNullableString(e.endedAt))) return null;
  if (s.messageCount !== undefined && (typeof s.messageCount !== 'number' || s.messageCount < 0)) return null;
  const cost = s.cost;
  if (cost !== undefined && !(isRecord(cost) && (cost.usd === null || typeof cost.usd === 'number') && Array.isArray(cost.tokens) && isRecord(cost.total))) return null;
  const control = s.control;
  if (control !== undefined && !(isRecord(control) && typeof control.mode === 'string')) return null;
  if (s.context !== undefined && s.context !== null && typeof (s.context as Record<string, unknown>).used !== 'number') return null;
  const continuedOn = Array.isArray(s.continuedOn) ? s.continuedOn.filter((c) => isRecord(c) && typeof c.device === 'string' && typeof c.name === 'string' && typeof c.chatId === 'string' && typeof c.at === 'string') : undefined;
  return {
    ...s,
    startedAt: clampedIso(s.startedAt, nowMs),
    updatedAt: clampedIso(s.updatedAt, nowMs),
    providerSessionId: (s.providerSessionId as string | null | undefined) ?? null,
    firstPrompt: (s.firstPrompt as string | null | undefined) ?? null,
    model: (s.model as string | null | undefined) ?? null,
    cliVersion: (s.cliVersion as string | null | undefined) ?? null,
    project: s.project ?? null,
    worktree: s.worktree ?? null,
    orchestration: s.orchestration ?? null,
    derivedFrom: s.derivedFrom ?? null,
    context: s.context ?? null,
    execution: s.execution ?? null,
    messageCount: typeof s.messageCount === 'number' ? s.messageCount : 0,
    cost: cost ?? { usd: null, tokens: [], total: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, total: 0 } },
    control: control ?? { mode: 'readOnly', reason: '', action: 'fork' },
    ...(continuedOn ? { continuedOn } : { continuedOn: undefined }),
  } as unknown as ChatSummary;
}

/** An orchestration summary of another device: an id, a creation time clamped to the pull, a status */
function orchestrationFrom(raw: unknown, nowMs: number): OrchestrationSummary | null {
  if (!isRecord(raw)) return null;
  const o = bounded(raw) as Record<string, unknown>;
  if (typeof o.id !== 'string' || o.id.length === 0 || o.id.length > 200 || typeof o.status !== 'string') return null;
  const createdAt = clampedIso(o.createdAt, nowMs);
  if (createdAt === null) return null;
  return { ...o, createdAt } as unknown as OrchestrationSummary;
}

/** Trailing slashes off, without a regex: a subpath of slashes only must cost one pass */
function trimSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0x2f) end -= 1;
  return text.slice(0, end);
}

/** A git reading of another device, every field bounded and its time clamped to the pull; null when it is none */
function gitFrom(raw: unknown, nowMs: number): DeviceCopyGit | null {
  if (!isRecord(raw)) return null;
  const str = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length <= max ? value : null);
  const count = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);
  const atMs = typeof raw.atMs === 'number' && Number.isFinite(raw.atMs) ? Math.min(Math.max(raw.atMs, 0), nowMs) : 0;
  return {
    remote: str(raw.remote, 2048),
    subpath: trimSlashes(str(raw.subpath, 4096) ?? ''),
    branch: str(raw.branch, 255),
    head: str(raw.head, 64),
    pushedHead: str(raw.pushedHead, 64),
    unpushed: count(raw.unpushed),
    changed: count(raw.changed) ?? 0,
    paths: Array.isArray(raw.paths) ? raw.paths.filter((p): p is string => typeof p === 'string' && p.length <= 4096).slice(0, 50) : [],
    atMs,
  };
}

/** The origin's last totals, bounded; what may go to the CLI is checked again where they are used */
function reportedFrom(raw: unknown): DeviceCopyTotals | null {
  if (!isRecord(raw) || typeof raw.costUsd !== 'number' || !Number.isFinite(raw.costUsd) || !Array.isArray(raw.models)) return null;
  const models = raw.models.slice(0, 50).filter((m) => isRecord(m) && typeof m.model === 'string' && m.model.length <= 200);
  return bounded({ costUsd: raw.costUsd, models }) as DeviceCopyTotals;
}

const isFile = (value: unknown): value is DeviceCopyFile =>
  isRecord(value) &&
  typeof value.path === 'string' &&
  isCopyPath(value.path) &&
  typeof value.size === 'number' &&
  Number.isSafeInteger(value.size) &&
  value.size >= 0 &&
  typeof value.mtimeMs === 'number' &&
  Number.isFinite(value.mtimeMs) &&
  (value.kind === 'transcript' || value.kind === 'subagent' || value.kind === 'tool-result' || value.kind === 'upload');

/**
 * A manifest as another device sent it, held to what this device takes: at most the chats and
 * orchestrations an origin lists, summaries of the shape the reader and the lists read, every string
 * bounded, every time no later than the pull (`nowMs`), chats named by UUID, files named by the
 * manifest's pattern and belonging to their chat (uploads aside), sizes held to the per-chat cap.
 * Anything else is left out rather than trusted; a manifest of another device is refused.
 */
export function manifestFrom(body: unknown, device: string, nowMs: number = Date.now()): DeviceCopyManifest {
  if (!isRecord(body) || !Array.isArray(body.chats) || !Array.isArray(body.orchestrations)) throw new PullError('copies.bad-manifest', 'the device answered something that is not a manifest');
  if (body.device !== device) throw new PullError('copies.bad-manifest', "the manifest is another device's");
  const chats: DeviceCopyChat[] = [];
  const ids = new Set<string>();
  for (const raw of body.chats) {
    if (chats.length >= MANIFEST_CHATS) break;
    if (!isRecord(raw) || !Array.isArray(raw.files)) continue;
    const summary = summaryFrom(raw.summary, nowMs);
    if (!summary || ids.has(summary.id)) continue;
    ids.add(summary.id);
    const id = summary.id;
    const offer = raw.offer === 'excluded' || raw.offer === 'too-large' ? raw.offer : 'offered';
    const files: DeviceCopyFile[] = [];
    const paths = new Set<string>();
    let used = 0;
    if (offer === 'offered') {
      for (const file of raw.files.slice(0, MANIFEST_FILES_PER_CHAT)) {
        if (!isFile(file) || paths.has(file.path)) continue;
        if (file.kind !== 'upload' && file.path !== `${id}.jsonl` && !file.path.startsWith(`${id}/`)) continue;
        if (file.kind === 'upload' && !file.path.startsWith('uploads/')) continue;
        if (used + file.size > CHAT_CAP_BYTES) break;
        used += file.size;
        paths.add(file.path);
        files.push({ path: file.path, kind: file.kind, size: file.size, mtimeMs: file.mtimeMs });
      }
    }
    chats.push({ summary, reported: reportedFrom(raw.reported), git: gitFrom(raw.git, nowMs), offer, files });
  }
  const orchestrations: OrchestrationSummary[] = [];
  for (const raw of body.orchestrations) {
    if (orchestrations.length >= MANIFEST_ORCHESTRATIONS) break;
    const summary = orchestrationFrom(raw, nowMs);
    if (summary) orchestrations.push(summary);
  }
  return { device, chats, orchestrations };
}

/** One device's turn in flight, ended by its budget, by `stop`, by its copies being deleted or by a revocation */
interface Flight {
  abort: AbortController;
  done: Promise<void>;
}

export class CopyPuller {
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  /**
   * Rounds, deletions and revocations run one after another. A round only starts the devices' turns:
   * they run on their own, so a device that hangs never holds the next round nor another device
   */
  private chain: Promise<void> = Promise.resolve();
  private abort = new AbortController();
  /** The turns in flight, by device: a device is pulled again only once its turn ended */
  private readonly flights = new Map<string, Flight>();
  /** When each device was last pulled: a device behind a relay is pulled every 5 min, not every round */
  private readonly lastPulled = new Map<string, number>();
  private offEvents: (() => void) | null = null;
  protected readonly housekeeping: CopyHousekeeping;
  /** Overridable by tests, so a deadline can be reached without waiting a minute */
  protected requestTimeoutMs = PULL_REQUEST_TIMEOUT_MS;
  protected deviceBudgetMs = PULL_DEVICE_BUDGET_MS;

  constructor(protected readonly ctx: CopiesContext) {
    this.housekeeping = new CopyHousekeeping(ctx);
  }

  private now(): number {
    return this.ctx.now?.() ?? Date.now();
  }

  /** Arms the rounds; called once the API is up */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.abort = new AbortController();
    this.offEvents = this.ctx.mesh.onEvent((event: MeshServiceEvent) => {
      // This device was revoked: what is being pulled stops now, and what it keeps of the others goes
      if (event.event === 'identity.revoked') {
        for (const flight of this.flights.values()) flight.abort.abort();
        void this.round();
      }
    });
    this.schedule(FIRST_ROUND_MS);
  }

  /** Ends the rounds and what is in flight; no timer outlives it */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.offEvents?.();
    this.offEvents = null;
    this.abort.abort();
  }

  private schedule(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.round();
      // The next round waits for this one's start, not for its devices' turns
      void this.chain.finally(() => {
        if (!this.stopped) this.schedule(PULL_EVERY_MS);
      });
    }, ms);
    this.timer.unref();
  }

  /**
   * One round now; resolves when the turns it started ended (tests, and a pull asked for at once).
   * The next round does not wait for those turns, only for this round's start.
   */
  round(): Promise<void> {
    const started = this.chain.then(() => this.once());
    this.chain = started.then(
      () => undefined,
      () => undefined,
    );
    return started.then((turns) => turns.done);
  }

  /** The devices pulled now, by device: a turn of each is in flight (tests) */
  inFlight(): string[] {
    return [...this.flights.keys()];
  }

  /**
   * `DELETE /me/device-copies/:device`: that device's turn is stopped and waited for, then its rows and
   * files go. Between rounds, so no turn of it starts meanwhile and nothing it was writing stays behind.
   */
  forget(device: string): Promise<void> {
    const run = this.chain.then(async () => {
      const flight = this.flights.get(device);
      if (flight) {
        flight.abort.abort();
        await flight.done;
      }
      await this.housekeeping.forgetDevice(device);
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async once(): Promise<{ done: Promise<void> }> {
    try {
      return await this.pass();
    } catch (error) {
      this.ctx.log(`copies: a pull round failed: ${errorMessage(error)}`);
      return { done: Promise.resolve() };
    }
  }

  private async pass(): Promise<{ done: Promise<void> }> {
    const none = { done: Promise.resolve() };
    if (this.ctx.mesh.status.identity?.state === 'revoked') {
      // What runs is stopped first: a turn that went on would write again after the wipe
      const flights = [...this.flights.values()];
      for (const flight of flights) flight.abort.abort();
      await Promise.all(flights.map((flight) => flight.done));
      await this.housekeeping.forgetAll();
      return none;
    }
    // Under `none` every process of the machine is the person: another device's chats are not fetched for it
    const pulling = this.ctx.authMode() !== 'none';
    let devices: MyDevice[] = [];
    if (pulling) {
      try {
        devices = await this.ctx.mesh.myDevices();
      } catch {
        // The mesh does not run, or this device is not enrolled: only what is kept is looked after
      }
    }
    // The files of a device whose turn is in flight are that turn's: the sweep leaves them alone
    await this.housekeeping.sweep(new Set(this.flights.keys()));
    if (!pulling || this.abort.signal.aborted) return none;
    const now = this.now();
    const due = devices.filter((d) => !d.self && d.online && d.serves && d.fit === 'ok' && !this.flights.has(d.device) && now - (this.lastPulled.get(d.device) ?? -Infinity) >= (d.via === 'relay' ? PULL_EVERY_RELAY_MS : PULL_EVERY_MS) - 1_000);
    const turns = due.map((device) => this.fly(device));
    return { done: Promise.all(turns).then(() => undefined) };
  }

  /** Starts one device's turn on its own, with its budget, stopped with the puller */
  private fly(device: MyDevice): Promise<void> {
    const abort = new AbortController();
    const onStop = (): void => abort.abort();
    this.abort.signal.addEventListener('abort', onStop, { once: true });
    const budget = setTimeout(() => abort.abort(), this.deviceBudgetMs);
    const done = this.turn(device, abort.signal)
      .catch((error: unknown) => this.ctx.log(`copies: the pull from ${device.name} failed: ${errorMessage(error)}`))
      .finally(() => {
        clearTimeout(budget);
        this.abort.signal.removeEventListener('abort', onStop);
        this.flights.delete(device.device);
      });
    this.flights.set(device.device, { abort, done });
    return done;
  }

  private async turn(device: MyDevice, signal: AbortSignal): Promise<void> {
    if (!(await this.pullManifest(device, signal)) || signal.aborted) return;
    if (!this.ctx.settings.keep || (await this.lowDisk())) return;
    const allowed = await this.housekeeping.admit(device.device);
    await this.pullFiles(device, allowed, signal);
  }

  /** Free bytes on the copies' disk, under the floor: nothing more is copied, the lists go on */
  protected async freeBytes(): Promise<number | null> {
    try {
      const fs = await statfs(this.ctx.config.dataDir);
      return fs.bavail * fs.bsize;
    } catch {
      return null;
    }
  }

  private async lowDisk(): Promise<boolean> {
    const free = await this.freeBytes();
    return free !== null && free < COPIES_FREE_FLOOR_BYTES;
  }

  /**
   * A GET of another device through the gateway, as this device: the target sees `device:<this>`. The
   * whole answer, head and body, has `requestTimeoutMs`: a core that froze after its head, or a body
   * that drips, is given up and said so.
   */
  protected async get(device: string, path: string, headers: Record<string, string>, maxBytes: number, signal: AbortSignal): Promise<Answer> {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), this.requestTimeoutMs);
    const both = AbortSignal.any([signal, deadline.signal]);
    try {
      const request = this.ctx.mesh.forwardClient().request(device, { method: 'GET', path, headers: { accept: 'application/json, application/octet-stream', ...headers }, signal: both });
      const res = await raced(request, both, (late) => void late.body.destroy());
      const ok = res.status >= 200 && res.status < 300;
      const body = await readBody(res.body, ok ? maxBytes : ERROR_MAX_BYTES, both);
      const lower: Record<string, string> = {};
      for (const [name, value] of Object.entries(res.headers)) lower[name.toLowerCase()] = value;
      return { status: res.status, headers: lower, body };
    } catch (error) {
      if (deadline.signal.aborted && !signal.aborted) throw new PullError('copies.timeout', `the device did not answer within ${String(Math.round(this.requestTimeoutMs / 1000))} s`);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The manifest of one device into its rows; true when the device answered it (`200` or `304`) */
  private async pullManifest(device: MyDevice, signal: AbortSignal): Promise<boolean> {
    const at = new Date(this.now()).toISOString();
    const held = this.ctx.store.pull(device.device);
    // An etag is worth sending only while the rows it stands for are here
    const etag = held?.etag && this.ctx.store.devices().includes(device.device) ? held.etag : null;
    try {
      const answer = await this.get(device.device, '/api/device-copies/manifest', etag ? { 'if-none-match': etag } : {}, MANIFEST_MAX_BYTES, signal);
      this.lastPulled.set(device.device, this.now());
      if (answer.status === 304) {
        this.ctx.store.notePull(device.device, { name: device.name, pulledAt: at, error: null });
        return true;
      }
      if (answer.status !== 200) throw refusalOf(answer, 'the manifest');
      let body: unknown;
      try {
        body = JSON.parse(answer.body.toString('utf8'));
      } catch {
        throw new PullError('copies.bad-manifest', 'the manifest is not JSON');
      }
      const manifest = manifestFrom(body, device.device, this.now());
      const applied = this.ctx.store.applyManifest(device.device, manifest, at);
      for (const id of applied.changed) {
        const row = this.ctx.store.chat(device.device, id);
        if (!row) continue;
        // Files that left the entry go, and the row counts what stays
        await this.housekeeping.prune(row);
        // A chat that moved is no longer whole here until its files caught up: a device that goes off meanwhile leaves it behind
        if (row.copyState === 'whole' && !(await this.caughtUp(device.device, row.entry))) this.ctx.store.setCopy(device.device, id, { state: 'behind' });
      }
      const etagOut = answer.headers.etag;
      this.ctx.store.notePull(device.device, { name: device.name, etag: etagOut !== undefined && etagOut.length <= 200 ? etagOut : null, pulledAt: at, error: null });
      return true;
    } catch (error) {
      if (signal.aborted) return false;
      this.ctx.store.notePull(device.device, { name: device.name, error: errorMessage(error) });
      return false;
    }
  }

  /** Whether a file is here whole, completed against the version the manifest offers now */
  private async fileDone(device: string, file: DeviceCopyFile): Promise<boolean> {
    if (!sameVersion(this.ctx.store.fileVersions(device, file.path).done, { size: file.size, mtimeMs: file.mtimeMs })) return false;
    const at = this.ctx.copyPath(device, file.path);
    if ((await sizeOf(`${at}.part`)) !== null) return false;
    return ((await sizeOf(at)) ?? -1) >= file.size;
  }

  /** Whether every file of a chat is here at the version its manifest offers */
  private async caughtUp(device: string, entry: DeviceCopyChat): Promise<boolean> {
    for (const file of entry.files) {
      if (!(await this.fileDone(device, file))) return false;
    }
    return true;
  }

  /** The files of one device's chats, newest first, one at a time; a failure ends that device's turn and is kept as its error */
  private async pullFiles(device: MyDevice, rows: DeviceChatRow[], signal: AbortSignal): Promise<void> {
    try {
      for (const row of rows) {
        if (signal.aborted) return;
        if (row.entry.files.length === 0) continue;
        if (row.copyState === 'whole' && (await this.caughtUp(device.device, row.entry))) continue;
        if (await this.lowDisk()) return;
        await this.pullChat(device.device, row, signal);
      }
    } catch (error) {
      if (signal.aborted) return;
      this.ctx.store.notePull(device.device, { name: device.name, error: errorMessage(error) });
    }
  }

  private async pullChat(device: string, row: DeviceChatRow, signal: AbortSignal): Promise<void> {
    const gone = new Set<string>();
    try {
      for (const file of row.entry.files) {
        if (signal.aborted) return;
        if ((await this.pullFile(device, row.chatId, file, signal)) === 'gone') gone.add(file.path);
      }
    } finally {
      // Whatever the turn reached is what the row says, even when it was cut
      const bytes = await this.housekeeping.measure(device, row.chatId, row.entry);
      const done = await Promise.all(row.entry.files.map(async (f) => gone.has(f.path) || (await this.fileDone(device, f))));
      const hasTranscript = ((await sizeOf(this.ctx.copyPath(device, `${row.chatId}.jsonl`))) ?? 0) > 0;
      // A subagent or an upload the origin no longer has leaves the chat whole; without its transcript there is nothing to read
      const whole = hasTranscript && done.every(Boolean);
      this.ctx.store.setCopy(device, row.chatId, whole ? { state: 'whole', bytes, copiedTo: new Date(this.now()).toISOString() } : { state: hasTranscript ? 'behind' : 'none', bytes });
    }
  }

  /**
   * Brings one file up to the version the manifest offers, a piece at a time, and never past its size:
   * what the origin wrote since is taken at the next manifest, so a chat being written is never read
   * as rewritten, and a device that lies about its sizes cannot make a copy grow. A file that is new
   * here is written in place, so a cut copy can still be read up to its last whole line; a rewrite goes
   * to `<file>.part`, kept only for the version it was started against, and is renamed over the copy
   * once whole. A copy completed against another version is checked with the origin again, whatever
   * its size. A piece that brings nothing new, or a second start from byte 0, ends the file's turn.
   */
  private async pullFile(device: string, chatId: string, file: DeviceCopyFile, signal: AbortSignal): Promise<'done' | 'gone' | 'stalled'> {
    const at = this.ctx.copyPath(device, file.path);
    const part = `${at}.part`;
    const version: FileVersion = { size: file.size, mtimeMs: file.mtimeMs };
    await mkdir(dirname(at), { recursive: true, mode: 0o700 });
    const recorded = this.ctx.store.fileVersions(device, file.path);
    let partSize = await sizeOf(part);
    if (partSize !== null && (!sameVersion(recorded.part, version) || partSize > file.size)) {
      // A rewrite of another version: renaming it over the copy would put back what the origin no longer holds
      await rm(part, { force: true });
      partSize = null;
    }
    if (partSize === null && recorded.part) this.ctx.store.setFileVersions(device, file.path, { part: null });
    let atSize = (await sizeOf(at)) ?? 0;
    if (partSize === null && atSize === file.size && sameVersion(recorded.done, version)) return 'done';
    const finish = (): 'done' => {
      this.ctx.store.setFileVersions(device, file.path, { done: version, part: null });
      return 'done';
    };
    if (file.size === 0) {
      // Nothing to fetch: the copy is that empty file
      await writeFile(at, '', { mode: 0o600 });
      return finish();
    }
    let asked = false;
    let restarted = false;
    for (;;) {
      if (signal.aborted) return 'stalled';
      if (partSize !== null && partSize === file.size) {
        await rename(part, at);
        return finish();
      }
      // Asked once against this version: the copy is that version's, or longer and confirmed by its check
      if (partSize === null && atSize >= file.size && asked) return finish();
      const target = partSize !== null ? part : at;
      const held = partSize ?? atSize;
      const query = new URLSearchParams({ path: file.path });
      const headers: Record<string, string> = {};
      if (held > 0) {
        query.set('check', copyCheck(await tailOf(target, held)));
        headers.range = `bytes=${String(held)}-`;
      }
      const answer = await this.get(device, `/api/device-copies/chats/${encodeURIComponent(chatId)}/file?${query.toString()}`, headers, PIECE_MAX_BYTES, signal);
      asked = true;
      if (answer.status === 404) return 'gone';
      if (answer.status !== 200 && answer.status !== 206) throw refusalOf(answer, file.path);
      const range = contentRange(answer.headers['content-range']);
      if (!range || answer.body.length !== range.end - range.start) throw new PullError('copies.bad-piece', `${file.path}: a piece that does not say what it holds`);
      if (answer.status === 206) {
        if (held === 0 || range.start !== held) throw new PullError('copies.bad-piece', `${file.path}: a piece that does not go on from the copy`);
        // Never past the size offered: the rest is the next manifest's
        const take = answer.body.subarray(0, Math.max(0, file.size - held));
        if (take.length === 0) {
          if (held >= file.size) continue;
          // The origin has less to serve than its manifest said: the next manifest says how much
          return 'stalled';
        }
        await appendFile(target, take, { mode: 0o600 });
        if (target === part) partSize = held + take.length;
        else atSize = held + take.length;
        continue;
      }
      if (range.start !== 0) throw new PullError('copies.bad-piece', `${file.path}: a fresh piece that does not start at byte 0`);
      // From byte 0 once per turn: an origin that starts the file again and again makes no progress
      if (restarted) return 'stalled';
      restarted = true;
      const take = answer.body.subarray(0, file.size);
      // In place while nothing is here yet, beside the copy otherwise
      const fresh = atSize === 0 && partSize === null ? at : part;
      if (take.length === 0) {
        if (fresh === part) await rm(part, { force: true });
        return 'stalled';
      }
      if (fresh === part) this.ctx.store.setFileVersions(device, file.path, { part: version });
      await writeFile(fresh, take, { mode: 0o600 });
      if (fresh === part) partSize = take.length;
      else atSize = take.length;
    }
  }
}
