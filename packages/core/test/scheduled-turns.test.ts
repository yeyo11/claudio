import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readSystemMessage, scheduleCancelText, type TranscriptEntry } from '@claudio/shared';
import { ChatManager } from '../src/chats.ts';
import { Db } from '../src/db.ts';
import { ClaudeBranches } from '../src/providers/claude-code/branches.ts';
import { scheduleEnv } from '../src/providers/claude-code/args.ts';
import { ClaudeCodeDriver } from '../src/providers/claude-code/driver.ts';
import type { DriverEvent } from '../src/providers/driver.ts';
import { ScheduledFires } from '../src/scheduled-fires.ts';
import { tempConfig } from './helpers.ts';

/*
 * The turns a chat's agent schedules in its CLI process (docs/scheduled-turns.md): read from the
 * documented tool outputs, kept alive for within a limit, said when they fire or are lost, and never
 * offered to a process that ends after one turn. The stream fixture is CLI 2.1.334 recorded with
 * Claudio's flags: a schedule's prompt declared a scheduled run, a one-shot `CronCreate` and a
 * `ScheduleWakeup`, then both firing.
 */

const fixture = (name: string): string[] =>
  readFileSync(fileURLToPath(new URL(`./fixtures/replay/${name}`, import.meta.url)), 'utf8').trim().split('\n');

function replay(name: string): DriverEvent[] {
  const events: DriverEvent[] = [];
  const io = { write: () => {}, end: () => {}, up: () => true };
  const session = new ClaudeCodeDriver('claude').attach(io, (e) => events.push(e), new ClaudeBranches());
  for (const line of fixture(name)) session.readLine(line);
  return events;
}

const messages = (events: DriverEvent[]): TranscriptEntry[] => events.flatMap((e) => (e.kind === 'message' ? [e.entry] : []));

/** When the recorded session scheduled them: both were due at 04:52:00Z */
const RECORDED_AT = Date.parse('2026-12-15T04:50:32Z');
const DUE = 1797310320000;

function recorded(): ScheduledFires {
  const fires = new ScheduledFires(RECORDED_AT);
  const events = replay('scheduled-turns-stream.jsonl');
  // Up to the first turn's result: what the person's prompt scheduled
  const first = events.findIndex((e) => e.kind === 'result');
  for (const entry of messages(events.slice(0, first))) fires.observe(entry, RECORDED_AT);
  return fires;
}

test("a CronCreate job and a loop wakeup are read from the tools' documented outputs on the stream", () => {
  const list = recorded().list(RECORDED_AT);
  assert.deepEqual(
    list.map(({ id, source, prompt, recurring, nextFireAt }) => ({ id, source, prompt, recurring, nextFireAt })),
    [
      { id: 'baea83e3', source: 'cron', prompt: 'Say exactly: cron fired', recurring: false, nextFireAt: new Date(DUE).toISOString() },
      { id: 'wakeup', source: 'wakeup', prompt: 'Say exactly: wakeup fired', recurring: false, nextFireAt: new Date(DUE).toISOString() },
    ],
  );
  assert.equal(list[0]?.cron, '52 5 15 12 *');
});

test('each turn the CLI opens by itself is matched to the fire due then, and the list empties', () => {
  const fires = recorded();
  const firstFire = fires.take(DUE + 1500);
  const secondFire = fires.take(DUE + 2500);
  assert.equal(firstFire?.source, 'cron');
  assert.equal(secondFire?.source, 'wakeup');
  assert.equal(fires.take(DUE + 3000), null, 'nothing is left to explain a third turn');
  assert.equal(fires.size, 0);
});

test('a turn that opens with no fire due is not put down to one scheduled for later', () => {
  const fires = recorded();
  assert.equal(fires.take(DUE - 10 * 60_000), null);
  assert.equal(fires.size, 2);
});

