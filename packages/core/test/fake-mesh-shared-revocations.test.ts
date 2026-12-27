import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// The fake mesh the browser suite runs (fixtures/fake-mesh-shared.mjs) answers what the real daemon
// answers for the owner's own ticket and for a member's revoked device, so e2e/specs/mesh-revocations
// reads the People count and the own join page off it: an own ticket gives the owner's role and adds
// nobody to the chain (an added owner would read back as a member), and `project.members` marks a
// device its person revoked.

interface Member {
  person: string;
  role: string | null;
  devices: Array<{ device: string; revoked?: boolean }>;
}
interface FakeShared {
  ensureShared(dir: string): string;
  createProject(dir: string, who: { name: string; remote: string | null; person: string; personName: string; device: string; deviceName: string }): { id: string };
  inviteToProject(dir: string, projectId: string, who: { person: string; name: string; role?: string }): { ticket: string; entry: string | null };
  readTicket(dir: string, ticket: string): { t: { role: string; invitee: string } };
  readProject(dir: string, projectId: string): unknown;
  membersOf(p: unknown, dir: string): Member[];
  phantomPerson(name: string): string;
  phantomDevice(name: string): string;
  phantomDeviceWrite(dir: string, who: { person: string; personName: string; device: string; deviceName: string }): void;
  phantomJoin(dir: string, projectId: string, who: { person: string; personName: string; device: string; deviceName: string }): void;
  phantomDeviceRevoke(dir: string, device: string): void;
}

const fixture = new URL('./fixtures/fake-mesh-shared.mjs', import.meta.url).href;
const yeyo = { person: 'a'.repeat(64), personName: 'Yeyo', device: 'e'.repeat(64), deviceName: 'PC-Yeyo' };

async function withProject(body: (fake: FakeShared, dir: string, project: string) => void): Promise<void> {
  const fake = (await import(fixture)) as FakeShared;
  const dir = mkdtempSync(join(tmpdir(), 'fake-mesh-shared-'));
  fake.ensureShared(dir);
  try {
    const p = fake.createProject(dir, { name: 'claudio', remote: null, ...yeyo });
    body(fake, dir, p.id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the owner's own ticket gives the owner's role and adds nobody", () =>
  withProject((fake, dir, project) => {
    const own = fake.inviteToProject(dir, project, { person: yeyo.person, name: 'Yeyo' });
    assert.equal(fake.readTicket(dir, own.ticket).t.role, 'owner');
    assert.equal(own.entry, null, 'no membership entry');
    const members = fake.membersOf(fake.readProject(dir, project), dir);
    assert.deepEqual(
      members.map((m) => [m.person, m.role]),
      [[yeyo.person, 'owner']],
      'Yeyo stays the one owner',
    );
  }));

test("a member's revoked device is marked in project.members, the other is not", () =>
  withProject((fake, dir, project) => {
    const person = fake.phantomPerson('Rubén');
    const kept = { person, personName: 'Rubén', device: fake.phantomDevice('Rubén:PC'), deviceName: 'PC-Rubén' };
    const lost = { person, personName: 'Rubén', device: fake.phantomDevice('Rubén:Laptop'), deviceName: 'Portátil' };
    fake.inviteToProject(dir, project, { person, name: 'Rubén' });
    fake.phantomJoin(dir, project, kept);
    fake.phantomJoin(dir, project, lost);
    fake.phantomDeviceRevoke(dir, lost.device);
    const members = fake.membersOf(fake.readProject(dir, project), dir);
    const ruben = members.find((m) => m.person === person);
    assert.ok(ruben);
    assert.deepEqual(
      ruben.devices.map((d) => [d.device, d.revoked === true]),
      [
        [kept.device, false],
        [lost.device, true],
      ],
    );
    assert.ok(!('revoked' in (ruben.devices[0] ?? {})), 'a device not revoked carries no flag, as the daemon leaves it out');
  }));
