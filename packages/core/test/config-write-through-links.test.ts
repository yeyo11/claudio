import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { writeAtomic } from '../src/config/files.ts';

let root: string;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'claudio-core-links-'));
});
after(() => rmSync(root, { recursive: true, force: true }));

test('an editor\'s save of a symlinked file keeps the link and writes the file it points at', async () => {
  // The owner's agents/shipcast.md is such a link into their own repository
  const real = join(root, 'repo-agent.md');
  const link = join(root, 'agent.md');
  writeFileSync(real, 'before');
  symlinkSync(real, link);
  await writeAtomic(link, 'after');
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(readFileSync(real, 'utf8'), 'after');
});

test('a save of a plain file still replaces it whole, with the mode asked for', async () => {
  const file = join(root, 'plain.json');
  await writeAtomic(file, '{}', 0o600);
  assert.equal(readFileSync(file, 'utf8'), '{}');
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
});

test('saves of one file that overlap each land whole: never a corrupt file, never a rejected save', async () => {
  // Before, both saves shared `<file>.<pid>.tmp`: one rename found it gone, or moved the other's half-written bytes
  const long = JSON.stringify({ x: 'a'.repeat(200_000) });
  const short = JSON.stringify({ y: 'b'.repeat(1_000) });
  for (let i = 0; i < 100; i += 1) {
    const file = join(root, `overlap-${String(i)}.json`);
    const settled = await Promise.allSettled([writeAtomic(file, long), writeAtomic(file, short), writeAtomic(file, long)]);
    assert.deepEqual(settled.map((r) => r.status), ['fulfilled', 'fulfilled', 'fulfilled'], `save ${String(i)}`);
    const text = readFileSync(file, 'utf8');
    assert.ok(text === long || text === short, `save ${String(i)} left a mix of both`);
    JSON.parse(text);
  }
  assert.deepEqual(readdirSync(root).filter((name) => name.endsWith('.tmp')), [], 'no temp file is left behind');
});

test('a save that fails leaves no temp file beside the target', async () => {
  // A directory in the target's place: the write lands, the rename cannot
  const dir = join(root, 'in-the-way');
  mkdirSync(join(dir, 'child'), { recursive: true });
  await assert.rejects(writeAtomic(dir, 'text'));
  assert.deepEqual(readdirSync(root).filter((name) => name.endsWith('.tmp')), []);
});
