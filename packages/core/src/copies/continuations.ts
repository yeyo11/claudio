import type { ChatContinuedOn, DeviceContinuation, MyDevice } from '@claudio/shared';
import { isRecord } from '@claudio/shared';
import { readJsonAnswer } from '../mesh/device-views.ts';
import { retryWhenLost } from '../mesh/forward.ts';
import type { CopiesContext } from './index.ts';
import { PULL_EVERY_MS, PULL_EVERY_RELAY_MS } from './puller.ts';
import type { DeviceContinuationRow } from './store.ts';

/*
 * What my other devices continued (docs/plans/chats-across-devices.md, D8, "The origin comes back"):
 * each round this device pulls `GET /device-copies/continuations` from every other one, whatever its
 * `keep` setting and whatever the auth mode, so an origin that comes back learns which of its chats
 * went on elsewhere, and does not continue by itself a turn its shutdown cut that another device
 * already took. A row always takes its `by_device` from the device that answered, never from the body.
 */

/** One device's answer: ids and times, a few thousand rows at most */
const ANSWER_BYTES = 1024 * 1024;
/** How long one device has to answer */
const ANSWER_TIMEOUT_MS = 5_000;
/** Rows kept of one device's answer */
const ROWS_MAX = 5_000;
/** How long what `of` and `held` read stays in memory: every chat list asks once per chat */
const MEMO_MS = 2_000;
/** The longest a restart waits for the other devices: one that is off never answers */
const FIRST_WAIT_MS = 10_000;
const FIRST_RETRY_MS = 250;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DEVICE = /^[0-9a-f]{64}$/;

/** A device that can be asked now: on, serving, in the API range, and not this one */
const reachable = (device: MyDevice): boolean => !device.self && device.online && device.serves && device.fit !== 'device-too-old' && device.fit !== 'this-too-old';

/**
 * One device's answer, held to its shape: anything else in it is dropped, never trusted. A time is
 * never later than `nowMs`: one in 9999 would read as continued in the future and sort after every other.
 */
export function continuationsOf(body: unknown, nowMs: number = Date.now()): Array<Omit<DeviceContinuation, 'byDevice'>> {
  if (!Array.isArray(body)) throw new Error('the answer is not a list');
  const out: Array<Omit<DeviceContinuation, 'byDevice'>> = [];
  for (const item of body) {
    if (out.length >= ROWS_MAX) break;
    if (!isRecord(item)) continue;
    const { chatId, sourceDevice, sourceChat, at } = item;
    if (typeof chatId !== 'string' || !UUID.test(chatId)) continue;
    if (typeof sourceDevice !== 'string' || !DEVICE.test(sourceDevice)) continue;
    if (typeof sourceChat !== 'string' || !UUID.test(sourceChat)) continue;
    if (typeof at !== 'string' || at.length > 40 || !Number.isFinite(Date.parse(at))) continue;
    out.push({ chatId, sourceDevice, sourceChat, at: new Date(Math.min(Math.max(Date.parse(at), 0), nowMs)).toISOString() });
  }
  return out;
}

export class Continuations {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  /** What a restart waits for, once per process */
  private first: Promise<void> | null = null;
  /** When each device was last asked: one reached through a relay is asked every five minutes */
  private readonly askedAt = new Map<string, number>();
  /** Names of the devices last listed, for a continuation whose device was never pulled */
  private readonly names = new Map<string, string>();
  /** In-flight requests, ended by `stop` */
  private readonly aborts = new Set<AbortController>();
  /** The person's other devices as last listed; null until the mesh said */
  private others: string[] | null = null;
  /** Those that answered since this process started */
  private readonly answered = new Set<string>();
  private stopped = false;
  private memo: { at: number; self: string; bySource: Map<string, DeviceContinuationRow[]> } | null = null;

  constructor(protected readonly ctx: CopiesContext) {}

