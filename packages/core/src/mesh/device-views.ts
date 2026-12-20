import type { ChatContinuedOn,
  ChatSummary,
  DeviceCopyStatus,
  DesktopUpdateStatus,
  MyDevice,
  MyDeviceChat,
  MyDeviceListStatus,
  MyDeviceOrchestration,
  MyDeviceUpdate,
  MyDeviceWaiting,
  OrchestrationSummary,
  PermissionRequest,
  ServerMeta,
  ServerUpdateStatus,
} from '@claudio/shared';
import { errorMessage, isRecord } from '@claudio/shared';
import type { DeviceChatRow, DeviceCopyStore, DevicePullRow } from '../copies/store.ts';
import { compareVersions } from '../launcher/protocol.ts';
import { forwardFailure, sideToUpdate } from './gateway.ts';
import { MeshError } from './protocol.ts';

/*
 * What the person does across all their devices at once (plan §7.5, docs/mesh-devices.md): the
 * aggregated views (chats, orchestrations and what waits for the person on every device that is
 * on), and Update all my devices. Each device is
 * asked through the gateway, in parallel, by a `DeviceCaller` the API hands in; this device is asked
 * in-process, as the same person. A device that is off is reported off and never asked; one out of
 * the version range is reported, never half-used; the wait is bounded per device. What a device that
 * does not answer last listed comes from this device's rows (docs/plans/chats-across-devices.md, D1),
 * marked `lastKnown` and never live; a revoked device whose rows are still kept is added from them.
 */

/** One answer of a device, its body read whole (these are lists and statuses, never streams) */
export interface DeviceAnswer {
  status: number;
  body: unknown;
  /** How many bytes the body took: what the view's budget is charged */
  bytes: number;
}

export interface DeviceCall {
  method: 'GET' | 'POST';
  /** Under `/api/`, with its query */
  path: string;
  body?: unknown;
  signal: AbortSignal;
  /** The most the caller reads of the answer; past it the call fails with `forward.answer-too-large` */
  maxBytes: number;
}

/** Asks a device a question; rejects with the forwarding error (a `MeshError`) when it cannot be asked */
export type DeviceCaller = (device: MyDevice, call: DeviceCall) => Promise<DeviceAnswer>;

/** How long one device has to answer a view, by default */
export const VIEW_TIMEOUT_MS = 5_000;
/** How long one device has to go through its update steps */
export const UPDATE_TIMEOUT_MS = 20_000;
/** Waiting chats asked for their requests, per device */
const MAX_WAITING_CHATS = 20;
/** What one view may read from all devices together: the answers are held until the view is sorted */
export const VIEW_BUDGET_BYTES = 16 * 1024 * 1024;
/** A list (chats, orchestrations) of one device */
const LIST_ANSWER_BYTES = 8 * 1024 * 1024;
/** One chat's pending requests */
const REQUESTS_ANSWER_BYTES = 256 * 1024;
/** A status (`/meta`, the update routes) */
const STATUS_ANSWER_BYTES = 1024 * 1024;
/** Requests in flight at once to one device */
export const PER_DEVICE_CONCURRENCY = 4;

/** An answer over what the reader takes, or over what is left of the view's budget */
export const answerTooLarge = (): DeviceRefused => new DeviceRefused(502, 'forward.answer-too-large', 'the answer is larger than the view reads');

/**
 * Reads an answer's JSON body, at most `maxBytes` of it, and gives up the rest (and the request
 * behind it) past that, or when the signal aborts. Never holds more than `maxBytes`.
 */
export async function readJsonAnswer(body: AsyncIterable<unknown> & { destroy(error?: Error): unknown }, maxBytes: number, signal?: AbortSignal): Promise<{ body: unknown; bytes: number }> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  const onAbort = (): void => {
    body.destroy(new MeshError('aborted', 'the view gave the request up'));
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal?.aborted) onAbort();
    for await (const chunk of body) {
      const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      bytes += piece.length;
      if (bytes > maxBytes) {
        body.destroy();
        throw answerTooLarge();
      }
      chunks.push(piece);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return { body: text ? (JSON.parse(text) as unknown) : null, bytes };
  } catch {
    return { body: null, bytes };
  }
}

