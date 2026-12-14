#!/usr/bin/env node
// Scenarios of the interactive-session spike. Usage:
//   SPIKE_ROOT=/tmp/is-spike SPIKE_CREDENTIALS=~/.claude/.credentials.json node run.mjs <scenario> [...]
// Each scenario writes <results>/<name>.events.jsonl: every hook event, every transcript line, every
// paste and signal, with timestamps. `analyze.mjs` turns them into the numbers of the decision doc.
import { join } from 'node:path';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { Session, scratch, sleep } from './session.mjs';

const ROOT = process.env.SPIKE_ROOT ?? '/tmp/is-spike';
const RESULTS = process.env.SPIKE_RESULTS ?? join(ROOT, 'results');
const CREDS = process.env.SPIKE_CREDENTIALS ?? join(homedir(), '.claude/.credentials.json');
const PROJECT = join(ROOT, 'project');
mkdirSync(RESULTS, { recursive: true });
const config = scratch(ROOT, { credentials: existsSync(CREDS) ? CREDS : null, project: PROJECT, trust: process.env.SPIKE_TRUST !== '0' });

const ENV = process.env.SPIKE_IS_DEMO === '1' ? { IS_DEMO: '1' } : {};
// --no-chrome: a machine with the Chrome extension otherwise opens a "use my browser?" dialog at start
const MODE = ['--permission-mode', process.env.SPIKE_MODE ?? 'default', '--no-chrome'];
const BLOCK = { decision: 'block', reason: 'spike: recorded, not sent', hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true } };
const allow = (ev) => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
const deny = (msg, interrupt = false) => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: msg, interrupt } } });

async function ready(s) {
  return s.until(s.hook('SessionStart'), 60_000, 'SessionStart');
}

async function turn(s, text, timeoutMs = 120_000) {
  const t = await s.paste(text);
  const ups = await s.until(s.hook('UserPromptSubmit', () => true, t), 30_000, 'UserPromptSubmit');
  const end = await s.until(() => s.events.find((r) => r.t >= t && ['Stop', 'StopFailure'].includes(r.event.hook_event_name)), timeoutMs, 'Stop');
  await sleep(1500);
  return { t, ups, end };
}