  /** Arms the rounds; called once the API is up */
  start(): void {
    if (this.timer) return;
    const tick = (): void => {
      void this.round().finally(() => {
        if (!this.timer) return;
        this.timer = setTimeout(tick, PULL_EVERY_MS);
        this.timer.unref();
      });
    };
    this.timer = setTimeout(tick, 0);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const abort of this.aborts) abort.abort();
    this.aborts.clear();
  }

  /**
   * What a restart waits for before it continues the turns it cut: an answer from every other device
   * of the person's, or `FIRST_WAIT_MS`. As the server starts, the mesh daemon has not said who this
   * device is and no other device is connected yet, so one round then would ask nobody and a turn that
   * went on elsewhere would be done twice. Null when there is nobody to wait for (never enrolled, as
   * far as the daemon or the rows say): the restart goes on at once, as it did before copies existed.
   */
  firstRound(): Promise<void> | null {
    if (this.ctx.mesh.status.identity?.state !== 'enrolled' && this.ctx.store.pulls().length === 0) return null;
    this.first ??= this.allAnswered();
    return this.first;
  }

  private async allAnswered(): Promise<void> {
    const until = Date.now() + FIRST_WAIT_MS;
    for (;;) {
      await this.round();
      if (this.others?.every((device) => this.answered.has(device)) || Date.now() >= until || this.stopped) return;
      await new Promise((resolve) => setTimeout(resolve, FIRST_RETRY_MS));
    }
  }

  /** One round with every device due now; one in flight is shared. Never rejects */
  round(): Promise<void> {
    this.running ??= this.pullAll().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** A chat of this device that another device continued: a cut turn of it is offered, not resumed */
  held(chatId: string): boolean {
    return this.rowsOf(chatId).length > 0;
  }

  /** Where my other devices continued one of this device's chats, oldest first (`ChatSummary.continuedOn`) */
  of(chatId: string): ChatContinuedOn[] {
    return this.rowsOf(chatId).map((row) => ({ device: row.byDevice, name: this.nameOf(row.byDevice), chatId: row.chatId, at: row.at }));
  }

  // ---------- inside ----------

  private now(): number {
    return (this.ctx.now ?? Date.now)();
  }

  private nameOf(device: string): string {
    return this.names.get(device) ?? this.ctx.store.pull(device)?.name ?? device.slice(0, 12);
  }

  /** The continuations elsewhere of one of this device's chats, from a map read at most every two seconds */
  private rowsOf(chatId: string): DeviceContinuationRow[] {
    const self = this.ctx.self();
    if (!self) return [];
    const now = this.now();
    if (!this.memo || this.memo.self !== self || now - this.memo.at > MEMO_MS) {
      const bySource = new Map<string, DeviceContinuationRow[]>();
      for (const row of this.ctx.store.continuations({ sourceDevice: self, state: 'started' })) {
        if (row.byDevice === self) continue;
        const list = bySource.get(row.sourceChat) ?? [];
        list.push(row);
        bySource.set(row.sourceChat, list);
      }
      this.memo = { at: now, self, bySource };
    }
    return this.memo.bySource.get(chatId) ?? [];
  }

  private async pullAll(): Promise<void> {
    if (!this.ctx.self()) return;
    let devices: MyDevice[];
    try {
      devices = await this.ctx.mesh.myDevices();
    } catch {
      // The mesh is not running or this device is not enrolled: nobody to ask
      return;
    }
    for (const device of devices) this.names.set(device.device, device.name);
    this.others = devices.filter((device) => !device.self).map((device) => device.device);
    const now = this.now();
    await Promise.all(
      devices.filter(reachable).map(async (device) => {
        const every = device.via === 'relay' ? PULL_EVERY_RELAY_MS : PULL_EVERY_MS;
        const last = this.askedAt.get(device.device);
        // A round asked for at once (the restart's) still asks a relayed device it asked a moment ago only once
        if (last !== undefined && now - last < every - 1_000) return;
        this.askedAt.set(device.device, now);
        try {
          const rows = await this.ask(device.device);
          this.ctx.store.replaceContinuationsBy(device.device, rows.map((row) => ({ ...row, byDevice: device.device })));
          this.memo = null;
          this.answered.add(device.device);
        } catch (error) {
          // Asked again at the next round, not five minutes later: a device that just woke may fail once
          this.askedAt.delete(device.device);
          this.ctx.log(`copies: the continuations of ${device.name} could not be read: ${error instanceof Error ? error.message : String(error)}`);
        }
      }),
    );
  }

  private async ask(device: string): Promise<Array<Omit<DeviceContinuation, 'byDevice'>>> {
    const abort = new AbortController();
    this.aborts.add(abort);
    const timer = setTimeout(() => abort.abort(), ANSWER_TIMEOUT_MS);
    timer.unref();
    try {
      // A connection lost on the way, before the head or inside the body, is asked once more
      const { res, read } = await retryWhenLost({ method: 'GET', signal: abort.signal }, async () => {
        const res = await this.ctx.mesh.forwardClient().request(device, { method: 'GET', path: '/api/device-copies/continuations', headers: { accept: 'application/json' }, signal: abort.signal, retry: false });
        return { res, read: await readJsonAnswer(res.body, ANSWER_BYTES, abort.signal) };
      });
      // A device too old to have copies continued nothing
      if (res.status === 404) return [];
      if (res.status !== 200) throw new Error(`it answered ${String(res.status)}`);
      return continuationsOf(read.body, this.now());
    } finally {
      clearTimeout(timer);
      this.aborts.delete(abort);
    }
  }
}