test('the process is kept for a pending fire within the limit, and let go past it', () => {
  const saved = process.env.CLAUDIO_SCHEDULED_KEEP_MS;
  process.env.CLAUDIO_SCHEDULED_KEEP_MS = String(60 * 60_000);
  try {
    const fires = recorded();
    assert.equal(fires.holds(RECORDED_AT + 1000), true, 'due in 90 s: kept');
    // Fired and gone: nothing holds it
    fires.take(DUE);
    fires.take(DUE);
    assert.equal(fires.holds(DUE + 1000), false);

    // A one-shot set after the limit does not hold the process for it
    const late = new ScheduledFires(0);
    late.observe(call('CronCreate', { cron: '0 9 * * *', prompt: 'later', recurring: false }), 0);
    late.observe(result({ id: 'aaaa0001', recurring: false, nextFireAt: 2 * 60 * 60_000 }), 0);
    assert.equal(late.holds(1000), false, 'two hours out with a one-hour limit');
  } finally {
    if (saved === undefined) delete process.env.CLAUDIO_SCHEDULED_KEEP_MS;
    else process.env.CLAUDIO_SCHEDULED_KEEP_MS = saved;
  }
});

test('a recurring job holds the process until the limit counted from the person\'s last message', () => {
  const saved = process.env.CLAUDIO_SCHEDULED_KEEP_MS;
  process.env.CLAUDIO_SCHEDULED_KEEP_MS = String(60 * 60_000);
  try {
    const fires = new ScheduledFires(0);
    fires.observe(call('CronCreate', { cron: '*/5 * * * *', prompt: 'poll the deploy' }), 0);
    fires.observe(result({ id: 'bbbb0001', recurring: true, nextFireAt: 5 * 60_000 }), 0);
    assert.equal(fires.holds(30 * 60_000), true);
    assert.equal(fires.holds(61 * 60_000), false, 'past the limit');
    fires.touch(50 * 60_000);
    assert.equal(fires.holds(61 * 60_000), true, 'the person wrote: another window');
    assert.equal(fires.list(61 * 60_000)[0]?.keptUntil, new Date(110 * 60_000).toISOString());
    // A recurring job stays listed after it fires, at its next match
    assert.equal(fires.take(5 * 60_000 + 1000)?.id, 'bbbb0001');
    assert.equal(fires.size, 1);
  } finally {
    if (saved === undefined) delete process.env.CLAUDIO_SCHEDULED_KEEP_MS;
    else process.env.CLAUDIO_SCHEDULED_KEEP_MS = saved;
  }
});

test('CronDelete, a stopped loop and CronList take what is gone off the list', () => {
  const fires = recorded();
  fires.observe(call('CronDelete', { id: 'baea83e3' }, 'toolu_d'), RECORDED_AT);
  fires.observe(result({ id: 'baea83e3' }, 'toolu_d'), RECORDED_AT);
  fires.observe(call('ScheduleWakeup', { stop: true }, 'toolu_s'), RECORDED_AT);
  fires.observe(result({ scheduledFor: 0, clampedDelaySeconds: 0, wasClamped: false, stopped: true, cancelledWakeups: 1 }, 'toolu_s'), RECORDED_AT);
  assert.equal(fires.size, 0);

  const listed = new ScheduledFires(0);
  listed.observe(call('CronCreate', { cron: '0 9 * * *', prompt: 'gone' }, 'toolu_c'), 0);
  listed.observe(result({ id: 'cccc0001', recurring: true, nextFireAt: 1000 }, 'toolu_c'), 0);
  listed.observe(call('CronList', {}, 'toolu_l'), 0);
  listed.observe(result({ jobs: [{ id: 'dddd0001', cron: '0 10 * * *', humanSchedule: '0 10 * * *', prompt: 'restored', recurring: true, durable: false, nextFireAt: 2000 }] }, 'toolu_l'), 0);
  assert.deepEqual(listed.list(0).map((f) => f.id), ['dddd0001'], 'the list is the CLI\'s whole truth');
});

