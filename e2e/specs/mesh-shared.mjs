// Helpers for specs of shared projects over the fake mesh daemon (docs/mesh-fake-daemon.md). Not a
// spec: e2e/run.mjs runs `*.spec.mjs` only.
//
// Two peers given the same store are two persons, each with their own Claudio, sharing projects for
// real through their cores; a phantom is a third person no Claudio runs for, whose writes the spec
// makes straight into the store (packages/core/test/fixtures/fake-mesh-shared.mjs).
//
//   import { meshStore, meshPeerEnv, createPerson, repoPair, shareProject, invite, join, phantom } from './mesh-shared.mjs';
//   const store = meshStore();
//   export const peers = ['yeyo', 'ana'];
//   export const peerEnv = { yeyo: meshPeerEnv(store), ana: meshPeerEnv(store) };
//   export default async ({ peers: { yeyo, ana }, check }) => {
//     const me = await createPerson(yeyo, 'Yeyo', 'PC-Yeyo');
//     const her = await createPerson(ana, 'Ana', 'PC-Ana');
//     const projects = await repoPair(store, { yeyo, ana }, 'claudio');
//     const shared = await shareProject(yeyo, projects.yeyo.id);
//     const ticket = await invite(yeyo, projects.yeyo.id, her.person, 'Ana');
//     await join(ana, ticket);
//     const ruben = phantom(store, 'Rubén', 'PC-Rubén');
//     await addPhantom(yeyo, projects.yeyo.id, ruben);
//     ruben.claim(shared.meshProject, sharedIdOf(item));
//   };
//
// Every write the person key signs (sharing, an invite, a role, a removal, the intake policy, the
// approval rule) waits for the person's confirmation, as on the real daemon: the API helpers confirm
// it through `/me/signatures`; a spec that drives those through the page answers the signature
// dialog itself (see me-page.spec.mjs, `[data-testid=signature-dialog]`, kinds `project-create`,
// `project-invite`, `project-owner`).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendOps,
  claimPayload,
  ensureShared,
  launcherOf,
  phantomDevice,
  phantomDeviceRevoke,
  phantomDeviceWrite,
  phantomJoin,
  phantomPerson,
  postSignal,
  readPhantomClaims,
  TICKET_PREFIX,
  writePhantomClaims,
} from '../../packages/core/test/fixtures/fake-mesh-shared.mjs';

export { launcherOf, TICKET_PREFIX };

export const FAKE_DAEMON = fileURLToPath(new URL('../../packages/core/test/fixtures/fake-mesh-daemon.mjs', import.meta.url));
/** The vault key every mesh peer gets: the daemon's keys are sealed with it */
export const VAULT_KEY = 'ab'.repeat(32);

/**
 * One store for the peers of one spec, made the first time a peer or the spec asks for its
 * directory: importing a spec (the runner imports every one up front) creates nothing.
 */
export function meshStore() {
  let dir = null;
  return {
    get dir() {
      if (!dir) {
        const made = ensureShared(mkdtempSync(joinPath(tmpdir(), 'claudio-e2e-mesh-')));
        dir = made;
        // The peers that read it are stopped before the runner exits
        process.once('exit', () => rmSync(made, { recursive: true, force: true }));
      }
      return dir;
    },
  };
}

/**
 * A peer's `peerEnv`: the fake daemon (by a launcher that names the store it shares with the other
 * peers) and a vault key. Peers given the same `person` label are devices of one person: create the
 * person on each with the same name (`createPerson`), and each lists the others as its own devices.
 */
export function meshPeerEnv(store, { person = null } = {}) {
  return () => ({ CLAUDIO_MESH_BIN: launcherOf(store.dir, { person }), CLAUDIO_SECRET_KEY: VAULT_KEY });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Polls `fn` until it answers something truthy; throws with `label` after `timeout` ms */
export async function until(fn, label, timeout = 15_000) {
  const end = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${label} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
    await sleep(150);
  }
}

const ok = (res, what) => {
  if (res.status >= 400) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};

/**
 * Runs a request that waits for the person key's signature and confirms every signature that waits
 * meanwhile on `peer`, as the person would in the dialog. Resolves to the request's answer.
 */
export async function confirmSignatures(peer, request) {
  let done = false;
  const answer = request().finally(() => {
    done = true;
  });
  const confirm = (async () => {
    while (!done) {
      const pending = (await peer.api.get('/me/signatures')).body;
      for (const s of Array.isArray(pending) ? pending : []) await peer.api.post(`/me/signatures/${s.id}/approve`);
      await sleep(100);
    }
  })();
  const out = await answer;
  await confirm;
  return out;
}

