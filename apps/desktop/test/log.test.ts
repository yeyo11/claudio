import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LogFile } from '../src/log.ts';

const MB = 1024 * 1024;
const dir = () => mkdtempSync(join(tmpdir(), 'claudio-log-'));
const block = (letter: string) => letter.repeat(2 * MB);

test('a log rotates while it is written, keeping three old files and every byte of them', async () => {
  const log = new LogFile(dir(), 'server.log');
  // Two blocks fit in a file, so ten make five files and the oldest goes
  for (const letter of 'abcdefghij') log.write(block(letter));
  await log.close();
  const read = (suffix: string) => readFileSync(`${log.path}${suffix}`, 'utf8');
  assert.equal(read(''), block('i') + block('j'));
  assert.equal(read('.1'), block('g') + block('h'));
  assert.equal(read('.2'), block('e') + block('f'));
  assert.equal(read('.3'), block('c') + block('d'));
  assert.ok(!existsSync(`${log.path}.4`));
});

test('what an earlier run wrote counts towards the limit', async () => {
  const at = dir();
  writeFileSync(join(at, 'server.log'), 'a'.repeat(4 * MB));
  const log = new LogFile(at, 'server.log');
  log.write(block('b'));
  await log.close();
  assert.equal(statSync(`${log.path}.1`).size, 4 * MB);
  assert.equal(readFileSync(log.path, 'utf8'), block('b'));
});
