// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { MeshStatus, Project, SharedProject, SharedProjectApproval, SharedProjectInvites, SharedProjectMember, SharedProjectTicket } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { ToastProvider } from '@claudio/ui/components/Toast';
import { ApiRequestError } from '../src/api';
import { invitePasted } from '../src/components/palette-invite';
import i18n from '../src/i18n';
import { meKeys } from '../src/lib/api/me';
import { sharingKeys } from '../src/lib/api/sharing';
import { OwnDevicesForm, TicketView } from '../src/pages/home/people/InviteDialog';
import { ProjectPeople } from '../src/pages/home/people/People';
import { approversOf, daysUntil, decodeRequest, encodeRequest, isPersonId, listedMembers, REQUEST_PREFIX, sharingErrorWords, sharingRefusal, ticketIn, ticketProblem } from '../src/pages/sharing/codes';
import { requiredCap, ruleReady, ruleSavable, ruleSentence } from '../src/pages/home/people/ApprovalRule';
import { sharedErrorWords } from '../src/pages/home/sharing/words';

// The members of a shared project (docs/mesh-members-screen.md): the request code, recognising an
// invite, who is listed, what each person sees of the People tab, and the words of every refusal. The
// round trips over two servers are e2e/specs/mesh-members.spec.mjs.

const ME = 'a'.repeat(64);
const ANA = 'b'.repeat(64);
const RUBEN = 'c'.repeat(64);
const MARTA = 'd'.repeat(64);
const at = '2026-12-12T10:00:00Z';

const member = (person: string, name: string, role: SharedProjectMember['role'], me = false): SharedProjectMember => ({ person, name, role, addedAt: at, removedAt: role ? null : at, devices: [{ device: `${person.slice(0, 63)}0`, name: `PC-${name}` }], me });
const members = [member(RUBEN, 'Rubén', 'viewer'), member(ANA, 'Ana', 'member'), member(MARTA, 'Marta', null), member(ME, 'Yeyo', 'owner', true)];
const shared = (extra: Partial<SharedProject> = {}): SharedProject => ({ projectId: 'p1', meshProject: 'm1', name: 'claudio', owner: ME, ownerName: 'Yeyo', role: 'owner', remote: 'git@example.com:x/claudio.git', hash: 'h', items: 3, members, since: at, ...extra });
const status = (extra: Partial<MeshStatus> = {}): MeshStatus => ({
  availability: 'running',
  unavailable: null,
  identity: { state: 'enrolled', deviceId: 'e'.repeat(64), deviceName: 'PC-Yeyo', person: ME, personName: 'Yeyo', holdsPersonKey: true, holdsProfileKey: true, addrs: [], relay: null, qr: null, enrol: { state: 'idle' } },
  keysMissing: false,
  loadError: null,
  ...extra,
});
const project = { id: 'p1', name: 'claudio' } as Project;