test('a failed scheduling call schedules nothing', () => {
  const fires = new ScheduledFires(0);
  fires.observe(call('CronCreate', { cron: 'bad', prompt: 'x' }), 0);
  fires.observe({ ...result({ id: 'eeee0001' }), blocks: [{ type: 'tool_result', toolUseId: 'toolu_1', content: 'Invalid cron', isError: true }] }, 0);
  assert.equal(fires.size, 0);
});

test('a process that takes one turn is started without the scheduler, and only a schedule\'s chat is a declared scheduled run', () => {
  assert.equal(scheduleEnv({ oneTurn: true }, {}).CLAUDE_CODE_DISABLE_CRON, '1');
  assert.equal(scheduleEnv({}, {}).CLAUDE_CODE_DISABLE_CRON, undefined);
  assert.equal(scheduleEnv({ hostScheduledRun: true }, {}).CLAUDE_CODE_HOST_SCHEDULED_RUN, '1');
  // Inherited from the server's environment, it would reframe a person's own chat
  assert.equal(scheduleEnv({}, { CLAUDE_CODE_HOST_SCHEDULED_RUN: '1' }).CLAUDE_CODE_HOST_SCHEDULED_RUN, undefined);
  const plan = new ClaudeCodeDriver('claude').launch({ id: 'x', nativeId: null, created: false, forkFrom: null, name: 'x', cwd: '/', permissionMode: 'manual', permissionPrompts: 'none', policy: null, oneTurn: true, hostScheduledRun: true });
  assert.equal(plan.env.CLAUDE_CODE_DISABLE_CRON, '1');
  assert.equal(plan.env.CLAUDE_CODE_HOST_SCHEDULED_RUN, '1');
});

test("a schedule's prompt goes out with the documented scheduled-run origin, and the CLI's replay carries it back", () => {
  const written: string[] = [];
  const session = new ClaudeCodeDriver('claude').attach({ write: (t) => written.push(t), end: () => {}, up: () => true }, () => {}, new ClaudeBranches());
  session.send({ id: 'm1', text: 'check the deploy', attachments: [], scheduledRun: true });
  session.send({ id: 'm2', text: 'and now this', attachments: [] });
  const [first, second] = written.map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(first?.origin, { kind: 'task-notification', subkind: 'scheduled-trigger', fireReason: 'scheduled' });
  assert.equal(second?.origin, undefined);
  // Recorded: the replay and the session file keep the prompt as plain text, so the transcript still shows it
  const replayed = fixture('scheduled-turns-stream.jsonl').map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.type === 'user' && l.isReplay === true);
  assert.equal((replayed?.origin as { subkind?: string } | undefined)?.subkind, 'scheduled-trigger');
});

test('the request to cancel reads back as the person\'s, naming the tool the agent must call', () => {
  const text = scheduleCancelText({ id: 'baea83e3', source: 'cron', prompt: 'Say exactly: cron fired' });
  assert.match(text, /CronDelete with id `baea83e3`/);
  assert.equal(readSystemMessage(text)?.kind, 'schedule-cancel');
  assert.equal(readSystemMessage(text)?.source, 'person');
  assert.match(scheduleCancelText({ id: 'wakeup', source: 'wakeup', prompt: '/loop x' }), /ScheduleWakeup with `stop: true`/);
});

// ---------- the chat, over the queueing fake ----------

const FAKE_QUEUE = fileURLToPath(new URL('./fixtures/fake-claude-queue.mjs', import.meta.url));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(read: () => T | undefined | null | false, what: string, ms = 8000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await pause(20);
  }
}

function rig(env: Record<string, string>) {
  const config = tempConfig();
  const scratch = mkdtempSync(join(tmpdir(), 'claudio-scheduled-'));
  const log = join(scratch, 'queue.jsonl');
  const vars = { FAKE_QUEUE_LOG: log, ...env };
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  const db = new Db(config);
  const chats = new ChatManager(config, db, [new ClaudeCodeDriver(FAKE_QUEUE)]);
  const ops = (): Array<Record<string, unknown>> => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []);
  const close = async () => {
    chats.stopAll();
    await pause(150);
    db.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(scratch, { recursive: true, force: true });
    rmSync(join(config.dataDir, '..'), { recursive: true, force: true });
  };
  return { chats, ops, close };
}

