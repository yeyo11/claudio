import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { MESH_BIN_ENV, MESH_BIN_NAME, meshBinary, packagedMeshBinaries } from '../src/mesh/supervisor.ts';

/*
 * Where the supervisor finds the daemon (docs/mesh-daemon.md, "Packaging"): the setting, then the binary a
 * package carries beside the server bundle, then CLAUDIO_MESH_BIN, then the PATH. Files only: a script
 * stands in for the binary, since nothing here runs it.
 */

const scratch = mkdtempSync(join(tmpdir(), 'mesh-binary-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function binary(...parts: string[]): string {
  const path = join(scratch, ...parts);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '#!/bin/sh\n');
  chmodSync(path, 0o755);
  return path;
}

test('the packaged binary is looked for beside the bundle and beside its folder', () => {
  // The image and an update's own copy: /app/api.mjs and /app/mesh/claudio-mesh
  assert.deepEqual(packagedMeshBinaries('/app/api.mjs', undefined), [`/app/mesh/${MESH_BIN_NAME}`, `/mesh/${MESH_BIN_NAME}`]);
  // The desktop app: <resources>/server/server.mjs and <resources>/mesh/claudio-mesh
  assert.deepEqual(packagedMeshBinaries('/opt/Claudio/resources/server/server.mjs', '/opt/Claudio/resources'), [
    `/opt/Claudio/resources/server/mesh/${MESH_BIN_NAME}`,
    `/opt/Claudio/resources/mesh/${MESH_BIN_NAME}`,
  ]);
});

test('a packaged binary beside the desktop bundle is the one found, ahead of the variable and the PATH', () => {
  const resources = join(scratch, 'resources');
  const packaged = binary('resources', 'mesh', MESH_BIN_NAME);
  const fromEnv = binary('env', 'mine');
  const onPath = binary('bin', MESH_BIN_NAME);
  const list = packagedMeshBinaries(join(resources, 'server', 'server.mjs'), undefined);
  assert.equal(meshBinary(null, { [MESH_BIN_ENV]: fromEnv, PATH: join(onPath, '..') }, list), packaged);
});

test('without a packaged binary the variable wins over the PATH, and the PATH is the last resort', () => {
  const fromEnv = binary('env2', 'mine');
  const onPath = binary('bin2', MESH_BIN_NAME);
  const none = packagedMeshBinaries(join(scratch, 'nowhere', 'api.mjs'), undefined);
  assert.equal(meshBinary(null, { [MESH_BIN_ENV]: fromEnv, PATH: join(onPath, '..') }, none), fromEnv);
  assert.equal(meshBinary(null, { PATH: `${join(scratch, 'empty')}:${join(onPath, '..')}` }, none), onPath);
});

test('the setting beats a packaged binary, and a setting that names nothing falls through', () => {
  const packaged = binary('app', 'mesh', MESH_BIN_NAME);
  const chosen = binary('chosen', 'daemon');
  const list = packagedMeshBinaries(join(scratch, 'app', 'api.mjs'), undefined);
  assert.equal(meshBinary(chosen, {}, list), chosen);
  assert.equal(meshBinary(join(scratch, 'gone'), {}, list), packaged);
});

test('a file that is not executable, or a directory, is not a binary', () => {
  const plain = join(scratch, 'plain', MESH_BIN_NAME);
  mkdirSync(join(scratch, 'plain'), { recursive: true });
  writeFileSync(plain, 'not a program');
  chmodSync(plain, 0o644);
  const directory = join(scratch, 'dir', MESH_BIN_NAME);
  mkdirSync(directory, { recursive: true });
  const none = packagedMeshBinaries(join(scratch, 'nowhere', 'api.mjs'), undefined);
  assert.equal(meshBinary(plain, { PATH: join(plain, '..') }, none), null);
  assert.equal(meshBinary(directory, { PATH: join(directory, '..') }, none), null);
  assert.equal(meshBinary(null, {}, none), null);
});