/** At most `limit` calls in flight; the rest wait their turn */
function limited(caller: DeviceCaller, limit: number): DeviceCaller {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (device, call) => {
    if (running >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    running += 1;
    try {
      return await caller(device, call);
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}

/** What one view has left to read, across every device */
class ViewBudget {
  constructor(private left: number) {}

  get remaining(): number {
    return this.left;
  }

  charge(bytes: number): void {
    if (bytes > this.left) {
      this.left = 0;
      throw answerTooLarge();
    }
    this.left -= bytes;
  }
}

/** Whether a device can be asked, or its status in a view when it cannot */
function reachability(device: MyDevice): Pick<MyDeviceListStatus, 'status' | 'update' | 'error'> | null {
  if (device.self) return null;
  if (!device.online) return { status: 'off', update: null, error: null };
  if (device.fit === 'device-too-old' || device.fit === 'this-too-old') {
    const update = sideToUpdate(device.fit) ?? null;
    return { status: 'version-mismatch', update, error: { code: 'forward.version-mismatch', message: update === 'device' ? `update ${device.name}` : 'update this device' } };
  }
  if (!device.serves) return { status: 'error', update: null, error: { code: 'forward.not-serving', message: `${device.name} does not serve forwarded requests` } };
  return null;
}

/** Runs `work` on one device with its own deadline; the signal ends what it forwarded when the deadline passes */
async function bounded<T>(timeoutMs: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      abort.abort();
      reject(new MeshError('timeout', `no answer within ${String(timeoutMs)} ms`));
    }, timeoutMs);
  });
  const working = work(abort.signal);
  // Given up at the deadline, it still settles later: nobody waits for that
  working.catch(() => undefined);
  try {
    return await Promise.race([working, deadline]);
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

/** An answer that is not a 2xx: the device's own `{ error, code }` when it sent one */
export class DeviceRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DeviceRefused';
  }
}

function refusedBy(answer: DeviceAnswer): DeviceRefused {
  const body = isRecord(answer.body) ? answer.body : {};
  const code = typeof body.code === 'string' ? body.code : `http.${String(answer.status)}`;
  const message = typeof body.error === 'string' ? body.error : `the device answered ${String(answer.status)}`;
  return new DeviceRefused(answer.status, code, message);
}

async function ask(caller: DeviceCaller, device: MyDevice, call: DeviceCall): Promise<unknown> {
  const answer = await caller(device, call);
  if (answer.status < 200 || answer.status > 299) throw refusedBy(answer);
  return answer.body;
}

/** A GET of one device within a view: bounded by its own cap and by what is left of the view's budget */
type ViewAsk = (path: string, maxBytes: number) => Promise<unknown>;

function errorStatus(device: MyDevice, error: unknown): Pick<MyDeviceListStatus, 'status' | 'update' | 'error'> {
  if (error instanceof DeviceRefused) return { status: 'error', update: null, error: { code: error.code, message: error.message } };
  const failure = forwardFailure(error, device.name, device.fit);
  if (failure.code === 'forward.version-mismatch') return { status: 'version-mismatch', update: failure.update ?? null, error: { code: failure.code, message: failure.error } };
  if (failure.code === 'forward.device-offline') return { status: 'off', update: null, error: null };
  return { status: 'error', update: null, error: { code: failure.code, message: failure.error } };
}

/**
 * Asks every device in parallel; `read` returns the device's items. A device off is never asked.
 * Each device has at most `PER_DEVICE_CONCURRENCY` requests in flight, and all of them together
 * read at most `VIEW_BUDGET_BYTES`: a device whose answers would pass it is an `error`.
 */
async function gather<T>(
  devices: MyDevice[],
  caller: DeviceCaller,
  timeoutMs: number,
  read: (device: MyDevice, ask: ViewAsk) => Promise<T[]>,
  fallback?: (device: string) => T[],
): Promise<{ devices: MyDeviceListStatus[]; items: T[] }> {
  const budget = new ViewBudget(VIEW_BUDGET_BYTES);
  const results = await Promise.all(
    devices.map(async (device): Promise<{ status: MyDeviceListStatus; items: T[] }> => {
      const base = { device: device.device, name: device.name, self: device.self, ...(device.self ? {} : { lastSeenMs: device.lastSeenMs }) };
      // A device that does not answer lists what this device last knew of it
      const known = (): T[] => (device.self || !fallback ? [] : fallback(device.device));
      const unreachable = reachability(device);
      if (unreachable) return { status: { ...base, ...unreachable, tookMs: null }, items: known() };
      const started = Date.now();
      const slots = limited(caller, PER_DEVICE_CONCURRENCY);
      try {
        const items = await bounded(timeoutMs, (signal) =>
          read(device, async (path, cap) => {
            if (budget.remaining <= 0) throw answerTooLarge();
            const answer = await slots(device, { method: 'GET', path, signal, maxBytes: Math.min(cap, budget.remaining) });
            budget.charge(answer.bytes);
            if (answer.status < 200 || answer.status > 299) throw refusedBy(answer);
            return answer.body;
          }),
        );
        return { status: { ...base, status: 'ok', update: null, error: null, tookMs: Date.now() - started }, items };
      } catch (error) {
        return { status: { ...base, ...errorStatus(device, error), tookMs: Date.now() - started }, items: known() };
      }
    }),
  );
  return { devices: results.map((r) => r.status), items: results.flatMap((r) => r.items) };
}

