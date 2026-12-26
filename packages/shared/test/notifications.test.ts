import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { displayTitle, englishNotificationText, interrupts, KINDS, LEVELS, notificationsFor, settlesWaiting, waitingDrafts, type ClaudioEvent, type NotificationDraft } from '../src/index.ts';

/*
 * The mapping the web's toasts and the server's push sender share. The web covers it through its
 * own store; these tests hold it from the server's side, where there is no browser and no
 * translation: one representative event of each of the eight kinds, and the English the sender
 * puts on a lock screen.
 */

let nextId = 1;
const AT = '2026-01-01T12:00:00Z';
const base = (title: string) => ({ id: nextId++, at: AT, title });
const run = { runId: 'run1', runName: 'fix the build', sessionId: null, orchestrationId: null, internal: false };

const only = (drafts: NotificationDraft[]): NotificationDraft => {
  assert.equal(drafts.length, 1);
  const [draft] = drafts;
  assert.ok(draft);
  return draft;
};

const waiting = (permissionId = 'p1', reason: 'permission' | 'question' | 'plan' = 'permission'): ClaudioEvent => ({
  type: 'run.waiting',
  ...base('fix the build needs your approval to use Bash'),
  ...run,
  reason,
  permissionId,
  toolName: 'Bash',
});

test('a chat waiting for a person is the news worth waking someone for', () => {
  const draft = only(notificationsFor(waiting()));
  assert.equal(draft.kind, 'waiting');
  assert.equal(draft.priority, 'high');
  assert.equal(draft.key, 'wait:run1:p1');
  // The push notification has to open the very prompt, not just the chat
  assert.equal(draft.href, '/chats/run1?prompt=p1');
  assert.equal(draft.title, 'fix the build needs your approval to use Bash');
  assert.equal(draft.body, 'Approve or deny Bash to let it continue.');
  assert.equal(draft.permissionId, 'p1');
  // A question or a plan cannot be answered with two buttons
  assert.equal(only(notificationsFor(waiting('q', 'question'))).body, 'It is waiting for your answer.');
  assert.equal(only(notificationsFor(waiting('pl', 'plan'))).permissionId, null);
  // Housekeeping runs never wait for a person
  assert.deepEqual(notificationsFor({ ...(waiting() as Extract<ClaudioEvent, { type: 'run.waiting' }>), internal: true }), []);
});

test('a run that ended says how it went, and one the person stopped is not news', () => {
  const ended = (status: 'completed' | 'failed' | 'stopped', extra: Partial<Extract<ClaudioEvent, { type: 'run.ended' }>> = {}): ClaudioEvent => ({
    type: 'run.ended',
    ...base(`fix the build ${status}`),
    ...run,
    status,
    error: status === 'failed' ? 'boom' : null,
    turns: 3,
    costUsd: 0.1,
    ...extra,
  });
  const done = only(notificationsFor(ended('completed')));
  assert.equal(done.kind, 'run');
  assert.equal(done.tone, 'ok');
  assert.equal(done.body, '3 turns');
  assert.equal(done.href, '/chats/run1');
  assert.equal(only(notificationsFor(ended('completed', { turns: 1 }))).body, '1 turn');
  assert.equal(only(notificationsFor(ended('failed'))).body, 'boom');
  assert.equal(only(notificationsFor(ended('failed', { error: null }))).body, 'It ended with an error.');
  assert.deepEqual(notificationsFor(ended('stopped')), []);
  // A worker reports through its orchestration, not one by one
  assert.deepEqual(notificationsFor(ended('completed', { orchestrationId: 'o1' })), []);
});

test('an orchestration tells its own ending, whichever way it went', () => {
  const done = (status: 'completed' | 'failed', previousStatus: 'running' | null): ClaudioEvent => ({
    type: 'orchestration.updated',
    ...base('o'),
    orchestrationId: 'o1',
    orchestrationName: 'refactor',
    status,
    previousStatus,
    integrationStatus: null,
    costUsd: 1,
  });
  const finished = only(notificationsFor(done('completed', 'running')));
  assert.equal(finished.kind, 'orchestration');
  assert.equal(finished.title, 'Orchestration refactor finished');
  assert.equal(finished.body, 'Every task completed.');
  assert.equal(finished.href, '/orchestration/o1');
  const failed = only(notificationsFor(done('failed', 'running')));
  assert.equal(failed.tone, 'bad');
  assert.equal(failed.title, 'Orchestration refactor failed');
  assert.equal(failed.body, 'A task failed and the graph stopped.');
  // Nothing changed is not an ending
  assert.deepEqual(notificationsFor(done('completed', null)), []);
});

