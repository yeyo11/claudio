import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { normalizeMessage } from '@claudio/shared';
import { ClaudeBranches } from '../src/providers/claude-code/branches.ts';
import { ClaudeCodeDriver } from '../src/providers/claude-code/driver.ts';
import type { DriverEvent } from '../src/providers/driver.ts';

/*
 * Turns the CLI starts on its own, recorded on Claude Code 2.1.334 with Claudio's flags
 * (docs/plans/cli-tools-audit.md): a one-shot `CronCreate` task firing, and a `Monitor` event. Each
 * fixture is the stream after the turn that scheduled it, trimmed of stream deltas, thinking-token
 * counts, rate-limit events and the init's connector tools.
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

const kinds = (events: DriverEvent[]) => events.map((e) => (e.kind === 'message' ? `message:${e.entry.role}` : e.kind));

test('a turn a session cron fires reaches the driver as init, the reply and its result, with no message of the person', () => {
  const events = replay('cron-fire.jsonl');
  assert.deepEqual(kinds(events), ['init', 'message:assistant', 'result']);
  const reply = events.find((e) => e.kind === 'message');
  assert.ok(reply && reply.kind === 'message');
  assert.equal(reply.mainAgent, true);
});

test('a cron turn is told apart on the stream only by its command_lifecycle wakeup_source, which the driver drops', () => {
  const lines = fixture('cron-fire.jsonl').map((line) => JSON.parse(line) as Record<string, unknown>);
  const started = lines.find((l) => l.type === 'command_lifecycle' && l.state === 'started');
  assert.equal(started?.wakeup_source, 'schedule_wakeup');
  // The documented sign, the result's origin, is absent from a cron turn's result
  const result = lines.find((l) => l.type === 'result');
  assert.equal(result?.origin, undefined);
  assert.equal(result?.user_message_uuid, undefined);
});

test('a Monitor event opens a turn with no user line on the stream; only its result names a task notification as its origin', () => {
  const events = replay('monitor-event.jsonl');
  assert.deepEqual(kinds(events), ['init', 'message:assistant', 'result']);
  const result = fixture('monitor-event.jsonl')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((l) => l.type === 'result');
  assert.deepEqual(result?.origin, { kind: 'task-notification', producer: 'session-task' });
});

test('a ToolSearch result is a list of tool references, which the transcript reads as the names of the tools it loaded', () => {
  // Recorded the same day: every deferred built-in (CronCreate, Monitor, TaskStop…) is loaded this way first
  const entry = normalizeMessage({
    type: 'user',
    uuid: 'u-1',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'tool_reference', tool_name: 'CronCreate' }, { type: 'tool_reference', tool_name: 'CronList' }] }],
    },
    tool_use_result: { matches: ['CronCreate', 'CronList'], query: 'select:CronCreate,CronList' },
  });
  const block = entry?.blocks[0];
  assert.ok(block && block.type === 'tool_result');
  assert.equal(block.content, 'CronCreate\nCronList');
});

test('in the session file the prompt a cron fired is meta, so the transcript leaves it out', () => {
  const [cron] = fixture('scheduled-turns-session.jsonl').map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(cron?.isMeta, true);
  assert.equal(normalizeMessage(cron), null);
});

test('in the session file a Monitor event is a task notification the transcript keeps', () => {
  const [, tick] = fixture('scheduled-turns-session.jsonl').map((line) => JSON.parse(line) as Record<string, unknown>);
  const entry = normalizeMessage(tick);
  assert.ok(entry);
  assert.equal(entry.role, 'user');
  assert.deepEqual(entry.origin, { kind: 'task-notification' });
  const block = entry.blocks[0];
  assert.ok(block && block.type === 'text' && block.text.includes('<event>tick 1</event>'));
});