const arrayOf = (body: unknown, what: string): unknown[] => {
  if (!Array.isArray(body)) throw new DeviceRefused(502, 'forward.bad-answer', `the device answered ${what} with something that is not a list`);
  return body;
};

const isChat = (value: unknown): value is ChatSummary => isRecord(value) && typeof value.id === 'string';
const isOrchestration = (value: unknown): value is OrchestrationSummary => isRecord(value) && typeof value.id === 'string';
const isRequest = (value: unknown): value is PermissionRequest => isRecord(value) && typeof value.id === 'string';
const timeOf = (value: unknown): number => (typeof value === 'string' ? Date.parse(value) || 0 : 0);

export interface ViewOptions {
  limit: number;
  timeoutMs?: number;
}

/** A revoked device whose rows this device still keeps: presence no longer lists it */
export interface RevokedDevice {
  device: string;
  name: string;
}

/** What this device last knew of the others, for the devices that do not answer (docs/plans/chats-across-devices.md, D1) */
export interface LastKnown {
  store: DeviceCopyStore;
  /** Revoked devices among those the rows hold; their copies stay until they age or the person deletes the device */
  revoked: RevokedDevice[];
}

/**
 * What the screens say of a chat's copy. A whole copy matched the origin at the last round that
 * reached it, even when that round's manifest was a `304`; any other copy goes up to when it last
 * caught up.
 */
export function copyStatusOf(row: Pick<DeviceChatRow, 'copyState' | 'copiedTo'>, pull: Pick<DevicePullRow, 'pulledAt'> | null): DeviceCopyStatus {
  if (row.copyState !== 'whole') return { state: row.copyState, upTo: row.copiedTo };
  const pulled = pull?.pulledAt ?? null;
  const upTo = pulled !== null && (row.copiedTo === null || pulled > row.copiedTo) ? pulled : row.copiedTo;
  return { state: 'whole', upTo };
}

const msOf = (iso: string | null | undefined): number | null => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/**
 * The chats of a device that does not answer, from its rows: never alive, never working, with no
 * live execution, so a `working` or `waiting` filter never matches one and nothing of it reaches the
 * bell. What it was doing is `lastKnown.state`. A chat continued since, here or on a third device, says
 * where: the device itself is off and cannot have said it.
 */
export function lastKnownChats(store: DeviceCopyStore, device: string, nameOf: (device: string) => string = (id) => store.pull(id)?.name ?? id.slice(0, 12)): MyDeviceChat[] {
  const pull = store.pull(device);
  const continued = new Map<string, ChatContinuedOn[]>();
  for (const row of store.continuations({ sourceDevice: device, state: 'started' })) {
    continued.set(row.sourceChat, [...(continued.get(row.sourceChat) ?? []), { device: row.byDevice, name: nameOf(row.byDevice), chatId: row.chatId, at: row.at }]);
  }
  return store.chats({ device }).map((row) => {
    const chat = row.entry.summary;
    const on = continued.get(row.chatId) ?? chat.continuedOn;
    return {
      device,
      chat: { ...chat, state: 'idle', alive: false, execution: null, activity: null, ...(on ? { continuedOn: on } : {}) },
      lastKnown: { seenAtMs: msOf(row.seenAt) ?? 0, state: chat.state, copy: copyStatusOf(row, pull) },
    };
  });
}

/** The orchestrations of a device that does not answer, as last seen: the board is the row itself */
export function lastKnownOrchestrations(store: DeviceCopyStore, device: string): MyDeviceOrchestration[] {
  return store.orchestrations({ device }).map((row) => ({
    device,
    orchestration: row.summary,
    lastKnown: { seenAtMs: msOf(row.seenAt) ?? 0, state: row.summary.status, copy: { state: 'whole', upTo: row.seenAt } },
  }));
}

