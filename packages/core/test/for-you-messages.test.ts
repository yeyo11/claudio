import assert from 'node:assert/strict';
import test from 'node:test';
import type { SharedProjectMessage } from '@claudio/shared';
import { Db } from '../src/db.ts';
import { forYou, snoozeForYou } from '../src/for-you.ts';
import { tempConfig } from './helpers.ts';

// For you lists the messages a member wrote to the person rather than to a chat
// (docs/mesh-coordination.md, "Messages to a person"): each is an entry of its own, which the person
// may snooze like any other, and one of a project no longer in Claudio is left out.

const ANA = '2'.repeat(64);

function message(id: string, at: string): SharedProjectMessage {
  return {
    id,
    op: id.replaceAll('-', ''),
    direction: 'in',
    by: { person: ANA, personName: 'Ana', device: 'da', deviceName: 'PC-Ana', chat: 'c-ana' },
    to: { person: '1'.repeat(64), name: 'Jose' },
    agent: 'reviewer',
    at,
    text: 'Can you review the migration?',
  };
}

test('a message to the person is an entry of For you that names its project, and a snooze hides it', () => {
  const db = new Db(tempConfig());
  try {
    const at = new Date(Date.now() - 60_000).toISOString();
    const opts = {
      db,
      items: { cards: () => [] },
      projectName: (id: string) => (id === 'p1' ? 'Board' : null),
      isShared: () => true,
      person: () => '1'.repeat(64),
      names: () => [],
      approvals: () => [],
      messages: () => [
        { projectId: 'p1', message: message('aaaaaaaa-1111-8222-a333-444444444444', at) },
        { projectId: 'gone', message: message('bbbbbbbb-1111-8222-a333-444444444444', at) },
      ],
    };
    const page = forYou(opts);
    assert.equal(page.total, 1, 'a message of a project that is not in Claudio any more is left out');
    const [entry] = page.entries;
    assert.equal(entry?.key, 'message:aaaaaaaa-1111-8222-a333-444444444444');
    assert.deepEqual(entry?.reasons, [{ kind: 'message', messageId: 'aaaaaaaa-1111-8222-a333-444444444444', at }]);
    assert.equal(entry?.projectId, 'p1');
    assert.equal(entry?.projectName, 'Board');
    assert.equal(entry?.item, null);
    assert.equal(entry?.message?.text, 'Can you review the migration?');

    const until = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    assert.equal(snoozeForYou(opts, { key: 'message:aaaaaaaa-1111-8222-a333-444444444444', until }).created, true);
    const hidden = forYou(opts);
    assert.equal(hidden.total, 0);
    assert.equal(hidden.snoozed, 1);
  } finally {
    db.close();
  }
});
