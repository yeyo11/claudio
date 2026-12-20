import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';
import { LIMIT_RESET_TEXT } from '@claudio/shared';
import { ChatManager } from '../src/chats.ts';
import { Db } from '../src/db.ts';
import { ClaudeCodeDriver } from '../src/providers/claude-code/driver.ts';
import { defaultProvidersSettings, defaultRotationSettings } from '../src/providers/settings.ts';
import { ProviderRotation } from '../src/rotation.ts';
import { SessionStore } from '../src/sessions.ts';
import { tempConfig } from './helpers.ts';

// What a chat is sent when it goes on after a limit (decision 8 of
// docs/decisions/limit-refusals-that-pass.md): Claudio's sentence when the session holds the message
// of the turn that died, and that message only when it never got there. The fake reads a message back
// before its 429, as the CLI does; `FAKE-UNREAD` is one it never took.

const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const LIMITED = 'FAKE-LIMIT-REPORTED-ONCE\nPaint the blue door';
const UNREAD = `${LIMITED}\nFAKE-UNREAD`;
const HOUR = 3_600_000;

const waitFor = async (check: () => boolean, ms = 20_000): Promise<void> => {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 15));
  }
};

function boot(t: TestContext, config = { ...tempConfig(), claudeBin: FAKE_CLAUDE }) {
  const prompts = join(config.dataDir, 'prompts.log');
  process.env.FAKE_CLAUDE_PROMPTS = prompts;
  const db = new Db(config);
  const chats = new ChatManager(config, db, [new ClaudeCodeDriver(FAKE_CLAUDE)]);
  const settings = defaultProvidersSettings(['claude-code']);
  settings.rotation = defaultRotationSettings();
  let offset = 0;
  const rotation = new ProviderRotation({
    db,
    runtime: chats,
    settings: () => settings,
    projectProviders: () => null,
    projectOf: () => null,
    emit: () => undefined,
    now: () => Date.now() + offset,
    pollMs: HOUR,
    slackMs: 0,
    sweepMs: HOUR,
  });
  rotation.start();
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    void rotation.close();
    chats.stopAll();
    db.close();
    delete process.env.FAKE_CLAUDE_PROMPTS;
  };
  t.after(close);
  return {
    config,
    db,
    chats,
    rotation,
    close,
    sent: (): string[] => (existsSync(prompts) ? readFileSync(prompts, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { prompt: string }).prompt) : []),
    skip: (ms: number) => {
      offset += ms;
    },
    limited: async (prompt: string, extra: Partial<Parameters<ChatManager['start']>[0]> = {}): Promise<string> => {
      const chat = chats.start({ prompt, name: 'limited', keepAlive: false, ...extra });
      await chats.exited(chat.id);
      return chat.id;
    },
    /** The id of the chat's first message, as the page has it */
    firstId: (id: string): string => chats.events(id).flatMap((e) => (e.kind === 'message' && e.entry?.role === 'user' && e.entry.uuid ? [e.entry.uuid] : []))[0] ?? '',
  };
}

/** The session's transcript with these lines, where the CLI writes it */
function transcript(config: ReturnType<typeof tempConfig>, id: string, lines: object[]): void {
  const dir = join(config.projectsDir, '-work');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
}

test("the automatic resume at the reset continues the session, and the person's message is not sent again", async (t) => {
  const p = boot(t);
  const id = await p.limited(LIMITED);
  assert.ok(p.rotation.waitFor(id));
  p.skip(2 * HOUR);
  await p.rotation.sweep();
  await waitFor(() => p.sent().length === 2);
  assert.deepEqual(p.sent(), [LIMITED, LIMIT_RESET_TEXT]);
});

test("Run now continues the session, and the person's message is not sent again", async (t) => {
  const p = boot(t);
  const id = await p.limited(LIMITED);
  const wait = p.rotation.waitFor(id);
  assert.ok(wait);
  await p.rotation.runNow(wait.id);
  await waitFor(() => p.sent().length === 2);
  assert.deepEqual(p.sent(), [LIMITED, LIMIT_RESET_TEXT]);
  assert.equal(p.db.providerMove(wait.id)?.state, 'resumed');
});