/** "Seen 2 h ago" for a device presence never heard of since this core started: when this device last pulled from it */
function withSeen(statuses: MyDeviceListStatus[], known: LastKnown | undefined): MyDeviceListStatus[] {
  if (!known) return statuses;
  return statuses.map((s) => (s.self || (s.lastSeenMs !== undefined && s.lastSeenMs !== null) ? s : { ...s, lastSeenMs: msOf(known.store.pull(s.device)?.pulledAt) }));
}

/** The revoked devices' part of a view: a status each, and their items from the rows */
function revokedPart<T>(known: LastKnown | undefined, listed: MyDevice[], items: (device: string) => T[]): { devices: MyDeviceListStatus[]; items: T[] } {
  if (!known) return { devices: [], items: [] };
  const seen = new Set(listed.map((d) => d.device));
  const devices: MyDeviceListStatus[] = [];
  const out: T[] = [];
  for (const device of known.revoked) {
    if (seen.has(device.device)) continue;
    seen.add(device.device);
    devices.push({ device: device.device, name: device.name, self: false, status: 'revoked', update: null, error: null, tookMs: null, lastSeenMs: msOf(known.store.pull(device.device)?.pulledAt) });
    out.push(...items(device.device));
  }
  return { devices, items: out };
}

/** `GET /me/devices/chats`: each device's newest chats (its `GET /chats`), newest activity first across devices */
export async function devicesChats(devices: MyDevice[], caller: DeviceCaller, options: ViewOptions & { state?: string; lastKnown?: LastKnown }) {
  const query = new URLSearchParams({ limit: String(options.limit) });
  if (options.state) query.set('state', options.state);
  const known = options.lastKnown;
  // A chat from the rows is idle by construction: only an `idle` filter, or none, can match it
  const stale = known && (options.state === undefined || options.state === 'idle') ? (device: string) => lastKnownChats(known.store, device, (id) => devices.find((d) => d.device === id)?.name ?? known.store.pull(id)?.name ?? id.slice(0, 12)) : undefined;
  const gathered = await gather<MyDeviceChat>(
    devices,
    caller,
    options.timeoutMs ?? VIEW_TIMEOUT_MS,
    async (device, ask) => {
      const body = await ask(`/api/chats?${query.toString()}`, LIST_ANSWER_BYTES);
      return arrayOf(body, 'its chats').filter(isChat).map((chat) => ({ device: device.device, chat }));
    },
    stale,
  );
  const revoked = revokedPart(known, devices, (device) => stale?.(device) ?? []);
  const items = [...gathered.items, ...revoked.items].sort((a, b) => timeOf(b.chat.updatedAt) - timeOf(a.chat.updatedAt));
  return { devices: [...withSeen(gathered.devices, known), ...revoked.devices], items: items.slice(0, options.limit) };
}

/** `GET /me/devices/orchestrations`: each device's orchestrations (its `GET /orchestrations`), newest first */
export async function devicesOrchestrations(devices: MyDevice[], caller: DeviceCaller, options: ViewOptions & { lastKnown?: LastKnown }) {
  const known = options.lastKnown;
  const stale = known ? (device: string) => lastKnownOrchestrations(known.store, device) : undefined;
  const gathered = await gather<MyDeviceOrchestration>(
    devices,
    caller,
    options.timeoutMs ?? VIEW_TIMEOUT_MS,
    async (device, ask) => {
      const body = await ask('/api/orchestrations', LIST_ANSWER_BYTES);
      return arrayOf(body, 'its orchestrations')
        .filter(isOrchestration)
        .map((orchestration) => ({ device: device.device, orchestration }));
    },
    stale,
  );
  const revoked = revokedPart(known, devices, (device) => stale?.(device) ?? []);
  const items = [...gathered.items, ...revoked.items].sort((a, b) => timeOf(b.orchestration.createdAt) - timeOf(a.orchestration.createdAt));
  return { devices: [...withSeen(gathered.devices, known), ...revoked.devices], items: items.slice(0, options.limit) };
}

/**
 * `GET /me/devices/notifications`: what waits for the person on each device, the chats waiting on
 * them (`GET /chats?state=waiting`) with their pending requests (`GET /chats/:id/permissions`), as
 * the web's own list builds its waiting notifications. Oldest request first: it has waited longest.
 */
