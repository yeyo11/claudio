// The steps view of a chat (docs/plans/chat-3d-steps.md §1, §2, §5): a turn's calls grouped into steps
// with a kind, a state and a title built from the calls; a finished turn folded into one line that
// opens again; a search hit inside a fold opening it; an interrupted turn and a failing check staying
// open; a permission wait on the live step; the exact commands in the Activity tab; and the setting
// that switches to the classic list and back. Chrome runs with no GPU here, so every piece is its
// committed picture: the 3D path is chat-steps-3d.spec.mjs.
//
// Seeded transcripts give the deterministic cases (they are read from disk, nothing is running, so
// nothing is live). The permission wait needs a live process, so it runs against the fake CLI.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openTurns, readSteps } from '../ui/turns.mjs';

export const fakeCli = true;
export const timeout = 150_000;

const WORK = '/work/steps';
const FIXED = 'e2e-steps-fixed-0000-0000-000000000001';
const CUT = 'e2e-steps-cut-00000-0000-000000000002';
const FAILING = 'e2e-steps-fail-0000-0000-000000000003';
const MARKER = 'zebra-crossing-marker';
const VIEW_KEY = 'claudio-chat-view';
const ASK = 'STEPS-WAIT';

const line = (o) => JSON.stringify(o);
const at = (s) => `2026-01-04T10:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.000Z`;

function seed(configDir) {
  const dir = join(configDir, 'projects', '-work-steps');
  mkdirSync(dir, { recursive: true });
  const write = (session, lines) => writeFileSync(join(dir, `${session}.jsonl`), lines.map(line).join('\n'));
  const base = (session) => ({ cwd: WORK, version: '2.1.0', sessionId: session });
  const make = (session) => {
    let n = 0;
    const b = base(session);
    const id = () => `${session.slice(10, 15)}-${++n}`;
    return {
      user: (s, text) => ({ ...b, type: 'user', uuid: id(), timestamp: at(s), message: { role: 'user', content: text } }),
      say: (s, text) => ({ ...b, type: 'assistant', uuid: id(), timestamp: at(s), message: { role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'text', text }] } }),
      call: (s, toolId, name, input) => ({ ...b, type: 'assistant', uuid: id(), timestamp: at(s), message: { role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'tool_use', id: toolId, name, input }] } }),
      result: (s, toolId, content, isError = false) => ({ ...b, type: 'user', uuid: id(), timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content, is_error: isError }] } }),
    };
  };

  // A turn that fixes a failing test and commits: six steps, folded when it is done
  const a = make(FIXED);
  write(FIXED, [
    a.user(0, 'Fix the failing test and commit'),
    a.say(1, 'Looking at the code first.'),
    a.call(2, 't1', 'Read', { file_path: `${WORK}/src/a.ts` }),
    a.result(3, 't1', `export const a = 1;\n${'// filler\n'.repeat(40)}${MARKER}\n`),
    a.call(4, 't2', 'Read', { file_path: `${WORK}/src/b.ts` }),
    a.result(5, 't2', 'export const b = 2;'),
    a.call(6, 't3', 'Grep', { pattern: 'export' }),
    a.result(7, 't3', 'src/a.ts\nsrc/b.ts'),
    a.call(9, 't4', 'Edit', { file_path: `${WORK}/src/a.ts`, old_string: 'a = 1', new_string: 'a = 2' }),
    a.result(10, 't4', 'edited'),
    a.call(12, 't5', 'Bash', { command: 'pnpm test', description: 'Run the tests' }),
    a.result(20, 't5', 'FAIL src/a.test.ts', true),
    a.call(22, 't6', 'Edit', { file_path: `${WORK}/src/a.ts`, old_string: 'a = 2', new_string: 'a = 3' }),
    a.result(23, 't6', 'edited'),
    a.call(25, 't7', 'Bash', { command: 'pnpm test', description: 'Run the tests again' }),
    a.result(33, 't7', 'all passed'),
    a.call(35, 't8', 'Bash', { command: 'git commit -m "fix a"', description: 'Commit' }),
    a.result(36, 't8', '[main abc1234] fix a'),
    a.say(38, 'Fixed: the test passes and the change is committed.'),
  ]);

  // A turn the process never finished: its last call has no result and nothing is running
  const c = make(CUT);
  write(CUT, [c.user(0, 'Wait for the build'), c.say(1, 'Starting it.'), c.call(2, 'u1', 'Bash', { command: 'sleep 600', description: 'Wait' })]);

  // A turn that ends on a failing check: it is never folded
  const f = make(FAILING);
  write(FAILING, [
    f.user(0, 'Run the tests'),
    f.call(1, 'v1', 'Bash', { command: 'pnpm test', description: 'Run the tests' }),
    f.result(8, 'v1', 'FAIL src/a.test.ts', true),
    f.say(9, 'The check still fails.'),
  ]);
}

