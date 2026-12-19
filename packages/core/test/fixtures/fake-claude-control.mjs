#!/usr/bin/env node
// Stands in for `claude -p --permission-prompt-tool stdio` in the control protocol tests. It speaks
// the protocol the way CLI 2.1 was observed to: questions go out as `can_use_tool` control requests,
// an interrupt withdraws the pending one and ends the turn with `error_during_execution` while the
// process stays up, and a mode switch is echoed as a `system/status` event.
//
//   ASK <tool>     asks permission for <tool> and ends the turn with the decision it got back
//   BASH <command> starts that shell command and never answers it, like one that hangs
//   SLEEP <seconds> runs `sleep` as a real child process tree (`sh -c 'sleep N & wait $!'`) for a Bash call,
//                  reports a heartbeat for it, and answers the call with an error result when the tree
//                  is killed, or a plain one when it ends: what a hung command a person cancels looks like.
//                  `wait $!`, not a bare `wait`: that one returns 0 whatever its child died of, so a
//                  `sleep` killed before its shell made the shell exit cleanly and the call look done
//   AGENT-SLEEP <seconds>  the same, run by a subagent the lead launched with an `Agent` call: the
//                  Bash call and its result stream on the subagent's sidechain (`parent_tool_use_id`)
//   STDERR <text>  writes <text> to stderr and a line that is not the protocol to stdout, then ends the turn
//   ODD            asks for something no agent may: a control request of a subtype nobody handles, and
//                  ends the turn with whatever answer it gets back, so a request left unanswered hangs it
//   REPLAY <file>  writes each JSON line of <file> to stdout, then ends the turn
//   REPLAY-RAW <file>  the same, and the turn ends with the file's own `result`, when it has one
//   AUTOCOMPACT    plays replay/compact-auto.jsonl: a turn the CLI compacts by itself, ending in its own result
//   /compact [<args>]  plays what Claude Code 2.1.300 wrote for a compaction (replay/compact-*.jsonl, recorded):
//                  the bare command, an argument on one line, an argument on several. With
//                  $FAKE_CLAUDE_COMPACT=fail it plays the recorded failure instead (an interrupted compaction)
//   … scriptPath "<file>" …  runs that workflow script as the Workflow tool would, with agents that
//                  answer "done:<label>" (or nothing, for a task whose prompt says FAIL-ONCE or
//                  LIMIT on a first run; HOLD waits: see runWorkflow), journals them under $FAKE_WORKFLOW_DIR/<session>/ and
//                  writes its record to $FAKE_WORKFLOW_DIR/<session>.json. A script that says LINGER keeps the
//                  process up once the workflow ended, as a lead looping over its journal did (R15), and one
//                  that says QUIET-END also never reports the end on the stream
//   (anything)     ends the turn at once
//
// SIGINT ends an open turn with `error_during_execution` and keeps the process, and ends an idle
// process with exit code 0, as the CLI does
//
// $FAKE_CLAUDE_TERM_LINGER_MS makes SIGTERM take that long to end the process, as the real CLI does
// while it winds down its MCP servers and background work: a parked CLI outlived its killed wrapper
// for that long, and a resume in between was refused as a second process on the session
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { forkedFrom, sessionTotals } from './fake-session-totals.mjs';