/**
 * Creates the person on a peer (its first device), and waits for the mesh to say so. Answers
 * `{ person, device }`, the ids an invite and a phantom's message need.
 */
export async function createPerson(peer, personName, deviceName) {
  await until(async () => (await peer.api.get('/me')).body?.availability === 'running', `the mesh running on ${peer.name}`, 30_000);
  ok(await peer.api.post('/me', { personName, deviceName }), `creating ${personName} on ${peer.name}`);
  const status = await until(async () => {
    const me = (await peer.api.get('/me')).body;
    return me?.identity?.state === 'enrolled' ? me : null;
  }, `${personName} enrolled on ${peer.name}`);
  return { person: status.identity.person, device: status.identity.deviceId };
}

/**
 * A bare repository in the store with one commit, and a clone of it imported as a project on each
 * peer, so joining finds each one's checkout by the same remote. Answers each peer's project by name.
 */
export async function repoPair(store, peersByName, name, { template = 'software' } = {}) {
  const repos = joinPath(store.dir, 'repos');
  mkdirSync(repos, { recursive: true });
  const bare = joinPath(repos, `${name}.git`);
  const seed = mkdtempSync(joinPath(tmpdir(), 'claudio-e2e-seed-'));
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=e2e@claudio.test', '-c', 'user.name=e2e', ...args], { cwd, stdio: 'pipe' });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  git(seed, 'init', '-q', '-b', 'main');
  writeFileSync(joinPath(seed, 'README.md'), `# ${name}\n`);
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'init');
  git(seed, 'remote', 'add', 'origin', bare);
  git(seed, 'push', '-q', 'origin', 'main');
  rmSync(seed, { recursive: true, force: true });
  const out = {};
  for (const [key, peer] of Object.entries(peersByName)) {
    const path = joinPath(peer.dirs.workspaceDir, name);
    execFileSync('git', ['clone', '-q', bare, path]);
    out[key] = ok(await peer.api.post('/projects/import', { path, name, template }), `importing ${name} on ${peer.name}`);
  }
  return out;
}

/** The owner shares a project (the signature confirmed); answers the `SharedProject` */
export async function shareProject(owner, projectId) {
  return ok(await confirmSignatures(owner, () => owner.api.post(`/projects/${projectId}/sharing`, {})), 'sharing the project');
}

/** The owner invites a person by id; answers the ticket text to hand over */
export async function invite(owner, projectId, person, name, role = 'member') {
  const answer = ok(await confirmSignatures(owner, () => owner.api.post(`/projects/${projectId}/sharing/invites`, { person, name, role })), `inviting ${name}`);
  return answer.ticket;
}

/** A member's device joins from a ticket, onto its checkout; answers `{ shared, itemsShared }` */
export async function join(member, ticket, projectId) {
  return ok(await member.api.post('/shared-projects/join', { ticket, ...(projectId ? { projectId } : {}) }), `joining on ${member.name}`);
}

/** The shared project's mesh id, as the peer serves it */
export async function meshProjectOf(peer, projectId) {
  return ok(await peer.api.get(`/projects/${projectId}/sharing`), 'the sharing view').shared?.meshProject ?? null;
}

/** Waits until the peer's board holds an item whose title is `title`; answers the item */
export function itemOn(peer, projectId, title, timeout) {
  return until(async () => {
    const items = (await peer.api.get(`/projects/${projectId}/work-items`)).body;
    return (Array.isArray(items) ? items : (items?.items ?? [])).find((i) => i.title === title) ?? null;
  }, `"${title}" on ${peer.name}'s board`, timeout);
}

/**
 * A third person no Claudio runs for: their device is written into the store, and what they do is
 * written straight into the shared log and the signals, as their Claudio would. The owner invites
 * them first (`addPhantom`), so the membership chain names them.
 *
 * @returns {{
 *   person: string, device: string, name: string, deviceName: string,
 *   online(on: boolean): void,
 *   revoke(): void,
 *   join(meshProject: string): void,
 *   append(meshProject: string, ops: object[], chat?: string | null): Array<{ type: string, op?: string, item?: string, entry?: string }>,
 *   createItem(meshProject: string, fields: object, chat?: string | null): string,
 *   set(meshProject: string, item: string, field: string, value: unknown, chat?: string | null): void,
 *   claim(meshProject: string, item: string, chat?: string): void,
 *   release(meshProject: string, item: string, chat?: string): void,
 *   message(meshProject: string, to: { person: string, chat?: string | null }, text: string, opts?: { agent?: string | null, chat?: string }): string,
 *   post(meshProject: string, text: string, chat?: string | null): void,
 *   ownTracker(meshProject: string, record: { tracker: string, scope: string, host?: string | null }): void,
 *   propose(meshProject: string, fields: object): string,
 *   approve(meshProject: string, entry: string): void,
 * }}
 */
