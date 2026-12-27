// The notices a worktree graph shows when its work is not in, in the browser, on real repositories
// and the fake CLI (docs/orchestrations.md). Five graphs run at once:
//
// 1. Hooks: the repository's pre-commit hook refuses Claudio's commit of what the worker left
//    uncommitted. The task's failed box says so once, with the hook's words, and no other notice repeats it.
// 2. Conflict: two tasks write the same file; the integrator (scripted) does not resolve it. The task
//    left out says its branch was not merged and is drawn as failing the graph, never as done; the
//    page's top notice says the integration failed the graph (not the checks) and lists that task.
// 3. Unchanged: the tasks change nothing; the checks pass over the base, and the verification card says
//    they say nothing about the tasks' work.
// 4. Checks: the tasks commit, the checks fail on a graph launched to fail with them; the top notice
//    says the checks failed it (not the integration).
// 5. Kept: two tasks write the same file and the integrator (scripted) keeps the merged side with
//    `merge -s ours`, which reads the same as a resolution that rightly did. The integration card
//    names the task and the merge with Accept resolution; the confirmation says what is accepted, and
//    accepting it merges the task, completes the integration and records who accepted it.
//
// Each notice is read in English and Spanish, dark and light, at 1280 px and on a phone (390 px, no
// sideways scroll), with axe at full contrast on the dark wide page.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const fakeCli = true;
export const timeout = 420_000;

const FINISHED = new Set(['completed', 'failed', 'stopped']);
const HOOK_WORDS = 'lint: hooked.txt ends a line with a space';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

