// A harness, from a library to a repository and through two updates (docs/harnesses.md): the person
// finds it in the library, applies it to a project through the review, accepts what runs one item
// at a time, and gets a branch while the checkout they work in stays as it was. Then a new version
// merges with a line the team edited itself, and one that collides with the team's edit writes
// nothing until the conflict has an answer. Last, in a second repository, the person leaves the hook
// out: its script goes with it, the rest is applied, and the tab calls it declined, not a change.
//
// The library is a real git repository built in a scratch directory (e2e/harness-library/library.mjs)
// and fetched by the engine from its path, so nothing here reaches a network. Its wait is 0 days,
// which a person may set for a library they own, so each version is offered the moment it is
// published. The public library is left out of the list for the same reason: it would be fetched.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLibrary, git, GUIDE, guideOf, HARNESS } from '../harness-library/library.mjs';
import { eventually } from './eventually.mjs';

const tab = (id) => `/?project=${encodeURIComponent(id)}&view=harness`;
const LOCK = 'harnessed.lock.json';
const branchesOf = (repo) => git(repo, 'branch', '--list', 'harnessed/*', '--format=%(refname:short)').split('\n').filter(Boolean);
const show = (repo, ref, path) => git(repo, 'show', `${ref}:${path}`);
const exists = (repo, ref, path) => {
  try {
    git(repo, 'cat-file', '-e', `${ref}:${path}`);
    return true;
  } catch {
    return false;
  }
};