const args = process.argv.slice(2);
// Reading an account's model list (the `initialize` handshake and the version before it, which the
// server does at boot) is not a chat's process: the log below is what chats spawn
const probe = args[0] === '--version' || args.join(' ') === '-p --input-format stream-json --output-format stream-json --verbose';
// $FAKE_CLAUDE_SPAWNS names a file each start appends `<pid> <argv>` to, so a test can read the flags a chat was given
if (process.env.FAKE_CLAUDE_SPAWNS && !probe) appendFileSync(process.env.FAKE_CLAUDE_SPAWNS, `${process.pid} ${args.join(' ')}\n`);
// Core lists the CLI's own sessions with this; without an answer it waits for stdin to close.
// $FAKE_CLAUDE_AGENTS names a file holding what `agents --json` should report, which is how a test
// puts a session in a terminal that Claudio knows nothing about
if (args[0] === 'agents') {
  process.stdout.write(process.env.FAKE_CLAUDE_AGENTS ? readFileSync(process.env.FAKE_CLAUDE_AGENTS, 'utf8') : '[]\n');
  process.exit(0);
}
if (args[0] === '--version') {
  process.stdout.write('2.1.0 (Claude Code)\n');
  process.exit(0);
}
// Automated work starts only on a provider that proved it is signed in: tests that run it say so
if (args[0] === 'auth') {
  process.stdout.write(process.env.FAKE_CLAUDE_LOGGED_IN === '1' ? '{"loggedIn":true,"authMethod":"claude.ai","email":"fake@example.com"}\n' : '{"loggedIn":false}\n');
  process.exit(0);
}
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
/** A turn started and its result not written yet: what SIGINT ends, where it ends the process otherwise */
let turnOpen = false;
const out = (msg) => {
  if (msg.type === 'result') turnOpen = false;
  process.stdout.write(`${JSON.stringify(msg)}\n`);
};
// As the CLI documents for SIGINT ("To end the turn instead, send SIGINT"), and as spike S2 of
// docs/decisions/parked-cli-processes.md saw it end an idle `-p` process with exit code 0
process.on('SIGINT', () => {
  if (!turnOpen) process.exit(0);
  pending = null;
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, ...figures() });
});
const termLinger = Number(process.env.FAKE_CLAUDE_TERM_LINGER_MS ?? 0);
if (termLinger > 0) process.on('SIGTERM', () => setTimeout(() => process.exit(143), termLinger));
// Like the CLI (2.1.278), `--session-id` names the session, a fork's copy included; a fork given no
// id makes up its own, and a plain resume keeps the one it resumes
const sessionId = flag('--session-id') ?? (args.includes('--fork-session') ? randomUUID() : (flag('--resume') ?? randomUUID()));
// $FAKE_CLAUDE_MODEL_IDS holds a JSON map of `--model` aliases to the model id `system/init` reports
// for each, as the real CLI names the model an alias stands for; any other model reports `fake`
const modelIds = process.env.FAKE_CLAUDE_MODEL_IDS ? JSON.parse(process.env.FAKE_CLAUDE_MODEL_IDS) : {};
const initModel = modelIds[flag('--model') ?? ''] ?? 'fake';
// Reports `manual` the way the real CLI does, as `default`
const reported = (m) => (m === 'manual' ? 'default' : m);
let mode = flag('--permission-mode') ?? 'manual';
/** The permission request this turn is blocked on */
let pending = null;
/** The whole `can_use_tool` request it went out as: a re-sent `initialize` lists it again */
let pendingRequest = null;

// What one turn uses; the real CLI reports the window of every model that answered, variant suffix included
const turnModel = 'claude-opus-5[1m]';
const turnUsage = (costUsd) => ({ [turnModel]: { inputTokens: 1, outputTokens: 1, ...(costUsd === undefined ? {} : { costUSD: costUsd }), contextWindow: 1_000_000 } });
// `FAKE_CLAUDE_COSTS=0.10,0.15,none` scripts what each result's turn costs, in order over the whole
// session ('none': the result reports no cost); past the list, and without it, a turn costs 0.01.
// The result reports the session's totals after it, which a resume goes on from and a fork starts
// from, as the CLI does (fake-session-totals.mjs)
const costs = process.env.FAKE_CLAUDE_COSTS?.split(',');
const totals = sessionTotals(sessionId, forkedFrom(args));
/** The cost and usage figures of the next result, its turn added to the session's */
const figures = () => {
  const scripted = costs?.[totals.results];
  const cost = scripted === undefined ? 0.01 : scripted === 'none' ? undefined : Number(scripted);
  const { totalCostUsd, modelUsage } = totals.add(cost, turnUsage(cost));
  return { ...(cost === undefined ? {} : { total_cost_usd: totalCostUsd }), modelUsage };
};
const result = (text, extra = {}) => {
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, ...figures(), result: text, ...extra });
};
const fixture = (...parts) => JSON.parse(readFileSync(fileURLToPath(new URL(parts.join('/'), import.meta.url)), 'utf8'));
/** The recorded lines of a compaction, as this process's session: the recordings carry a placeholder id */
const compactionLines = (file) =>
  readFileSync(fileURLToPath(new URL(`./replay/${file}`, import.meta.url)), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      const line = JSON.parse(l);
      const own = line.session_id ? { ...line, session_id: sessionId } : line;
      if (own.type !== 'result' || typeof own.total_cost_usd !== 'number') return own;
      // The recording's figures are its own session's: here they are this turn's, on this session's totals
      const { totalCostUsd, modelUsage } = totals.add(own.total_cost_usd, own.modelUsage ?? {});
      return { ...own, total_cost_usd: totalCostUsd, modelUsage };
    });
