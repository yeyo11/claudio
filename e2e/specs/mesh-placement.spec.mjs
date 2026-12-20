// Where a graph's tasks run (docs/mesh-placement.md; decisions 5.1 and 5.4 of
// docs/design-system/mesh-previews/decisions.md). On the main wrapper the mesh does not run, so the
// launch form shows nothing new. On the peer `mesh` (the fake daemon of the Me page's spec) a person
// with a second device sees "Where the tasks run" (Only here · On my devices, from this device's
// setting) and a "Run on" select on each task (Automatic, this device, each device); the choice
// travels with the launch. A task that left, its why and a device that went off need a real second
// core: the web's tests render them (apps/web/test/placement-board.test.tsx).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAKE_DAEMON = fileURLToPath(new URL('../../packages/core/test/fixtures/fake-mesh-daemon.mjs', import.meta.url));
const CODE = '481207';

export const peers = ['mesh'];
export const peerEnv = { mesh: { CLAUDIO_MESH_BIN: FAKE_DAEMON, CLAUDIO_SECRET_KEY: 'ab'.repeat(32) } };
export const timeout = 240_000;

async function confirmSignatures(api, page) {
  for (let i = 0; i < 40; i++) {
    const waiting = (await api.get('/me/signatures')).body ?? [];
    if (waiting.length) {
      for (const s of waiting) await api.post(`/me/signatures/${s.id}/approve`);
      return;
    }
    await page.sleep(200);
  }
  throw new Error('no signature to confirm');
}

const openManualForm = async (page) => {
  await page.goto('/orchestration?new=1', 1500);
  await page.waitFor(`return [...document.querySelectorAll('main [role=radio]')].some((b) => b.textContent.trim() === 'Manual')`, { label: 'the launch form' });
  await page.click('main [role=radio]', 'Manual', 500);
  await page.click('main .card-head .btn', 'Add task', 400);
  await page.waitFor(`return !!document.querySelector('.task-editor')`, { label: 'the graph editor' });
};

export default async ({ page, api, check, dirs, peers: { mesh } }) => {
  // ---------- no mesh here: nothing new in the form ----------
  await openManualForm(page);
  check(!(await page.eval(`return !!document.querySelector('.placement-switch')`)), 'no placement switch without the mesh');
  check(!(await page.eval(`return document.body.innerText.includes('Run on')`)), 'no Run on without the mesh');

  // ---------- the peer: a person with a second device ----------
  const created = await mesh.api.post('/me', { personName: 'Yeyo', deviceName: 'PC-Yeyo' });
  check(created.status === 200 || created.status === 201, `the person was created (${created.status})`);
  await mesh.api.post('/devices/enrol/open', {});
  let pending = [];
  for (let i = 0; i < 30 && !pending.length; i++) {
    await mesh.page.sleep(200);
    pending = (await mesh.api.get('/devices/enrol/pending')).body ?? [];
  }
  check(pending.length === 1, 'the new device asks to join');
  const approving = mesh.api.post('/devices/enrol/approve', { device: pending[0].device, code: CODE });
  await confirmSignatures(mesh.api, mesh.page);
  check((await approving).status === 200, 'the device is linked');
  check((await mesh.api.get('/me/placement')).body.enabled === false, 'placement is off by default');

  const tab = mesh.page;
  const workspace = join(dirs.workspaceDir, 'e2e-placement');
  mkdirSync(workspace, { recursive: true });
  await openManualForm(tab);
  await tab.waitFor(`return !!document.querySelector('.placement-switch')`, { label: 'the placement switch' });
  const on = await tab.eval(`return document.querySelector('.placement-switch [aria-checked=true]')?.textContent ?? null`);
  check(on === 'Only here', `the switch starts from the device's setting, off (${on})`);
  check(await tab.eval(`return document.body.innerText.includes('Run on')`), 'each task has Run on');
  await tab.shot('placement-launch-form');

  // The pin's options: Automatic, this device, the other device
  await tab.click('.task-editor .select-trigger[aria-label^="Run"]', undefined, 400);
  const options = await tab.eval(`return [...document.querySelectorAll('[role=option]')].map((o) => o.textContent)`);
  check(options[0] === 'Automatic' && options.some((o) => o.includes('This device')) && options.some((o) => o.includes('Portátil')), `Run on lists Automatic, this device and the other (${JSON.stringify(options)})`);
  await tab.press('Escape');

  // "On my devices" travels with the launch
  await tab.click('.placement-switch [role=radio]', 'On my devices', 300);
  check((await tab.eval(`return document.querySelector('.placement-switch [aria-checked=true]')?.textContent ?? null`)) === 'On my devices', 'the switch takes the choice for this graph');
  const launched = await mesh.api.post('/orchestrations', { name: 'e2e-placement-api', cwd: workspace, worktree: false, placement: 'devices', tasks: [{ id: 't', name: 't', prompt: 'p' }] });
  check(launched.status === 201 && launched.body.placement === 'devices', `the launch keeps the switch's choice (${launched.status} ${launched.body?.placement})`);
  await mesh.api.post(`/orchestrations/${launched.body.id}/stop`).catch(() => {});
  const refused = await mesh.api.post('/orchestrations', { name: 'x', cwd: workspace, placement: 'anywhere', tasks: [{ id: 't', name: 't', prompt: 'p' }] });
  check(refused.status === 400, `an unknown choice is refused (${refused.status})`);
};