export default async ({ page, api, check, dirs }) => {
  const scratch = mkdtempSync(join(tmpdir(), 'claudio-e2e-harness-'));
  const library = createLibrary(join(scratch, 'library'));
  const repo = join(dirs.workspaceDir, 'e2e-harness-shop');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# shop\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  let projectId = null;
  const declinedRepo = join(dirs.workspaceDir, 'e2e-harness-outlet');
  mkdirSync(declinedRepo, { recursive: true });
  let declinedId = null;

  /** The review of an operation, opened from the tab's own link, up to the page with its steps */
  const openReview = async (linkText, id = projectId) => {
    await page.goto(tab(id), 1200);
    await page.click('main .h-app a, main .h-rec a', linkText, 600);
    await page.waitFor(`return !!document.querySelector('.harness-review .h-steps') && !!document.querySelector('.harness-review .h-review-body')`, { label: 'the review' });
  };
  const toStep = async (n, label) => {
    await page.eval(`document.querySelectorAll('.harness-review .h-step')[${n - 1}].click()`);
    await page.waitFor(`return document.querySelector('.harness-review')?.dataset.step === '${n}'`, { label });
  };
  /** Waits for the plan the review shows: its steps count the files once the engine has answered */
  const planned = () => page.waitFor(`return !document.querySelector('.harness-review .h-review-state') && /\\d+ files?/.test(document.querySelector('.harness-review .h-step')?.textContent ?? '')`, { label: 'the plan is drawn' });
  const create = () => page.eval(`const b=document.querySelector('.harness-review .h-confirm-actions .btn-primary');return !!b && !b.disabled`);
  /** Each item's answers: Accept first, Leave out second, neither pressed until the person presses one */
  const answerGroups = `.harness-review .x-item .h-choices`;
  const accept = async () => {
    await toStep(2, 'the step of what runs');
    const asked = await page.eval(`return document.querySelectorAll('${answerGroups}').length`);
    for (let i = 0; i < asked; i += 1) {
      await page.eval(`const b=document.querySelectorAll('${answerGroups}')[${i}].querySelector('button');if(b.getAttribute('aria-pressed')!=='true')b.click()`);
      await page.waitFor(`return document.querySelectorAll('.harness-review .x-item.on').length >= ${i + 1}`, { label: `item ${i + 1} accepted` });
    }
    return asked;
  };
  const createBranch = async () => {
    await toStep(3, 'the step of the branch');
    await page.waitFor(`const b=document.querySelector('.harness-review .h-confirm-actions .btn-primary');return !!b && !b.disabled`, { label: 'Create branch is enabled' });
    await page.click('.harness-review .h-confirm-actions .btn-primary', undefined, 300);
    await page.waitFor(`return !!document.querySelector('.harness-review .h-done')`, { label: 'the branch was created', timeout: 60000 });
    return page.text('.harness-review .h-done-line .mono');
  };

  try {
    await page.viewport(1440, 1024);

    const imported = await api.post('/projects/import', { path: repo });
    check(imported.status === 201 || imported.status === 200, `the repository is a project (${imported.status})`);
    projectId = imported.body.id;

    // ---- while the only version waits: the harness is there to read, says from when, and is used only by name
    const slow = await api.put('/harness-libraries', { libraries: [{ url: library.dir, waitDays: 7 }] });
    check(slow.status === 200, `a library with a week's wait is saved (${slow.status})`);
    const early = await api.get(`/harnesses/${HARNESS}`);
    check(early.status === 200 && early.body.version === '1.0.0' && early.body.latest === null && early.body.versions[0].state === 'waiting', `its page is read at the waiting version (${early.status} ${JSON.stringify(early.body?.versions ?? early.body)})`);
    await page.goto(`/harnesses/${HARNESS}`, 1200);
    await page.waitFor(`return /is available from/.test(document.querySelector('main .alert-warn')?.textContent ?? '')`, { label: 'the page says from when' });
    check(await page.eval(`return /What it runs and what it touches/.test(document.querySelector('main').innerText)`), 'and shows what it runs');
    await page.goto(tab(projectId), 1200);
    await page.waitFor(`return /Available from/.test(document.querySelector('main .h-rec')?.textContent ?? '')`, { label: 'the tab recommends it as waiting' });
    await openReview('Use this version now');
    await planned();
    check(await page.eval(`return /is available from/.test(document.querySelector('.harness-review .h-review-notes')?.textContent ?? '')`), 'the review of it says it waits');
    check(branchesOf(repo).length === 0, 'and reading it writes nothing');

    // ---- the library: one address, read by the engine, with no public library beside it
    const saved = await api.put('/harness-libraries', { libraries: [{ url: library.dir, waitDays: 0 }] });
    check(saved.status === 200, `the library is saved (${saved.status} ${JSON.stringify(saved.body)})`);
    const listed = saved.body?.libraries ?? [];
    check(listed.length === 1 && listed[0].namespace === 'e2e' && listed[0].public === false && listed[0].waitDays === 0, `its namespace is the one its index declares (${JSON.stringify(listed)})`);
    const catalog = await api.get('/harnesses');
    check(catalog.status === 200 && catalog.body.harnesses.map((h) => h.id).join() === HARNESS, `its harness is browsable (${JSON.stringify(catalog.body)})`);

    await page.goto('/harnesses', 1200);
    await page.waitFor(`return [...document.querySelectorAll('main .harness-card')].some((c) => c.textContent.includes('guard'))`, { label: 'the harness is a card of the library' });
    await page.click('main .harness-card', 'guard', 900);
    await page.waitFor(`return /npx @yeyo11\\/harnessed apply e2e\\/guard/.test(document.querySelector('main')?.innerText ?? '')`, { label: 'its page says how to use it without Claudio' });

    // ---- apply: the tab recommends it, the review asks for each item, the branch is the only write
    await page.goto(tab(projectId), 1200);
    await page.waitFor(`return !!document.querySelector('main .h-rec')`, { label: 'a recommendation' });
    const rec = await page.text('main .h-rec');
    check(/guard/.test(rec) && /README\.md exists/.test(rec), `the tab recommends it, with the engine's evidence (${rec.replace(/\n/g, ' · ')})`);
    const head = git(repo, 'rev-parse', 'HEAD');

    await openReview('Apply');
    await planned();
    const files = await page.text('.harness-review .changes-tree');
    check(['docs', 'GUARD.md', 'AGENTS.md', 'CLAUDE.md', 'harnessed.lock.json'].every((f) => files.includes(f)), `step 1 lists what the harness writes (${files.replace(/\n/g, ' ')})`);
    check((await page.eval(`return document.querySelectorAll('.harness-review .btn-primary').length`)) === 0, 'no primary action before the last step');

    await toStep(2, 'the step of what runs');
    check((await page.eval(`return document.querySelectorAll('.harness-review .x-item').length`)) === 2, 'the hook script and its settings entry are two items');
    check((await page.eval(`return document.querySelectorAll('.harness-review .x-item.on').length`)) === 0, 'nothing is accepted beforehand');
    check((await page.eval(`return document.querySelectorAll('.harness-review .x-item [aria-pressed=true]').length`)) === 0, 'nor left out: silence is neither answer');
    check((await page.text('.harness-review .x-item')).includes('check.sh'), 'each item shows its text');
    await toStep(3, 'the step of the branch');
    check(!(await create()), 'Create branch waits while nothing runs has been accepted');
    check(/Answer the 2 items that run/.test(await page.text('.harness-review .h-blockers')), 'and says what it waits for');
    await toStep(2, 'back to what runs');
    await page.eval(`document.querySelectorAll('${answerGroups}')[0].querySelector('button').click()`);
    await page.waitFor(`return document.querySelectorAll('.harness-review .x-item.on').length === 1`, { label: 'one item accepted' });
    await toStep(3, 'the step of the branch');
    check(!(await create()), 'accepting one of two is not enough');
    const asked = await accept();
    check(asked === 2, 'each item has answers of its own');
    const applied = await createBranch();
    check(/^harnessed\/apply-/.test(applied), `the branch is named for the operation (${applied})`);

    check(branchesOf(repo).includes(applied), 'the branch is in the repository');
    check(git(repo, 'rev-parse', 'HEAD') === head && git(repo, 'branch', '--show-current') === 'main', 'the checkout stays on main, at the commit it was');
    check(git(repo, 'status', '--porcelain') === '', 'and has no change');
    check(!exists(repo, 'HEAD', GUIDE), 'what the harness writes is not on main');
    check(show(repo, applied, GUIDE) === guideOf('1.0.0').trimEnd(), 'the branch holds the guide as the harness wrote it');
    check(exists(repo, applied, LOCK) && /"version": "1\.0\.0"/.test(show(repo, applied, LOCK)), 'and the lock that records it');
    check(git(repo, 'ls-tree', applied, '--', '.claude/hooks/harnessed/e2e/guard/root/check.sh').startsWith('100755'), 'its hook script is executable in the commit');
    check(/"Stop"/.test(show(repo, applied, '.claude/settings.json')), 'the hook is wired in the settings');
    check(git(repo, 'rev-list', '--count', `main..${applied}`) === '1', 'in one commit');

    // The person merges the branch; the tab then reads the lock
    git(repo, 'merge', '--ff-only', '-q', applied);
    await page.goto(tab(projectId), 1200);
    await page.waitFor(`return [...document.querySelectorAll('main .h-app')].some((a) => /guard/.test(a.textContent) && /Up to date/.test(a.textContent))`, { label: 'the harness is applied and up to date' });
    check(!(await page.eval(`return !!document.querySelector('main .h-app a[href*="op=update"]')`)), 'an application up to date offers no update');

    // ---- an update that meets a line the team edited: both stay
    const guide = join(repo, GUIDE);
    writeFileSync(guide, readFileSync(guide, 'utf8').replace('say what you changed.', 'say what you changed and why.'));
    git(repo, 'commit', '-q', '-am', 'docs: our own rule three');
    library.publish('1.1.0');
    await page.goto(tab(projectId), 1200);
    await page.waitFor(`return [...document.querySelectorAll('main .h-app')].some((a) => /Local changes/.test(a.textContent) && !!a.querySelector('a[href*="op=update"]'))`, { label: 'local changes and an update to review are both said' });
    await openReview('Review update');
    await planned();
    check(!(await page.eval(`return !!document.querySelector('.harness-review .h-answers')`)), 'nothing needs an answer: the two edits are on different lines');
    await accept();
    const merged = await createBranch();
    check(/^harnessed\/update-/.test(merged), `the update is a branch of its own (${merged})`);
    const mergedGuide = show(repo, merged, GUIDE);
    check(mergedGuide.includes('read what they print') && mergedGuide.includes('say what you changed and why.'), `it holds the harness's new rule and the team's own (${JSON.stringify(mergedGuide)})`);
    check(/"version": "1\.1\.0"/.test(show(repo, merged, LOCK)) && /"version": "1\.0\.0"/.test(readFileSync(join(repo, LOCK), 'utf8')), 'the lock moves on the branch only');
    check(git(repo, 'status', '--porcelain') === '', 'the checkout is untouched');
    git(repo, 'merge', '--ff-only', '-q', merged);

    // ---- an update that collides with the team's edit: nothing is written until it is answered
    writeFileSync(guide, readFileSync(guide, 'utf8').replace('keep changes small.', 'keep changes small, and say why.'));
    git(repo, 'commit', '-q', '-am', 'docs: our own rule two');
    library.publish('1.2.0');
    const lockBefore = readFileSync(join(repo, LOCK), 'utf8');
    const guideBefore = readFileSync(guide, 'utf8');
    const branchesBefore = branchesOf(repo);
    const headBefore = git(repo, 'rev-parse', 'HEAD');

    // The server alone refuses it too, whatever the page does
    const asked12 = await api.post(`/projects/${encodeURIComponent(projectId)}/harnesses/plan`, { op: 'update', harness: HARNESS, version: '1.2.0' });
    check(asked12.status === 200 && asked12.body.conflicts.length === 1, `the plan names the conflict (${asked12.status} ${JSON.stringify(asked12.body.conflicts?.map((c) => c.path))})`);
    const consents = asked12.body.items.filter((i) => i.needsConsent).map((i) => ({ id: i.id, hash: i.hash, accepted: true }));
    const refused = await api.post(`/projects/${encodeURIComponent(projectId)}/harnesses/execute`, { planHash: asked12.body.planHash, consents, resolutions: [] });
    check(refused.status >= 400 && refused.status < 500, `executing it with the conflict open is refused (${refused.status} ${JSON.stringify(refused.body)})`);

    await openReview('Review update');
    await planned();
    await page.waitFor(`return !!document.querySelector('.harness-review .h-answers')`, { label: 'the conflict is asked above the files' });
    const answers = await page.text('.harness-review .h-answers');
    check(/GUARD\.md/.test(answers) && /1 conflict waits for you/.test(answers), `the review names the file and what waits (${answers.replace(/\n/g, ' · ')})`);
    await accept();
    await toStep(3, 'the step of the branch');
    check(!(await create()), 'Create branch stays off while the conflict has no answer');
    check(/1 conflict to resolve/.test(await page.text('.harness-review .h-blockers')), 'and says why');

    check(branchesOf(repo).join() === branchesBefore.join(), 'no branch was made');
    check(readFileSync(join(repo, LOCK), 'utf8') === lockBefore, 'the lock is byte for byte what it was');
    check(readFileSync(guide, 'utf8') === guideBefore && git(repo, 'rev-parse', 'HEAD') === headBefore && git(repo, 'status', '--porcelain') === '', 'the checkout is as it was');

    // Answering it plans again, and then the branch can be made
    await toStep(1, 'back to the files');
    await page.click('.harness-review .h-answers .btn', "Take the harness's", 600);
    await page.waitFor(`return !document.querySelector('.harness-review .h-review-body .is-stale') && /All answered/.test(document.querySelector('.harness-review .h-answers')?.textContent ?? '')`, { label: 'the conflict is answered' });
    await accept();
    const answered = await createBranch();
    check(/^harnessed\/update-/.test(answered) && !branchesBefore.includes(answered), `once answered, the branch is made (${answered})`);
    const takenGuide = show(repo, answered, GUIDE);
    check(takenGuide.includes('focused on one thing') && !takenGuide.includes('and say why'), `it holds the harness's text for the line both changed (${JSON.stringify(takenGuide)})`);
    check(git(repo, 'status', '--porcelain') === '' && git(repo, 'rev-parse', 'HEAD') === headBefore, 'and the checkout still has not moved');

    // The server rereads the lock after the person merges the last branch
    git(repo, 'merge', '--ff-only', '-q', answered);
    const final = await eventually(async () => {
      const read = await api.get(`/projects/${encodeURIComponent(projectId)}/harnesses`);
      return read.body?.applications?.length === 1 && read.body.applications[0].version === '1.2.0' && read.body.applications[0].state === 'up-to-date';
    });
    check(final, 'after the merge the project reads 1.2.0, up to date');

    // ---- a hook the person leaves out: its script goes with it, and the rest is applied
    git(declinedRepo, 'init', '-q', '-b', 'main');
    writeFileSync(join(declinedRepo, 'README.md'), '# outlet\n');
    git(declinedRepo, 'add', '.');
    git(declinedRepo, 'commit', '-q', '-m', 'init');
    const second = await api.post('/projects/import', { path: declinedRepo });
    check(second.status === 201 || second.status === 200, `the second repository is a project (${second.status})`);
    declinedId = second.body.id;
    const declinedHead = git(declinedRepo, 'rev-parse', 'HEAD');

    await openReview('Apply', declinedId);
    await planned();
    await toStep(2, 'the step of what runs');
    const hookItem = `.harness-review .x-item[data-item^="settings-hook:"]`;
    await page.click(`${hookItem} .h-choices button`, 'Leave out', 300);
    // The plan is made again without the hook: the script only it runs leaves with it, and is not asked on its own
    await page.waitFor(`return !!document.querySelector('${hookItem}.is-declined') && document.querySelectorAll('.harness-review .x-item').length === 1`, { label: 'the plan without the hook', timeout: 30000 });
    check(/check\.sh/.test(await page.text(`${hookItem} .x-with`)), 'the hook says its script leaves with it');
    check(/Answered 1 of 1/.test(await page.text('.harness-review .x-tally')), 'a decline is an answer');

    await toStep(1, 'back to the files');
    await planned();
    const kept = await page.text('.harness-review .changes-tree');
    check(['GUARD.md', 'AGENTS.md', 'harnessed.lock.json'].every((f) => kept.includes(f)) && !kept.includes('check.sh') && !kept.includes('settings.json'), `step 1 lists what will be written, without the hook (${kept.replace(/\n/g, ' ')})`);

    await toStep(3, 'the step of the branch');
    await page.waitFor(`const b=document.querySelector('.harness-review .h-confirm-actions .btn-primary');return !!b && !b.disabled`, { label: 'nothing waits once every item is answered' });
    const left = await page.text('.harness-review .h-left-out');
    check(/hooks\/Stop/.test(left) && /check\.sh/.test(left), `step 3 says what is left out and what goes with it (${left.replace(/\n/g, ' · ')})`);
    const declinedBranch = await createBranch();
    check(/^harnessed\/apply-/.test(declinedBranch), `the rest is a branch (${declinedBranch})`);
    check(show(declinedRepo, declinedBranch, GUIDE) === guideOf('1.2.0').trimEnd(), 'the guide is written');
    check(!exists(declinedRepo, declinedBranch, '.claude/hooks/harnessed/e2e/guard/root/check.sh'), 'the script the declined hook ran is not');
    check(!exists(declinedRepo, declinedBranch, '.claude/settings.json'), 'nor the hook entry');
    const declinedLock = JSON.parse(show(declinedRepo, declinedBranch, LOCK));
    const records = declinedLock.applications[0]?.declined ?? [];
    check(records.some((d) => d.id.startsWith('settings-hook:') && !d.onlyFor) && records.some((d) => d.id.endsWith('check.sh') && d.onlyFor?.startsWith('settings-hook:')), `the lock records the decline and what went with it (${JSON.stringify(records)})`);
    check(git(declinedRepo, 'rev-parse', 'HEAD') === declinedHead && git(declinedRepo, 'status', '--porcelain') === '', 'the checkout is untouched');

    git(declinedRepo, 'merge', '--ff-only', '-q', declinedBranch);
    await page.goto(tab(declinedId), 1200);
    await page.waitFor(`return [...document.querySelectorAll('main .h-app')].some((a) => /guard/.test(a.textContent) && /Up to date/.test(a.textContent))`, { label: 'the harness reads up to date' });
    const row = await page.text('main .h-appbox');
    check(/2 items left out/.test(row) && !/Local changes/.test(row), `the tab calls the hook left out, not a local change (${row.replace(/\n/g, ' · ')})`);
    const read = await api.get(`/projects/${encodeURIComponent(declinedId)}/harnesses`);
    const application = read.body?.applications?.[0];
    check(application?.state === 'up-to-date' && application.declined.length === 2 && application.executableDrift.length === 0, `the server agrees (${JSON.stringify(application?.declined)})`);
  } finally {
    if (projectId) await api.request('DELETE', `/projects/${encodeURIComponent(projectId)}`);
    if (declinedId) await api.request('DELETE', `/projects/${encodeURIComponent(declinedId)}`);
    rmSync(declinedRepo, { recursive: true, force: true });
    // The libraries document is the server's: leaving it would give the next spec a library that no longer exists
    rmSync(join(dirs.dataDir, 'harness-libraries.json'), { force: true });
    rmSync(repo, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
};
