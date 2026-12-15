import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import test from 'node:test';
import type { AgentNotification } from '../src/chat-fold.ts';
import { foldEvent } from '../src/chat-fold.ts';
import { LiveChat, type ChatHost } from '../src/live-chat.ts';
import { ASK_UNANSWERED, ControlChannel, withAdvertisedAnnotations } from '../src/providers/claude-code/control.ts';
import { ClaudeCodeDriver } from '../src/providers/claude-code/driver.ts';
import type { DriverSession } from '../src/providers/driver.ts';

// What Claudio does with the CLI tools docs/plans/cli-tools-audit.md found it ignoring (items 4–6):
// a chat follows the worktree its agent entered on the call's own result, a `PushNotification` call
// becomes Claudio's notification, and a skipped question is marked only for a CLI that reads the mark.
// Every shape below is the Agent SDK reference's (`EnterWorktreeOutput`, `ExitWorktreeOutput`,
// `PushNotificationInput`, `AskUserQuestion`), as the CLI writes it on the stream.

interface Rig {
  chat: LiveChat;
  line(raw: Record<string, unknown>): void;
  emitted: Array<{ event: string; args: unknown[] }>;
  persisted: number;
}

function rig(): Rig {
  const emitted: Rig['emitted'] = [];
  const state = { persisted: 0 };
  const host = {
    db: {},
    environments: { observe: () => undefined },
    permissions: null,
    emit: (event: string, ...args: unknown[]) => emitted.push({ event, args }),
    persist: () => {
      state.persisted++;
    },
    noteActivity: () => {},
    observeLimit: () => {},
    observeSignIn: () => {},
    learnModelCosts: () => {},
    learnWindows: () => {},
    maybeLimit: () => {},
    turnOpenedByAgent: () => {},
    recordSpend: () => {},
    failProtocol: () => {},
  } as unknown as ChatHost;
  const driver = new ClaudeCodeDriver('claude');
  const chat = new LiveChat('sess-1', { prompt: 'p', cwd: '/work' }, {}, 'claudio', null, { workspaceDir: '/work', defaultPermissionMode: 'manual' }, driver, true);
  chat.proc = { pid: 1, exitCode: null, signalCode: null } as unknown as ChildProcessWithoutNullStreams;
  chat.workingDir = '/work';
  const session: DriverSession = driver.attach({ write: () => true, end: () => {}, up: () => true }, (event) => foldEvent(host, chat, event), chat.branches);
  return {
    chat,
    line: (raw) => session.readLine(JSON.stringify(raw)),
    emitted,
    get persisted() {
      return state.persisted;
    },
  };
}

const call = (id: string, name: string, input: Record<string, unknown>, parent: string | null = null) => ({
  type: 'assistant',
  parent_tool_use_id: parent,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
});
const result = (id: string, text: string, output: Record<string, unknown>, isError = false) => ({
  type: 'user',
  parent_tool_use_id: null,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(isError ? { is_error: true } : {}) }] },
  tool_use_result: output,
});

test('a chat works in the worktree its agent entered from that call on, not from the next turn', () => {
  const r = rig();
  r.line(call('toolu_e', 'EnterWorktree', { name: 'probe' }));
  assert.equal(r.chat.workingDir, '/work', 'the call alone moves nothing: it may still fail');
  r.line(result('toolu_e', 'Created worktree at /work/.claude/worktrees/probe', { worktreePath: '/work/.claude/worktrees/probe', worktreeBranch: 'worktree-probe', message: 'Created' }));
  assert.equal(r.chat.workingDir, '/work/.claude/worktrees/probe');
  assert.ok(r.persisted > 0, 'the new directory is written with the chat');

  r.line(call('toolu_x', 'ExitWorktree', { action: 'keep' }));
  r.line(result('toolu_x', 'Back in /work', { action: 'keep', originalCwd: '/work', worktreePath: '/work/.claude/worktrees/probe', message: 'Kept' }));
  assert.equal(r.chat.workingDir, '/work', 'leaving goes back to where the session started');
});

test('a failed EnterWorktree, or one a subagent ran, leaves the chat where it was', () => {
  const r = rig();
  r.line(call('toolu_e', 'EnterWorktree', { name: 'probe' }));
  r.line(result('toolu_e', 'Not a git repository', { worktreePath: '/work/.claude/worktrees/probe', message: 'x' }, true));
  assert.equal(r.chat.workingDir, '/work');

  r.line(call('toolu_s', 'EnterWorktree', { name: 'side' }, 'toolu_agent'));
  r.line({ ...result('toolu_s', 'Created', { worktreePath: '/work/.claude/worktrees/side', message: 'Created' }), parent_tool_use_id: 'toolu_agent' });
  assert.equal(r.chat.workingDir, '/work');
});

test("a PushNotification call is passed on once as the chat's notification, with the message the agent wrote", () => {
  const r = rig();
  const push = call('toolu_p', 'PushNotification', { message: 'The deploy finished: 3 checks failed', status: 'proactive' });
  r.line(push);
  r.line(push);
  r.line(call('toolu_q', 'PushNotification', { message: '   ', status: 'proactive' }));
  const notes = r.emitted.filter((e) => e.event === 'chat-notification');
  assert.equal(notes.length, 1);
  assert.deepEqual(notes[0]?.args, ['sess-1', { toolUseId: 'toolu_p', message: 'The deploy finished: 3 checks failed' } satisfies AgentNotification]);
});

test('a skipped question keeps its unanswered mark only for a CLI that advertised it reads it', () => {
  const answer = {
    questions: [{ question: 'Which database?' }, { question: 'Which port?' }],
    answers: { 'Which database?': 'The user skipped this question', 'Which port?': '5432' },
    annotations: { 'Which database?': { unanswered: 'skipped' }, 'Which port?': { notes: 'default' } },
  };
  assert.deepEqual(withAdvertisedAnnotations(answer, new Set([ASK_UNANSWERED])), answer);
  assert.deepEqual(withAdvertisedAnnotations(answer, new Set()), { ...answer, annotations: { 'Which port?': { notes: 'default' } } });
  const onlySkip = { ...answer, annotations: { 'Which database?': { unanswered: 'skipped' } } };
  const { annotations: _dropped, ...bare } = onlySkip;
  assert.deepEqual(withAdvertisedAnnotations(onlySkip, new Set()), bare, 'the skip is still said in answers');

  // Through the channel, as the CLI receives it
  const written: string[] = [];
  const channel = new ControlChannel({ write: (text) => (written.push(text), true), end: () => {}, up: () => true });
  channel.ask('req-1', { questions: answer.questions });
  channel.answer('req-1', { behavior: 'allow', updatedInput: onlySkip }, new Set());
  const sent = JSON.parse(written[0] ?? '{}') as { response: { response: { updatedInput: Record<string, unknown> } } };
  assert.equal('annotations' in sent.response.response.updatedInput, false);
  assert.equal((sent.response.response.updatedInput.answers as Record<string, string>)['Which database?'], 'The user skipped this question');
});
