// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { MeshStatus, SharedProject, SharedProjectIntake, SharedProjectLive, SharedTrackerSync, TrackerSyncOwner, WorkItem } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { ToastProvider } from '@claudio/ui/components/Toast';
import i18n from '../src/i18n';
import { keys } from '../src/api';
import { meKeys } from '../src/lib/api/me';
import { sharingKeys } from '../src/lib/api/sharing';
import { apiFilter, filtersFromSearch, filtersToSearch } from '../src/lib/work-items';
import { draftReady, intakeRequest, IntakePolicySection, MyIntakeFields, policyReady } from '../src/pages/home/sharing/Intake';
import { RateLimitLine, TrackerOwnerRow } from '../src/pages/home/sharing/ShareTab';
import { SharedSyncMark } from '../src/pages/tasks/item/Issues';
import { BoardPresence, claimsOf, ClaimLines, readOnlyWhy, SharedAssignees, SharedBoardProvider, SharedReadOnly, type ReadOnlyWhy, type SharedBoard } from '../src/pages/tasks/board/shared';
import { CardContext } from '../src/pages/tasks/board/WorkItemCard';

// A shared project's board, its Compartir tab and tracker sync ownership (docs/mesh-shared-board.md):
// several assignees, the shared mark and filter, other people's claims and presence, the read-only
// board, the intake policy and my intake, who syncs a tracker, and an issue's sync in a shared
// project. The round trips over two servers are e2e/specs/mesh-shared-board.spec.mjs.

const ME = 'a'.repeat(64);
const ANA = 'b'.repeat(64);
const RUBEN = 'c'.repeat(64);
const MARTA = 'f'.repeat(64);
const ANA_PC = 'd'.repeat(64);

const shared = (extra: Partial<SharedProject> = {}): SharedProject => ({
  projectId: 'p1',
  meshProject: 'm1',
  name: 'claudio',
  owner: ME,
  ownerName: 'Yeyo',
  role: 'owner',
  remote: 'origin',
  hash: 'h',
  items: 3,
  since: '2026-12-12T10:00:00Z',
  members: [
    { person: ME, name: 'Yeyo', role: 'owner', addedAt: '2026-12-12T10:00:00Z', removedAt: null, devices: [], me: true },
    { person: ANA, name: 'Ana', role: 'member', addedAt: '2026-12-12T10:00:00Z', removedAt: null, devices: [{ device: ANA_PC, name: 'PC-Ana' }], me: false },
    { person: RUBEN, name: 'Rubén', role: 'viewer', addedAt: '2026-12-15T10:00:00Z', removedAt: null, devices: [], me: false },
    { person: MARTA, name: 'Marta', role: 'member', addedAt: '2026-12-15T10:00:00Z', removedAt: null, devices: [], me: false },
  ],
  ...extra,
});

const live = (extra: Partial<SharedProjectLive> = {}): SharedProjectLive => ({
  projectId: 'p1',
  meshProject: 'm1',
  claims: [
    {
      target: { kind: 'item', sharedId: 's-12', itemId: 'i12', key: 'AGN-12' },
      holder: { person: ANA, device: ANA_PC, chat: 'c-ana', personName: 'Ana' },
      since: new Date(Date.now() - 12 * 60_000).toISOString(),
      expiresInMs: 120_000,
      mine: false,
    },
    {
      target: { kind: 'item', sharedId: 's-12', itemId: 'i12', key: 'AGN-12' },
      holder: { person: ME, device: 'e'.repeat(64), chat: 'c-me', personName: 'Yeyo' },
      since: new Date().toISOString(),
      expiresInMs: 120_000,
      mine: true,
    },
  ],
  members: [
    { person: ME, name: 'Yeyo', role: 'owner', self: true, devices: [{ device: 'e'.repeat(64), name: 'PC-Yeyo', online: true, self: true }], chats: [] },
    { person: ANA, name: 'Ana', role: 'member', self: false, devices: [{ device: ANA_PC, name: 'PC-Ana', online: true, self: false }], chats: [] },
    { person: RUBEN, name: 'Rubén', role: 'viewer', self: false, devices: [], chats: [] },
  ],
  ...extra,
});

const board = (project: SharedProject = shared(), state: SharedProjectLive | null = live(), running = true): SharedBoard => ({
  projects: new Map([[project.projectId, project]]),
  live: new Map(state ? [[state.projectId, state]] : []),
  running,
  readOnly: new Map(readOnlyWhy(project, running, true) ? [[project.projectId, readOnlyWhy(project, running, true) as ReadOnlyWhy]] : []),
});