test('an idle chat outlives its idle timeout for a job its agent scheduled, which fires and is written down', async () => {
  const r = rig({ CLAUDIO_IDLE_TIMEOUT_MS: '150' });
  try {
    const chat = r.chats.start({ prompt: 'CRON 1200' });
    await until(() => r.chats.get(chat.id)?.scheduled?.length === 1, 'the job to be listed');
    assert.equal(r.chats.get(chat.id)?.scheduled?.[0]?.id, 'c0ffee01');
    await until(() => r.chats.scheduleEvents(chat.id).length === 1, 'the fire to be written down', 4000);
    const [event] = r.chats.scheduleEvents(chat.id);
    assert.equal(event?.kind, 'fired');
    assert.equal(event?.prompt, 'Say exactly: cron fired');
    assert.ok(r.chats.events(chat.id).some((e) => e.kind === 'notice' && (e.data as { reason?: string } | undefined)?.reason === 'schedule'), 'the page hears it as it happens');
    // Nothing left to keep it for: the idle timeout applies again
    await until(() => r.chats.activeCount() === 0, 'the idle end after the fire', 3000);
  } finally {
    await r.close();
  }
});

test('past the keep-alive limit the process ends, and what it held is said to be dropped', async () => {
  const r = rig({ CLAUDIO_IDLE_TIMEOUT_MS: '150', CLAUDIO_SCHEDULED_KEEP_MS: '300' });
  try {
    const chat = r.chats.start({ prompt: 'CRON 60000' });
    await until(() => r.chats.activeCount() === 0, 'the process to end at the limit', 4000);
    const events = await until(() => (r.chats.scheduleEvents(chat.id).length ? r.chats.scheduleEvents(chat.id) : null), 'the drop to be written down');
    assert.deepEqual(events.map((e) => [e.kind, e.jobId]), [['dropped', 'c0ffee01']]);
    assert.equal(r.ops().some((o) => o.op === 'cron-fired'), false);
  } finally {
    await r.close();
  }
});

test("a one-turn chat's process has no scheduler, and a schedule's chat runs as a declared scheduled run", async () => {
  const r = rig({ FAKE_QUEUE_LOG_IDS: '1' });
  try {
    r.chats.start({ prompt: 'one turn', keepAlive: false });
    await until(() => r.ops().some((o) => o.op === 'turn'), 'the turn');
    assert.equal(r.ops().find((o) => o.op === 'env')?.disableCron, '1');
  } finally {
    await r.close();
  }
  const s = rig({ FAKE_QUEUE_LOG_IDS: '1' });
  try {
    s.chats.start({ prompt: 'from a schedule', purpose: 'schedule' });
    await until(() => s.ops().some((o) => o.op === 'origin'), 'the declared run');
    const env = s.ops().find((o) => o.op === 'env');
    assert.equal(env?.hostScheduledRun, '1');
    assert.equal(env?.disableCron, null);
    assert.deepEqual(s.ops().find((o) => o.op === 'origin')?.origin, { kind: 'task-notification', subkind: 'scheduled-trigger', fireReason: 'scheduled' });
  } finally {
    await s.close();
  }
});

/** A lead's call and the result the CLI hands back for it, as the stream's entries */
function call(name: string, input: Record<string, unknown>, id = 'toolu_1'): TranscriptEntry {
  return { uuid: `a-${id}`, role: 'assistant', timestamp: null, model: null, isSidechain: false, parentToolUseId: null, blocks: [{ type: 'tool_use', id, name, input }] };
}

function result(value: Record<string, unknown>, id = 'toolu_1'): TranscriptEntry {
  return { uuid: `u-${id}`, role: 'user', timestamp: null, model: null, isSidechain: false, parentToolUseId: null, blocks: [{ type: 'tool_result', toolUseId: id, content: '', isError: false, detail: { kind: 'data', value } }] };
}