const pieces = (page) =>
  page.eval(`return [...document.querySelectorAll('.transcript .step-piece')].map((p) => ({ mode: p.dataset.pieceMode, hidden: p.getAttribute('aria-hidden'), img: !!p.querySelector('img[aria-hidden=true]:not([alt]), img[aria-hidden=true][alt=""]'), canvas: !!p.querySelector('canvas'), kind: p.dataset.pieceKind, state: p.dataset.pieceState }))`);

export default async ({ page, api, check, dirs, fakeCli: fake }) => {
  const { configDir } = (await api.get('/system')).body;
  seed(configDir);
  const savedScripts = existsSync(fake.scripts) ? readFileSync(fake.scripts, 'utf8') : null;
  let askChat = null;
  try {
    await page.viewport(1440, 900);
    // Every spec starts on about:blank, whose storage is out of reach: open the app first
    await page.goto('/', 800);
    await page.eval(`localStorage.removeItem(${JSON.stringify(VIEW_KEY)}); localStorage.removeItem('claudio-chat-inspector'); return true`);

    // ---- a finished turn is one folded line; the answer stays outside it ----
    await page.goto(`/chats/${FIXED}`, 1500);
    await page.waitFor(`return !!document.querySelector('.turn-fold')`, { label: 'the folded turn' });
    const fold = await page.eval(`const f = document.querySelectorAll('.turn-fold'); const b = f[0]; return { count: f.length, expanded: b?.getAttribute('aria-expanded'), title: b?.querySelector('.turn-fold-title')?.textContent.trim(), facts: b?.querySelector('.turn-fold-facts')?.textContent.trim(), steps: document.querySelectorAll('.transcript .msg-step').length, tag: b?.tagName }`);
    check(fold.count === 1 && fold.tag === 'BUTTON' && fold.expanded === 'false', `a finished turn is one folded button (${JSON.stringify(fold)})`);
    check(fold.steps === 0, 'a folded turn draws none of its steps');
    check(/Changed 1 file/.test(fold.title ?? ''), `the fold names what the turn did (${fold.title})`);
    check(/6 steps/.test(fold.facts ?? ''), `the fold counts its steps (${fold.facts})`);
    check((await page.text('.transcript')).includes('Fixed: the test passes'), 'the answer is never folded');

    // ---- opening it brings back the steps, in order, each of its kind ----
    await openTurns(page);
    await page.waitFor(`return document.querySelectorAll('.transcript .msg-step[data-step-kind]').length === 6`, { label: 'the six steps' });
    const steps = await readSteps(page);
    check(steps.map((s) => s.kind).join(' ') === 'understand build test fix test deliver', `the steps are grouped by kind (${steps.map((s) => `${s.kind}:${s.state}`).join(' ')})`);
    check(steps.map((s) => s.state).join(' ') === 'done done failed done done done', `the failed check is the only failed step (${steps.map((s) => s.state).join(' ')})`);
    check(steps.every((s) => s.title.length > 0), 'every step has a title');
    check(steps[2]?.title === 'A check failed' && steps[4]?.title === 'Checks pass', `a check says whether it passed (${steps[2]?.title} / ${steps[4]?.title})`);
    check(/Committed/.test(steps[5]?.title ?? ''), `the delivery names what it did (${steps[5]?.title})`);
    check(/2 files/.test(steps[0]?.title ?? '') || /file/.test(steps[0]?.title ?? ''), `the reading step counts or names its files (${steps[0]?.title})`);

    // ---- the pieces are pictures here (no GPU), hidden from a screen reader ----
    const drawn = await pieces(page);
    check(drawn.length >= 6 && drawn.every((p) => p.mode === 'static' && p.hidden === 'true' && p.img && !p.canvas), `every piece is an aria-hidden picture on the static path (${JSON.stringify(drawn.slice(0, 2))})`);
    const kinds = new Set(drawn.map((p) => p.kind));
    check(['understand', 'build', 'test', 'fix', 'deliver'].every((k) => kinds.has(k)), `each kind has its piece (${[...kinds].join(', ')})`);
    check(drawn.some((p) => p.kind === 'test' && p.state === 'bad') && drawn.some((p) => p.kind === 'test' && p.state === 'ok'), 'the failed check keeps its red and the passing one its mark');

    // ---- a step opens onto today's call rows, closed by default ----
    const first = await page.eval(`const s = document.querySelector('.transcript .msg-step'); return { state: s.querySelector('.collapsible-trigger')?.dataset.state, rows: s.querySelectorAll('.call-row').length }`);
    check(first.state === 'closed' && first.rows === 0, `a finished step is closed (${JSON.stringify(first)})`);
    await page.click('.transcript .msg-step .collapsible-trigger');
    await page.waitFor(`return document.querySelectorAll('.transcript .msg-step:first-of-type .call-row, .transcript .msg-step .call-row').length >= 3`, { label: 'the step opens onto its three calls' });
    const rows = await page.eval(`return [...document.querySelector('.transcript .msg-step').querySelectorAll('.call-row .tool-name')].map((n) => n.textContent.trim())`);
    check(rows.join() === 'Read,Read,Grep', `the same tool rows as the list (${rows.join()})`);

    // ---- the fold folds back ----
    await page.click('.turn-fold');
    await page.waitFor(`return document.querySelectorAll('.transcript .msg-step').length === 0 && document.querySelector('.turn-fold')?.getAttribute('aria-expanded') === 'false'`, { label: 'the turn folds back' });
    await page.focus('.turn-fold');
    await page.press('Enter');
    await page.waitFor(`return document.querySelector('.turn-fold')?.getAttribute('aria-expanded') === 'true'`, { label: 'Enter on the fold opens it' });
    await page.press(' ');
    await page.waitFor(`return document.querySelector('.turn-fold')?.getAttribute('aria-expanded') === 'false'`, { label: 'Space on the fold folds it' });

    // ---- a search hit inside a folded turn opens it first ----
    check(!(await page.text('.transcript')).includes(MARKER), 'the marker is inside the fold, out of sight');
    await page.key('f', 2);
    await page.waitFor(`return document.activeElement?.classList.contains('find-input')`, { label: 'the search field has focus' });
    await page.type(MARKER);
    await page.waitFor(`return document.querySelector('.turn-fold')?.getAttribute('aria-expanded') === 'true' && document.querySelectorAll('.transcript .msg-step').length === 6`, { label: 'the search opened the turn' });
    await page.key('Escape');

    // ---- the Activity tab lists the exact commands of the turn, under their steps ----
    await page.goto(`/chats/${FIXED}`, 1500);
    await page.waitFor(`return !!document.querySelector('.chat-inspector [role=tab]')`, { label: 'the inspector' });
    await page.click('.chat-inspector [role=tab]', 'Activity');
    await page.waitFor(`return document.querySelectorAll('.chat-inspector .obs-turn-step').length === 6`, { label: 'the commands of the turn, one group per step' });
    const commands = await page.eval(`return { titles: [...document.querySelectorAll('.chat-inspector .obs-turn-title')].map((t) => t.textContent.trim()), literals: [...document.querySelectorAll('.chat-inspector .obs-turn-literal')].map((l) => ({ text: l.textContent.trim(), mono: /mono/i.test(getComputedStyle(l).fontFamily) })) }`);
    check(commands.literals.some((l) => l.text === 'git commit -m "fix a"' && l.mono), `the exact command is listed, uncut and in mono (${JSON.stringify(commands.literals.map((l) => l.text))})`);
    check(commands.literals.filter((l) => l.text === 'pnpm test').length === 2, 'both runs of the check are listed');
    check(commands.titles.length === 6 && commands.titles.every(Boolean), `each group has its step's title (${commands.titles.join(' | ')})`);
    const meta = await page.text('.chat-inspector .obs-turn');
    check(/failed/i.test(meta), 'the failed call says so in a word');

    // ---- an interrupted turn and a failing check stay open ----
    await page.goto(`/chats/${CUT}`, 1500);
    await page.waitFor(`return !!document.querySelector('.transcript .msg-step[data-step-kind]')`, { label: 'the interrupted turn is open' });
    const cut = await page.eval(`const s = document.querySelector('.transcript .msg-step'); return { state: s.dataset.stepState, text: s.innerText, folded: document.querySelectorAll('.turn-fold[aria-expanded=false]').length }`);
    check(cut.state === 'interrupted' && /Interrupted/.test(cut.text) && cut.folded === 0, `an interrupted turn is open and says so (${JSON.stringify({ state: cut.state, folded: cut.folded })})`);
    const cutPiece = (await pieces(page)).find((p) => p.kind);
    check(cutPiece?.state !== 'live' && cutPiece?.state !== 'wait', `an interrupted step is not lit (${cutPiece?.state})`);

    await page.goto(`/chats/${FAILING}`, 1500);
    await page.waitFor(`return !!document.querySelector('.transcript .msg-step[data-step-kind]')`, { label: 'the failing turn is open' });
    const failing = await page.eval(`const s = document.querySelector('.transcript .msg-step'); return { kind: s.dataset.stepKind, state: s.dataset.stepState, folded: document.querySelectorAll('.turn-fold[aria-expanded=false]').length }`);
    check(failing.kind === 'test' && failing.state === 'failed' && failing.folded === 0, `a turn that ends on a failing check stays open (${JSON.stringify(failing)})`);

    // ---- the setting: List draws today's rows, Steps is the default, the choice survives a reload ----
    await page.goto('/settings', 1200);
    await page.waitFor(`return !!document.querySelector('[data-setting="appearance.chatView"] [role=radio]')`, { label: "the Agent's work row" });
    check((await page.text('[data-setting="appearance.chatView"]')).includes("Agent's work"), "the row is titled Agent's work");
    check(await page.eval(`return document.querySelector('[data-setting="appearance.chatView"] [role=radio][aria-checked=true]')?.textContent.trim() === 'Steps'`), 'Steps is the default');
    await page.click('[data-setting="appearance.chatView"] [role=radio]', 'List', 400);
    check((await page.eval(`return localStorage.getItem(${JSON.stringify(VIEW_KEY)})`)) === 'list', 'the choice is kept in the browser');
    await page.goto(`/chats/${FIXED}`, 1500);
    await page.waitFor(`return !!document.querySelector('.transcript .msg-step')`, { label: 'the list view' });
    const list = await page.eval(`return { folds: document.querySelectorAll('.turn-fold').length, kinds: document.querySelectorAll('.msg-step[data-step-kind]').length, tools: document.querySelector('.msg-step .step-tools')?.textContent ?? null, pieces: document.querySelectorAll('.transcript .step-piece').length }`);
    check(list.folds === 0 && list.kinds === 0 && list.pieces === 0 && !!list.tools, `List is the classic transcript, with no folds or pieces (${JSON.stringify(list)})`);
    await page.goto('/settings', 1200);
    await page.waitFor(`return !!document.querySelector('[data-setting="appearance.chatView"] [role=radio]')`, { label: 'the row again' });
    await page.click('[data-setting="appearance.chatView"] button[aria-label^="Reset"]', undefined, 400);
    check((await page.eval(`return localStorage.getItem(${JSON.stringify(VIEW_KEY)})`)) === null, 'Reset puts Steps back');
    await page.goto(`/chats/${FIXED}`, 1500);
    await page.waitFor(`return !!document.querySelector('.turn-fold')`, { label: 'the steps view again' });

    // ---- a phone: the fold and the steps are 44 px targets and nothing scrolls sideways ----
    await page.viewport(390, 844);
    await page.emulateTouch(true);
    try {
      await page.goto(`/chats/${FIXED}`, 1500);
      await page.waitFor(`return !!document.querySelector('.turn-fold')`, { label: 'the fold on a phone' });
      await openTurns(page);
      await page.waitFor(`return document.querySelectorAll('.transcript .msg-step .collapsible-trigger').length === 6`, { label: 'the steps on a phone' });
      const phone = await page.eval(`return { fold: document.querySelector('.turn-fold').getBoundingClientRect().height, trigger: Math.min(...[...document.querySelectorAll('.transcript .msg-step .collapsible-trigger')].map((t) => t.getBoundingClientRect().height)), over: document.documentElement.scrollWidth - innerWidth, titleClipped: [...document.querySelectorAll('.transcript .step-title')].every((t) => t.title === t.textContent.trim()) }`);
      check(phone.fold >= 43.5 && phone.trigger >= 43.5, `the fold and the steps are 44 px targets (${phone.fold}, ${phone.trigger})`);
      check(phone.over <= 1, `the steps do not scroll sideways on a phone (${phone.over}px)`);
      check(phone.titleClipped, 'a title keeps its full text for when it is cut');
    } finally {
      await page.emulateTouch(false);
      await page.viewport(1440, 900);
    }

    // ---- a pending permission: the live step waits, lit in the warning colour ----
    writeFileSync(fake.scripts, JSON.stringify({ '@transcript': true, [ASK]: 'ask: pnpm test\nsay: Checked.' }));
    const created = await api.post('/chats', { prompt: `${ASK} run the checks`, cwd: dirs.workspaceDir, permissionPrompts: 'host' });
    check(created.status === 201, `the chat that asks started (${created.status} ${JSON.stringify(created.body)})`);
    askChat = created.body.id;
    await page.goto(`/chats/${askChat}`, 1200);
    await page.waitFor(`return !!document.querySelector('.permission .permission-actions .btn-primary')`, { label: 'the permission prompt' });
    await page.waitFor(`return document.querySelector('.transcript .msg-step[data-step-state=waiting]')?.querySelector('.step-title')?.textContent.trim() === 'Waiting for your permission'`, { label: 'the live step says it waits for permission' });
    const waiting = await page.eval(`const s = document.querySelector('.transcript .msg-step[data-step-state=waiting]'); const p = s.querySelector('.step-piece'); return { piece: p.dataset.pieceState, folded: document.querySelectorAll('.turn-fold[aria-expanded=false]').length }`);
    check(waiting.piece === 'wait' && waiting.folded === 0, `the piece is the doors, lit for waiting (${JSON.stringify(waiting)})`);
    await page.click('.permission .permission-actions .btn-primary', undefined, 800);
    await page.waitFor(`return !document.querySelector('.transcript .msg-step[data-step-state=waiting]')`, { label: 'the step goes on once it is answered' });
  } finally {
    await page.emulateTouch(false).catch(() => {});
    await page.viewport(1440, 900).catch(() => {});
    await page.eval(`localStorage.removeItem(${JSON.stringify(VIEW_KEY)}); localStorage.removeItem('claudio-chat-inspector'); return true`).catch(() => {});
    if (askChat) {
      await api.post(`/chats/${askChat}/stop`).catch(() => {});
      await api.del(`/chats/${askChat}`).catch(() => {});
    }
    // Later specs count the seeded chats
    for (const session of [FIXED, CUT, FAILING]) await api.del(`/chats/${session}`).catch(() => {});
    if (savedScripts !== null) writeFileSync(fake.scripts, savedScripts);
    else writeFileSync(fake.scripts, '{}');
  }
};
