import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { JournalEntry, MemoryEntry, MemorySearchResult, Project } from '@claudio/shared';
import { Core, loadConfig } from '@claudio/core';
import { buildApp } from '../src/app.ts';

// The memory search routes over a real core with scratch dirs and a missing CLI: nothing here spawns
// Claude or reads the real ~/.claude.
let app: FastifyInstance;
let core: Core;
let root: string;

const json = (body: unknown) => ({ payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

async function importProject(name: string, claudeMd: string): Promise<Project> {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-api-memory-search-project-'));
  writeFileSync(join(dir, 'CLAUDE.md'), claudeMd);
  const res = await app.inject({ method: 'POST', url: '/api/projects/import', ...json({ path: dir, name, modules: ['memory'] }) });
  assert.equal(res.statusCode, 201, res.body);
  return res.json<Project>();
}

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'claudio-api-memory-search-'));
  mkdirSync(join(root, 'claude'), { recursive: true });
  writeFileSync(join(root, 'claude', 'CLAUDE.md'), '# Habits\n\nAlways answer about the axolotl briefly.\n');
  core = new Core(
    loadConfig({
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: join(root, 'data'),
    }),
  );
  app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
});

after(async () => {
  await app.close();
  await core.shutdown();
});

test('memory search finds every level, a project search keeps to its project, and a hit reads whole by its ref', async () => {
  const alpha = await importProject('Alpha', '# Alpha\n\nThe axolotl tank needs filters.\n');
  const beta = await importProject('Beta', '# Beta\n\nNo axolotl here, only fish.\n');
  const written = await app.inject({ method: 'POST', url: `/api/projects/${alpha.id}/journal`, ...json({ kind: 'decision', text: 'Feed the axolotl twice a week' }) });
  assert.equal(written.statusCode, 201, written.body);
  const entry = written.json<JournalEntry>();
  // The project's files were read when it was imported: the pass that catches them is the next search's
  core.memoryIndex.syncFiles();

  const all = await app.inject({ method: 'GET', url: '/api/memory/search?q=axolotl&limit=20' });
  assert.equal(all.statusCode, 200, all.body);
  const result = all.json<MemorySearchResult>();
  assert.equal(result.query, 'axolotl');
  assert.deepEqual(result.hits.map((h) => `${h.level}:${h.kind}:${h.projectId ?? '-'}`).sort(), [
    `project:instructions:${alpha.id}`,
    `project:instructions:${beta.id}`,
    `project:journal:${alpha.id}`,
    'user:instructions:-',
  ].sort());

  const inAlpha = (await app.inject({ method: 'GET', url: `/api/projects/${alpha.id}/memory/search?q=axolotl&levels=project&kinds=journal` })).json<MemorySearchResult>();
  assert.deepEqual(inAlpha.hits.map((h) => h.ref), [`journal:${entry.id}`]);
  const scoped = (await app.inject({ method: 'GET', url: `/api/projects/${alpha.id}/memory/search?q=axolotl` })).json<MemorySearchResult>();
  assert.ok(scoped.hits.every((h) => h.projectId === alpha.id || h.level === 'user'));
  assert.equal(scoped.hits.length, 3);

  const read = await app.inject({ method: 'GET', url: `/api/memory/entries/${encodeURIComponent(`journal:${entry.id}`)}` });
  assert.equal(read.statusCode, 200, read.body);
  const whole = read.json<MemoryEntry>();
  assert.equal(whole.text, 'Feed the axolotl twice a week');
  assert.equal(whole.label, 'decision');
});

test('memory search refuses a missing query, an unknown level and an unknown project, and an unknown ref is 404', async () => {
  assert.equal((await app.inject({ method: 'GET', url: '/api/memory/search' })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/api/memory/search?q=x&levels=team' })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/api/memory/search?q=x&limit=0' })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/api/projects/nope/memory/search?q=x' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/memory/entries/journal:nope' })).statusCode, 404);
  // The routes' static segments win over `/memory/:project`
  assert.equal((await app.inject({ method: 'GET', url: '/api/memory/search?q=nothing-matches-this' })).json<MemorySearchResult>().hits.length, 0);
});
