// The chat's steps view for a11y-core.spec.mjs (docs/plans/chat-3d-steps.md §4): a finished turn folded
// into one line, the same turn opened onto its steps, and a live step, each judged by axe in both
// themes and at phone width. Chrome has no GPU here, so every piece is its picture.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openTurns } from '../ui/turns.mjs';
import { settle } from './a11y-shared.mjs';

const DONE = 'e2e-a11y-steps-done';
const LIVE = 'e2e-a11y-steps-live';
const FOLDER = '-work-e2e-a11y-steps';
const line = (o) => JSON.stringify(o);

export function seedSteps(configDir) {
  const dir = join(configDir, 'projects', FOLDER);
  mkdirSync(dir, { recursive: true });
  const at = (s) => `2026-01-05T10:00:${String(s).padStart(2, '0')}.000Z`;
  const make = (session) => {
    const base = { cwd: '/work/e2e-a11y-steps', version: '2.1.0', sessionId: session };
    let n = 0;
    return {
      user: (s, text) => ({ ...base, type: 'user', uuid: `${session}-${++n}`, timestamp: at(s), message: { role: 'user', content: text } }),
      say: (s, text) => ({ ...base, type: 'assistant', uuid: `${session}-${++n}`, timestamp: at(s), message: { role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'text', text }] } }),
      call: (s, id, name, input) => ({ ...base, type: 'assistant', uuid: `${session}-${++n}`, timestamp: at(s), message: { role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'tool_use', id, name, input }] } }),
      result: (s, id, content, isError = false) => ({ ...base, type: 'user', uuid: `${session}-${++n}`, timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } }),
    };
  };
  const d = make(DONE);
  writeFileSync(
    join(dir, `${DONE}.jsonl`),
    [
      d.user(0, 'Fix the build'),
      d.call(1, 'a1', 'Read', { file_path: '/work/e2e-a11y-steps/build.ts' }),
      d.result(2, 'a1', 'export {}'),
      d.call(3, 'a2', 'Edit', { file_path: '/work/e2e-a11y-steps/build.ts', old_string: 'export {}', new_string: 'export const ok = 1' }),
      d.result(4, 'a2', 'edited'),
      d.call(5, 'a3', 'Bash', { command: 'pnpm test', description: 'Run the tests' }),
      d.result(9, 'a3', 'FAIL', true),
      d.call(10, 'a4', 'Edit', { file_path: '/work/e2e-a11y-steps/build.ts', old_string: 'ok = 1', new_string: 'ok = 2' }),
      d.result(11, 'a4', 'edited'),
      d.call(12, 'a5', 'Bash', { command: 'pnpm test', description: 'Run the tests again' }),
      d.result(16, 'a5', 'passed'),
      d.say(17, 'The build is fixed.'),
    ]
      .map(line)
      .join('\n'),
  );
  const l = make(LIVE);
  writeFileSync(join(dir, `${LIVE}.jsonl`), [l.user(0, 'Watch the build'), l.call(1, 'b1', 'Bash', { command: 'sleep 600', description: 'Wait' })].map(line).join('\n'));
  return () => rmSync(dir, { recursive: true, force: true });
}

/** The page is handed the live chat's detail as one a process still works on */
const WORKING = `(() => {
  const native = window.fetch;
  window.fetch = async (input, init) => {
    const res = await native(input, init);
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
    if (!res.ok || (init?.method ?? 'GET') !== 'GET' || !url.pathname.endsWith('/chats/${LIVE}')) return res;
    const body = await res.clone().json().catch(() => null);
    if (!body?.chat) return res;
    body.chat.state = 'working';
    body.chat.alive = true;
    return new Response(JSON.stringify(body), { status: res.status, statusText: res.statusText, headers: res.headers });
  };
})();`;

export async function scanSteps(page, scan, problems) {
  const themes = async (where, open) => {
    for (const theme of ['dark', 'light']) {
      await page.eval(`localStorage.setItem('claudio-theme', ${JSON.stringify(theme)}); return true`);
      await open();
      await scan(page, `${theme} ${where}`);
    }
  };
  const folded = async () => {
    await settle(page, `/chats/${DONE}`);
    await page.waitFor(`return !!document.querySelector('.turn-fold[aria-expanded=false]')`, { label: 'the folded turn' });
  };
  const opened = async () => {
    await settle(page, `/chats/${DONE}`);
    await openTurns(page);
    await page.waitFor(`return document.querySelectorAll('.transcript .msg-step[data-step-kind]').length >= 4`, { label: 'the opened turn' });
    // A step's own rows are part of what is read: open the first one
    await page.eval(`document.querySelector('.transcript .msg-step .collapsible-trigger')?.click(); return true`);
    await page.waitFor(`return !!document.querySelector('.transcript .msg-step .call-row')`, { label: 'a step opened onto its rows' });
  };
  try {
    await themes('chat steps, a turn folded', folded);
    await themes('chat steps, a turn opened', opened);
    const remove = await page.onNewDocument(WORKING);
    try {
      await themes('chat steps, a live step', async () => {
        await settle(page, `/chats/${LIVE}`);
        await page.waitFor(`return !!document.querySelector('.transcript .msg-step[data-step-state=live]')`, { label: 'the live step' });
      });
    } finally {
      await remove();
    }
    await page.eval(`localStorage.setItem('claudio-theme', 'dark'); return true`);
    await page.viewport(420, 900);
    await folded();
    await scan(page, '420px chat steps, a turn folded');
    await opened();
    await scan(page, '420px chat steps, a turn opened');
  } catch (error) {
    problems.push(`the chat's steps could not be scanned: ${error.message.split('\n')[0]}`);
  } finally {
    await page.viewport(1440, 900);
    await page.eval(`localStorage.setItem('claudio-theme', 'dark'); return true`);
  }
}