const item = (extra: Partial<WorkItem> = {}): Pick<WorkItem, 'id' | 'sharedId' | 'projectId' | 'assignees' | 'type' | 'epic' | 'labels'> => ({
  id: 'i12',
  sharedId: 's-12',
  projectId: 'p1',
  type: 'task',
  epic: null,
  labels: [],
  assignees: [{ kind: 'person' }, { kind: 'person', person: ANA }, { kind: 'person', person: RUBEN }],
  ...extra,
});

function wrap(children: ReactNode, seed: (client: QueryClient) => void = () => {}) {
  const client = new QueryClient();
  seed(client);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <ToastProvider>
            <ConfirmProvider>{children}</ConfirmProvider>
          </ToastProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test.beforeEach(async () => {
  await i18n.changeLanguage('es');
});

test('a shared card shows its first assignee and how many more, and names everyone for a screen reader (6.1 C)', () => {
  const html = wrap(<SharedAssignees item={item()} shared={shared()} />);
  assert.match(html, /\+2/);
  assert.match(html, /aria-label="Asignada a ti, Ana,? (y|and) Rubén"/);
  assert.match(html, /person-mark is-me/, 'the first assignee is the person, on the gradient');
});

test("a card of a shared project carries the quiet shared mark, and a local project's does not (6.3 C)", () => {
  const sharedCard = wrap(
    <SharedBoardProvider value={board()}>
      <CardContext item={item()} />
    </SharedBoardProvider>,
  );
  assert.match(text(sharedCard), /compartido/);
  const local = wrap(
    <SharedBoardProvider value={board()}>
      <CardContext item={item({ projectId: 'p2', labels: ['ui'] })} />
    </SharedBoardProvider>,
  );
  assert.doesNotMatch(text(local), /compartido/);
});

test("another person's claim reads as their reserve with their presence, and the person's own claim is not repeated (6.2 B, 6.8 A)", () => {
  assert.equal(claimsOf(item(), live()).length, 1);
  const html = wrap(
    <SharedBoardProvider value={board()}>
      <ClaimLines item={item()} />
    </SharedBoardProvider>,
  );
  assert.match(text(html), /Ana tiene la reserva/);
  assert.match(html, /shared-presence-word is-online/);
  assert.match(text(html), /en línea/);
  assert.doesNotMatch(text(html), /Yeyo tiene la reserva/);
  const offline = live({ members: live().members.map((m) => ({ ...m, devices: m.devices.map((d) => ({ ...d, online: false })) })) });
  assert.match(text(wrap(<SharedBoardProvider value={board(shared(), offline)}><ClaimLines item={item()} /></SharedBoardProvider>)), /sin conexión/);
});

test('a claim is matched by the shared id when this device has no row for it yet', () => {
  const claim = live().claims[0];
  assert.ok(claim);
  const byShared = live({ claims: [{ ...claim, target: { kind: 'item', sharedId: 's-12', itemId: null, key: null } }] });
  assert.equal(claimsOf(item(), byShared).length, 1);
  assert.equal(claimsOf(item({ sharedId: 's-99', id: 'other' }), byShared).length, 0);
});

test("a shared board's head says who of the others is online", () => {
  const html = wrap(
    <SharedBoardProvider value={board()}>
      <BoardPresence projectId="p1" />
    </SharedBoardProvider>,
  );
  assert.match(text(html), /Ana en línea/);
});

test('a viewer, a removed member and a board with the mesh off are told why the board does not change', () => {
  const viewer = wrap(<SharedBoardProvider value={board(shared({ role: 'viewer' }))}><SharedReadOnly projectId="p1" /></SharedBoardProvider>);
  assert.match(text(viewer), /Solo puedes leer este proyecto compartido/);
  const removed = wrap(<SharedBoardProvider value={board(shared({ role: null }))}><SharedReadOnly projectId="p1" /></SharedBoardProvider>);
  assert.match(text(removed), /te ha quitado/);
  const off = wrap(<SharedBoardProvider value={board(shared(), live(), false)}><SharedReadOnly projectId="p1" /></SharedBoardProvider>);
  assert.match(text(off), /no puede cambiar/);
  const writable = wrap(<SharedBoardProvider value={board()}><SharedReadOnly projectId="p1" /></SharedBoardProvider>);
  assert.equal(text(writable).trim(), '');
});

test('the shared filter lives in the address and never reaches the API', () => {
  const filters = filtersFromSearch(new URLSearchParams('shared=1&type=bug'));
  assert.equal(filters.shared, '1');
  assert.equal(filtersToSearch(filters).get('shared'), '1');
  assert.equal('shared' in apiFilter(filters), false);
  assert.equal(filtersFromSearch(new URLSearchParams('shared=yes')).shared, undefined);
});

test('my intake sends the agent only for the agent intake, and the agent intake needs one (6.5)', () => {
  assert.deepEqual(intakeRequest({ mode: 'manual', agent: 'backend', device: 'd1' }), { mode: 'manual', device: 'd1' });
  assert.deepEqual(intakeRequest({ mode: 'agent', agent: 'backend', device: 'd1' }), { mode: 'agent', agent: 'backend', device: 'd1' });
  assert.equal(draftReady({ mode: 'agent', agent: '', device: 'd1' }), false);
  assert.equal(draftReady({ mode: 'flow', agent: '', device: 'd1' }), true);
});

const intake: SharedProjectIntake = {
  projectId: 'p1',
  policy: { create: 'members', creators: [], agents: true, arrival: 'creator', arrivalPeople: [] },
  mine: { mode: 'manual', agent: null, device: null, here: false },
  mayCreate: true,
};

const meStatus = (holdsPersonKey = true): MeshStatus => ({
  availability: 'running',
  unavailable: null,
  identity: { state: 'enrolled', deviceId: 'e'.repeat(64), deviceName: 'PC-Yeyo', person: ME, personName: 'Yeyo', holdsPersonKey, holdsProfileKey: true, addrs: [], relay: null, qr: null, enrol: { state: 'idle' } },
  keysMissing: false,
  loadError: null,
});
const seedIntake =
  (policy: Partial<SharedProjectIntake['policy']> = {}, holdsKey = true) =>
  (client: QueryClient) => {
    client.setQueryData(sharingKeys.intake('p1'), { ...intake, policy: { ...intake.policy, ...policy } });
    client.setQueryData(meKeys.status, meStatus(holdsKey));
  };
// Ana owns it; the person here (Yeyo) is a member
const anasProject = () =>
  shared({
    role: 'member',
    owner: ANA,
    ownerName: 'Ana',
    members: shared().members.map((m) => (m.person === ME ? { ...m, role: 'member' as const } : m.person === ANA ? { ...m, role: 'owner' as const } : m)),
  });

test("the intake policy is the owner's: a member reads it as one sentence with who changes it, never as their own controls (6.4 A)", () => {
  const member = wrap(<IntakePolicySection shared={anasProject()} />, seedIntake());
  assert.match(text(member), /Crean tareas los miembros, y una nueva llega asignada a quien la crea\. Los agentes de los miembros también pueden crearlas\./);
  assert.match(text(member), /Solo la cambia Ana, la persona propietaria/);
  assert.doesNotMatch(member, /data-testid="shared-policy-save"/);
  assert.doesNotMatch(member, /role="radiogroup"|role="switch"/, 'no disabled control to read as the reader’s own');
  assert.doesNotMatch(text(member), /Solo yo|Tú y las personas que elijas/);
  const owner = wrap(<IntakePolicySection shared={shared()} />, seedIntake());
  assert.match(owner, /data-testid="shared-policy-save"/);
  assert.match(text(owner), /Quién puede crear tareas/);
  assert.match(text(owner), /Los agentes de los miembros también pueden crear/);
});

test("a member's sentence names the owner and the people chosen, the reader as tú", () => {
  const only = text(wrap(<IntakePolicySection shared={anasProject()} />, seedIntake({ create: 'owner', agents: false, arrival: 'nobody' })));
  assert.match(only, /Solo crea tareas Ana, y una nueva llega sin nadie asignado\. Los agentes no las crean\./);
  const some = text(wrap(<IntakePolicySection shared={anasProject()} />, seedIntake({ create: 'people', creators: [ME], arrival: 'people', arrivalPeople: [ME, MARTA] })));
  assert.match(some, /Crean tareas Ana (y|and) tú, y una nueva llega asignada a Marta (y|and) ti\./);
  // An agent creates only where its person may: with the rule narrowed, not every member's does
  const agents = text(wrap(<IntakePolicySection shared={anasProject()} />, seedIntake({ create: 'owner', agents: true })));
  assert.match(agents, /Los agentes de quienes pueden crearlas también las crean\./);
  assert.doesNotMatch(agents, /agentes de los miembros/);
});

test('the owner on a device without the person key reads the policy and where to change it, with nothing to save (B5)', () => {
  const html = wrap(<IntakePolicySection shared={shared()} />, seedIntake({}, false));
  assert.doesNotMatch(html, /data-testid="shared-policy-save"/);
  assert.match(text(html), /Este dispositivo no tiene tu clave personal/);
  assert.match(text(html), /Crean tareas los miembros/);
});

test('"Algunas personas" with nobody chosen keeps Guardar disabled and says why; a viewer is never offered', () => {
  const html = wrap(<IntakePolicySection shared={shared()} />, seedIntake({ create: 'people', creators: [] }));
  assert.match(html, /data-testid="shared-policy-pick"/);
  assert.match(html, /disabled=""[^>]*data-testid="shared-policy-save"|data-testid="shared-policy-save"[^>]*disabled=""/);
  assert.equal(policyReady({ ...intake.policy, create: 'people', creators: [] }), false);
  assert.equal(policyReady({ ...intake.policy, create: 'people', creators: [ANA] }), true);
  assert.equal(policyReady({ ...intake.policy, arrival: 'people', arrivalPeople: [] }), false);
  const chips = text(html);
  assert.match(chips, /Ana/);
  assert.match(chips, /Marta/);
  assert.doesNotMatch(chips, /Rubén/, 'Rubén only reads: he cannot create tasks');
});

test('each choice of the intake says what it does, and changes with the choice', () => {
  const policy = (create: SharedProjectIntake['policy']['create']) => text(wrap(<IntakePolicySection shared={shared()} />, seedIntake({ create })));
  assert.match(policy('members'), /Cualquiera que escriba en el proyecto añade tareas/);
  assert.match(policy('owner'), /Solo tú añades tareas/);
});

test('the agent intake says there is no agent to choose, or asks for one', () => {
  const fields = (agents: string[]) =>
    wrap(<MyIntakeFields projectId="p1" value={{ mode: 'agent', agent: '', device: '' }} onChange={() => undefined} />, (client) => client.setQueryData(keys.team('p1'), { members: [], unassignedAgents: agents }));
  assert.match(fields([]), /data-testid="shared-intake-no-agents"/);
  assert.match(text(fields(['backend'])), /Elegir un agente/);
});

const owner = (extra: Partial<TrackerSyncOwner> = {}): TrackerSyncOwner => ({
  tracker: 'gitlab-issues',
  device: ANA_PC,
  deviceName: 'PC-Ana',
  person: ANA,
  personName: 'Ana',
  me: false,
  since: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  stale: false,
  ...extra,
});

test('a tracker row names who syncs it from which device, nobody, or this device (11.1 B)', () => {
  const ana = text(wrap(<TrackerOwnerRow owner={owner()} shared={shared()} />));
  assert.match(ana, /GitLab/);
  assert.match(ana, /Ana/);
  assert.match(ana, /PC-Ana/);
  assert.match(ana, /desde .*3/);
  assert.match(text(wrap(<TrackerOwnerRow owner={owner({ device: null, deviceName: null, person: null, personName: null })} shared={shared()} />)), /Nadie lo sincroniza/);
  assert.match(text(wrap(<TrackerOwnerRow owner={owner({ me: true, person: ME, personName: 'Yeyo' })} shared={shared()} />)), /Tú · este dispositivo/);
});

test('a sync owner gone quiet is a warn word with how long (11.3 A)', () => {
  const html = wrap(<TrackerOwnerRow owner={owner({ stale: true, since: new Date(Date.now() - 26 * 3_600_000).toISOString() })} shared={shared()} />);
  assert.match(html, /data-testid="shared-tracker-stale"/);
  assert.match(text(html), /sin noticias desde hace 26 h/);
});

test('the call limit is a warn line naming whose account reached it (11.5 B)', () => {
  const sync: SharedTrackerSync = { projectId: 'p1', meshProject: 'm1', tracker: 'gitlab-issues', owners: [owner()], rateLimited: 2 };
  assert.match(text(wrap(<RateLimitLine sync={sync} shared={shared()} />)), /2 issues esperan: la cuenta de Ana ha llegado al límite de llamadas/);
  assert.equal(text(wrap(<RateLimitLine sync={{ ...sync, rateLimited: 0 }} shared={shared()} />)).trim(), '');
});

test("a link outside the syncing member's scope is neutral, a call limit warns, anything else as ever (11.4 B, 11.5 B)", () => {
  const forbidden = wrap(<SharedSyncMark issue={{ syncState: 'failed', syncReason: 'forbidden' }} owner="Ana" />);
  assert.match(forbidden, /is-neutral/);
  assert.match(text(forbidden), /sin sincronizar: fuera del alcance de Ana/);
  const limited = wrap(<SharedSyncMark issue={{ syncState: 'failed', syncReason: 'rate-limited' }} owner="Ana" />);
  assert.match(limited, /is-warn/);
  assert.match(text(limited), /límite de llamadas/);
  assert.match(wrap(<SharedSyncMark issue={{ syncState: 'failed', syncReason: 'timeout' }} owner="Ana" />), /is-bad/);
});