test('a conflict counts the files it is about', () => {
  const conflict = (paths: string[], resolving = false): ClaudioEvent => ({
    type: 'orchestration.conflict',
    ...base('Merge conflict in refactor'),
    orchestrationId: 'o1',
    orchestrationName: 'refactor',
    integrationStatus: 'conflicted',
    branch: 'claudio/o1',
    paths,
    resolving,
  });
  const two = only(notificationsFor(conflict(['a.ts', 'b.ts'])));
  assert.equal(two.kind, 'conflict');
  assert.equal(two.body, '2 files in claudio/o1 need your attention.');
  assert.equal(only(notificationsFor(conflict(['a.ts']))).body, '1 file in claudio/o1 need your attention.');
  assert.equal(only(notificationsFor(conflict(['a.ts', 'b.ts'], true))).body, '2 files in claudio/o1.');
});

test('a rate limit and the account it moved to are one kind', () => {
  const limited: ClaudioEvent = { type: 'run.rateLimited', ...base('limited'), ...run };
  const draft = only(notificationsFor(limited));
  assert.equal(draft.kind, 'limit');
  assert.equal(draft.title, 'fix the build hit a rate limit');
  assert.equal(draft.body, 'The turn stopped because the account ran out of quota.');
});

test("an agent's PushNotification reaches the person at the default level, with its own words and a link to the chat", () => {
  const asked: ClaudioEvent = { type: 'run.notification', ...base('fix the build: The deploy is red'), ...run, toolUseId: 'toolu_1', message: 'The deploy is red' };
  const draft = only(notificationsFor(asked));
  assert.equal(draft.kind, 'run');
  assert.equal(draft.title, 'fix the build');
  assert.equal(draft.body, 'The deploy is red');
  assert.equal(draft.href, '/chats/run1');
  assert.equal(draft.key, 'agent-notification:run1:toolu_1');
  assert.ok(interrupts(draft, 'important'), 'the agent asks for the person, which the default level lets through');
  assert.deepEqual(notificationsFor({ ...(asked as Extract<ClaudioEvent, { type: 'run.notification' }>), internal: true }), []);
});

test('a wait for a reset is limit news', () => {
  const waiting = (resetsAt: string | null): ClaudioEvent => ({ type: 'run.limitWaiting', ...base("fix the build waits for Claude Code's limit to reset"), ...run, provider: 'claude-code', resetsAt });
  assert.equal(only(notificationsFor(waiting('2026-01-01T17:30:00Z'))).body, 'It goes on when the limit resets, at 2026-01-01 17:30 UTC.');
  assert.equal(only(notificationsFor(waiting(null))).body, 'It goes on when the limit resets; no reset time is known.');
  assert.deepEqual(notificationsFor({ ...(waiting(null) as Extract<ClaudioEvent, { type: 'run.limitWaiting' }>), internal: true }), []);
  // A client with its own words says them, and one without falls back to the English
  const spanish = { ...englishNotificationText, limitWaitingBody: () => 'Continúa al reiniciarse el límite.' };
  assert.equal(only(notificationsFor(waiting(null), spanish)).body, 'Continúa al reiniciarse el límite.');
});

test('finished work inside a chat stays low unless it failed, and opens the panel that shows it', () => {
  const task = (status: string): ClaudioEvent => ({
    type: 'task.ended',
    ...base('npm test'),
    runId: 'run1',
    runName: 'fix the build',
    sessionId: 's1',
    taskId: 't1',
    taskType: 'bash',
    description: 'npm test',
    status,
    summary: null,
    fromSubagent: true,
  });
  const done = only(notificationsFor(task('completed')));
  assert.equal(done.kind, 'activity');
  assert.equal(done.priority, 'low');
  assert.equal(done.body, 'Started by a subagent.');
  assert.equal(done.href, '/chats/s1?detail=task%3As1%3At1');
  assert.equal(only(notificationsFor(task('failed'))).priority, 'normal');
});