export function phantom(store, name, deviceName, { kind = 'desktop', online = true } = {}) {
  const person = phantomPerson(name);
  const device = phantomDevice(`${name}:${deviceName}`);
  const who = { person, personName: name, device, deviceName, kind };
  phantomDeviceWrite(store.dir, { ...who, online });
  const author = (chat = null) => ({ person, device, chat });
  const self = {
    person,
    device,
    name,
    deviceName,
    /** Their device comes online or goes off: their claims stay until they lapse */
    online(on) {
      phantomDeviceWrite(store.dir, { ...who, online: on });
    },
    /** Their person revokes this device: every member's daemon marks it among their devices */
    revoke() {
      phantomDeviceRevoke(store.dir, device);
    },
    join(meshProject) {
      phantomJoin(store.dir, meshProject, who);
    },
    append(meshProject, ops, chat = null) {
      return appendOps(store.dir, meshProject, ops, author(chat)).out;
    },
    createItem(meshProject, fields, chat = null) {
      return self.append(meshProject, [{ type: 'item.create', fields }], chat)[0].item;
    },
    set(meshProject, item, field, value, chat = null) {
      self.append(meshProject, [{ type: 'item.set', item, field, value }], chat);
    },
    /** One of their chats claims an item (its shared id): renewed by the fakes while it is listed */
    claim(meshProject, item, chat = `chat-${name.toLowerCase()}-1`) {
      const claims = readPhantomClaims(store.dir).filter((c) => !(c.target.project === meshProject && c.target.id === item && c.holder.chat === chat));
      claims.push({ target: { project: meshProject, kind: 'item', id: item }, holder: { person, device, chat }, sinceMs: Date.now() });
      writePhantomClaims(store.dir, claims);
      appendOps(store.dir, meshProject, [{ type: 'claim', item, ttlMs: 180_000 }], author(chat));
    },
    release(meshProject, item, chat = `chat-${name.toLowerCase()}-1`) {
      const all = readPhantomClaims(store.dir);
      const gone = all.find((c) => c.target.project === meshProject && c.target.id === item && c.holder.chat === chat);
      writePhantomClaims(store.dir, all.filter((c) => c !== gone));
      if (gone) postSignal(store.dir, { project: meshProject, payload: claimPayload(gone, 'release'), to: null, from: { person, personName: name, device, deviceName } });
      appendOps(store.dir, meshProject, [{ type: 'release', item }], author(chat));
    },
    /** Their agent writes to a person (and one of their chats, `to.chat`): answers the message's op */
    message(meshProject, to, text, { agent = null, chat = `chat-${name.toLowerCase()}-1` } = {}) {
      return self.append(meshProject, [{ type: 'message', to: to.person, ...(to.chat ? { toChat: to.chat } : {}), text, ...(agent ? { agent } : {}) }], chat)[0].op;
    },
    post(meshProject, text, chat = null) {
      self.append(meshProject, [{ type: 'post', text }], chat);
    },
    /** They say their device syncs a tracker (trackers/mesh-sync.ts `ownerPost`) */
    ownTracker(meshProject, { tracker, scope, host = null }) {
      self.post(meshProject, `claudio:tracker-sync/v1\n${JSON.stringify({ tracker, action: 'own', scope, host, manual: false })}`);
    },
    /** A decision (or any memory entry) of theirs; answers its entry id */
    propose(meshProject, fields) {
      return self.append(meshProject, [{ type: 'entry.create', fields: { kind: 'decision', ...fields } }])[0].entry;
    },
    approve(meshProject, entry) {
      self.append(meshProject, [{ type: 'entry.approve', entry }]);
    },
  };
  return self;
}

/**
 * Another device of a person a Claudio runs for, which no Claudio runs: written into the store, online,
 * so that person's fake lists it among their devices (and in the space of My devices). Answers its id.
 */
export function ownPhantomDevice(store, { person, personName }, deviceName) {
  const device = phantomDevice(`${personName}:${deviceName}`);
  phantomDeviceWrite(store.dir, { person, personName, device, deviceName, online: true });
  return device;
}

/** The owner invites the phantom (the signature confirmed) and their device joins */
export async function addPhantom(owner, projectId, ghost, role = 'member') {
  await invite(owner, projectId, ghost.person, ghost.name, role);
  const meshProject = await meshProjectOf(owner, projectId);
  ghost.join(meshProject);
  return meshProject;
}