test('a message that never reached the session is sent once, as it was and under its own id', async (t) => {
  const p = boot(t);
  const id = await p.limited(UNREAD);
  const first = p.firstId(id);
  const wait = p.rotation.waitFor(id);
  assert.ok(wait && first);
  await p.rotation.runNow(wait.id);
  await waitFor(() => p.sent().length === 2);
  await p.chats.exited(id);
  assert.deepEqual(p.sent(), [UNREAD, UNREAD], 'the first went nowhere; this one is it');
  assert.equal(p.firstId(id), first);
  const ids = new Set(p.chats.events(id).flatMap((e) => (e.kind === 'message' && e.entry?.role === 'user' ? [e.entry.uuid] : [])));
  assert.equal(ids.size, 1, 'the page keeps one bubble for it');
});

test('a message the transcript holds is not sent again, though nothing read it back', async (t) => {
  const p = boot(t);
  await p.chats.restore(new SessionStore(p.config));
  const id = await p.limited(UNREAD);
  transcript(p.config, id, [{ type: 'user', uuid: p.firstId(id), sessionId: id, message: { role: 'user', content: [{ type: 'text', text: UNREAD }] } }]);
  assert.equal(await p.chats.replayLastTurn(id), true);
  await waitFor(() => p.sent().length === 2);
  assert.deepEqual(p.sent(), [UNREAD, LIMIT_RESET_TEXT]);
});

test("after a restart, the wait's row and the transcript still tell a message that never arrived from one that did", async (t) => {
  for (const arrived of [true, false]) {
    const before = boot(t);
    const id = await before.limited(UNREAD);
    const wait = before.rotation.waitFor(id);
    assert.ok(wait);
    if (arrived) transcript(before.config, id, [{ type: 'user', uuid: before.firstId(id), sessionId: id, message: { role: 'user', content: 'x' } }]);
    before.close();
    const after = boot(t, before.config);
    await after.chats.restore(new SessionStore(after.config));
    await after.rotation.runNow(wait.id);
    await waitFor(() => after.sent().length === 2);
    assert.deepEqual(after.sent(), [UNREAD, arrived ? LIMIT_RESET_TEXT : UNREAD], arrived ? 'it arrived' : 'it never did');
    after.close();
  }
});

test('a turn held to a JSON schema still gets its exact prompt again', async (t) => {
  const p = boot(t);
  const id = await p.limited(LIMITED, { jsonSchema: { type: 'object' } });
  assert.equal(await p.chats.replayLastTurn(id), true);
  await waitFor(() => p.sent().length === 2);
  assert.deepEqual(p.sent(), [LIMITED, LIMITED]);
});

test("a message counts as the session's by its own line, whole or read mid-turn, never by the CLI's notes about it", async (t) => {
  const p = boot(t);
  const sessions = new SessionStore(p.config);
  transcript(p.config, 's1', [
    { type: 'queue-operation', operation: 'enqueue', uuid: 'queued', content: 'only queued' },
    { type: 'last-prompt', lastPrompt: 'only queued' },
    { type: 'user', uuid: 'whole', parentUuid: 'parent', message: { role: 'user', content: 'say "hi"' } },
    { type: 'attachment', uuid: 'line', attachment: { type: 'queued_command', prompt: 'mid', source_uuid: 'mid-turn' } },
  ]);
  const asked = [{ id: 'queued', text: '' }, { id: 'whole', text: '' }, { id: 'mid-turn', text: '' }, { id: 'parent', text: '' }, { text: 'say "hi"' }, { text: 'only queued' }];
  assert.deepEqual(await sessions.holdsMessages('s1', asked), [false, true, true, false, true, false]);
  assert.deepEqual(await sessions.holdsMessages('no-such-session', [{ id: 'whole', text: '' }]), [false]);
});
