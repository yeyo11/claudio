// The CLI tools docs/plans/cli-tools-audit.md found Claudio ignoring (items 3 to 6), against the fake
// CLI's `tool:` and `ask: AskUserQuestion` steps (e2e/fake-cli/README.md), which answer as the Agent
// SDK reference types each tool:
//   - a ToolSearch row names the tools it loaded, a ReportFindings row lists its findings with file
//     and line, and a PushNotification row says Claudio passed it on;
//   - the PushNotification reaches the bell, with the agent's words;
//   - the chat works in the worktree its agent entered as soon as the call returns, mid-turn, and
//     back where it started after ExitWorktree;
//   - a question can be skipped: the answer says so in words and marks it `unanswered: 'skipped'`.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const fakeCli = true;
export const timeout = 150_000;

const TOOLS = 'CLI-TOOLS-E2E';
const ASK = 'CLI-ASK-E2E';
const MESSAGE = 'E2E: the deploy finished and needs you';
const QUESTIONS = [
  { question: 'Which database should I use?', header: 'Database', options: [{ label: 'Postgres', description: '' }, { label: 'SQLite', description: '' }], multiSelect: false },
  { question: 'Which port?', header: 'Port', options: [{ label: '5432', description: '' }, { label: '6543', description: '' }], multiSelect: false },
];