test('a chat that looks stuck carries the reason the server wrote, and a recovery is not news', () => {
  const health = (level: 'ok' | 'warn' | 'bad'): ClaudioEvent => ({
    type: 'health.changed',
    ...base('fix the build: `pnpm e2e` has been running for 5 min'),
    ...run,
    taskId: null,
    taskName: null,
    level,
    previousLevel: 'ok',
    reason: '`pnpm e2e` has been running for 5 min.',
    reasonCode: 'health.hungCommand.usual',
    signals: ['hung-command'],
  });
  const stuck = only(notificationsFor(health('warn')));
  assert.equal(stuck.kind, 'health');
  assert.equal(stuck.priority, 'normal');
  // With no translations of its own, a sender says the sentence the server already wrote
  assert.equal(stuck.body, '`pnpm e2e` has been running for 5 min.');
  assert.equal(stuck.key, 'health:run1:hung-command');
  assert.equal(only(notificationsFor(health('bad'))).priority, 'high');
  assert.deepEqual(notificationsFor(health('ok')), []);
});

test('every kind the preferences list can be produced by some event', () => {
  const events: ClaudioEvent[] = [
    waiting(),
    { type: 'mesh.message', ...base('m'), projectId: 'p1', meshProject: 'mp', direction: 'in', messageId: 'id-1', from: { person: 'a'.repeat(64), name: 'Ana' }, agent: null, excerpt: 'Can you look?' },
    { type: 'run.ended', ...base('done'), ...run, status: 'completed', error: null, turns: 1, costUsd: 0 },
    { type: 'orchestration.updated', ...base('o'), orchestrationId: 'o1', orchestrationName: 'refactor', status: 'completed', previousStatus: 'running', integrationStatus: null, costUsd: 0 },
    { type: 'orchestration.conflict', ...base('c'), orchestrationId: 'o1', orchestrationName: 'refactor', integrationStatus: 'conflicted', branch: 'b', paths: ['a.ts'], resolving: false },
    { type: 'run.rateLimited', ...base('limited'), ...run },
    { type: 'subagent.ended', ...base('sub'), ...run, sessionId: 's9', toolUseId: 'tu1', agentId: 'a1', subagentType: 'Explore', description: 'find things', status: 'completed' },
    { type: 'health.changed', ...base('stuck'), ...run, taskId: null, taskName: null, level: 'bad', previousLevel: 'ok', reason: 'Stuck.', signals: ['loop'] },
  ];
  assert.deepEqual(events.flatMap((event) => notificationsFor(event)).map((draft) => draft.kind), KINDS);
});

test('the mapping is the same news for a prompt heard live and one found on a reload', () => {
  const chat = { id: 'run1', title: 'fix the build', firstPrompt: null, orchestration: null };
  const live = only(notificationsFor(waiting('p1')));
  const [seeded] = waitingDrafts(chat, [{ id: 'p1', runId: 'run1', toolName: 'Bash', toolUseId: 'tu1', input: {}, requestedAt: AT }]);
  assert.ok(seeded);
  assert.equal(seeded.key, live.key);
  assert.equal(seeded.href, live.href);
  assert.equal(seeded.title, live.title);
  assert.equal(seeded.permissionId, 'p1');
});

test('answering or ending settles what was waiting, and nothing else does', () => {
  const resolved: ClaudioEvent = { type: 'permission.resolved', ...base('resolved'), ...run, permissionId: 'p1', toolName: 'Bash', outcome: 'allow' };
  const open = only(notificationsFor(waiting('p1')));
  const other = only(notificationsFor(waiting('p2')));
  const matches = settlesWaiting(resolved);
  assert.ok(matches);
  assert.equal(matches(open), true);
  assert.equal(matches(other), false);

  const ended = settlesWaiting({ type: 'run.removed', ...base('removed'), runId: 'run1' });
  assert.ok(ended);
  assert.equal(ended(open), true);
  assert.equal(settlesWaiting(waiting()), null);
});

test('nothing in the mapping reaches for a browser: the sender runs it in Node', () => {
  for (const file of ['notifications.ts', 'detail.ts']) {
    // Comments go first: they are free to talk about a dedupe window or the browser's own bookkeeping
    const code = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    assert.equal(code.match(/\b(window|document|localStorage|sessionStorage|navigator)\b/)?.[0], undefined, `${file} reaches for the browser`);
  }
});

test('the level decides what interrupts, from everything down to nothing, and background activity never does', () => {
  const n = (kind: NotificationDraft['kind'], priority: NotificationDraft['priority'], tone: NotificationDraft['tone']) => ({ kind, priority, tone });
  const waiting = n('waiting', 'high', 'warn');
  const failed = n('run', 'normal', 'bad');
  const orchestrationDone = n('orchestration', 'normal', 'ok');
  const conflict = n('conflict', 'normal', 'warn');
  const turnDone = n('run', 'normal', 'ok');
  const rotated = n('limit', 'normal', 'info');
  const subagentDone = n('activity', 'low', 'ok');
  const all = [waiting, failed, orchestrationDone, conflict, turnDone, rotated, subagentDone];
  const passing = (level: (typeof LEVELS)[number]) => all.filter((x) => interrupts(x, level));

  assert.deepEqual(passing('all'), [waiting, failed, orchestrationDone, conflict, turnDone, rotated]);
  assert.deepEqual(passing('important'), [waiting, failed, orchestrationDone, conflict]);
  assert.deepEqual(passing('urgent'), [waiting]);
  assert.deepEqual(passing('silent'), []);
});

