// The CLI tools docs/plans/cli-tools-audit.md found Claudio ignoring (items 3 to 6), against the fake
// CLI's `tool:` and `ask: AskUserQuestion` steps (e2e/fake-cli/README.md), which answer as the Agent
// SDK reference types each tool:
//   - a ToolSearch row names the tools it loaded, a ReportFindings row lists its findings with file
//     and line, and a PushNotification row says Claudio passed it on;
//   - the PushNotification reaches the bell, with the agent's words;
//   - the chat works in the worktree its agent entered as soon as the call returns, mid-turn, and
//     back where it started after ExitWorktree;
//   - an image a tool gave back is a thumbnail that opens the step's viewer, with its other images and
//     its PDF an arrow away, and the same in a subagent's panel (docs/chat-tool-rows-and-branches.md);
//   - a question can be skipped: the answer says so in words and marks it `unanswered: 'skipped'`.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { crc32, deflateSync } from 'node:zlib';
import { openTurns, waitInTurns } from '../ui/turns.mjs';

export const fakeCli = true;
export const timeout = 150_000;

const TOOLS = 'CLI-TOOLS-E2E';
const ASK = 'CLI-ASK-E2E';
const MEDIA = 'CLI-MEDIA-E2E';
const MESSAGE = 'E2E: the deploy finished and needs you';
const QUESTIONS = [
  { question: 'Which database should I use?', header: 'Database', options: [{ label: 'Postgres', description: '' }, { label: 'SQLite', description: '' }], multiSelect: false },
  { question: 'Which port?', header: 'Port', options: [{ label: '5432', description: '' }, { label: '6543', description: '' }], multiSelect: false },
];