async function until(condition, label, limit = 30_000) {
  const end = Date.now() + limit;
  for (;;) {
    const value = await condition().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${label}`);
    await sleep(250);
  }
}

/** The opened rows of the chat's calls, by tool name: what the folded line says and what the body shows */
const ROWS = `
  return [...document.querySelectorAll('.transcript .call-row')].map((r) => ({
    name: r.querySelector('.tool-name')?.textContent.trim() ?? '',
    hint: r.querySelector('.tool-hint')?.textContent.trim() ?? '',
    files: [...r.querySelectorAll('.call-files li')].map((li) => li.textContent.trim()),
    findings: [...r.querySelectorAll('.call-findings li')].map((li) => ({
      where: li.querySelector('.call-finding-where code')?.textContent.trim() ?? '',
      kind: li.querySelector('.call-finding-kind')?.textContent.trim() ?? '',
      tags: [...li.querySelectorAll('.badge')].map((b) => b.textContent.trim()),
      summary: li.querySelector('.call-finding-summary')?.textContent.trim() ?? '',
      scenario: li.querySelector('.call-finding-scenario')?.textContent.trim() ?? '',
    })),
    body: r.querySelector('.call-body')?.innerText ?? '',
  }));`;

const openRow = (name) => `
  const row = [...document.querySelectorAll('.transcript .call-row')].find((r) => r.querySelector('.tool-name')?.textContent.trim() === ${JSON.stringify(name)});
  const trigger = row?.querySelector('.collapsible-trigger');
  if (!trigger) return false;
  if (trigger.dataset.state !== 'open') trigger.click();
  return true;`;

export default async ({ page, api, check, dirs, fakeCli: fake }) => {
  const savedScripts = existsSync(fake.scripts) ? readFileSync(fake.scripts, 'utf8') : null;
  // A repository of its own, so EnterWorktree has somewhere to add one
  const repo = join(dirs.workspaceDir, 'e2e-cli-tools');
  rmSync(repo, { recursive: true, force: true });
  mkdirSync(repo, { recursive: true });
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'E2E', GIT_AUTHOR_EMAIL: 'e2e@example.com', GIT_COMMITTER_NAME: 'E2E', GIT_COMMITTER_EMAIL: 'e2e@example.com' } });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'start');
  const hold = join(repo, 'e2e-cli-tools.hold');
  // The page listens before the notification goes out: a page that connects after an event never hears it
  const ready = join(repo, 'e2e-cli-tools.ready');
  const findings = [
    { file: join(repo, 'src/queue.ts'), line: 12, summary: 'The last item is dropped', failure_scenario: 'A batch of 10 sends 9', category: 'correctness', verdict: 'CONFIRMED', outcome: 'fixed' },
    { file: join(repo, 'src/timer.ts'), summary: 'A timer is never cleared', failure_scenario: 'The process does not exit after the run', verdict: 'PLAUSIBLE' },
  ];
  writeFileSync(
    fake.scripts,
    JSON.stringify({
      [TOOLS]: [
        'tool: ToolSearch {"query":"select:ReportFindings,PushNotification"}',
        `tool: ReportFindings ${JSON.stringify({ level: 'high', findings })}`,
        `hold: ${ready}`,
        `tool: PushNotification ${JSON.stringify({ message: MESSAGE, status: 'proactive' })}`,
        'tool: EnterWorktree {"name":"e2e-tools"}',
        `hold: ${hold}`,
        'tool: ExitWorktree {"action":"keep"}',
        'say: Reviewed, and told you.',
      ].join('\n'),
      [ASK]: `ask: AskUserQuestion ${JSON.stringify({ questions: QUESTIONS })}\nsay: Thanks.`,
    }),
  );
  const chats = [];

  try {
    await page.viewport(1440, 900);
    await page.goto('/', 800);

    // ---- the tools turn: the chat moves into the worktree while the turn still runs ----
    const res = await api.post('/chats', { prompt: `${TOOLS}: review the queue and tell me`, cwd: repo });
    check(res.status === 201, `the chat started (${res.status} ${JSON.stringify(res.body)})`);
    const chatId = res.body.id;
    chats.push(chatId);
    await page.goto(`/chats/${chatId}`, 1200);
    await page.waitFor(`return !!document.querySelector('.composer [data-composer-input]')`, { label: 'the chat page' });
    writeFileSync(ready, '');
    const entered = await until(async () => {
      const chat = (await api.get(`/chats/${chatId}`)).body?.chat;
      return chat?.cwd?.endsWith('/.claude/worktrees/e2e-tools') ? chat.cwd : null;
    }, 'the chat follows the worktree its agent entered, before the turn ends');
    check(existsSync(entered), `the worktree it follows exists (${entered})`);
    check((await api.get(`/chats/${chatId}`)).body.chat.state !== 'idle', 'the turn is still running when the chat has moved');
    writeFileSync(hold, '');
    await until(async () => {
      const chat = (await api.get(`/chats/${chatId}`)).body?.chat;
      return chat?.state === 'idle' && !chat.cwd.includes('/.claude/worktrees/') ? chat : null;
    }, 'the chat goes back where it started after ExitWorktree');

    // ---- the rows: what each tool did, in words ----
    await page.goto(`/chats/${chatId}`, 1200);
    await page.waitFor(`return !!document.querySelector('.transcript .msg-step')`, { label: 'the step of the turn' });
    await page.eval(`const t = document.querySelector('.transcript .msg-step > .collapsible-trigger, .transcript .msg-step .collapsible-trigger'); if (t && t.dataset.state !== 'open') t.click(); return true`);
    await page.waitFor(`return [...document.querySelectorAll('.transcript .call-row .tool-name')].some((n) => n.textContent.trim() === 'ReportFindings')`, { label: 'the calls of the step' });
    let rows = await page.eval(ROWS);
    const row = (name) => rows.find((r) => r.name === name);
    check(row('ToolSearch')?.hint === 'ReportFindings, PushNotification', `the ToolSearch row names what it loaded (${JSON.stringify(row('ToolSearch')?.hint)})`);
    check(row('ReportFindings')?.hint === '2 findings', `the ReportFindings row counts its findings (${JSON.stringify(row('ReportFindings')?.hint)})`);
    check(row('PushNotification')?.hint === MESSAGE, `the PushNotification row shows the message (${JSON.stringify(row('PushNotification')?.hint)})`);

    for (const name of ['ToolSearch', 'ReportFindings', 'PushNotification']) await page.eval(openRow(name));
    await page.waitFor(`return document.querySelectorAll('.transcript .call-findings li').length === 2`, { label: 'the findings list' });
    rows = await page.eval(ROWS);
    check(JSON.stringify(row('ToolSearch')?.files) === JSON.stringify(['ReportFindings', 'PushNotification']), `the loaded tools are listed by name (${JSON.stringify(row('ToolSearch')?.files)})`);
    check(!row('ToolSearch')?.body.includes('tool_reference'), 'no bare tool_reference tag is shown');
    const [first, second] = row('ReportFindings')?.findings ?? [];
    check(first?.where === 'src/queue.ts:12', `a finding says where it is, relative to the chat (${JSON.stringify(first?.where)})`);
    check(first?.kind === 'correctness · confirmed', `its category and verdict are words (${JSON.stringify(first?.kind)})`);
    check(JSON.stringify(first?.tags) === JSON.stringify(['fixed']), `its outcome is the one tag (${JSON.stringify(first?.tags)})`);
    check(first?.summary === findings[0].summary && first?.scenario === findings[0].failure_scenario, 'its summary and failure scenario are shown');
    check(second?.where === 'src/timer.ts', `a finding with no line names the file alone (${JSON.stringify(second?.where)})`);
    check(row('PushNotification')?.body.includes('Claudio passes it on to you as a notification'), 'the notification row says Claudio passed it on');
    check(!row('PushNotification')?.body.includes('Remote Control'), "the CLI's own channels are not what the row says");
    await page.shot('chat-cli-tools-rows');

    // ---- the notification reached the bell ----
    await page.click('.bell');
    await page.waitFor(`return [...document.querySelectorAll('.notif-item .notif-body')].some((b) => b.textContent.includes(${JSON.stringify(MESSAGE)}))`, {
      label: "the agent's notification is in the bell",
    });
    await page.key('Escape');

    // ---- a question skipped ----
    const asked = await api.post('/chats', { prompt: `${ASK}: set up the database`, cwd: repo, permissionPrompts: 'host' });
    check(asked.status === 201, `the asking chat started (${asked.status})`);
    const askId = asked.body.id;
    chats.push(askId);
    await until(async () => (await api.get(`/chats/${askId}/permissions`)).body[0], 'the chat asks its questions');
    await page.goto(`/chats/${askId}`, 1200);
    await page.waitFor(`return !!document.querySelector('.permission-question .question-skip')`, { label: 'the question prompt with its skip' });
    await page.click('.permission-question .question-skip');
    await page.waitFor(`return document.querySelector('.permission-question .question-text')?.textContent.includes('Which port?')`, { label: 'the next open question comes up' });
    const skippedTab = await page.eval(`return document.querySelector('.permission-question [role=tab] .sr-only')?.textContent ?? ''`);
    check(skippedTab.startsWith('skipped'), `the skipped question's tab says so (${JSON.stringify(skippedTab)})`);
    const counts = await page.eval(`return document.querySelector('.permission-question')?.textContent ?? ''`);
    check(counts.includes('0 of 2 answered · 1 skipped'), `a skip is counted apart from the answers (${JSON.stringify(counts.slice(0, 200))})`);
    check((await page.eval(`return document.querySelector('.permission-question .question-footer .btn-primary')?.disabled`)) === true, 'skipping one of two questions sends nothing');
    await page.eval(`[...document.querySelectorAll('.permission-question .question-option')].find((o) => o.textContent.includes('5432'))?.click(); return true`);
    await page.waitFor(`return !document.querySelector('.permission-question .question-footer .btn-primary')?.disabled`, { label: 'every question is settled' });
    await page.click('.permission-question .question-footer .btn-primary');
    const answered = await until(async () => readFileSync(fake.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.event === 'answered' && l.updatedInput), 'the fake CLI heard the answers');
    check(answered.updatedInput.answers['Which database should I use?'] === 'The user skipped this question', `the skip is said in words (${JSON.stringify(answered.updatedInput.answers)})`);
    check(answered.updatedInput.answers['Which port?'] === '5432', 'the other question keeps its answer');
    check(answered.updatedInput.annotations?.['Which database should I use?']?.unanswered === 'skipped', `a CLI that advertised it is told the question was skipped (${JSON.stringify(answered.updatedInput.annotations)})`);
  } finally {
    for (const id of chats) await api.post(`/chats/${id}/stop`).catch(() => {});
    writeFileSync(hold, '');
    writeFileSync(ready, '');
    if (savedScripts === null) rmSync(fake.scripts, { force: true });
    else writeFileSync(fake.scripts, savedScripts);
  }
};
