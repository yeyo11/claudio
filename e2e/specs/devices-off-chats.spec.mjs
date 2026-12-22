// My chats when one of my devices is off (docs/chats-across-devices.md, docs/plans/chats-across-devices.md),
// the whole path on PC-Yeyo and PC-Rati over the fake forwarding daemons (devices-shared.mjs).
//
// PC-Rati has a chat in a clone of a repository, on a branch with one commit it never pushed and a file
// it never committed. PC-Yeyo copies it. PC-Rati goes off (its server stops, and its daemon with it): on
// PC-Yeyo the chat stays listed, off (1 A); it opens read only from the copy (2 B); "Continue here" says
// what was left behind and opens a new chat in a worktree of PC-Yeyo's own clone, whose context is the
// copied conversation and whose first message carries the note, folded (3 C); the list then says it was
// continued. One phone check at 390 px: the sheet, and 44 px targets. PC-Rati comes back, and its chat
// says it was continued on PC-Yeyo (4 A).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openTurns } from '../ui/turns.mjs';
import { DEVICES, bothServing, devicesPeerEnv, signIn, until } from './devices-shared.mjs';

export const peers = ['yeyo', 'rati'];
export const peerEnv = devicesPeerEnv();
export const timeout = 420_000;

const RATI_SAID = 'The login form is drafted on PC-Rati.';
const YEYO_SAID = 'Picking the login form up on PC-Yeyo.';
const BRANCH = 'feat/login';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=e2e@claudio.test', '-c', 'user.name=e2e', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();

/** A bare repository and a clone on each peer: PC-Rati's on a branch with one pushed commit, one unpushed, and a changed file */
function repositories(yeyo, rati) {
  const home = dirname(rati.dirs.workspaceDir);
  const bare = join(home, 'remote', 'app.git');
  mkdirSync(dirname(bare), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const theirs = join(rati.dirs.workspaceDir, 'app');
  execFileSync('git', ['clone', '-q', bare, theirs], { stdio: 'pipe' });
  // A clone of an empty repository: its first commit goes on main, whatever git's own default is
  git(theirs, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  writeFileSync(join(theirs, 'README.md'), '# app\n');
  git(theirs, 'add', '.');
  git(theirs, 'commit', '-q', '-m', 'init');
  git(theirs, 'push', '-q', 'origin', 'main');
  git(theirs, 'checkout', '-q', '-b', BRANCH);
  writeFileSync(join(theirs, 'login.ts'), 'export const login = () => null;\n');
  git(theirs, 'add', '.');
  git(theirs, 'commit', '-q', '-m', 'login: the form');
  git(theirs, 'push', '-q', 'origin', BRANCH);
  const pushed = git(theirs, 'rev-parse', 'HEAD');
  writeFileSync(join(theirs, 'login.ts'), 'export const login = () => true;\n');
  git(theirs, 'commit', '-q', '-am', 'login: never pushed');
  writeFileSync(join(theirs, 'README.md'), '# app\n\nNot committed.\n');
  const ours = join(yeyo.dirs.workspaceDir, 'app');
  execFileSync('git', ['clone', '-q', bare, ours], { stdio: 'pipe' });
  return { theirs, ours, pushed };
}

/** The file named `name` anywhere under `dir`, or null */
function findFile(dir, name) {
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name === name) return path;
    if (entry.isDirectory()) {
      const found = findFile(path, name);
      if (found) return found;
    }
  }
  return null;
}

