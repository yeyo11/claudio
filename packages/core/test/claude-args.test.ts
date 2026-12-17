import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { ChatManager, type NewChat } from '../src/chats.ts';
import { Db } from '../src/db.ts';
import type { PermissionBroker } from '../src/permissions.ts';
import type { UploadStore } from '../src/uploads.ts';
import { tempConfig } from './helpers.ts';

// The argv a chat hands the CLI, and the command wrapping it, pinned over the option matrix. The
// expectations live in fixtures/golden/claude-args.json; moving the code that builds them must not
// change a byte. UPDATE_GOLDEN=1 rewrites the file, which a change of behaviour has to justify.

const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url));
const GOLDEN = fileURLToPath(new URL('./fixtures/golden/claude-args.json', import.meta.url));
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

interface Case {
  name: string;
  chat?: Partial<NewChat>;
  /** What to do after the first turn: continue the chat in place, or in a copy */
  then?: 'resume' | 'fork';
  host?: boolean;
  /** The rewind point the resume names */
  resumeAt?: string;
}

const ASKED = { workspaceId: null, allowedTools: [], maxTurns: null, maxBudgetUsd: 1, schema: false };

const CASES: Case[] = [
  { name: 'new' },
  { name: 'new, model and effort', chat: { model: 'opus', effort: 'high' } },
  { name: 'resume', then: 'resume' },
  { name: 'fork', then: 'fork' },
  { name: 'confined', chat: { confine: { tools: ['Read', 'Grep'], settingSources: [] } } },
  { name: 'confined with settings', chat: { confine: { tools: [], settingSources: ['user', 'project'] } } },
  { name: 'worktree', chat: { worktree: 'wt-one' } },
  { name: 'budget', chat: { maxBudgetUsd: 2.5 } },
  { name: 'no budget when zero', chat: { maxBudgetUsd: 0 } },
  { name: 'schema', chat: { jsonSchema: { type: 'object', properties: { verdict: { type: 'string' } } } } },
  { name: 'host prompts', host: true, chat: { permissionPrompts: 'host' } },
  { name: 'host prompts with nobody listening', chat: { permissionPrompts: 'host' } },
  {
    name: 'mcp and tool lists',
    chat: { allowedTools: ['Read', 'Bash(git status:*)'], disallowedTools: ['Write'], mcp: { config: '/tmp/mcp.json', servers: [] } as unknown as NewChat['mcp'] },
  },
  { name: 'agent', chat: { agent: 'reviewer', agentsFile: '/tmp/agents.json', appendSystemPrompt: 'be brief', systemPromptSnapshot: 'off' } },
  { name: 'max turns', chat: { maxTurns: 6 } },
  { name: 'fallback model', chat: { model: 'opus', fallbackModel: 'sonnet' } },
  { name: 'thinking budget', chat: { thinking: 'adaptive', maxThinkingTokens: 8000, thinkingDisplay: 'summarized' } },
  { name: 'resume at a message', then: 'resume', resumeAt: 'msg-1' },
  { name: 'no uploads', chat: { uploads: false } },
  { name: 'internal', chat: { internal: true } },
  // A `/v1` chat whose client tools may share Claude Code's names: none of the CLI's tools, a resume too
  { name: 'no built-in tools', chat: { apiAsked: { ...ASKED, builtinTools: [] } } },
  { name: 'no built-in tools, resumed', then: 'resume', chat: { apiAsked: { ...ASKED, builtinTools: [] } } },
  // A confinement's own list is the one `--tools`, whatever else the chat carries
  { name: 'confined beats no built-in tools', chat: { confine: { tools: ['Read'], settingSources: [] }, apiAsked: { ...ASKED, builtinTools: [] } } },
  { name: 'bypass mode', chat: { permissionMode: 'bypassPermissions' } },
  // The settings file and the hook events, and neither `--bare` nor `--safe-mode`; this CLI never arms, so the run fails at once
  {
    name: 'guarded',
    chat: { guards: { rules: ['integrity', 'push'], mode: 'enforce', settingsPath: '/guards/0123456789abcdef.settings.json', rulesSha256: '0'.repeat(64) } },
  },
  {
    name: 'guarded resume',
    then: 'resume',
    chat: { guards: { rules: ['integrity', 'push'], mode: 'enforce', settingsPath: '/guards/0123456789abcdef.settings.json', rulesSha256: '0'.repeat(64) } },
  },
];

