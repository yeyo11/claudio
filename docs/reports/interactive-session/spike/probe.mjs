#!/usr/bin/env node
// Start a session, wait, stop: no prompt. With SPIKE_SCREEN_DUMP it shows the investigator what the
// TUI was showing at start (onboarding, dialogs, warnings); no measurement reads it.
import { join } from 'node:path';
import { Session, sleep } from './session.mjs';

const ROOT = process.env.SPIKE_ROOT ?? '/tmp/is-spike';
const extraEnv = process.env.SPIKE_PROBE_ENV ? JSON.parse(process.env.SPIKE_PROBE_ENV) : {};
const s = new Session({ name: 'probe', results: join(ROOT, 'results'), config: join(ROOT, 'config'), project: join(ROOT, 'project'), env: process.env.SPIKE_ONBOARDED === '1' ? extraEnv : { IS_DEMO: '1', ...extraEnv }, args: ['--permission-mode', 'default'] });
await s.start();
if (process.env.SPIKE_PROBE_KEYS) {
  await sleep(4000);
  s.record('person-keys', { keys: process.env.SPIKE_PROBE_KEYS });
  s.pty.write(Buffer.from(JSON.parse(process.env.SPIKE_PROBE_KEYS)));
}
await sleep(Number(process.env.SPIKE_PROBE_MS ?? 8000));
await s.stop();
process.exit(0);