export async function devicesNotifications(devices: MyDevice[], caller: DeviceCaller, options: ViewOptions) {
  const gathered = await gather<MyDeviceWaiting>(devices, caller, options.timeoutMs ?? VIEW_TIMEOUT_MS, async (device, ask) => {
    const body = await ask(`/api/chats?state=waiting&limit=${String(MAX_WAITING_CHATS)}`, LIST_ANSWER_BYTES);
    const chats = arrayOf(body, 'its waiting chats').filter(isChat);
    return Promise.all(
      chats.map(async (chat) => {
        const requests = arrayOf(await ask(`/api/chats/${encodeURIComponent(chat.id)}/permissions`, REQUESTS_ANSWER_BYTES), 'its requests').filter(isRequest);
        return { device: device.device, chat, requests };
      }),
    );
  });
  const oldest = (item: MyDeviceWaiting): number => Math.min(...item.requests.map((r) => timeOf(r.requestedAt)), Number.MAX_SAFE_INTEGER);
  const items = gathered.items.filter((item) => item.requests.length > 0).sort((a, b) => oldest(a) - oldest(b));
  return { devices: gathered.devices, items: items.slice(0, options.limit) };
}

// ---------- Update all my devices ----------

const isMeta = (value: unknown): value is Pick<ServerMeta, 'version'> => isRecord(value) && typeof value.version === 'string';
const isServerUpdate = (value: unknown): value is ServerUpdateStatus => isRecord(value) && typeof value.state === 'string' && 'unsupportedReason' in value;
const isDesktopUpdate = (value: unknown): value is DesktopUpdateStatus => isRecord(value) && typeof value.state === 'string' && typeof value.restartNeeded === 'boolean';

type Outcome = Omit<MyDeviceUpdate, 'device' | 'name' | 'self'>;

const outcome = (o: Partial<Outcome> & Pick<Outcome, 'outcome'>): Outcome => ({ via: null, version: null, target: null, update: null, code: null, message: null, ...o });

/**
 * One device through its own update routes (docs/servers.md, docs/updates.md): the server bundle
 * first, which carries its work over the restart, and the desktop app's package when the bundle
 * cannot (it needs a newer desktop app, or the server does not update itself) and the package's
 * unit is there. Every step that does not go ahead says why; nothing is refused silently.
 */