test('a chat named by Claudio is told by its first prompt, a name someone chose is kept', () => {
  const request = { id: 'p1', runId: 'b1c2d3e4-0000', toolName: 'Bash', toolUseId: 'tu1', input: {}, requestedAt: AT };
  const generated = { id: 'b1c2d3e4-0000', title: 'harbor-api-b1c2d3', firstPrompt: 'Fix the flaky login test\nand more', orchestration: null };
  const title = waitingDrafts(generated, [request])[0]?.title ?? '';
  assert.ok(title.includes('Fix the flaky login test'), title);
  assert.ok(!title.includes('harbor-api-b1c2d3'), title);
  assert.equal(displayTitle({ ...generated, title: 'Release checklist' }), 'Release checklist');
  assert.equal(displayTitle({ ...generated, firstPrompt: null }), 'harbor-api-b1c2d3');
});

test('a setting or the tunnel changing refreshes the page but never wakes anyone', () => {
  // A tunnel's address is a way into the machine: it has no place on a lock screen or in a push
  // service Claudio does not run, and a setting someone just changed is not news to them
  const settings: ClaudioEvent = {
    ...base('Settings changed'),
    type: 'settings.changed',
    settings: {
      allowedHosts: [],
      maxConcurrentRuns: 8,
      defaultPermissionMode: 'acceptEdits',
      setupSeen: false,
      dailySpendCapUsd: null,
      evalsPhase2: false,
      openaiToolCallTimeoutMinutes: 10, telemetry: 'errors', telemetryNoticeSeen: false,
      sources: { allowedHosts: 'default', maxConcurrentRuns: 'env', defaultPermissionMode: 'file', setupSeen: 'default', dailySpendCapUsd: 'default', evalsPhase2: 'default', openaiToolCallTimeoutMinutes: 'default', telemetry: 'default', telemetryNoticeSeen: 'default' },
      allowedHostLayers: { env: [], file: [], runtime: [] },
    },
  };
  const tunnel: ClaudioEvent = {
    ...base('Tunnel active'),
    type: 'tunnel.changed',
    tunnel: {
      state: 'active',
      url: 'https://claudio-test.tail0000.ts.net:8443',
      since: AT,
      reason: null,
      checking: false,
      enabled: true,
      managed: false,
      tailscale: { state: 'ready', version: '1.102.4', host: 'claudio-test.tail0000.ts.net', reason: null },
      port: 8443,
      portSource: 'default',
      portTaken: null,
      settings: { startWithClaudio: false, port: 8443 },
    },
  };
  assert.deepEqual(notificationsFor(settings), []);
  assert.deepEqual(notificationsFor(tunnel), []);
});

test('the daily spend cap raises two limit drafts, the second a high one', () => {
  const spend = (spentUsd: number) => ({
    day: '2026-01-01',
    timezone: 'Europe/Madrid',
    capUsd: 20,
    spentUsd,
    share: spentUsd / 20,
    level: spentUsd >= 20 ? ('exhausted' as const) : ('bad' as const),
    blocked: spentUsd >= 20,
    resetsAt: '2026-01-01T23:00:00Z',
    unreported: 0,
    byPurpose: {},
    byAccountKind: { login: 0, token: 0, apiKey: 0, unknown: 0 },
    creditsUsd: 0,
    waiting: { flowRuns: 0, orchestrationTasks: 0 },
  });
  const alert = (level: 'warn' | 'exhausted', spentUsd: number): ClaudioEvent => ({ type: 'spend.alert', ...base('Daily spend'), level, spend: spend(spentUsd) });

  const warn = only(notificationsFor(alert('warn', 15)));
  assert.deepEqual([warn.kind, warn.priority, warn.tone], ['limit', 'normal', 'warn']);
  assert.equal(warn.title, "Today's spend is at 75% of the cap");
  assert.equal(warn.body, '$15.00 of $20.00, as the CLI reported it.');
  assert.equal(warn.href, '/settings/runs#spend-cap');

  const exhausted = only(notificationsFor(alert('exhausted', 20)));
  assert.deepEqual([exhausted.kind, exhausted.priority, exhausted.tone], ['limit', 'high', 'bad']);
  assert.equal(exhausted.title, 'Daily spend cap reached: automatic work waits until 00:00');
  assert.notEqual(exhausted.key, warn.key);
});