/** Resolves once `file` holds `count` lines: the stand-in writes its line as it starts */
async function spawned(file: string, count: number): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).length : 0;
    if (lines >= count) return;
    if (Date.now() > deadline) throw new Error(`${file} has ${String(lines)} of the ${String(count)} starts it waits for`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * The stand-in, run with the case's own spawns file. The variable is set in a launcher rather than in
 * this process's environment, which every case shares, so the cases can run side by side.
 */
function launcher(dir: string, slug: string, spawns: string): string {
  const bin = join(dir, `${slug}.mjs`);
  const source = [
    '#!/usr/bin/env node',
    `process.env.FAKE_CLAUDE_SPAWNS = ${JSON.stringify(spawns)};`,
    `await import(${JSON.stringify(pathToFileURL(FAKE_CLAUDE).href)});`,
  ];
  writeFileSync(bin, `${source.join('\n')}\n`, { mode: 0o755 });
  return bin;
}

async function argvOf(c: Case, dir: string): Promise<string[][]> {
  const slug = c.name.replace(/\W+/g, '-');
  const spawns = join(dir, `${slug}.spawns`);
  const config = { ...tempConfig(), claudeBin: launcher(dir, slug, spawns) };
  const db = new Db(config);
  const chats = new ChatManager(config, db);
  chats.uploads = { dir: '/uploads' } as unknown as UploadStore;
  if (c.host) chats.permissions = { denyAllFor: () => undefined } as unknown as PermissionBroker;
  // A guarded process of the stand-in never arms, so it would sit until the arming deadline. Its argv,
  // written as it starts, is all the case needs: then it is stopped
  const ended = async (id: string, starts: number): Promise<void> => {
    if (c.chat?.guards) {
      await spawned(spawns, starts);
      chats.stop(id);
    }
    await chats.exited(id);
  };
  try {
    const first = chats.start({ prompt: 'hello', name: 'golden', keepAlive: false, ...c.chat });
    await ended(first.id, 1);
    if (c.then === 'resume') {
      chats.resume(first.id, { prompt: 'again', keepAlive: false, ...(c.chat?.model ? { model: c.chat.model } : {}), ...(c.resumeAt ? { resumeSessionAt: c.resumeAt } : {}) });
      await ended(first.id, 2);
    } else if (c.then === 'fork') {
      // keepAlive is not a fork option in the types, and the manager honours it all the same
      const request = { prompt: 'again', keepAlive: false };
      const copy = chats.fork(first.id, request, { cwd: first.cwd, name: 'golden', model: null });
      await ended(copy.id, 2);
    }
  } finally {
    chats.stopAll();
    db.close();
  }
  const ids = new Map<string, string>();
  return readFileSync(spawns, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) =>
      line
        .replace(/^\d+ /, '')
        .replace(UUID, (id) => {
          if (!ids.has(id)) ids.set(id, `<chat-${String(ids.size + 1)}>`);
          return ids.get(id) ?? id;
        })
        .split(' '),
    );
}

test('the argv and command of a chat are what they were before chats.ts was split', async () => {
  const dir = join(tempConfig().dataDir, 'args');
  mkdirSync(dir, { recursive: true });
  const actual: Record<string, string[][]> = {};
  // A case is a process start or two, about a quarter of a second each: a few run at a time
  const results: string[][][] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let at = next++; at < CASES.length; at = next++) {
      const c = CASES[at];
      if (c) results[at] = await argvOf(c, dir);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  CASES.forEach((c, at) => {
    actual[c.name] = results[at] ?? [];
  });
  for (const [name, argvs] of Object.entries(actual)) {
    assert.ok(argvs.every((argv) => !argv.includes('--bare') && !argv.includes('--safe-mode')), `${name} has no --bare or --safe-mode`);
  }
  assert.ok(actual.guarded?.[0]?.includes('--include-hook-events'));
  assert.ok(!actual.new?.[0]?.includes('--settings'));
  // A missing golden is a failure: writing it would make the test pass on whatever it saw first
  if (process.env.UPDATE_GOLDEN) writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`);
  assert.ok(existsSync(GOLDEN), 'golden claude-args.json is missing: run with UPDATE_GOLDEN=1 to record it');
  assert.deepEqual(actual, JSON.parse(readFileSync(GOLDEN, 'utf8')));
});
