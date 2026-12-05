import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Core, loadConfig } from '@claudio/core';
import { buildApp } from '../src/app.ts';
import { SLOW_REQUEST_MS } from '../src/request-log.ts';

interface Line {
  msg?: string;
  url?: string;
  req?: { url?: string };
  res?: { statusCode?: number };
}

async function wrapper(t: TestContext, logLevel: string) {
  const root = mkdtempSync(join(tmpdir(), 'claudio-request-log-'));
  const core = new Core(
    loadConfig({
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: join(root, 'data'),
    }),
  );
  const lines: Line[] = [];
  const app = await buildApp(core, { logLevel, logStream: { write: (line) => lines.push(JSON.parse(line) as Line) }, webDist: join(root, 'no-ui') });
  app.get('/test/ok', async () => ({}));
  app.get('/test/boom', async () => {
    throw new TypeError('boom');
  });
  app.get('/test/unavailable', async (_req, reply) => reply.code(503).send({}));
  app.get('/test/slow', async () => {
    await new Promise((resolve) => setTimeout(resolve, SLOW_REQUEST_MS + 50));
    return {};
  });
  t.after(async () => {
    await app.close();
    await core.shutdown();
  });
  /** The lines a request to `url` left, once its response has been logged */
  const ask = async (url: string): Promise<Line[]> => {
    const from = lines.length;
    await app.inject({ method: 'GET', url });
    await new Promise((resolve) => setImmediate(resolve));
    return lines.slice(from);
  };
  return { ask };
}

test('a request that went well writes no line', async (t) => {
  const { ask } = await wrapper(t, 'info');
  assert.deepEqual(await ask('/test/ok'), []);
});

test('a request that failed on our side says which one it was, without its credentials', async (t) => {
  const { ask } = await wrapper(t, 'info');
  // Thrown: the error handler's line, with the cause, and no second one for the same failure
  const thrown = await ask('/test/boom?token=secret');
  assert.deepEqual(thrown.map((line) => [line.msg, line.url]), [['request failed', '/test/boom?token=[redacted]']]);
  assert.ok(!JSON.stringify(thrown).includes('secret'));
  // Answered without throwing: only the completion knows
  const answered = await ask('/test/unavailable');
  assert.deepEqual(answered.map((line) => [line.msg, line.req?.url, line.res?.statusCode]), [['request failed', '/test/unavailable', 503]]);
});

test('a slow request writes a line', async (t) => {
  const { ask } = await wrapper(t, 'info');
  assert.deepEqual((await ask('/test/slow')).map((line) => [line.msg, line.req?.url]), [['slow request', '/test/slow']]);
});

test('LOG_LEVEL debug writes every request', async (t) => {
  const { ask } = await wrapper(t, 'debug');
  const messages = (await ask('/test/ok')).map((line) => line.msg);
  assert.ok(messages.includes('incoming request'));
  assert.ok(messages.includes('request completed'));
});
