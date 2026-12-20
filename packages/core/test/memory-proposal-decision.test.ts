import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { WorkItemActor } from '@claudio/shared';
import { Db } from '../src/db.ts';
import { JournalService } from '../src/journal.ts';
import { MemoryProposalService } from '../src/memory-proposals.ts';
import { MemoryStore } from '../src/memory.ts';
import { WorkItemError } from '../src/work-items.ts';
import { tempConfig } from './helpers.ts';

/*
 * Decision 9.4 C (docs/mesh-shared-memory.md, "Writing a decision"): an agent drafts a decision in a
 * chat as a memory proposal for the journal, and a person proposes it as a decision of their own.
 */

const QA: WorkItemActor = { kind: 'agent', role: 'qa' };

function setup() {
  const config = tempConfig();
  mkdirSync(config.dataDir, { recursive: true });
  const db = new Db(config);
  const journal = new JournalService({ db, emit: () => undefined });
  const projectDir = mkdtempSync(join(tmpdir(), 'claudio-decision-project-'));
  const proposals = new MemoryProposalService({
    db,
    journal,
    memory: new MemoryStore(config),
    project: (id) => (id === 'p1' ? { path: projectDir, memoryKey: 'p1-key' } : null),
    emit: () => undefined,
  });
  return { db, journal, proposals };
}

const origin = { proposedBy: QA, source: { kind: 'chat' as const, chatId: 'qa-chat', orchestrationId: null, taskId: null } };

test("a chat's draft for the journal is proposed by the person as a decision with its structure", async () => {
  const { db, journal, proposals } = setup();
  const draft = proposals.propose('p1', { target: { kind: 'journal', file: null, section: null }, text: 'Device marks carry the kind glyph', reason: 'Two PCs looked alike' }, origin);
  const approved = await proposals.approve(draft.id, {
    decision: { title: 'Device marks carry their kind', context: 'Two PCs looked alike', decided: 'The glyph inside the monogram', rejected: [{ option: 'Colour only', why: 'Not enough' }] },
  });
  assert.equal(approved.status, 'approved');
  const [entry] = journal.page('p1').entries;
  assert.ok(entry);
  assert.equal(entry.kind, 'decision');
  assert.equal(entry.author.kind, 'person', 'the person proposes it, not the agent');
  assert.equal(entry.decision?.title, 'Device marks carry their kind');
  assert.equal(entry.decision?.decided, 'The glyph inside the monogram');
  assert.deepEqual(entry.decision?.rejected, [{ option: 'Colour only', why: 'Not enough' }]);
  assert.deepEqual(entry.decision?.chats, ['qa-chat'], 'the chat it came from is kept');
  assert.equal(approved.journalEntryId, entry.id);
  db.close();
});

test('only a proposal for the journal can become a decision', async () => {
  const { db, proposals } = setup();
  const memory = proposals.propose('p1', { target: { kind: 'memory', file: 'notes.md', section: null }, text: 'Something', reason: 'r' }, origin);
  await assert.rejects(proposals.approve(memory.id, { decision: { title: 'x' } }), (err: unknown) => err instanceof WorkItemError && err.statusCode === 400);
  assert.equal(proposals.list('p1', 'pending').length, 1, 'a refused approval leaves it waiting');
  db.close();
});
