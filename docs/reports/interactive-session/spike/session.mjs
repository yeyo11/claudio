// An interactive `claude` in a PTY, driven without reading the screen.
//
// Input: bracketed paste + Enter written to the PTY (the only TUI detail the design depends on).
// Output: hook events over a Unix socket (`hook.mjs`) and the session transcript JSONL, tailed.
// The PTY's output is drained and counted, never parsed: a PTY whose master is not read blocks the
// child once the kernel buffer fills, so the bytes must be consumed even though nobody looks at them.
// `SPIKE_SCREEN_DUMP=<file>` writes the raw bytes to a file for the investigator only (to find out
// what a blocked start was waiting on); no measurement reads it.
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { appendFileSync, existsSync, openSync, readSync, closeSync, statSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));

/** node-pty, the repo's PTY dependency: resolved from packages/core, or SPIKE_NODE_PTY */
export function loadPty() {
  const candidates = [
    process.env.SPIKE_NODE_PTY,
    join(here, '../../../../packages/core/package.json'),
    '/home/yeyo/Escritorio/claudio/packages/core/package.json',
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (c.endsWith('package.json')) return createRequire(c)('node-pty');
      return createRequire(import.meta.url)(c);
    } catch {
      // next
    }
  }
  throw new Error('node-pty not found: run pnpm install, or set SPIKE_NODE_PTY');
}

export const HOOK_EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PermissionDenied', 'PostToolUse',
  'PostToolUseFailure', 'PostToolBatch', 'Notification', 'MessageDisplay', 'SubagentStart', 'SubagentStop',
  'Stop', 'StopFailure', 'SessionEnd', 'PreCompact', 'PostCompact', 'PreModelSwitch',
  'PostModelSwitch', 'Elicitation',
];

export function settingsFile(dir, extra = {}) {
  const hooks = {};
  for (const name of HOOK_EVENTS) {
    hooks[name] = [{ hooks: [{ type: 'command', command: `node ${join(here, 'hook.mjs')}`, timeout: 120 }] }];
  }
  const file = join(dir, 'spike-settings.json');
  writeFileSync(file, JSON.stringify({ hooks, ...extra }, null, 2));
  return file;
}

/** A scratch CLAUDE_CONFIG_DIR with only the owner's credentials file copied in, and the project trusted */
export function scratch(root, { credentials, project, trust = true }) {
  const config = join(root, 'config');
  mkdirSync(config, { recursive: true });
  mkdirSync(project, { recursive: true });
  // Copied once: the CLI refreshes an expired token in place, and copying the source again would
  // hand the next run a refresh token that has already been rotated.
  if (credentials && !existsSync(join(config, '.credentials.json'))) writeFileSync(join(config, '.credentials.json'), readAll(credentials), { mode: 0o600 });
  // `projects[<path>].hasTrustDialogAccepted` is documented in permissions.md ("trust it by hand").
  // Merged into what the CLI wrote before: it keeps one-time answers there (Code Mode's consent).
  const file = join(config, '.claude.json');
  const state = existsSync(file) ? JSON.parse(readAll(file).toString('utf8')) : {};
  if (trust) state.projects = { ...state.projects, [project]: { ...state.projects?.[project], hasTrustDialogAccepted: true } };
  if (process.env.SPIKE_ONBOARDED === '1') state.hasCompletedOnboarding = true;
  writeFileSync(file, JSON.stringify(state));
  return config;
}

function readAll(file) {
  const fd = openSync(file, 'r');
  const size = statSync(file).size;
  const buf = Buffer.alloc(size);
  readSync(fd, buf, 0, size, 0);
  closeSync(fd);
  return buf;
}

export class Session {
  constructor({ name, results, config, project, model = 'haiku', args = [], env = {}, policy = () => undefined, settingsExtra = {}, sessionId }) {
    this.name = name;
    this.results = results;
    this.config = config;
    this.project = project;
    this.model = model;
    this.args = args;
    this.env = env;
    this.policy = policy;
    this.settingsExtra = settingsExtra;
    this.sessionId = sessionId ?? randomUUID();
    this.events = [];
    this.lines = [];
    this.waiters = [];
    this.ptyBytes = 0;
    this.transcriptPath = null;
    this.offset = 0;
    this.partial = '';
    this.exited = null;
    this.log = join(results, `${name}.events.jsonl`);
    this.t0 = Date.now();
  }

  record(kind, data) {
    const row = { t: Date.now(), rel: Date.now() - this.t0, kind, ...data };
    appendFileSync(this.log, JSON.stringify(row) + '\n');
    return row;
  }

