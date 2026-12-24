#!/usr/bin/env node
// Writes the whole OpenAPI 3.1 document the API serves at /openapi.json to a file, without
// listening on a port, signing in or reading the real ~/.claude:
//
//   pnpm --filter @claudio/api openapi:export <path>
//
// The public website's API reference is generated from that file (apps/site/src/api/openapi.json),
// and the site's tests compare the committed copy with a fresh export, so the reference cannot
// drift from the routes. Runs under tsx, since the app is TypeScript source.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const target = process.argv[2];
if (!target) {
  console.error('usage: export-openapi.mjs <path of the JSON file to write>');
  process.exit(2);
}
// Resolved before anything changes directory: pnpm runs the script from apps/api, and a path
// relative to where the person typed the command is what they mean
const out = resolve(process.env.INIT_CWD ?? process.cwd(), target);

const root = mkdtempSync(join(tmpdir(), 'claudio-openapi-'));
// Some modules read these from the environment rather than from the config they are handed, so
// both point at the throwaway folder; a CLI that does not exist means nothing is ever spawned
const isolated = {
  CLAUDE_BIN: join(root, 'no-claude'),
  CLAUDE_CONFIG_DIR: join(root, 'claude'),
  CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
  CLAUDIO_DATA_DIR: join(root, 'data'),
};
Object.assign(process.env, isolated, { LOG_LEVEL: 'silent' });

let core;
let app;
try {
  const { Core, loadConfig } = await import('@claudio/core');
  const { buildApp } = await import('../src/app.ts');
  core = new Core(loadConfig(isolated));
  app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  const res = await app.inject('/openapi.json');
  if (res.statusCode !== 200) throw new Error(`/openapi.json answered ${res.statusCode}: ${res.body.slice(0, 200)}`);
  const document = res.json();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(document, null, 2)}\n`);
  const operations = Object.values(document.paths ?? {}).reduce((n, methods) => n + Object.keys(methods).length, 0);
  console.log(`wrote ${out}: ${operations} operations, ${Object.keys(document.components?.schemas ?? {}).length} schemas`);
} finally {
  await app?.close();
  await core?.shutdown();
  rmSync(root, { recursive: true, force: true });
}