async function updateOne(caller: DeviceCaller, device: MyDevice, ownVersion: string, signal: AbortSignal, rules: UpdateRules = {}): Promise<Outcome> {
  const meta = await ask(caller, device, { method: 'GET', path: '/api/meta', signal, maxBytes: STATUS_ANSWER_BYTES });
  const version = isMeta(meta) ? meta.version : null;
  if (version !== null && !device.self && compareVersions(version, ownVersion) > 0) {
    return outcome({ outcome: 'newer', version, message: `${device.name} runs Claudio ${version}, newer than this device's ${ownVersion}` });
  }
  // A target that is not newer than what runs is never applied or downloaded: a scheduled run must not downgrade
  const notNewer = (target: string | null, running: string | null): boolean => rules.noDowngrade === true && target !== null && running !== null && compareVersions(target, running) <= 0;
  const post = async (path: string, body: unknown, via: Outcome['via'], done: Partial<Outcome> & Pick<Outcome, 'outcome'>): Promise<Outcome> => {
    // A dry run reads exactly what a real one reads and answers what the POST would have produced
    if (rules.dryRun === true) return outcome({ via, version, ...done });
    const answer = await caller(device, { method: 'POST', path, body, signal, maxBytes: STATUS_ANSWER_BYTES });
    if (answer.status >= 200 && answer.status < 300) return outcome({ via, version, ...done });
    const refused = refusedBy(answer);
    return outcome({ outcome: 'refused', via, version, code: refused.code, message: refused.message });
  };

  const bundle = await ask(caller, device, { method: 'GET', path: '/api/system/server-update', signal, maxBytes: STATUS_ANSWER_BYTES });
  if (!isServerUpdate(bundle)) throw new DeviceRefused(502, 'forward.bad-answer', 'the device answered its update status with something else');
  let unsupported: { code: string; message: string } | null = null;
  if (bundle.unsupportedReason === null) {
    const target = bundle.target ?? bundle.offer?.version ?? null;
    if (notNewer(target, version ?? bundle.running)) return outcome({ outcome: 'up-to-date', via: 'server-bundle', version: version ?? bundle.running });
    if (bundle.state === 'ready' || bundle.state === 'scheduled') return post('/api/system/server-update/apply', { whenIdle: true }, 'server-bundle', { outcome: 'applying', target, message: 'restarts onto the update once nothing is running' });
    if (bundle.state === 'downloading' || bundle.state === 'verifying' || bundle.state === 'restarting') return outcome({ outcome: 'in-progress', via: 'server-bundle', version, target, message: `its update is ${bundle.state}` });
    if (bundle.offer === null) return outcome({ outcome: 'up-to-date', via: 'server-bundle', version: bundle.running });
    if (bundle.offer.installable) {
      return post('/api/system/server-update/download', { version: bundle.offer.version }, 'server-bundle', { outcome: 'started', target: bundle.offer.version, message: 'downloading; updating again once it is downloaded restarts onto it when nothing is running' });
    }
    unsupported = { code: `update.${bundle.offer.blocked ?? 'unverified'}`, message: `Claudio ${bundle.offer.version} cannot be installed from its server bundle (${bundle.offer.blocked ?? 'unverified'})` };
    // Only the desktop app's package can bring a newer shell
    if (bundle.offer.blocked !== 'needs-shell') return outcome({ outcome: 'unsupported', via: 'server-bundle', version, target: bundle.offer.version, ...unsupported });
  } else {
    unsupported = { code: `update.${bundle.unsupportedReason}`, message: `${device.name} does not update its own server (${bundle.unsupportedReason})` };
  }

  const desktop = await ask(caller, device, { method: 'GET', path: '/api/system/desktop-update', signal, maxBytes: STATUS_ANSWER_BYTES });
  if (!isDesktopUpdate(desktop) || desktop.state === 'unavailable') return outcome({ outcome: 'unsupported', version, ...unsupported });
  if (desktop.state === 'needs-login') return outcome({ outcome: 'refused', via: 'desktop-package', version, code: 'update.needs-login', message: 'the system refused the update unit: the claudio-update group applies at the next sign-in there' });
  if (desktop.state === 'installing') return outcome({ outcome: 'in-progress', via: 'desktop-package', version, message: 'its package update is installing' });
  if (desktop.restartNeeded && notNewer(desktop.installed, version)) return outcome({ outcome: 'up-to-date', via: 'desktop-package', version });
  if (desktop.restartNeeded) return outcome({ outcome: 'restart-needed', via: 'desktop-package', version, target: desktop.installed, message: `Claudio ${desktop.installed} is installed there and starts when the app restarts` });
  return post('/api/system/desktop-update', undefined, 'desktop-package', { outcome: 'started', message: 'its package update started' });
}

/** How an update run differs from the person's own click */
export interface UpdateRules {
  /** Reads everything, posts nothing: each outcome is what the POST would have produced (`GET /me/devices/update`) */
  dryRun?: boolean;
  /** A target equal to or older than the running version leaves the device `up-to-date` (the scheduled run) */
  noDowngrade?: boolean;
}

/** `POST /me/devices/update`: every device that is on, in parallel, each with its own deadline */
export async function updateDevices(devices: MyDevice[], caller: DeviceCaller, options: { version: string; timeoutMs?: number } & UpdateRules): Promise<MyDeviceUpdate[]> {
  return Promise.all(
    devices.map(async (device): Promise<MyDeviceUpdate> => {
      const base = { device: device.device, name: device.name, self: device.self };
      const unreachable = reachability(device);
      if (unreachable?.status === 'off') return { ...base, ...outcome({ outcome: 'off' }) };
      if (unreachable?.status === 'version-mismatch') return { ...base, ...outcome({ outcome: 'version-mismatch', update: unreachable.update, code: 'forward.version-mismatch', message: unreachable.error?.message ?? null }) };
      if (unreachable) return { ...base, ...outcome({ outcome: 'error', code: unreachable.error?.code ?? null, message: unreachable.error?.message ?? null }) };
      try {
        return { ...base, ...(await bounded(options.timeoutMs ?? UPDATE_TIMEOUT_MS, (signal) => updateOne(caller, device, options.version, signal, { dryRun: options.dryRun === true, noDowngrade: options.noDowngrade === true }))) };
      } catch (error) {
        const status = errorStatus(device, error);
        if (status.status === 'off') return { ...base, ...outcome({ outcome: 'off' }) };
        return { ...base, ...outcome({ outcome: status.status === 'version-mismatch' ? 'version-mismatch' : 'error', update: status.update, code: status.error?.code ?? null, message: status.error?.message ?? errorMessage(error) }) };
      }
    }),
  );
}