  async start() {
    mkdirSync(this.results, { recursive: true });
    this.sock = join(this.results, `${this.name}.sock`);
    if (existsSync(this.sock)) rmSync(this.sock);
    this.server = createServer((c) => {
      let buf = '';
      c.on('data', (d) => {
        buf += d.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        const msg = JSON.parse(buf.slice(0, nl));
        const ev = msg.event;
        const row = this.record('hook', { hookT: msg.t, event: ev });
        this.events.push(row);
        if (!this.transcriptPath && ev.transcript_path) this.transcriptPath = ev.transcript_path;
        let output;
        try {
          output = this.policy(ev, this);
        } catch (e) {
          this.record('policy-error', { error: String(e) });
        }
        if (output) this.record('hook-answer', { hook: ev.hook_event_name, output });
        c.end(JSON.stringify({ output: output ?? null }) + '\n');
        this.wake();
      });
    });
    await new Promise((r) => this.server.listen(this.sock, r));
    const settings = settingsFile(this.results, this.settingsExtra);
    const pty = loadPty();
    // The spike itself runs under a Claude Code session: what that session exports (notably
    // CLAUDE_CODE_CHILD_SESSION, which turns transcript saving off in 2.1.334) must not reach the child.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CLAUDECODE|ANTHROPIC|CLAUDIO)/.test(k)));
    const env = { ...inherited, CLAUDE_CONFIG_DIR: this.config, SPIKE_SOCK: this.sock, CLAUDE_CODE_ARTIFACT_AUTO_OPEN: '0', DISABLE_AUTOUPDATER: '1', TERM: 'xterm-256color', ...this.env };
    for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
    const args = ['--settings', settings, '--model', this.model, ...this.args];
    if (!this.args.includes('--resume')) args.push('--session-id', this.sessionId);
    this.record('spawn', { args, cwd: this.project });
    this.pty = pty.spawn('claude', args, { name: 'xterm-256color', cols: 120, rows: 40, cwd: this.project, env, encoding: null });
    const dump = process.env.SPIKE_SCREEN_DUMP;
    this.pty.onData((d) => {
      this.ptyBytes += d.length;
      if (dump) appendFileSync(`${dump}.${this.name}`, d);
    });
    this.pty.onExit((e) => {
      this.exited = e;
      this.record('exit', { exit: e });
      this.wake();
    });
    this.tailTimer = setInterval(() => this.tail(), 20);
  }

  tail() {
    if (!this.transcriptPath || !existsSync(this.transcriptPath)) return;
    const size = statSync(this.transcriptPath).size;
    if (size <= this.offset) return;
    const fd = openSync(this.transcriptPath, 'r');
    const buf = Buffer.alloc(size - this.offset);
    readSync(fd, buf, 0, buf.length, this.offset);
    closeSync(fd);
    this.offset = size;
    const text = this.partial + buf.toString('utf8');
    const parts = text.split('\n');
    this.partial = parts.pop() ?? '';
    for (const p of parts) {
      if (!p.trim()) continue;
      let line;
      try {
        line = JSON.parse(p);
      } catch {
        continue;
      }
      const row = this.record('transcript', { line });
      this.lines.push(row);
    }
    this.wake();
  }

  wake() {
    for (const w of [...this.waiters]) {
      const hit = w.test();
      if (hit) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.resolve(hit);
      }
    }
  }

  /** Resolves with the first value `test` returns truthy, re-checked on each hook event and transcript line */
  until(test, timeoutMs = 120_000, label = 'condition') {
    const now = test();
    if (now) return Promise.resolve(now);
    return new Promise((resolve) => {
      const w = { test, resolve };
      this.waiters.push(w);
      setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) {
          this.waiters.splice(i, 1);
          this.record('timeout', { label });
          resolve(null);
        }
      }, timeoutMs).unref();
    });
  }

  hook(name, pred = () => true, after = 0) {
    return () => this.events.find((r) => r.t >= after && r.event.hook_event_name === name && pred(r.event));
  }

  /** The text of a prompt as it must reach the PTY: the end-of-paste marker inside it would close the paste early */
  static sanitize(text) {
    // Run 1 showed an ESC inside a paste eats the next character (Alt+key) and C0 controls vanish:
    // keep only tab and newline, and turn CRLF into LF.
    return text.replace(/\x1b\[20[01]~/g, '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  }

  /** Bracketed paste + Enter. Returns the time the Enter was written. */
  async paste(text, { enterDelayMs = 150 } = {}) {
    const body = Session.sanitize(text);
    const t = Date.now();
    this.record('paste', { text: body, length: body.length });
    this.pty.write(Buffer.from(`\x1b[200~${body}\x1b[201~`, 'utf8'));
    await sleep(enterDelayMs);
    this.pty.write(Buffer.from('\r'));
    this.record('enter', { pasteT: t });
    return t;
  }

  signal(sig) {
    this.record('signal', { sig });
    try {
      process.kill(this.pty.pid, sig);
    } catch (e) {
      this.record('signal-error', { error: String(e) });
    }
  }

  async stop({ graceMs = 5000 } = {}) {
    if (!this.exited) {
      this.signal('SIGTERM');
      await this.until(() => this.exited, graceMs, 'exit after SIGTERM');
      if (!this.exited) this.signal('SIGKILL');
    }
    await sleep(200);
    this.tail();
    clearInterval(this.tailTimer);
    this.server.close();
    this.record('summary', { ptyBytes: this.ptyBytes, hookEvents: this.events.length, transcriptLines: this.lines.length });
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