const respond = (requestId, response) => out({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);

  if (msg.type === 'user') {
    turnOpen = true;
    const content = msg.message?.content;
    const prompt = typeof content === 'string' ? content : content.map((b) => b.text ?? '').join('\n');
    const compact = /^\/compact(?:\s+([\s\S]*))?$/.exec(prompt.trim());
    // What a turn looks like when the CLI compacts on its own before answering (recorded, F20)
    if (/^AUTOCOMPACT\b/.test(prompt)) {
      for (const line of compactionLines('compact-auto.jsonl')) out(line);
      return;
    }
    if (compact) {
      // The recording holds its own `init`, after the first statuses, and ends with the turn's `result`
      const file = process.env.FAKE_CLAUDE_COMPACT === 'fail' ? 'compact-failed.jsonl' : !compact[1] ? 'compact-manual.jsonl' : compact[1].includes('\n') ? 'compact-multiline.jsonl' : 'compact-focus.jsonl';
      for (const line of compactionLines(file)) out(line);
      return;
    }
    // The CLI lists `compact` in every session (recorded, F9), and advertises the interrupt's receipt it answers with
    out({ type: 'system', subtype: 'init', session_id: sessionId, cwd: process.cwd(), model: initModel, permissionMode: reported(mode), tools: [], slash_commands: ['compact'], capabilities: ['interrupt_receipt_v1'], argv: args });
    const script = /scriptPath "([^"]+)"/.exec(prompt);
    if (script) {
      // As CLI 2.1 does in -p: the tool runs in the background, so the turn ends at once and a
      // second one reports once the workflow's notification arrives
      runWorkflow(script[1], /resumeFromRunId "([^"]+)"/.exec(prompt)?.[1] ?? null).then(
        (text) => result(text),
        (err) => result(`workflow failed: ${err.message}`),
      );
      return result('Workflow is running (Task ID: fake). Waiting for completion notification.');
    }
    const bash = /^BASH (.+)$/m.exec(prompt);
    if (bash) {
      out({ type: 'assistant', session_id: sessionId, message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_bash_${randomUUID()}`, name: 'Bash', input: { command: bash[1] } }] } });
      return;
    }
    const sleep = /^(AGENT-)?SLEEP (\d+)/m.exec(prompt);
    if (sleep) {
      const id = `toolu_sleep_${randomUUID()}`;
      const seconds = sleep[2];
      // AGENT-SLEEP: the lead launches a subagent, and the subagent's Bash call runs the tree; its
      // lines carry `parent_tool_use_id` as the CLI's sidechain does, and the tree is a child of this
      // process all the same, since a subagent runs inside the CLI
      const agentId = sleep[1] ? `toolu_agent_${randomUUID()}` : null;
      if (agentId) {
        out({ type: 'assistant', session_id: sessionId, message: { role: 'assistant', content: [{ type: 'tool_use', id: agentId, name: 'Agent', input: { description: 'Run the slow suite', subagent_type: 'general-purpose', prompt: 'run it' } }] } });
      }
      const parent = agentId ? { parent_tool_use_id: agentId } : {};
      out({ type: 'assistant', session_id: sessionId, ...parent, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: `sleep ${seconds}` } }] } });
      // Its own process group, so that the fake going away takes the tree with it and no test leaves a `sleep` behind
      const child = spawn('sh', ['-c', `sleep ${seconds} & wait $!`], { stdio: 'ignore', detached: true });
      const reap = () => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // already gone
        }
      };
      process.once('SIGTERM', () => {
        reap();
        process.exit(143);
      });
      process.once('exit', reap);
      out({ type: 'tool_progress', tool_use_id: id, tool_name: 'Bash', parent_tool_use_id: agentId, elapsed_time_seconds: 90, heartbeat: true });
      child.on('exit', (code, signal) => {
        const failed = signal !== null || code !== 0;
        out({ type: 'user', session_id: sessionId, ...parent, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: failed ? `Exit code ${code ?? 143}` : 'done', is_error: failed }] } });
        if (agentId) out({ type: 'user', session_id: sessionId, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: agentId, content: failed ? 'the suite failed' : 'the suite passed', is_error: false }] } });
        result(failed ? 'carried on after the command failed' : 'the command finished');
      });
      return;
    }
    const raw = /^REPLAY-RAW (\S+)/.exec(prompt);
    if (raw) {
      for (const line of readFileSync(raw[1], 'utf8').split('\n')) if (line.trim()) process.stdout.write(`${line}\n`);
      return;
    }
    const replay = /^REPLAY (\S+)/.exec(prompt);
    if (replay) {
      for (const line of readFileSync(replay[1], 'utf8').split('\n')) if (line.trim()) process.stdout.write(`${line}\n`);
      return result('replayed');
    }
    const stderr = /^STDERR (.+)$/m.exec(prompt);
    if (stderr) {
      process.stderr.write(`${stderr[1]}\n`);
      process.stdout.write('this line is not the protocol\n');
      return result('after stderr');
    }
    if (/^ODD$/m.test(prompt)) {
      pending = randomUUID();
      out({ type: 'control_request', request_id: pending, request: { subtype: 'mystery_request' } });
      return;
    }
    const ask = /^ASK (\S+)/.exec(prompt);
    // The Supervisor's draft is held to `{ stuck, hint }`: a stuck worker, with its own argv as the hint
    if (!ask && args.includes('--json-schema') && prompt.startsWith('You are watching an AI coding agent')) {
      return result('', { structured_output: { stuck: true, hint: `args=${args.join(' ')}` } });
    }
    if (!ask) return result(`args=${args.join(' ')}`);
    if (!args.includes('--permission-prompt-tool')) return result('denied: nobody to ask');
    pending = randomUUID();
    const tool = ask[1];
    pendingRequest = {
      type: 'control_request',
      request_id: pending,
      request: {
        subtype: 'can_use_tool',
        tool_name: tool,
        input: tool === 'AskUserQuestion' ? { questions: [{ question: 'Color?', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }] } : { command: 'ls' },
        tool_use_id: 'toolu_fake',
        description: `wants ${tool}`,
        permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
        ...(tool === 'AskUserQuestion' ? { requires_user_interaction: true } : {}),
      },
    };
    out(pendingRequest);
    return;
  }

  if (msg.type === 'control_response') {
    const response = msg.response ?? {};
    if (response.request_id !== pending) return;
    pending = null;
    pendingRequest = null;
    return result(`decision=${JSON.stringify(response.response)}`);
  }

  if (msg.type === 'control_request') {
    const request = msg.request ?? {};
    if (request.subtype === 'interrupt') {
      if (pending) out({ type: 'control_cancel_request', request_id: pending });
      respond(msg.request_id, { still_queued: [] });
      if (pending) {
        pending = null;
        // An interrupted turn's result carries the total and, as recorded here, no split by model
        const { total_cost_usd: total } = figures();
        out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, ...(total === undefined ? {} : { total_cost_usd: total }) });
      }
    } else if (request.subtype === 'set_permission_mode') {
      mode = request.mode;
      respond(msg.request_id, { mode: reported(mode) });
      out({ type: 'system', subtype: 'status', status: null, permissionMode: reported(mode), session_id: sessionId });
    } else if (request.subtype === 'set_model') {
      respond(msg.request_id, undefined);
    } else if (request.subtype === 'initialize') {
      // The account's model list, read with no turn: the only list the pickers offer. Beside the inner
      // answer, as CLI 2.1.322 puts it (spike S2), the permission requests still unanswered; an older
      // CLI's answer has no such list, which $FAKE_CLAUDE_PENDING_LIST=off stands for
      const answer = { commands: [], models: [{ value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet', description: 'Sonnet 5' }], account: { apiProvider: 'firstParty' } };
      const listed = process.env.FAKE_CLAUDE_PENDING_LIST === 'off' ? {} : { pending_permission_requests: pending && pendingRequest?.request_id === pending ? [pendingRequest] : [] };
      out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: answer, ...listed } });
    } else if (request.subtype === 'get_context_usage') {
      // Recorded answers; `full` is what the CLI gives when no detail is asked for, and it refuses any other word
      if (request.detail === undefined || request.detail === 'full') respond(msg.request_id, fixture('recordings/claude/context-usage-full.json'));
      else if (request.detail === 'summary') respond(msg.request_id, fixture('recordings/claude/context-usage-summary.json'));
      else out({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: "get_context_usage: detail must be 'summary' or 'full'" } });
    } else {
      out({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: `Unsupported control request subtype: ${request.subtype}` } });
    }
  }
});

/** What the CLI (2.1.301) wrote as the last line of a workflow agent the API refused at a usage limit (recorded, R15). */
const limitRefusal = (agentId) => ({
  type: 'assistant',
  isSidechain: true,
  agentId,
  sessionId,
  message: { role: 'assistant', model: '<synthetic>', type: 'message', content: [{ type: 'text', text: "You've hit your session limit · resets 2:40am (Europe/Madrid)" }] },
  apiError: 'usage_limit_reached',
  // $FAKE_WORKFLOW_RESETS_AT (epoch seconds) moves the reset where a test needs it
  apiErrorParams: { rate_limit_info: { status: 'rejected', resetsAt: Number(process.env.FAKE_WORKFLOW_RESETS_AT ?? 1792197600), rateLimitType: 'five_hour' } },
  error: 'rate_limit',
  isApiErrorMessage: true,
  apiErrorStatus: 429,
});

/**
 * Runs a workflow script the way the Workflow tool does, reporting progress on the stream and
 * keeping a journal and a transcript per agent where the CLI does, with $FAKE_WORKFLOW_DIR standing
 * in for the project directory of the session's transcript. Besides FAIL-ONCE, an agent whose prompt
 * says LIMIT (or the synthesis, when its prompt says SYNTH-LIMIT) is refused at a usage limit on a
 * first run, and one whose prompt says HOLD waits for $FAKE_WORKFLOW_DIR/release to exist. A refused
 * agent's end never reaches the stream, as was seen of the CLI.
 */
async function runWorkflow(path, resumeFrom) {
  const source = readFileSync(path, 'utf8');
  const body = source.replace(/export const meta =/, 'const meta =');
  const taskId = `wf-task-${Math.floor(process.hrtime()[1] % 100000)}`;
  const runId = resumeFrom ?? 'wf_fake-001';
  // A test that never reads the files sets no directory: nothing is written then
  const runDir = process.env.FAKE_WORKFLOW_DIR ? `${process.env.FAKE_WORKFLOW_DIR}/${sessionId}/subagents/workflows/${runId}` : null;
  if (runDir) mkdirSync(runDir, { recursive: true });
  const journal = (line) => runDir && appendFileSync(`${runDir}/journal.jsonl`, `${JSON.stringify(line)}\n`);
  const transcript = (agentId, line) => runDir && appendFileSync(`${runDir}/agent-${agentId}.jsonl`, `${JSON.stringify(line)}\n`);
  const agents = [];
  const progress = () => out({ type: 'system', subtype: 'task_progress', task_id: taskId, workflow_progress: agents.map((a) => ({ type: 'workflow_agent', ...a })) });
  out({ type: 'system', subtype: 'task_started', task_id: taskId, task_type: 'local_workflow', workflow_name: 'fake', description: 'fake workflow' });
  journal({ type: 'launched' });
  await new Promise((r) => setTimeout(r, 20)); // after the turn that launched it has ended
  const agent = async (prompt, opts = {}) => {
    const label = opts.label ?? `agent-${agents.length + 1}`;
    const agentId = `a${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const key = `v2:${label}`;
    const entry = { index: agents.length + 1, label, state: 'start', agentId, model: opts.model ?? null };
    agents.push(entry);
    journal({ type: 'started', key, agentId, label, phase: opts.phase ?? null });
    progress();
    await new Promise((r) => setTimeout(r, 5));
    // $FAKE_WORKFLOW_LIMIT=always refuses on a resumed run too: every account is at its limit
    if ((!resumeFrom || process.env.FAKE_WORKFLOW_LIMIT === 'always') && (label === 'synthesis' ? prompt.includes('SYNTH-LIMIT') : /(^|[^-\w])LIMIT\b/.test(prompt))) {
      transcript(agentId, limitRefusal(agentId));
      journal({ type: 'failed', key, agentId });
      return null;
    }
    if (prompt.includes('HOLD')) {
      while (!existsSync(`${process.env.FAKE_WORKFLOW_DIR}/release`)) await new Promise((r) => setTimeout(r, 10));
    }
    if (prompt.includes('FAIL-ONCE') && !resumeFrom) {
      entry.state = 'error';
      journal({ type: 'failed', key, agentId });
      progress();
      return null;
    }
    journal({ type: 'result', key, agentId, result: `done:${label}${opts.model ? ` (${opts.model})` : ''}` });
    entry.state = 'done';
    entry.resultPreview = `done:${entry.label}`;
    progress();
    return `done:${entry.label}${opts.model ? ` (${opts.model})` : ''}`;
  };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const returned = await new AsyncFunction('agent', 'phase', 'log', body)(agent, () => {}, () => {});
  writeFileSync(`${process.env.FAKE_WORKFLOW_DIR}/${sessionId}.json`, JSON.stringify({ runId, taskId, status: 'completed', result: returned }));
  if (!source.includes('QUIET-END')) out({ type: 'system', subtype: 'task_notification', task_id: taskId, status: 'completed', summary: 'fake workflow completed' });
  // A `sleep 30` loop of the lead's own: nothing of the workflow is left, yet the process stays up
  if (source.includes('LINGER')) setInterval(() => {}, 60_000);
  return `workflow ${runId} completed; args=${args.join(' ')}`;
}
