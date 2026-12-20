import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { activeBase, activeDeviceId, activeServerId, apiBase, deviceOfScope, isDeviceId, parseScopedPath, routerBasename, scopedHref, scopedKey, setActiveServer } from '../src/lib/server-scope';

afterEach(() => setActiveServer(null));

test('the local scope keeps /api, unprefixed routes and unsuffixed keys', () => {
  assert.equal(apiBase('local'), '/api');
  assert.equal(routerBasename('local'), undefined);
  assert.equal(scopedHref('local', '/chats/c1'), '/chats/c1');
  assert.equal(scopedKey('claudio:project', 'local'), 'claudio:project');
});

const DEVICE = 'ab'.repeat(32);

test('the address names the scope; `/s/<id>`, the scope of the removed Servers, is this server', () => {
  assert.equal(parseScopedPath('/chats/c1'), null);
  assert.equal(parseScopedPath('/s/srv_1/chats/c1'), null);
  assert.equal(parseScopedPath('/d'), null);
  // A scope id that names no device talks to this server, never to a path built from it
  assert.equal(apiBase('srv_1'), '/api');
  assert.equal(routerBasename('srv_1'), undefined);
});

test('the page scope is read from the address once and stays', () => {
  setActiveServer(`d:${DEVICE}`);
  assert.equal(activeServerId(), `d:${DEVICE}`);
  assert.equal(activeBase(), `/api/forward/${DEVICE}/api`);
  setActiveServer(null);
  // No window in this runtime: the local one
  assert.equal(activeServerId(), 'local');
  assert.equal(scopedKey('k'), 'k');
});

test('another device is reached through the mesh gateway under /d/<device id>', () => {
  const scope = `d:${DEVICE}`;
  assert.deepEqual(parseScopedPath(`/d/${DEVICE}/chats/c1`), { serverId: scope, path: '/chats/c1' });
  assert.deepEqual(parseScopedPath(`/d/${DEVICE}`), { serverId: scope, path: '/' });
  assert.equal(apiBase(scope), `/api/forward/${DEVICE}/api`);
  assert.equal(routerBasename(scope), `/d/${DEVICE}`);
  assert.equal(scopedHref(scope, '/'), `/d/${DEVICE}`);
  assert.equal(scopedKey('claudio:project', scope), `claudio:project:${scope}`);
  assert.equal(deviceOfScope(scope), DEVICE);
  assert.equal(deviceOfScope('srv_1'), null);
  setActiveServer(scope);
  assert.equal(activeDeviceId(), DEVICE);
});

test('a device path that is not a hex id stays on this device', () => {
  for (const bad of ['..', 'local', 'srv_1', 'AB'.repeat(32), `${DEVICE}%2f..`, 'ab']) {
    assert.equal(parseScopedPath(`/d/${bad}/chats`), null, bad);
    assert.equal(isDeviceId(bad), false, bad);
  }
});