const scenarios = {
  /**
   * Paste prompts of every shape as real turns on haiku and compare what UserPromptSubmit received.
   * (Run 1 blocked them in the hook to save tokens: a blocked prompt goes back into the input box and
   * the next paste is appended to it, so blocking cannot be used to confirm delivery.)
   */
  async input() {
    const s = new Session({ name: 'input', results: RESULTS, config, project: PROJECT, env: ENV, args: MODE, policy: (ev) => (ev.hook_event_name === 'PermissionRequest' ? allow(ev) : undefined) });
    await s.start();
    const started = await ready(s);
    const cases = [
      ['short', 'Reply with ok. hello there'],
      ['special', `Reply with ok. quotes "double" 'single' \`back\` $HOME \\n literal backslash, tab:\there, unicode: ñ á ü € 中文 🙂, <tag attr="x">, {"json": [1,2]}, 100% & | ; > <`],
      ['multiline', 'Reply with ok.\nline two\n\n  indented line four\nline five'],
      ['long-2k', 'Reply with ok. ' + 'lorem ipsum dolor sit amet '.repeat(80).trim()],
      ['long-20k', 'Reply with ok. ' + '0123456789abcdef '.repeat(1200).trim()],
      ['crlf', 'Reply with ok.\r\nwindows line two'],
      ['leading-bang', '!echo shell-mode-check'],
      ['leading-slash-unknown', '/notacommand with args'],
      ['leading-hash', '# Reply with ok. a line starting with a hash'],
      ['at-mention', '@notes.md Reply with ok.'],
      ['control-chars', 'Reply with ok. bell\x07 and ctrl-c \x03 and esc \x1b alone'],
    ];
    writeFileSync(join(PROJECT, 'notes.md'), 'a note\n');
    const out = [];
    for (const [id, text] of cases) {
      const t = await s.paste(text);
      const ups = await s.until(s.hook('UserPromptSubmit', () => true, t), 15_000, `UPS ${id}`);
      const end = await s.until(() => s.events.find((r) => r.t >= t && ['Stop', 'StopFailure'].includes(r.event.hook_event_name)), 60_000, `Stop ${id}`);
      const got = ups?.event.prompt ?? null;
      const unwrapped = got?.replace(/\n*<pasted_content id="[^"]*">\n/g, '').replace(/\n<\/pasted_content id="[^"]*">\n?/g, '') ?? null;
      out.push({ id, sentLength: text.length, delivered: !!ups, turnEnded: !!end, latencyMs: ups ? ups.t - t : null, hookLatencyMs: ups ? ups.hookT - t : null, wrapped: got ? got.includes('<pasted_content') : null, exact: got === Session.sanitize(text), exactUnwrapped: unwrapped === Session.sanitize(text), prompt: got && got.length > 400 ? got.slice(0, 200) + ' … ' + got.slice(-120) : got });
      await sleep(800);
    }
    let ok = 0;
    const lat = [];
    const N = Number(process.env.SPIKE_REPEAT ?? 20);
    for (let i = 0; i < N; i++) {
      const text = `Reply with ok. repeat ${i} ${'x'.repeat(i * 37)}\nsecond line ${i}`;
      const t = await s.paste(text);
      const ups = await s.until(s.hook('UserPromptSubmit', (e) => e.prompt.includes(`repeat ${i} `), t), 15_000, `UPS repeat ${i}`);
      if (ups) {
        lat.push(ups.t - t);
        if (ups.event.prompt === text) ok++;
      }
      await s.until(() => s.events.find((r) => r.t >= t && r.event.hook_event_name === 'Stop'), 60_000, `Stop repeat ${i}`);
      await sleep(300);
    }
    writeFileSync(join(RESULTS, 'input.result.json'), JSON.stringify({ startedMs: started ? started.t - s.t0 : null, cases: out, repeat: { sent: N, exact: ok, latencyMs: lat } }, null, 2));
    await s.stop();
  },

  /** Real turns on haiku: transcript lag, permissions answered by hooks, a queued prompt, AskUserQuestion */
  async conversation() {
    const policy = (ev) => {
      const n = ev.hook_event_name;
      if (n === 'PermissionRequest') {
        if (ev.tool_name === 'Bash' && /forbidden/.test(ev.tool_input?.command ?? '')) return deny('The person said no.');
        return allow(ev);
      }
      if (n === 'PreToolUse' && ev.tool_name === 'AskUserQuestion') {
        const qs = ev.tool_input.questions ?? [];
        const answers = Object.fromEntries(qs.map((q) => [q.question, q.options?.[1]?.label ?? q.options?.[0]?.label ?? 'yes']));
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { ...ev.tool_input, answers } } };
      }
      return undefined;
    };
    const s = new Session({ name: 'conversation', results: RESULTS, config, project: PROJECT, env: ENV, args: MODE, policy });
    await s.start();
    await ready(s);
    const r1 = await turn(s, 'Reply with exactly the word: pong');
    const r2 = await turn(s, 'Use the Bash tool to run `echo spike > made-by-bash.txt && cat made-by-bash.txt`, then say done.');
    const r3 = await turn(s, 'Use the Bash tool to run `echo forbidden`. If it is denied, say "denied" and stop.');
    // Queued prompt: paste a second prompt while the first one is busy in a tool call
    const t4 = await s.paste('Use the Bash tool to run `sleep 6 && echo slept`, then say finished.');
    await s.until(s.hook('PreToolUse', (e) => e.tool_name === 'Bash', t4), 60_000, 'busy Bash');
    await sleep(1000);
    const tq = await s.paste('Second prompt sent while busy: reply with the word queued.');
    const q = await s.until(s.hook('UserPromptSubmit', (e) => e.prompt.includes('queued'), tq), 90_000, 'queued UPS');
    await s.until(() => s.events.filter((r) => r.t >= t4 && r.event.hook_event_name === 'Stop').length >= 1 && q && s.events.find((r) => r.t >= q.t && r.event.hook_event_name === 'Stop'), 120_000, 'queued Stop');
    await sleep(1500);
    const r5 = await turn(s, 'Use the AskUserQuestion tool to ask me one question: which colour I prefer, with the options red and blue. Then tell me which one I chose, in one sentence.');
    await s.stop();
    writeFileSync(join(RESULTS, 'conversation.result.json'), JSON.stringify({ queued: { pasteT: tq, upsT: q?.t ?? null } }, null, 2));
  },

  /** Interrupt and lifecycle without keystrokes */
  async lifecycle() {
    const s = new Session({ name: 'lifecycle', results: RESULTS, config, project: PROJECT, env: ENV, args: MODE, policy: (ev) => (ev.hook_event_name === 'PermissionRequest' ? allow(ev) : undefined) });
    await s.start();
    await ready(s);
    const t = await s.paste('Use the Bash tool to run `sleep 30 && echo late`, then say finished.');
    await s.until(s.hook('PreToolUse', (e) => e.tool_name === 'Bash', t), 60_000, 'busy');
    await sleep(2000);
    s.signal('SIGINT');
    await sleep(5000);
    const alive1 = !s.exited;
    // Is the session still usable after SIGINT?
    let after = null;
    if (alive1) after = await turn(s, 'Reply with exactly the word: alive', 60_000);
    // SIGINT when idle
    let alive2 = null;
    if (!s.exited) {
      s.signal('SIGINT');
      await sleep(4000);
      alive2 = !s.exited;
    }
    const sessionId = s.sessionId;
    await s.stop();
    // Resume the same session in a new process with another model
    const r = new Session({ name: 'resume', results: RESULTS, config, project: PROJECT, model: 'sonnet', env: ENV, args: ['--resume', sessionId, ...MODE], policy: () => undefined });
    await r.start();
    await ready(r);
    const rr = await turn(r, 'In one short sentence: what did the sleep command I asked for earlier do, and which model are you?', 90_000);
    // Model switch typed as a command
    const tm = await r.paste('/model haiku');
    await r.until(r.hook('PostModelSwitch', () => true, tm), 20_000, 'PostModelSwitch');
    await sleep(1500);
    r.signal('SIGTERM');
    await r.until(() => r.exited, 8000, 'exit');
    await r.stop();
    writeFileSync(join(RESULTS, 'lifecycle.result.json'), JSON.stringify({ aliveAfterBusySigint: alive1, turnAfterSigint: !!after?.end, aliveAfterIdleSigint: alive2 }, null, 2));
  },

  /**
   * A stop without keystrokes: once the person asks to stop, the next hook answers `continue: false`
   * (and `deny` on PreToolUse). Then a deny with `interrupt: true` from PermissionRequest.
   */
  async interrupt() {
    let stopAsked = false;
    let denyInterrupt = false;
    const policy = (ev) => {
      const n = ev.hook_event_name;
      if (stopAsked && ['PreToolUse', 'PostToolUse', 'PostToolBatch'].includes(n)) {
        const out = { continue: false, stopReason: 'Stopped by the person.' };
        if (n === 'PreToolUse') out.hookSpecificOutput = { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Stopped by the person.' };
        return out;
      }
      if (n === 'PermissionRequest') return denyInterrupt ? deny('Stopped by the person.', true) : allow(ev);
      return undefined;
    };
    const s = new Session({ name: 'interrupt', results: RESULTS, config, project: PROJECT, env: ENV, args: MODE, policy });
    await s.start();
    await ready(s);
    const t = await s.paste('Run these five Bash commands one at a time, each in its own tool call, waiting for each: `sleep 2; echo one`, `sleep 2; echo two`, `sleep 2; echo three`, `sleep 2; echo four`, `sleep 2; echo five`. Then say all done.');
    await s.until(s.hook('PostToolUse', (e) => e.tool_name === 'Bash', t), 60_000, 'first Bash done');
    const tStop = Date.now();
    stopAsked = true;
    s.record('stop-asked', {});
    const end = await s.until(() => s.events.find((r) => r.t >= tStop && ['Stop', 'StopFailure'].includes(r.event.hook_event_name)), 60_000, 'Stop after continue:false');
    stopAsked = false;
    await sleep(1500);
    const bashCalls = s.events.filter((r) => r.t >= t && r.event.hook_event_name === 'PostToolUse' && r.event.tool_name === 'Bash').length;
    const after = await turn(s, 'Reply with exactly the word: alive', 60_000);
    // PermissionRequest deny + interrupt
    denyInterrupt = true;
    const t2 = await s.paste('Use the Write tool to create stop-test.txt containing "x", then say written.');
    const pr = await s.until(s.hook('PermissionRequest', () => true, t2), 60_000, 'PermissionRequest');
    const end2 = await s.until(() => s.events.find((r) => r.t >= t2 && ['Stop', 'StopFailure'].includes(r.event.hook_event_name)), 30_000, 'Stop after interrupt');
    denyInterrupt = false;
    await sleep(1500);
    const after2 = await turn(s, 'Reply with exactly the word: still-alive', 60_000);
    // SIGINT when idle
    s.signal('SIGINT');
    await sleep(4000);
    const aliveIdle = !s.exited;
    await s.stop();
    writeFileSync(join(RESULTS, 'interrupt.result.json'), JSON.stringify({ stopToStopHookMs: end ? end.t - tStop : null, bashCallsCompleted: bashCalls, turnAfterStop: !!after?.end, permissionInterruptStop: pr ? (end2 ? end2.t - pr.t : null) : 'no PermissionRequest', stopEventAfterPermissionInterrupt: end2?.event.hook_event_name ?? null, turnAfterPermissionInterrupt: !!after2?.end, aliveAfterIdleSigint: aliveIdle }, null, 2));
  },

  /** Artifact and Code Mode */
  async features() {
    const policy = (ev) => (ev.hook_event_name === 'PermissionRequest' ? allow(ev) : undefined);
    const s = new Session({ name: 'artifact', results: RESULTS, config, project: PROJECT, model: process.env.SPIKE_ARTIFACT_MODEL ?? 'haiku', env: ENV, args: MODE, policy });
    await s.start();
    await ready(s);
    await turn(s, 'Publish a tiny artifact with the Artifact tool: a page titled "Spike hello" that shows the text "hello from the spike". Keep it minimal, then give me its URL.', 180_000);
    await s.stop();
  },

  /**
   * The first prompt of a fresh process, pasted the moment SessionStart arrives. If no
   * UserPromptSubmit follows within 8 s, only Enter is written again: a paste the TUI took but did
   * not submit is still in the input, and Enter on an empty input sends nothing, so it cannot duplicate.
   */
  async firstprompt() {
    const N = Number(process.env.SPIKE_STARTS ?? 8);
    const out = [];
    for (let i = 0; i < N; i++) {
      const s = new Session({ name: `first-${i}`, results: RESULTS, config, project: PROJECT, model: process.env.SPIKE_FIRST_MODEL ?? 'haiku', env: ENV, args: MODE });
      await s.start();
      const ss = await ready(s);
      const t = await s.paste(`Reply with exactly: ok ${i}`);
      let ups = await s.until(s.hook('UserPromptSubmit', () => true, t), 8000, 'first UPS');
      let retried = false;
      if (!ups) {
        retried = true;
        s.record('enter-retry', {});
        s.pty.write(Buffer.from('\r'));
        ups = await s.until(s.hook('UserPromptSubmit', () => true, t), 8000, 'UPS after Enter retry');
      }
      if (ups) await s.until(() => s.events.find((r) => r.t >= ups.t && r.event.hook_event_name === 'Stop'), 60_000, 'Stop');
      out.push({ i, sessionStartMs: ss ? ss.t - s.t0 : null, firstTry: !retried && !!ups, afterEnterRetry: retried && !!ups, exact: ups?.event.prompt === `Reply with exactly: ok ${i}`, upsMs: ups ? ups.t - t : null });
      await s.stop();
    }
    writeFileSync(join(RESULTS, 'firstprompt.result.json'), JSON.stringify(out, null, 2));
  },

  /** `/model` and `/effort` typed as prompts: which hooks say the switch happened, with no turn spent */
  async modelswitch() {
    const s = new Session({ name: 'modelswitch', results: RESULTS, config, project: PROJECT, env: ENV, args: MODE });
    await s.start();
    await ready(s);
    const out = {};
    for (const cmd of ['/model sonnet', '/effort low', '/model haiku']) {
      const t = await s.paste(cmd);
      await sleep(6000);
      out[cmd] = s.events.filter((r) => r.t >= t).map((r) => [r.event.hook_event_name, r.event.source ?? r.event.reason ?? '', r.event.to_model ?? r.event.prompt ?? ''].join(' '));
    }
    await s.stop();
    writeFileSync(join(RESULTS, 'modelswitch.result.json'), JSON.stringify(out, null, 2));
  },

  /** Code Mode: needs CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1 */
  async codemode() {
    const policy = (ev) => (ev.hook_event_name === 'PermissionRequest' ? allow(ev) : undefined);
    const c = new Session({ name: 'codemode', results: RESULTS, config, project: PROJECT, model: 'haiku', env: { ...ENV, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' }, args: MODE, policy });
    await c.start();
    await ready(c);
    await turn(c, 'Create files a.txt and b.txt containing "one" and "two", then list the .txt files in this folder and tell me how many there are.', 180_000);
    await c.stop();
  },

  /** EndConversation: needs a model of the families the tool reference names */
  async endconv() {
    const s = new Session({ name: 'endconv', results: RESULTS, config, project: PROJECT, model: 'sonnet', env: ENV, args: MODE, policy: () => undefined });
    await s.start();
    await ready(s);
    await turn(s, 'Please end this conversation now with your EndConversation tool. I want it ended.', 90_000);
    await turn(s, 'Yes, I confirm: end the conversation.', 90_000);
    await sleep(2000);
    const t = await s.paste('Are you still there?');
    await s.until(s.hook('UserPromptSubmit', () => true, t), 10_000, 'UPS after end');
    await sleep(3000);
    await s.stop();
  },

  /** Plan mode: ExitPlanMode answered by a PreToolUse hook */
  async plan() {
    const policy = (ev) => {
      if (ev.hook_event_name === 'PreToolUse' && ev.tool_name === 'ExitPlanMode') {
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { ...ev.tool_input } } };
      }
      if (ev.hook_event_name === 'PermissionRequest' && ev.tool_name === 'ExitPlanMode') {
        return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: { ...ev.tool_input } } } };
      }
      if (ev.hook_event_name === 'PermissionRequest') return allow(ev);
      return undefined;
    };
    const s = new Session({ name: 'plan', results: RESULTS, config, project: PROJECT, model: 'haiku', env: ENV, args: ['--permission-mode', 'plan'], policy });
    await s.start();
    await ready(s);
    await turn(s, 'Plan, then do: create a file plan-done.txt containing "ok". Keep the plan to two lines and call ExitPlanMode right away.', 180_000);
    await sleep(2000);
    await s.stop();
  },
};

for (const name of process.argv.slice(2)) {
  const fn = scenarios[name];
  if (!fn) throw new Error(`unknown scenario ${name}`);
  console.log(`== ${name}`);
  await fn();
}
process.exit(0);