const readLog = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A box of the page, measured: what a 44 px target check reads */
const box = (tab, selector) => tab.eval(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }`);

export default async ({ check, peers: { yeyo, rati } }) => {
  await bothServing(yeyo);
  const token = yeyo.env.CLAUDIO_AUTH_TOKEN;
  const ratiId = DEVICES.rati.device;
  const yeyoId = DEVICES.yeyo.device;
  // Both fakes keep transcripts: the copy needs PC-Rati's file, and the fork on PC-Yeyo starts from it
  writeFileSync(rati.fakeCli.scripts, JSON.stringify({ '@transcript': true, 'RATI-LOGIN': `say: ${RATI_SAID}` }));
  writeFileSync(yeyo.fakeCli.scripts, JSON.stringify({ '@transcript': true, 'YEYO-GO-ON': `say: ${YEYO_SAID}` }));
  const repo = repositories(yeyo, rati);
  const project = await yeyo.api.post('/projects/import', { path: repo.ours, name: 'app', template: 'software' });
  check(project.status < 300, `PC-Yeyo has the repository as a project (${project.status})`);

  // Under 5 GiB free nothing is copied, by design (D3): a sandbox on a small tmpfs says so here, not as a timeout
  const copies = (await yeyo.api.get('/me/device-copies')).body;
  if (copies?.lowDisk) throw new Error(`the sandbox's disk has ${copies.freeBytes} bytes free, under the copies' 5 GiB floor: run the suite with TMPDIR on a disk with room`);
  // This peer's kind is not a laptop's for sure: the person's switch says it keeps copies
  if (copies?.settings?.keep !== true) {
    const put = await yeyo.api.put('/me/device-copies', { keep: true });
    check(put.status === 200 && put.body?.settings?.keep === true, `PC-Yeyo keeps my other devices' chats (${put.status})`);
  }

  // ---------- PC-Rati's chat, copied to PC-Yeyo while it is on ----------
  const started = await rati.api.post('/chats', { prompt: 'RATI-LOGIN Draft the login form', cwd: repo.theirs });
  check(started.status === 201, `a chat on PC-Rati, in its clone (${started.status})`);
  const chatId = started.body.id;
  const original = await until(() => {
    const file = findFile(join(rati.dirs.configDir, 'projects'), `${chatId}.jsonl`);
    return file && readFileSync(file, 'utf8').includes(RATI_SAID) ? file : null;
  }, 'PC-Rati’s chat answered and written to its transcript', 60_000);
  await until(async () => (await rati.api.get(`/chats/${chatId}`)).body?.chat?.state === 'idle', 'PC-Rati’s chat idle');
  const copy = join(yeyo.dirs.dataDir, 'device-copies', ratiId, 'projects', 'copy', `${chatId}.jsonl`);
  // The puller goes every 15 s: the copy is whole once its size is the original's
  await until(() => existsSync(copy) && statSync(copy).size === statSync(original).size, 'PC-Yeyo’s copy of the transcript, whole', 90_000).catch(async (error) => {
    // What the puller last said is what a failure on a slower machine needs
    const view = (await yeyo.api.get('/me/device-copies')).body;
    const held = existsSync(copy) ? statSync(copy).size : null;
    throw new Error(`${error.message}: the copy holds ${held} of ${statSync(original).size} bytes; PC-Yeyo’s copies: ${JSON.stringify(view)}`);
  });
  check(readFileSync(copy, 'utf8') === readFileSync(original, 'utf8'), 'the copy is the transcript, byte for byte');
  check((statSync(copy).mode & 0o777) === 0o600 && (statSync(join(yeyo.dirs.dataDir, 'device-copies', ratiId)).mode & 0o777) === 0o700, 'only the person can read the copies: 0600 files in a 0700 folder');

  // ---------- PC-Rati goes off ----------
  rati.stop();
  const row = await until(async () => {
    const view = (await yeyo.api.get('/me/devices/chats')).body;
    const item = view?.items?.find((i) => i.device === ratiId && i.chat.id === chatId);
    return item?.lastKnown ? item : null;
  }, 'PC-Rati’s chat listed on PC-Yeyo from its rows', 30_000);
  check(row.lastKnown.copy.state === 'whole', `its copy is whole (${row.lastKnown.copy.state})`);
  check(row.chat.alive === false && row.chat.state === 'idle', `a stale chat never claims to be live (${row.chat.alive}, ${row.chat.state})`);

  const tab = yeyo.page;
  await signIn(tab, token, '/chats?devices=all');
  const rowSel = `[data-testid=devices-chat][data-id="${chatId}"]`;
  await tab.waitFor(`return document.querySelector('${rowSel}')?.dataset.stale === 'off'`, { label: 'PC-Rati’s chat in the list, off', timeout: 30_000 });
  const listed = await tab.eval(`const r = document.querySelector('${rowSel}'); return { text: r.innerText, href: r.querySelector('a.drow-cover')?.getAttribute('href'), live: !!r.querySelector('.live-rail, .spinner, .ring-spinner') || r.classList.contains('live-rail') }`);
  check(listed.text.includes('Off'), `the row says the device is off (${listed.text.replaceAll('\n', ' | ')})`);
  check(listed.href === `/device-copies/${ratiId}/chats/${chatId}`, `it opens the copy on this device (${listed.href})`);
  check(!listed.live, 'nothing moves on a stale row');
  await tab.shot('devices-off-list');

  // ---------- read only, from the copy (2 B) ----------
  await tab.click(`${rowSel} a.drow-cover`, undefined, 300);
  await tab.waitFor(`return !!document.querySelector('[data-testid=copy-page]') && (document.querySelector('.transcript')?.innerText ?? '').includes(${JSON.stringify(RATI_SAID)})`, { label: 'the copy’s transcript', timeout: 30_000 });
  // Nothing is live on a copy, so a turn the copy holds is folded like any finished one
  await openTurns(tab);
  check((await tab.text('[data-testid=copy-chip]')).includes('Copy of PC-Rati'), 'the header says it is a copy of PC-Rati');
  const bar = await tab.eval(`const b = document.querySelector('[data-testid=copy-bar]'); return b ? { state: b.dataset.state, text: b.innerText } : null`);
  check(bar?.state === 'whole' && bar.text.includes('Read only.') && bar.text.includes('It goes up to'), `the bar says read only, and up to when (${JSON.stringify(bar)})`);
  check(!(await tab.eval(`return !!document.querySelector('[data-testid=copy-page] .ProseMirror, [data-testid=copy-page] [contenteditable=true]')`)), 'there is no composer');
  await tab.shot('devices-off-copy');

  // ---------- Continue here: what was left behind, where it opens (3 C) ----------
  await tab.click('[data-testid=copy-continue]', undefined, 300);
  await tab.waitFor(`return !!document.querySelector('[data-testid=continue-left]')`, { label: 'the plan of Continue here', timeout: 45_000 });
  check((await tab.text('[role=dialog] h2')).includes('Continue on PC-Yeyo'), 'the dialog names this device');
  const left = await tab.eval(`const l = document.querySelector('[data-testid=continue-left]'); return { kind: l.dataset.kind, text: l.innerText }`);
  check(left.kind === 'left' && left.text.includes('1 unpushed commit') && /\d+ uncommitted files?/.test(left.text) && left.text.includes('stayed on PC-Rati'), `what stayed on PC-Rati, first (${left.text.replaceAll('\n', ' | ')})`);
  await tab.click('[data-testid=continue-left] .collapsible-trigger', undefined, 300);
  await tab.waitFor(`return [...document.querySelectorAll('.continue-lost-paths li')].some((li) => li.textContent === 'README.md')`, { label: 'the uncommitted file in the fold' });
  const where = await tab.text('[data-testid=continue-where]');
  check(where.includes('new worktree') && where.includes(BRANCH) && where.includes('The same repository as on PC-Rati'), `it opens in a new worktree of the same repository, from ${BRANCH} (${where.replaceAll('\n', ' | ')})`);
  await tab.shot('devices-off-continue');
  await tab.fill('[data-testid=continue-message]', 'YEYO-GO-ON Finish the login form');
  await tab.click('[data-testid=continue-start]', undefined, 300);
  const newId = await tab.waitFor(`const m = /^\\/chats\\/([0-9a-f-]{36})$/.exec(location.pathname); return m ? m[1] : null`, { label: 'the new chat open', timeout: 45_000 });
  check(newId !== chatId, 'the continuation is a new chat');

  // Its context is the copied conversation, and its first message carries the note, folded
  await tab.waitFor(`const t = document.querySelector('.transcript')?.innerText ?? ''; return t.includes(${JSON.stringify(RATI_SAID)}) && t.includes(${JSON.stringify(YEYO_SAID)})`, { label: 'PC-Rati’s conversation and PC-Yeyo’s answer in the new chat', timeout: 45_000 });
  const page = await tab.text('.transcript');
  check(!page.includes('<continued-from-device>') && !page.includes('This conversation was started on another machine'), 'the note is not drawn as the person’s words');
  check((await tab.text('.fold-continued .collapsible-trigger')).includes('Continued from PC-Rati'), 'the note is folded, under a line that names PC-Rati');
  await tab.click('.fold-continued .collapsible-trigger', undefined, 300);
  await tab.waitFor(`return (document.querySelector('.fold-continued .fold-body')?.innerText ?? '').includes('Left behind there')`, { label: 'the note, opened' });
  await tab.shot('devices-off-continued-chat');

  const log = readLog(yeyo.fakeCli.log);
  const start = log.find((l) => l.event === 'started' && l.argv.includes('--fork-session'));
  const at = (flag) => start?.argv[start.argv.indexOf(flag) + 1];
  check(at('--resume') === chatId && at('--session-id') === newId, `the CLI forks the copy under the new id (${JSON.stringify(start?.argv)})`);
  check(start?.cwd === join(repo.ours, '.claude', 'worktrees', 'feat-login'), `in a new worktree of PC-Yeyo’s clone (${start?.cwd})`);
  check(log.some((l) => l.event === 'fork' && l.from === chatId && l.found && l.lines > 0), 'the copy was staged where the CLI looks for it');
  check(git(start.cwd, 'rev-parse', '--abbrev-ref', 'HEAD') === BRANCH && git(start.cwd, 'rev-parse', 'HEAD') === repo.pushed, 'on the same branch name, from what was pushed: the unpushed commit is not there');
  const turn = log.find((l) => l.event === 'stdin' && typeof l.text === 'string' && l.text.includes('YEYO-GO-ON'));
  const note = turn?.text ?? '';
  check(
    note.includes('<continued-from-device>') && note.includes('started on another machine (PC-Rati) and goes on here, on PC-Yeyo') && note.includes(`of ${BRANCH}`) && note.includes('1 unpushed commit') && note.includes('README.md'),
    `the agent hears where it came from and what was left behind (${note.replaceAll('\n', ' | ')})`,
  );
  await until(() => !existsSync(join(yeyo.dirs.configDir, 'projects', start.cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${chatId}.jsonl`)), 'the staged copy removed once the CLI made its own');
  const made = (await yeyo.api.get(`/chats/${newId}`)).body?.chat;
  check(made?.derivedFrom?.chatId === chatId && made.derivedFrom.device?.name === 'PC-Rati', `the new chat says it came from PC-Rati (${JSON.stringify(made?.derivedFrom)})`);

  // ---------- the list says it was continued (1 A) ----------
  await tab.goto('/chats?devices=all', 300);
  await tab.waitFor(`return (document.querySelector('${rowSel}')?.innerText ?? '').includes('Already continued on PC-Yeyo')`, { label: 'the off chat’s row says it was continued here', timeout: 30_000 });
  check((await tab.eval(`return document.querySelector('${rowSel} [data-testid=devices-continued-open]')?.getAttribute('href')`)) === `/chats/${newId}`, 'and opens the chat here');
  await tab.shot('devices-off-list-continued');

  // ---------- a phone: the sheet, and 44 px targets ----------
  try {
    await tab.viewport(390, 844);
    await tab.emulateTouch(true);
    await tab.goto(`/device-copies/${ratiId}/chats/${chatId}`, 300);
    await tab.waitFor(`return !!document.querySelector('[data-testid=copy-continue]')`, { label: 'the copy on a phone', timeout: 30_000 });
    const action = await box(tab, '[data-testid=copy-continue]');
    check(action.h >= 44, `Continue here is a 44 px target (${JSON.stringify(action)})`);
    await tab.click('[data-testid=copy-continue]', undefined, 300);
    await tab.waitFor(`return !!document.querySelector('.continue-sheet [data-testid=continue-left]')`, { label: 'the sheet of Continue here', timeout: 45_000 });
    check(!(await tab.eval(`return !!document.querySelector('.dialog [data-testid=continue-dialog]')`)), 'a sheet, not a dialog');
    await tab.waitFor(`return !!document.querySelector('[data-testid=continue-earlier]')`, { label: 'it says the chat was continued here already' });
    for (const [selector, what] of [
      ['[data-testid=continue-start]', 'the start'],
      ['.continue-sheet-footer > .btn:not(.continue-start)', 'Cancel'],
      ['[data-testid=continue-change]', 'Change'],
      ['[data-testid=continue-earlier] a', 'Open, on the earlier continuation'],
    ]) {
      const b = await box(tab, selector);
      check(b && b.h >= 44 && b.w >= 44, `${what} is a 44 px target (${JSON.stringify(b)})`);
    }
    const overflow = await tab.eval('return document.documentElement.scrollWidth - window.innerWidth');
    check(overflow <= 1, `nothing scrolls sideways at 390 px (${overflow}px)`);
    await tab.shot('devices-off-continue-phone');
    await tab.press('Escape');
    await tab.waitFor(`return !document.querySelector('.continue-sheet')`, { label: 'the sheet closed' });
  } finally {
    await tab.emulateTouch(false);
    await tab.viewport(1440, 900);
  }

  // ---------- PC-Rati comes back: its chat says where it was continued (4 A) ----------
  await rati.start();
  await bothServing(yeyo);
  const marked = await until(async () => {
    const on = (await rati.api.get(`/chats/${chatId}`)).body?.chat?.continuedOn;
    return Array.isArray(on) && on.length > 0 ? on : null;
  }, 'PC-Rati learning that its chat was continued', 60_000);
  check(marked.length === 1 && marked[0].device === yeyoId && marked[0].chatId === newId && marked[0].name === 'PC-Yeyo', `continued once, on PC-Yeyo, as the new chat (${JSON.stringify(marked)})`);
  await signIn(rati.page, token, `/chats/${chatId}`);
  await tab.waitFor(`return !!document.querySelector('[data-testid=continued-notice]')`, { label: 'the notice over PC-Rati’s chat', timeout: 30_000 });
  const notice = await tab.eval(`const n = document.querySelector('[data-testid=continued-notice]'); return { text: n.innerText, href: n.querySelector('[data-testid=continued-open]')?.getAttribute('href'), working: n.dataset.working ?? null }`);
  check(notice.text.includes('Continued on PC-Yeyo') && notice.text.includes('not locked'), `PC-Rati’s chat says it was continued on PC-Yeyo (${notice.text.replaceAll('\n', ' | ')})`);
  check(notice.href === `/d/${yeyoId}/chats/${newId}`, `and opens the new chat there (${notice.href})`);
  check(notice.working === null, 'an idle chat: no Stop');
  await tab.shot('devices-off-original');

  // The copy on PC-Yeyo now offers the live chat, and does not jump to it
  await yeyo.page.goto(`/device-copies/${ratiId}/chats/${chatId}`, 300);
  await tab.waitFor(`return (document.querySelector('[data-testid=copy-back]')?.innerText ?? '').includes('PC-Rati is online again')`, { label: 'the copy saying PC-Rati is back', timeout: 30_000 });
  check((await tab.eval(`return location.pathname`)) === `/device-copies/${ratiId}/chats/${chatId}`, 'the page stays on the copy');
};
