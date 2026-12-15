import assert from 'node:assert/strict';
import test from 'node:test';
import { readSystemMessage, scheduleCancelText, type ChatDetail, type ChatScheduleEvent, type RunEvent, type TranscriptEntry } from '@claudio/shared';
import { systemLabelKey, systemWords } from '../src/lib/agent-messages';
import { readNotices } from '../src/lib/chat-notice';
import { transcriptRows } from '../src/lib/chat-steps';
import { withRelays } from '../src/lib/relay-rows';
import { scheduleEventOf, withScheduleEvent } from '../src/lib/schedule-rows';
import { toolHint } from '../src/lib/tool-lens';

// Why a turn started when nobody wrote (docs/scheduled-turns.md): a fired or dropped scheduled turn
// and a Monitor's event each become a row of the transcript, live and on a reload.

const fired: ChatScheduleEvent = { id: 'e1', at: '2026-12-15T10:03:00.000Z', kind: 'fired', source: 'cron', jobId: 'baea83e3', prompt: 'check the deploy', recurring: true };

const entry = (uuid: string, timestamp: string, role: TranscriptEntry['role'] = 'user'): TranscriptEntry => ({
  uuid,
  role,
  timestamp,
  model: null,
  isSidechain: false,
  parentToolUseId: null,
  blocks: [{ type: 'text', text: uuid }],
});

test('a live schedule notice is read back as its record, and any other notice is not', () => {
  const notice = { kind: 'notice', seq: 3, ts: fired.at, text: 'Scheduled task fired: check the deploy', data: { reason: 'schedule', event: fired } } as unknown as RunEvent;
  assert.deepEqual(scheduleEventOf(notice), fired);
  assert.equal(scheduleEventOf({ ...notice, data: { reason: 'no-room' } } as unknown as RunEvent), null);
  assert.equal(scheduleEventOf({ ...notice, data: { reason: 'schedule', event: { ...fired, kind: 'other' } } } as unknown as RunEvent), null);
});

test('a replayed notice adds the fired turn to the page once', () => {
  const page = { chat: {}, transcript: [] } as unknown as ChatDetail;
  const once = withScheduleEvent(page, fired);
  assert.deepEqual(once.scheduleEvents, [fired]);
  assert.equal(withScheduleEvent(once, fired), once);
});

test('a fired turn is a row before the answer it started', () => {
  const rows = transcriptRows([entry('u1', '2026-12-15T10:00:00.000Z'), entry('a1', '2026-12-15T10:01:00.000Z', 'assistant'), entry('a2', '2026-12-15T10:03:05.000Z', 'assistant')]);
  const listed = withRelays(rows, undefined, [fired]);
  const at = listed.findIndex((row) => row.kind === 'schedule');
  assert.ok(at > 0);
  assert.equal(listed[at]?.key, 'schedule-e1');
  // One older than the rows held belongs to a page not loaded yet
  assert.equal(withRelays(rows, undefined, [{ ...fired, at: '2026-12-15T09:00:00.000Z' }]), rows);
});

test("a Monitor's event reads as the event that started the turn, not as a background task", () => {
  const raw =
    '<task-notification>\n<task-id>bmxigqps7</task-id>\n<summary>Monitor event: "Tick counter every 15s"</summary>\n<event>tick 1</event>\nIf this event is something the user would act on now, send a PushNotification.\n</task-notification>';
  const [notice] = readNotices(raw).notices;
  assert.equal(notice?.kind, 'monitor');
  assert.equal(notice?.detail, 'tick 1');
  assert.equal(notice?.body, '"Tick counter every 15s"');
  const [task] = readNotices('<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>').notices;
  assert.equal(task?.kind, 'task');
});

test('the request to cancel a scheduled turn is the person\'s row, worded by its prompt', () => {
  const text = scheduleCancelText({ id: 'baea83e3', source: 'cron', prompt: 'check the deploy' });
  const message = readSystemMessage(text);
  assert.equal(systemLabelKey(message), 'system.scheduleCancel');
  assert.equal(systemWords(message, text), 'check the deploy');
});

test('a scheduling call is named by the prompt it will run', () => {
  const fallback = () => 'raw';
  assert.deepEqual(toolHint('CronCreate', { cron: '*/5 * * * *', prompt: 'check the deploy' }, null, fallback), { text: 'check the deploy', label: true });
  assert.deepEqual(toolHint('ScheduleWakeup', { delaySeconds: 60, reason: 'waiting for CI', prompt: '/loop x' }, null, fallback), { text: 'waiting for CI', label: true });
  assert.deepEqual(toolHint('ScheduleWakeup', { stop: true }, null, fallback), { text: 'raw' });
});