export default async ({ page, api, check, dirs, fakeCli }) => {
  const made = [];
  const orchestration = async (id) => (await api.get(`/orchestrations/${id}`)).body;
  const until = async (id, done, label) => {
    for (let i = 0; i < 300; i++) {
      const state = await orchestration(id);
      if (state && done(state)) return state;
      await page.sleep(400);
    }
    throw new Error(`timed out waiting for ${label}: ${JSON.stringify(await orchestration(id))}`);
  };
  // Keyed by text the prompts contain, first match wins: the integrator's prompt quotes the tasks' prompts, so it comes first
  writeFileSync(
    fakeCli.scripts,
    JSON.stringify({
      // Only the kept graph's integrator is told its branch conflicted in kept.txt, and it comes before the other integrator
      ': kept.txt': "run: git merge -s ours --no-edit $(git branch --format='%(refname:short)' --list 'worktree-*' --no-merged)\nsay: I kept the merged side of kept.txt.",
      'You are integrating the work': 'say: I could not resolve the conflict in conflict.txt.',
      'Write the hooked file': 'run: printf "hooked \\n" > hooked.txt\nsay: done, left for Claudio to commit',
      'Write the left side': 'run: echo left > conflict.txt && git add conflict.txt && git commit -qm "feat: left"\nsay: done',
      'Write the right side': 'run: echo right > conflict.txt && git add conflict.txt && git commit -qm "feat: right"\nsay: done',
      'Leave the code as it is': 'say: nothing needed changing',
      'Write the checked file': 'run: echo checked > checked.txt && git add checked.txt && git commit -qm "feat: checked"\nsay: done',
      'Keep the first version': 'run: echo first > kept.txt && git add kept.txt && git commit -qm "feat: first"\nsay: done',
      'Keep the second version': 'run: echo second > kept.txt && git add kept.txt && git commit -qm "feat: second"\nsay: done',
    }),
  );
  const repository = (name) => {
    const workspace = join(dirs.workspaceDir, name);
    mkdirSync(workspace, { recursive: true });
    git(workspace, 'init', '-q', '-b', 'main');
    git(workspace, 'config', 'user.email', 'e2e@example.com');
    git(workspace, 'config', 'user.name', 'e2e');
    writeFileSync(join(workspace, 'README.md'), '# e2e\n');
    git(workspace, 'add', '.');
    git(workspace, 'commit', '-qm', 'init');
    return workspace;
  };
  const launch = async (name, workspace, tasks, verification) => {
    const created = await api.post('/orchestrations', {
      name,
      objective: `notices: ${name}`,
      cwd: workspace,
      maxAttempts: 1,
      worktree: true,
      synthesize: false,
      tasks,
      ...(verification ? { verification } : {}),
    });
    check(created.status === 201, `${name}: the graph was created (${created.status} ${JSON.stringify(created.body)})`);
    made.push(created.body.id);
    return created.body.id;
  };
  const words = (selector) => page.eval(`return [...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent.replace(/\\s+/g, ' ')).join(' | ')`);
  const fits = () => page.eval('return document.documentElement.scrollWidth <= window.innerWidth');
  const scan = async (label) => {
    await page.reduceMotion(true);
    const violations = await page.axe();
    check(violations.length === 0, `axe on ${label}: ${JSON.stringify(violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })))}`);
    await page.reduceMotion(false);
  };
  // localStorage belongs to the app's origin, and the spec before this one may leave the tab on about:blank
  const look = async (language, theme) => {
    if (await page.eval(`return location.protocol === 'about:'`)) await page.goto('/', 600);
    return page.eval(
      `${language === 'es' ? "localStorage.setItem('claudio-language', 'es')" : "localStorage.removeItem('claudio-language')"}; localStorage.setItem('claudio-theme', ${JSON.stringify(theme)}); return true`,
    );
  };
  /** Opens `path` in each language, theme and width, and hands `read` the language once the page is up */
  const everyLook = async (path, ready, read) => {
    for (const [language, theme, width] of [
      ['en', 'dark', 1280],
      ['es', 'light', 1280],
      ['en', 'light', 390],
      ['es', 'dark', 390],
    ]) {
      await page.viewport(width, 820);
      await look(language, theme);
      await page.goto(path, 1500);
      await page.waitFor(ready, { label: `${path} in ${language}, ${theme}, ${width} px` });
      await read(language, `${language} ${theme} ${width}px`);
      if (width < 600) check(await fits(), `${path}: no sideways scroll at ${width} px (${language}, ${theme})`);
    }
    await page.viewport(1280, 820);
    await look('en', 'dark');
  };

  try {
    // ---------- the five graphs, at once ----------
    const hooked = repository('e2e-notices-hooks');
    // Installed after the first commit, as a repository's own lint would be: it refuses every commit
    writeFileSync(join(hooked, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\necho "${HOOK_WORDS}" >&2\nexit 1\n`);
    chmodSync(join(hooked, '.git', 'hooks', 'pre-commit'), 0o755);
    const hooks = await launch('e2e-notices-hooks', hooked, [{ id: 'hooked', name: 'Hooked', prompt: 'Write the hooked file' }]);
    const conflict = await launch('e2e-notices-conflict', repository('e2e-notices-conflict'), [
      { id: 'left', name: 'Left', prompt: 'Write the left side' },
      { id: 'right', name: 'Right', prompt: 'Write the right side' },
    ]);
    const unchanged = await launch('e2e-notices-unchanged', repository('e2e-notices-unchanged'), [{ id: 'idle', name: 'Idle', prompt: 'Leave the code as it is' }], {
      commands: ['true'],
      fixer: false,
      maxAttempts: 1,
    });
    const checks = await launch('e2e-notices-checks', repository('e2e-notices-checks'), [{ id: 'checked', name: 'Checked', prompt: 'Write the checked file' }], {
      commands: ['false'],
      fixer: false,
      maxAttempts: 1,
      failGraph: true,
    });
    const kept = await launch('e2e-notices-kept', repository('e2e-notices-kept'), [
      { id: 'first', name: 'First', prompt: 'Keep the first version' },
      { id: 'second', name: 'Second', prompt: 'Keep the second version' },
    ]);

    // ---------- 1. the hooks refused Claudio's commit ----------
    const refused = await until(hooks, (s) => s.tasks[0]?.attention?.kind === 'commit-refused', "the hook's refusal on the task");
    check(refused.tasks[0].attention.message.includes(HOOK_WORDS), `the attention carries the hook's words (${refused.tasks[0].attention.message})`);
    const attention = 'main .board-task .task-box.is-bad';
    await everyLook(`/orchestration/${hooks}?view=graph`, `return [...document.querySelectorAll(${JSON.stringify(attention)})].some((a) => a.textContent.includes(${JSON.stringify(HOOK_WORDS)}))`, async (language, label) => {
      const text = await words(attention);
      check(
        language === 'es' ? text.includes('Los hooks del repositorio rechazaron el commit de Claudio') : text.includes("The repository's hooks refused Claudio's commit"),
        `${label}: the node says the hooks refused Claudio's commit (${text})`,
      );
      check(text.includes(HOOK_WORDS), `${label}: with the hook's own words`);
      const said = await page.eval(`return document.querySelector('main .board-task').textContent.split(${JSON.stringify(HOOK_WORDS)}).length - 1`);
      check(said === 1, `${label}: the refusal is said once in the node, not again in the failed box (${said})`);
      if (label.startsWith('en dark 1280')) {
        await scan('the hooks notice');
        await page.shot('notices-commit-refused');
      }
    });

    // ---------- 2. a conflict the integrator did not resolve fails the graph ----------
    const conflicted = await until(conflict, (s) => s.status === 'failed' && s.integration?.status === 'conflicted', 'the integration to fail the graph');
    const left = conflicted.tasks.find((t) => t.attention?.kind === 'merge-conflict');
    check(left, `a task carries the merge conflict (${JSON.stringify(conflicted.tasks.map((t) => t.attention))})`);
    check(conflicted.error?.includes('could not merge'), `the graph's error names the integration (${conflicted.error})`);
    const top = 'main .alert.alert-bad[role=alert]';
    await everyLook(`/orchestration/${conflict}?view=graph`, `return !!document.querySelector(${JSON.stringify(top)}) && !!document.querySelector(${JSON.stringify(attention)})`, async (language, label) => {
      const head = await words(top);
      check(
        language === 'es' ? head.includes('La integración ha hecho fallar este grafo') : head.includes('The integration failed this graph'),
        `${label}: the top notice says the integration failed the graph (${head})`,
      );
      check(!/checks failed this graph|comprobaciones han hecho fallar/.test(head), `${label}: and not that the checks did`);
      check(
        head.includes(`${left.id}`) && head.includes('conflict.txt') && (language === 'es' ? head.includes('conflictos en') : head.includes('conflicts in')),
        `${label}: listing the task left out and its paths in the page's words (${head})`,
      );
      check(!head.includes('could not merge'), `${label}: not the server's English sentence`);
      const node = await words(attention);
      check(
        language === 'es' ? node.includes('Su rama no se ha fusionado') : node.includes('Its branch was not merged'),
        `${label}: the task left out says its branch was not merged (${node})`,
      );
      check(node.includes('conflict.txt'), `${label}: naming the conflicting file`);
      check(
        await page.eval(`return [...document.querySelectorAll('main .board-task.is-not-merged')].length === 1 && !document.querySelector('main .board-task.is-not-merged .badge-ok')`),
        `${label}: the task left out is drawn warn, never done in ok`,
      );
      if (label.startsWith('en dark 1280')) {
        await scan('the integration notice');
        await page.shot('notices-merge-conflict');
      }
    });

    // ---------- 3. a branch with no change from the base ----------
    const same = await until(unchanged, (s) => FINISHED.has(s.status) && s.verification && !['running', 'pending'].includes(s.verification.status), 'the checks over an unchanged branch');
    check(same.verification.unchanged === true, `the server marks the branch unchanged (${JSON.stringify(same.verification)})`);
    const unchangedNotice = 'main .alert.alert-warn[role=status]';
    await everyLook(`/orchestration/${unchanged}?step=verification`, `return [...document.querySelectorAll(${JSON.stringify(unchangedNotice)})].length > 0`, async (language, label) => {
      const text = await words(unchangedNotice);
      check(
        language === 'es' ? text.includes('La rama no tenía cambios respecto a la base del grafo') : text.includes("The branch had no change from the graph's base"),
        `${label}: the verification card says the checks say nothing of the tasks' work (${text})`,
      );
      if (label.startsWith('en dark 1280')) {
        await scan('the unchanged notice');
        await page.shot('notices-unchanged');
      }
    });

    // ---------- 4. the checks failed the graph ----------
    const red = await until(checks, (s) => s.status === 'failed' && s.verification?.status === 'failed', 'the checks to fail the graph');
    check(red.integration?.status === 'merged', `the integration merged everything (${red.integration?.status})`);
    await everyLook(`/orchestration/${checks}`, `return !!document.querySelector(${JSON.stringify(top)})`, async (language, label) => {
      const head = await words(top);
      check(
        language === 'es' ? head.includes('Las comprobaciones han hecho fallar este grafo') : head.includes('The checks failed this graph'),
        `${label}: the top notice says the checks failed the graph (${head})`,
      );
      check(!/integration failed this graph|integración ha hecho fallar/.test(head), `${label}: and not that the integration did`);
      if (label.startsWith('en dark 1280')) {
        await scan('the checks notice');
        await page.shot('notices-checks-failed');
      }
    });

    // ---------- 5. a resolution that kept the merged side, accepted by the person ----------
    const droppedGraph = await until(kept, (s) => s.status === 'failed' && s.integration?.status === 'conflicted' && s.integration?.droppedByResolution?.length === 1, 'the resolution to leave a task out');
    const [dropped] = droppedGraph.integration.droppedByResolution;
    const droppedName = droppedGraph.tasks.find((t) => t.id === dropped.taskId).name;
    const acceptWord = { en: 'Accept resolution', es: 'Aceptar resolución' };
    const acceptButton = (language) => `[...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === ${JSON.stringify(acceptWord[language])})`;
    await everyLook(`/orchestration/${kept}?step=integration`, `return [...document.querySelectorAll('main button')].some((b) => /^(Accept resolution|Aceptar resolución)$/.test(b.textContent.trim()))`, async (language, label) => {
      const text = await words('main .card .meta');
      check(
        language === 'es' ? text.includes(`no conservó ninguno de los cambios de ${droppedName}`) : text.includes(`kept none of the changes of ${droppedName}`),
        `${label}: the card names the task the resolution left out (${text})`,
      );
      check(await page.eval(`return [...document.querySelectorAll('main .card .meta .mono')].some((m) => m.textContent === ${JSON.stringify(dropped.merge.slice(0, 8))})`), `${label}: and its merge commit, in mono`);
      check(await page.eval(`return !${acceptButton(language)}.classList.contains('btn-primary')`), `${label}: Accept resolution is not the zone's gradient action`);
      if (label.startsWith('en dark 1280')) {
        await scan('the resolution to accept');
        await page.shot('notices-resolution-to-accept');
      }
    });
    await page.goto(`/orchestration/${kept}?step=integration`, 1500);
    await page.waitFor(`return !!${acceptButton('en')}`, { label: 'Accept resolution on the integration card' });
    await page.eval(`${acceptButton('en')}.click(); return true`);
    await page.waitFor(`return !!document.querySelector('[role=dialog]')`, { label: 'the confirmation of the acceptance' });
    const asked = await words('[role=dialog]');
    check(asked.includes(`Accept the resolution of ${droppedName}?`), `the confirmation names the task (${asked})`);
    check(asked.includes(dropped.merge.slice(0, 8)) && asked.includes(droppedGraph.integration.branch), `and the merge and the branch (${asked})`);
    check(asked.includes('A later merge of the task is judged again'), 'and that the acceptance holds for this merge only');
    if (asked) await page.shot('notices-resolution-confirm');
    await page.eval(`[...document.querySelector('[role=dialog]').querySelectorAll('button')].find((b) => b.textContent.trim() === 'Accept resolution').click(); return true`);
    const accepted = await until(kept, (s) => s.integration?.status === 'merged' && s.status === 'completed', 'the integration to complete after the acceptance');
    check(accepted.integration.merged.includes(dropped.taskId), `the task counts as merged (${JSON.stringify(accepted.integration.merged)})`);
    const record = accepted.integration.acceptedResolutions?.[0];
    check(record?.taskId === dropped.taskId && record?.merge === dropped.merge && typeof record?.by === 'string' && !Number.isNaN(Date.parse(record?.at)), `the acceptance is recorded with the merge, who and when (${JSON.stringify(record)})`);
    await page.waitFor(`return document.querySelector('main').textContent.includes(${JSON.stringify(`Resolution of ${droppedName} accepted by`)})`, { label: 'the card says who accepted the resolution' });
    check(await page.eval(`return !${acceptButton('en')}`), 'and offers Accept resolution no more');
  } finally {
    await page.eval(`localStorage.removeItem('claudio-language'); localStorage.removeItem('claudio-theme'); return true`).catch(() => {});
    await page.viewport(1280, 800).catch(() => {});
    for (const id of made) {
      await api.post(`/orchestrations/${id}/stop`).catch(() => {});
      await api.del(`/orchestrations/${id}`).catch(() => {});
    }
  }
};