test('the channel rings only for a reply in the own thread or a mention, never for an own post or a reaction, and opens the post in the Canal tab', () => {
  const channel = (kind: 'post' | 'reply' | 'reaction', repliesToMyThread: boolean, mentionsMe: boolean): ClaudioEvent => ({
    type: 'mesh.channel', ...base('c'), projectId: 'p 1', meshProject: 'mp', kind, op: 'op-1', root: 'r1', from: { person: 'a'.repeat(64), name: 'Ana', chat: null }, repliesToMyThread, mentionsMe, excerpt: 'Done with the API.',
  });
  const reply = only(notificationsFor(channel('reply', true, false)));
  assert.equal(reply.kind, 'message');
  assert.equal(reply.priority, 'normal');
  assert.equal(reply.title, 'Ana replied in a thread of yours');
  assert.equal(reply.body, 'Done with the API.');
  assert.equal(reply.href, '/?project=p%201&view=channel&post=op-1');
  assert.equal(reply.key, 'mesh-channel:op-1');
  const mention = only(notificationsFor(channel('post', false, true)));
  assert.equal(mention.priority, 'high');
  assert.equal(mention.title, 'Ana mentioned you in the channel');
  // A post nobody addressed to this person only moves the tab's count; what they wrote themselves has both flags down
  assert.deepEqual(notificationsFor(channel('post', false, false)), []);
  assert.deepEqual(notificationsFor(channel('reply', false, false)), []);
  assert.deepEqual(notificationsFor(channel('reaction', true, true)), []);
});

test('a member past the ring limit rings once for all that follows, and then only refreshes the screens', () => {
  const from = { person: 'a'.repeat(64), name: 'Ana' };
  const message = (bell: 'summary' | 'none'): ClaudioEvent => ({ type: 'mesh.message', ...base('m'), projectId: 'p1', meshProject: 'mp', direction: 'in', messageId: 'id-1', from, agent: null, bell, excerpt: 'one more' });
  const mention = (bell: 'summary' | 'none'): ClaudioEvent => ({ type: 'mesh.channel', ...base('c'), projectId: 'p1', meshProject: 'mp', kind: 'post', op: 'op-1', root: 'op-1', from: { ...from, chat: null }, repliesToMyThread: false, mentionsMe: true, bell, excerpt: 'one more' });
  const many = only(notificationsFor(message('summary')));
  assert.deepEqual([many.title, many.body], ['Ana is sending you many messages', '']);
  const channel = only(notificationsFor(mention('summary')));
  assert.deepEqual([channel.title, channel.body], ['Ana is writing a lot in the channel', '']);
  assert.deepEqual([...notificationsFor(message('none')), ...notificationsFor(mention('none'))], []);
});

// The loop notice (docs/my-devices-channel.md): one notification naming both chats, with Stop waking
test('two chats waking each other make one warning that names both, opens the My devices tab and carries Stop waking', () => {
  const loop: ClaudioEvent = {
    type: 'mesh.wake-loop',
    ...base('l'),
    projectId: 'p 1',
    chats: [
      { chat: 'c-r', title: 'Fix the cart', device: 'PC-Rati' },
      { chat: 'c-y', title: '', device: 'PC-Yeyo' },
    ],
    wakes: 8,
    windowMs: 600_000,
  };
  const told = only(notificationsFor(loop));
  assert.deepEqual([told.kind, told.priority, told.tone, told.action], ['message', 'high', 'warn', 'stop-own-waking']);
  assert.equal(told.title, 'Fix the cart and c-y keep waking each other', 'a chat with no title is named by its id');
  assert.match(told.body, /Nothing was paused/);
  assert.equal(told.href, '/?project=p%201&view=my-devices');
  assert.equal(told.dedupeMs, 600_000);
  assert.equal(only(notificationsFor({ ...loop, projectId: null } as ClaudioEvent)).href, '/me#my-devices');
  // No other notification carries an action
  assert.equal(only(notificationsFor({ type: 'mesh.message', ...base('m'), projectId: 'p1', meshProject: 'mp', direction: 'in', messageId: 'id-1', from: { person: 'a'.repeat(64), name: 'Ana' }, agent: null, excerpt: 'hi' })).action, undefined);
});