async function tab(mesh: MeshStatus, list: SharedProject[] | null, required = 1, invites: SharedProjectInvites['invites'] = []): Promise<string> {
  await i18n.changeLanguage('en');
  const client = new QueryClient();
  client.setQueryData(meKeys.status, mesh);
  if (list) client.setQueryData(sharingKeys.list, list);
  client.setQueryData(sharingKeys.invites('p1'), { projectId: 'p1', meshProject: 'm1', invites });
  client.setQueryData<SharedProjectApproval>(sharingKeys.approval('p1'), { projectId: 'p1', rule: { approvers: 'members', people: [], required }, mayApprove: true, proposed: 0 });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <ToastProvider>
            <ConfirmProvider>
              <ProjectPeople project={project} />
            </ConfirmProvider>
          </ToastProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

test('a request code gives back the id and the name it was made from, accents included', () => {
  const code = encodeRequest({ person: ANA, name: ' Añá 🐙 ' });
  assert.ok(code.startsWith(REQUEST_PREFIX));
  assert.deepEqual(decodeRequest(`\n${code} `), { person: ANA, name: 'Añá 🐙' });
});

test('a text that is not a whole request is refused rather than half read', () => {
  const of = (value: unknown) => `${REQUEST_PREFIX}${Buffer.from(JSON.stringify(value)).toString('base64url')}`;
  for (const text of ['', ANA, `${REQUEST_PREFIX}%%%`, of(null), of({ person: ANA }), of({ person: 'abc', name: 'Ana' }), of({ person: ANA, name: '  ' }), of({ person: 1, name: 2 })]) assert.equal(decodeRequest(text), null, text);
  assert.ok(isPersonId(ANA.toUpperCase()));
  assert.ok(!isPersonId(ANA.slice(1)));
});

test('an invite is recognised inside whatever was pasted around it, and nothing else is', () => {
  assert.equal(ticketIn('Join here: claudio-invite:1:00ffAB, thanks'), 'claudio-invite:1:00ffAB');
  assert.equal(ticketIn('claudio-invite:1:'), null);
  assert.equal(ticketIn(encodeRequest({ person: ANA, name: 'Ana' })), null);
  assert.ok(invitePasted(' claudio-invite:1:00ff'));
  assert.ok(!invitePasted('claudio'));
});

test('the list puts the owner first, then by name, and leaves former members out', () => {
  assert.deepEqual(listedMembers(members).map((m) => m.name), ['Yeyo', 'Ana', 'Rubén']);
});

test('only those who write may approve: the owner, the members, or the people named', () => {
  const names = (approvers: 'members' | 'owner' | 'people', people: string[] = []) => approversOf({ approvers, people, required: 1 }, members, ME).map((m) => m.name).sort();
  assert.deepEqual(names('members'), ['Ana', 'Yeyo']);
  assert.deepEqual(names('owner'), ['Yeyo']);
  assert.deepEqual(names('people', [RUBEN]), ['Yeyo'], 'a viewer named never approves');
});

test("the owner invites and changes each member's role; their own and nobody's who left", async () => {
  const html = await tab(status(), [shared()]);
  assert.match(html, /data-testid="people-invite"/);
  assert.equal(html.match(/data-testid="people-role"/g)?.length, 2);
  assert.ok(html.includes('Role of Ana: Member'), 'the select is named by its person and says its value');
  assert.ok(!html.includes('Marta'));
  assert.ok(!html.includes('people-leave'), 'the owner cannot leave');
});

test("a member's devices that this device holds as revoked are counted beside their devices", async () => {
  const ana = member(ANA, 'Ana', 'member');
  const revoked = { ...ana, devices: [...ana.devices, { device: `${ANA.slice(0, 63)}1`, name: 'PC-lost', revoked: true }] };
  const html = await tab(status(), [shared({ members: [member(ME, 'Yeyo', 'owner', true), revoked] })]);
  // L3 of the web-and-tests review: the count is of the devices that still take part, the revoked apart
  assert.match(html, /1 device · 1 revoked and shut out/);
  assert.doesNotMatch(html, /2 devices/);
  assert.ok(!(await tab(status(), [shared()])).includes('revoked and shut out'), 'nothing is said while no device is revoked');
});

test("a pending invite stays listed for a member whose only device was revoked: that member has no usable device", async () => {
  const lost = { ...member(ANA, 'Ana', 'member'), devices: [{ device: `${ANA.slice(0, 63)}0`, name: 'PC-lost', revoked: true }] };
  const invite = { person: ANA, name: 'Ana', role: 'member' as const, issuedAt: at, expiresAt: '2099-01-01T00:00:00Z' };
  const html = await tab(status(), [shared({ members: [member(ME, 'Yeyo', 'owner', true), lost] })], 1, [invite]);
  assert.ok(html.includes('data-testid="people-invited"'), 'the invite is still the way in');
  assert.match(html, /0 devices · 1 revoked and shut out/);
});

test('a member reads the list and the rule, and may leave', async () => {
  const theirs = members.map((m) => ({ ...m, me: m.person === ANA }));
  const html = await tab(status(), [shared({ role: 'member', members: theirs })]);
  assert.ok(!/data-testid="(people-invite|people-role|people-rule-save)"/.test(html));
  assert.match(html, /data-testid="people-rule-read"/);
  assert.match(html, /data-testid="people-leave"/);
});

test('a viewer and a removed member are told why they change nothing', async () => {
  assert.match(await tab(status(), [shared({ role: 'viewer' })]), /data-testid="people-viewer"/);
  const removed = await tab(status(), [shared({ role: null })]);
  assert.match(removed, /data-testid="people-removed"/);
  assert.ok(!removed.includes('people-leave'));
});

test('a rule that asks for more approvals than people who approve says nothing would ever bind', async () => {
  assert.match(await tab(status(), [shared()], 3), /Only 2 people can approve/);
  assert.ok(!(await tab(status(), [shared()], 2)).includes('people can approve:'));
});

test('the approvals needed stop at the people who may approve, and an unmeetable rule cannot be saved', async () => {
  // Two people write in the project (Yeyo and Ana): the stepper goes no further than 2
  const stepper = (html: string) => /<input[^>]*aria-label="Approvals needed"[^>]*>/.exec(html)?.[0] ?? '';
  assert.match(stepper(await tab(status(), [shared()], 1)), /max="2"/);
  const over = await tab(status(), [shared()], 3);
  assert.match(over, /Only 2 people can approve: ask for 2 approvals or fewer/);
  assert.equal(requiredCap(2), 2);
  assert.equal(requiredCap(0), 1, 'a rule asks for one approval at least');
  assert.equal(requiredCap(40), 16, "the daemon's own bound still holds");
  assert.equal(ruleSavable({ approvers: 'members', people: [], required: 3 }, 2), false);
  assert.equal(ruleSavable({ approvers: 'members', people: [], required: 2 }, 2), true);
  assert.equal(ruleSavable({ approvers: 'owner', people: [], required: 2 }, 1), false, '"only me" binds with one approval');
  assert.equal(ruleSavable({ approvers: 'people', people: [], required: 1 }, 1), false);
});

test('a local project offers sharing, and says why where it cannot', async () => {
  const button = (html: string) => /<button[^>]*data-testid="people-share"[^>]*>/.exec(html)?.[0] ?? '';
  const local = await tab(status(), []);
  assert.match(local, /data-testid="people-local"/);
  assert.ok(!button(local).includes('disabled'));
  assert.match(local, /data-testid="people-share-notice"[\s\S]*What sharing writes to the git remote/);
  assert.ok(local.indexOf('people-share-notice') < local.indexOf('data-testid="people-share"'), 'the notice comes before the button');
  const identity = status().identity;
  const noKey = await tab(status({ identity: identity && { ...identity, holdsPersonKey: false } }), []);
  assert.ok(button(noKey).includes('disabled') && noKey.includes('personal key'));
  const off = await tab(status({ availability: 'unavailable', unavailable: { reason: 'no-binary', message: '' } as MeshStatus['unavailable'], identity: null }), null);
  assert.match(off, /data-testid="people-off"/);
  assert.ok(button(off).includes('disabled'));
});

test('an invite that cannot be used says which reason before any other', () => {
  const ticket = (extra: Partial<SharedProjectTicket>): SharedProjectTicket => ({ meshProject: 'm1', name: 'claudio', owner: ME, ownerName: 'Yeyo', invitee: ANA, inviteeName: 'Ana', role: 'member', remote: 'r', expiresAt: at, expired: false, forMe: true, joinedAs: null, checkouts: [{ projectId: 'p', name: 'claudio', path: '/w/claudio', shared: false }], ...extra });
  assert.equal(ticketProblem(ticket({})), null);
  assert.equal(ticketProblem(ticket({ forMe: false })), 'not-for-me');
  assert.equal(ticketProblem(ticket({ expired: true })), 'expired');
  assert.equal(ticketProblem(ticket({ joinedAs: 'p' })), 'joined');
  assert.equal(ticketProblem(ticket({ checkouts: [] })), 'no-checkout');
});

test('every refusal of sharing and joining has words in both languages, and an unknown one keeps its own', async () => {
  const error = (code: string) => new ApiRequestError('raw server words', 409, undefined, code);
  for (const lang of ['en', 'es']) {
    await i18n.changeLanguage(lang);
    const t = i18n.getFixedT(lang, 'sharing');
    for (const code of ['no-remote', 'already-shared', 'owner', 'no-checkout', 'ambiguous-checkout', 'not-a-checkout', 'already-joined', 'not-invitee', 'ticket-expired', 'mesh-no-person-key', 'mesh-not-owner', 'mesh-unavailable', 'invite-redeemed', 'mesh-signature-denied']) assert.ok(sharingErrorWords(t, error(code)), `${lang} ${code}`);
    assert.equal(sharingErrorWords(t, error('something-new')), null);
  }
  await i18n.changeLanguage('en');
});

test('a refusal is never the core’s English: the daemon’s codes have words, and anything else a translated fallback', async () => {
  const error = (code: string | undefined, status = 409) => new ApiRequestError('raw server words', status, undefined, code);
  for (const lang of ['en', 'es']) {
    const t = i18n.getFixedT(lang, 'sharing');
    for (const code of ['mesh-no-person-key', 'mesh-signature-denied', 'mesh-signature-expired', 'mesh-signature-failed', 'mesh-bad-ticket', 'mesh-bad-answer', 'mesh-timeout', 'mesh-forbidden', 'mesh-git-failed', 'mesh-ticket-expired', 'no-such-remote', 'forbidden', 'bad-request']) {
      const words = sharingErrorWords(t, error(code));
      assert.ok(words && !words.includes('raw server words'), `${lang} ${code}`);
    }
    assert.ok(!sharingRefusal(t, error('something-new')).includes('raw server words'));
    assert.equal(sharingRefusal(t, error('something-new')), t('errors.fallback'));
    assert.equal(sharingRefusal(t, new Error('socket hang up')), t('errors.fallback'));
    assert.equal(sharingRefusal(t, error(undefined, 403)), t('errors.forbidden'));
    // The board's and the Compartir tab's own words, then the members' routes', then the fallback
    const tw = i18n.getFixedT(lang, 'sharedWork');
    assert.equal(sharedErrorWords(tw, t, error('not-sync-owner')), tw('errors.not-sync-owner'));
    assert.equal(sharedErrorWords(tw, t, error('mesh-no-person-key')), t('errors.mesh-no-person-key'));
    assert.equal(sharedErrorWords(tw, t, error('weird')), t('errors.fallback'));
  }
});

test('the rule in a sentence names the owner, the reader as tú, and the verb agrees (8)', async () => {
  await i18n.changeLanguage('es');
  const t = i18n.getFixedT('es', 'sharing');
  const anas = shared({ role: 'member', owner: ANA, ownerName: 'Ana', members: members.map((m) => ({ ...m, me: m.person === MARTA })) });
  assert.match(ruleSentence(t, { approvers: 'owner', people: [], required: 1 }, anas), /^Aprueba Ana; con 1 aprobación una decisión obliga\.$/);
  assert.doesNotMatch(ruleSentence(t, { approvers: 'owner', people: [], required: 1 }, anas), /propietario/);
  assert.match(ruleSentence(t, { approvers: 'members', people: [], required: 2 }, shared()), /^Aprueban los miembros; con 2 aprobaciones/);
  const mine = shared({ members: members.map((m) => ({ ...m, me: m.person === ANA })) });
  assert.match(ruleSentence(t, { approvers: 'people', people: [ANA], required: 1 }, mine), /^Aprueban Yeyo (y|and) tú;/);
  assert.match(ruleSentence(t, { approvers: 'owner', people: [], required: 1 }, shared()), /^Apruebas tú;/);
  await i18n.changeLanguage('en');
});

test('the owner on a device without the person key reads the rule and why, with no control that would fail (B5)', async () => {
  const html = await tab(status({ identity: { ...status().identity!, holdsPersonKey: false } }), [shared()]);
  assert.match(html, /data-testid="people-rule-read"/);
  assert.ok(!html.includes('people-rule-save'));
  assert.match(html, /does not hold your personal key/);
  assert.match(html, /aria-disabled="true"[^>]*data-testid="people-invite"/);
});

test('"Some people" with nobody chosen is no rule: Save waits for a person', () => {
  assert.equal(ruleReady({ approvers: 'people', people: [], required: 1 }), false);
  assert.equal(ruleReady({ approvers: 'people', people: [ANA], required: 1 }), true);
  assert.equal(ruleReady({ approvers: 'owner', people: [], required: 1 }), true);
});

test('the owner’s row says Owner once, at the end (13)', async () => {
  const html = await tab(status(), [shared()]);
  const row = html.slice(html.indexOf(`data-person="${ME}"`), html.indexOf('</li>', html.indexOf(`data-person="${ME}"`)));
  assert.equal(row.match(/Owner/g)?.length, 1);
});

test('an invite past its date has no days left: 0, never "1 day" above "expired" (7)', () => {
  const now = Date.parse('2026-12-12T10:00:00Z');
  assert.equal(daysUntil('2026-12-12T09:00:00Z', now), 0);
  assert.equal(daysUntil('2026-12-12T11:00:00Z', now), 1);
  assert.equal(daysUntil('2026-12-15T10:00:00Z', now), 3);
});

test("the owner's own row offers a ticket for their other devices; nobody else's row, and not without the key", async () => {
  const html = await tab(status(), [shared()]);
  const row = (person: string) => html.slice(html.indexOf(`data-person="${person}"`), html.indexOf('</li>', html.indexOf(`data-person="${person}"`)));
  assert.match(row(ME), /data-testid="people-own-devices"/);
  assert.equal(html.match(/data-testid="people-own-devices"/g)?.length, 1, 'on the owner\'s own row only');
  const theirs = members.map((m) => ({ ...m, me: m.person === ANA }));
  assert.ok(!(await tab(status(), [shared({ role: 'member', members: theirs })])).includes('people-own-devices'), 'a member reuses their own ticket');
  const keyless = await tab(status({ identity: { ...status().identity!, holdsPersonKey: false } }), [shared()]);
  assert.match(keyless, /aria-disabled="true"[^>]*data-testid="people-own-devices"/);
});

test("the owner's ticket asks for no person, name or role, and says it serves the owner's devices alone", async () => {
  await i18n.changeLanguage('en');
  const wrap = (node: ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><TooltipProvider>{node}</TooltipProvider></QueryClientProvider>);
  const form = wrap(<OwnDevicesForm project={project} person={ME} onInvited={() => undefined} />);
  assert.match(form, /data-testid="invite-own"/);
  assert.ok(!/invite-person|invite-request|invite-name|aria-label="Role"/.test(form), form);
  const ticket = wrap(<TicketView project={project} invite={{ ticket: 'claudio-invite:1:00', person: ME, name: 'Yeyo', role: 'owner', expiresAt: new Date(Date.now() + 2 * 86_400_000).toISOString() }} />);
  assert.match(ticket, /Only your own devices can use it/);
  assert.ok(!ticket.includes('Only Yeyo'));
  await i18n.changeLanguage('es');
  const es = wrap(<OwnDevicesForm project={project} person={ME} onInvited={() => undefined} />);
  assert.match(es, /otros dispositivos entran como propietario/);
  await i18n.changeLanguage('en');
});

test("an owner's device without the person key joined with the owner's ticket and may leave; the one with the key may not", async () => {
  const keyless = await tab(status({ identity: { ...status().identity!, holdsPersonKey: false } }), [shared()]);
  assert.match(keyless, /data-testid="people-leave"/);
  assert.ok(!(await tab(status(), [shared()])).includes('people-leave'), 'the device that holds the key keeps the refusal');
  await i18n.changeLanguage('en');
  const refusal = sharingRefusal(i18n.getFixedT('en', 'sharing'), new ApiRequestError('raw server words', 409, undefined, 'owner'));
  assert.match(refusal, /holds your personal key, or it is your last device/);
});

test("the owner's ticket says an older Claudio cannot read it, and that only members on an older one still let a revoked device of the owner write", async () => {
  const wrap = (node: ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><TooltipProvider>{node}</TooltipProvider></QueryClientProvider>);
  for (const [lang, older, revoked] of [
    ['en', /needs this version of Claudio or a newer one/, /shut out by every member(&#x27;|')s device on this version of Claudio or a newer one.*A member on an older version still lets it write as you/],
    ['es', /necesita esta versión de Claudio o una más reciente/, /queda fuera en los dispositivos de todos los miembros con esta versión.*Un miembro con una versión más antigua aún le deja escribir como tú/],
  ] as const) {
    await i18n.changeLanguage(lang);
    const form = wrap(<OwnDevicesForm project={project} person={ME} onInvited={() => undefined} />);
    // Folded: it matters only when the other device is behind, and its refusal says so too
    assert.match(form, new RegExp(i18n.t('sharing:invite.own.olderTitle')));
    assert.match(i18n.t('sharing:invite.own.older'), older);
    assert.match(form, /data-testid="invite-own-revoked"/);
    assert.match(form, revoked);
  }
  await i18n.changeLanguage('en');
  const words = sharingRefusal(i18n.getFixedT('en', 'sharing'), new ApiRequestError('raw server words', 409, undefined, 'update-needed'));
  assert.match(words, /update Claudio on this device/);
});