/** A real PNG of one gradient, so the page draws it and its size can be read back */
function png(width, height) {
  const rows = Buffer.concat(Array.from({ length: height }, (_, y) => Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, (_, x) => [(x * 255) / width, (y * 255) / height, 160]).flat())])));
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const head = Buffer.alloc(4);
    const sum = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const PDF = '%PDF-1.4\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>\nendobj\ntrailer<</Size 4/Root 1 0 R>>\n%%EOF\n';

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
  writeFileSync(join(repo, 'home.png'), png(320, 200));
  writeFileSync(join(repo, 'phone.png'), png(90, 195));
  writeFileSync(join(repo, 'doc.pdf'), PDF);
  const hold = join(repo, 'e2e-cli-tools.hold');
  // The page listens before the notification goes out: a page that connects after an event never hears it
  const ready = join(repo, 'e2e-cli-tools.ready');
  const findings = [
    { file: join(repo, 'src/queue.ts'), line: 12, summary: 'The last item is dropped', failure_scenario: 'A batch of 10 sends 9', category: 'correctness', verdict: 'CONFIRMED', outcome: 'fixed' },
    { file: join(repo, 'src/timer.ts'), summary: 'A timer is never cleared', failure_scenario: 'The process does not exit after the run', verdict: 'PLAUSIBLE' },
  ];
  const scripts = {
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
    [MEDIA]: ['read: home.png', 'read: phone.png', 'read: doc.pdf', 'agent: Look at home | read: home.png', 'say: Both look right.'].join('\n'),
    [ASK]: `ask: AskUserQuestion ${JSON.stringify({ questions: QUESTIONS })}\nsay: Thanks.`,
  };
  writeFileSync(fake.scripts, JSON.stringify(scripts));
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
    await page.waitFor(`return !!document.querySelector('.transcript .msg-step, .transcript .turn-fold')`, { label: 'the step of the turn' });
    await openTurns(page);
    await page.eval(`for (const t of document.querySelectorAll('.transcript .msg-step .collapsible-trigger')) if (!t.closest('.call-row') && t.dataset.state !== 'open') t.click(); return true`);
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

    // ---- images and a PDF a tool gave back ----
    // The bytes are served from the transcript, which the fake keeps when asked
    writeFileSync(fake.scripts, JSON.stringify({ ...scripts, '@transcript': true }));
    const pictured = await api.post('/chats', { prompt: `${MEDIA}: look at the screens`, cwd: repo });
    check(pictured.status === 201, `the chat that reads images started (${pictured.status})`);
    const mediaId = pictured.body.id;
    chats.push(mediaId);
    // Opened while its process is alive, so what the page draws first came from the stream
    await page.goto(`/chats/${mediaId}`, 1200);
    await until(async () => (await api.get(`/chats/${mediaId}`)).body?.chat?.state === 'idle', 'the turn that read them ended');
    await page.waitFor(`return !!document.querySelector('.transcript .msg-step, .transcript .turn-fold')`, { label: 'the step that read them' });
    await openTurns(page);
    await page.eval(`const t = document.querySelector('.transcript .msg-step .collapsible-trigger'); if (t && t.dataset.state !== 'open') t.click(); return true`);
    await page.waitFor(`return document.querySelectorAll('.transcript .call-row').length >= 3`, { label: 'its calls' });
    const openReads = `for (const r of document.querySelectorAll('.transcript .call-row')) { if (r.querySelector('.tool-name')?.textContent.trim() !== 'Read') continue; const t = r.querySelector('.collapsible-trigger'); if (t.dataset.state !== 'open') t.click(); } return true`;
    await page.eval(openReads);
    await page.waitFor(`const all = [...document.querySelectorAll('.transcript .attachment-thumb img')]; return all.length === 2 && all.every((i) => i.complete && i.naturalWidth > 0)`, { label: 'both images are drawn' });
    const thumbs = await page.eval(`return [...document.querySelectorAll('.transcript .attachment-thumb')].map((b) => ({ alt: b.querySelector('img').alt, lazy: b.querySelector('img').loading, width: b.querySelector('img').naturalWidth, height: Math.round(b.getBoundingClientRect().height) }))`);
    check(JSON.stringify(thumbs) === JSON.stringify([{ alt: 'home.png', lazy: 'lazy', width: 320, height: 180 }, { alt: 'phone.png', lazy: 'lazy', width: 90, height: 180 }]), `each thumbnail is its file, in the one box (${JSON.stringify(thumbs)})`);
    const said = await page.eval(`return document.querySelector('.transcript .msg-step').innerText`);
    check(!said.includes('[image]') && !said.includes('[document]'), 'no tag stands in for what is shown');
    check(said.includes('PDF file read'), 'the text that came with the PDF is still there');
    await page.shot('chat-tool-media');

    await page.click('.transcript .attachment-thumb');
    await page.waitFor(`return document.querySelector('.viewer-image')?.naturalWidth === 320`, { label: 'the viewer shows the image pressed' });
    const count = await page.eval(`return document.querySelector('.viewer-count')?.textContent ?? ''`);
    check(count === '1 of 3', `the step's images and its PDF are one set (${JSON.stringify(count)})`);
    await page.key('ArrowRight');
    await page.waitFor(`return document.querySelector('.viewer-image')?.naturalWidth === 90`, { label: 'the next image of the step' });
    await page.shot('chat-tool-media-viewer');
    await page.key('ArrowRight');
    await page.waitFor(`return document.querySelector('.viewer-pdf')?.src.startsWith('blob:')`, { label: 'the PDF of the step opens in the viewer' });
    await page.key('Escape');
    await page.waitFor(`return !document.querySelector('.viewer')`, { label: 'the viewer closed' });

    // The same in the panel of the subagent that read one, from the subagent's own transcript
    // The delegation is a step of its own: opened like the others
    await waitInTurns(page, `for (const t of document.querySelectorAll('.transcript .msg-step .collapsible-trigger')) if (!t.closest('.call-row') && t.dataset.state !== 'open') t.click(); return !!document.querySelector('.transcript .call-open')`, { label: "the delegation's row opens its subagent" });
    await page.click('.transcript .call-open');
    await page.waitFor(`return !!document.querySelector('.detail-transcript .msg-step, .detail-transcript .turn-fold')`, { label: "the subagent's transcript" });
    await openTurns(page);
    await page.waitFor(`return !!document.querySelector('.detail-transcript .msg-step .collapsible-trigger')`, { label: "the subagent's step" });
    await page.eval(`const t = document.querySelector('.detail-transcript .msg-step .collapsible-trigger'); if (t.dataset.state !== 'open') t.click(); return true`);
    await page.waitFor(`return !!document.querySelector('.detail-transcript .call-row .collapsible-trigger')`, { label: 'its call' });
    await page.eval(`const t = document.querySelector('.detail-transcript .call-row .collapsible-trigger'); if (t.dataset.state !== 'open') t.click(); return true`);
    await page.waitFor(`return document.querySelector('.detail-transcript .attachment-thumb img')?.naturalWidth === 320`, { label: "the subagent's image" });

    // On a phone the thumbnail stays inside the screen
    await page.viewport(390, 844);
    await page.goto(`/chats/${mediaId}`, 1200);
    await page.waitFor(`return !!document.querySelector('.transcript .msg-step, .transcript .turn-fold')`, { label: 'the step on a phone' });
    await openTurns(page);
    await page.eval(`const t = document.querySelector('.transcript .msg-step .collapsible-trigger'); if (t.dataset.state !== 'open') t.click(); return true`);
    await page.waitFor(`return document.querySelectorAll('.transcript .call-row').length >= 3`, { label: 'its calls on a phone' });
    await page.eval(openReads);
    await page.waitFor(`return document.querySelector('.transcript .attachment-thumb img')?.naturalWidth === 320`, { label: 'the image on a phone' });
    const fits = await page.eval(`return [...document.querySelectorAll('.transcript .attachment-thumb')].every((b) => b.getBoundingClientRect().right <= innerWidth) && document.documentElement.scrollWidth <= innerWidth`);
    check(fits, 'the thumbnails fit a phone');
    // The rows open with a transition: a shot in the middle of it shows half a row
    await sleep(600);
    await page.eval(`document.querySelector('.transcript .attachment-chip')?.scrollIntoView({ block: 'center' }); return true`);
    await sleep(300);
    await page.shot('chat-tool-media-phone');
    await page.eval(`document.documentElement.dataset.theme = 'light'; return true`);
    await sleep(300);
    await page.shot('chat-tool-media-phone-light');
    await page.viewport(1440, 900);
    writeFileSync(fake.scripts, JSON.stringify(scripts));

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
    // Its transcript is a file the specs after this one would list
    if (chats[1]) await api.del(`/chats/${chats[1]}`).catch(() => {});
    writeFileSync(hold, '');
    writeFileSync(ready, '');
    if (savedScripts === null) rmSync(fake.scripts, { force: true });
    else writeFileSync(fake.scripts, savedScripts);
  }
};
