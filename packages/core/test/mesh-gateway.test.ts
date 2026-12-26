import assert from 'node:assert/strict';
import test from 'node:test';
import { API_VERSION } from '@claudio/shared';
import { checkForwardPath, deviceForbidden, forwardFailure, forwardRequestHeaders, forwardResponseHeaders, forwardTarget, queryWithoutToken, sensitiveRead } from '../src/mesh/gateway.ts';
import { myDevices } from '../src/mesh/my-devices.ts';
import { MeshError } from '../src/mesh/protocol.ts';

/*
 * The device gateway's rules (docs/mesh-devices.md), without a daemon: the path, header and refusal
 * rules Servers' gateway taught, what a forwarded request may never reach, and the device list. The
 * whole path through two cores and their daemons is apps/api/test/mesh-devices.test.ts.
 */

const B = 'b'.repeat(64);

test('a gateway path stays under /api however it is decoded, and never reaches forwarding, servers or pairing', () => {
  assert.deepEqual(forwardTarget(`/api/forward/${B.toUpperCase()}/api/chats?limit=5`), { device: B, path: '/api/chats', query: 'limit=5' });
  for (const path of ['/api/chats%2Fx', '/api/%2e%2e/security', '/api/a%5cb', '/api/x/%252e%252e/y', '/api//chats', '/api/../security', '/web/index.html', '/api/a b', '/api/%ZZ']) {
    assert.equal(checkForwardPath(path)?.code, 'forward.path-refused', path);
  }
  for (const path of ['/api/forward/x/api/me', '/api/servers', '/api/server-links/self', '/api/Servers/1']) {
    assert.equal(checkForwardPath(path)?.code, 'forward.one-hop', path);
  }
  assert.equal(checkForwardPath('/api/chats/abc/stream'), null);
  const bad = forwardTarget('/api/forward/not-a-device/api/me');
  assert.equal('code' in bad ? bad.code : null, 'forward.bad-device');
});

test("the entry's credentials, cookies and forwarding headers stay here, and nothing the device answers acts on this origin", () => {
  assert.deepEqual(
    forwardRequestHeaders({
      authorization: 'Bearer secret',
      cookie: 'a=b',
      origin: 'https://evil.example',
      'x-forwarded-for': '1.2.3.4',
      'x-claudio-in-process-claim': 'x',
      accept: 'text/event-stream',
      'last-event-id': '42',
      'content-type': 'application/json',
      'accept-language': 'es\r\nx-injected: 1',
    }),
    { accept: 'text/event-stream', 'last-event-id': '42', 'content-type': 'application/json' },
  );
  const back = forwardResponseHeaders({ 'Set-Cookie': 'a=b', location: '/api/x', 'access-control-allow-origin': '*', 'content-type': 'text/html; charset=utf-8', etag: '"1"' });
  assert.deepEqual(back, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment', etag: '"1"', 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox' });
  assert.equal(forwardResponseHeaders({ 'content-type': 'text/event-stream' })['content-type'], 'text/event-stream');
  assert.equal(queryWithoutToken('token=abc&since=4&tok%65n=x'), '?since=4');
});

test('every refusal of the daemons has a status and a code, and a version mismatch names the side to update', () => {
  const cases: Array<[string, number, string]> = [
    ['device-offline', 409, 'forward.device-offline'],
    ['device-revoked', 409, 'forward.device-revoked'],
    ['not-serving', 409, 'forward.not-serving'],
    ['no-such-device', 404, 'forward.no-such-device'],
    ['bad-path', 400, 'forward.path-refused'],
    ['too-large', 413, 'forward.body-too-large'],
    ['too-large-for-relay', 413, 'forward.too-large-for-relay'],
    ['busy', 503, 'forward.busy'],
    ['unavailable', 503, 'forward.mesh-unavailable'],
    ['timeout', 504, 'forward.timeout'],
    ['target-failed', 502, 'forward.target-failed'],
    ['something-new', 502, 'forward.failed'],
  ];
  for (const [reason, status, code] of cases) {
    const failure = forwardFailure(new MeshError(reason, 'x'), 'B');
    assert.deepEqual([failure.status, failure.code], [status, code], reason);
  }
  assert.equal(forwardFailure(new MeshError('version-mismatch', 'x'), 'PC-Rati', 'device-too-old').update, 'device');
  assert.match(forwardFailure(new MeshError('version-mismatch', 'x'), 'PC-Rati', 'device-too-old').error, /update PC-Rati/);
  assert.equal(forwardFailure(new MeshError('version-mismatch', 'x'), 'PC-Rati', 'this-too-old').update, 'this');
});

test("a forwarded request never manages the person's identity, devices or keys, nor fans out again", () => {
  for (const [method, path] of [
    ['POST', '/api/me'],
    ['POST', '/api/me/recovery-file'],
    ['POST', '/api/me/recover'],
    ['PUT', '/api/me/settings'],
    ['PUT', '/api/me/profile/switches'],
    ['POST', '/api/me/profile/apply'],
    ['GET', '/api/me/devices'],
    ['GET', '/api/me/devices/chats'],
    ['POST', '/api/me/devices/update'],
    ['GET', '/api/me/devices/update'],
    ['GET', '/api/me/devices/auto-update'],
    ['PUT', '/api/me/devices/auto-update'],
    ['DELETE', `/api/devices/${B}`],
    ['PATCH', `/api/devices/${B}`],
    ['POST', '/api/devices/enrol/approve'],
    ['GET', '/api/devices/enrol/pending'],
    // A signature with the person key is confirmed on the device itself, never through another
    ['GET', '/api/me/signatures'],
    ['POST', `/api/me/signatures/${'a'.repeat(32)}/approve`],
    ['POST', `/api/me/signatures/${'a'.repeat(32)}/deny`],
  ]) {
    assert.equal(deviceForbidden(method ?? '', path ?? '')?.code, 'forward.device-forbidden', `${method} ${path}`);
  }
  // Another device's telemetry: neither its consent, nor its ledger, nor its way out
  for (const [method, path] of [['GET', '/api/telemetry'], ['PUT', '/api/telemetry'], ['GET', '/api/telemetry/sent'], ['POST', '/api/telemetry/envelope'], ['POST', '/api/telemetry/usage']] as const) {
    assert.equal(deviceForbidden(method, path)?.code, 'forward.device-forbidden', `${method} ${path}`);
  }
  assert.equal(deviceForbidden('GET', '/api/forward/x/api/me')?.code, 'forward.one-hop');
  for (const path of ['/api/me', '/api/devices', '/api/presence', '/api/me/profile', '/api/chats', '/api/system/desktop-update']) assert.equal(deviceForbidden('GET', path), null, path);
  assert.equal(deviceForbidden('POST', '/api/system/desktop-update'), null);
});

test('the device list puts this device first and judges each other by its range', () => {
  const list = myDevices({ deviceId: 'a'.repeat(64), deviceName: 'A' }, [
    { device: 'a'.repeat(64), name: 'A', online: true, sinceMs: 1, lastSeenMs: 1, rttMs: 0, addrs: [] },
    { device: B, name: 'B', online: true, sinceMs: 1, lastSeenMs: 2, rttMs: 3, addrs: [], apiVersion: { current: API_VERSION + 2, min: API_VERSION + 1 }, via: 'relay' },
    { device: 'c'.repeat(64), name: 'C', online: false, sinceMs: null, lastSeenMs: 5, rttMs: null, addrs: [], apiVersion: { current: API_VERSION, min: API_VERSION }, via: 'direct' },
  ], true);
  assert.deepEqual(
    list.map((d) => [d.name, d.self, d.serves, d.fit, d.via ?? null]),
    [
      ['A', true, true, 'ok', null],
      // Reached through a relay: slow, which the person is told before a large answer
      ['B', false, true, 'this-too-old', 'relay'],
      ['C', false, false, 'unknown', null],
    ],
  );
});

test('an untyped answer from a device is a download, and every forwarded answer runs sandboxed', () => {
  assert.deepEqual(forwardResponseHeaders({ etag: '"2"' }), { etag: '"2"', 'content-type': 'application/octet-stream', 'content-disposition': 'attachment', 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox' });
  assert.equal(forwardResponseHeaders({ 'content-type': 'application/json' })['content-security-policy'], 'sandbox');
  assert.equal(forwardResponseHeaders({ 'content-type': 'application/json' })['content-disposition'], undefined);
});

test('a device actor never issues, rotates or weakens credentials, auth, network exposure or terminal policy', () => {
  for (const [method, path] of [
    ['POST', '/api/security/token'],
    ['DELETE', '/api/security/token'],
    ['PUT', '/api/security/auth'],
    ['POST', '/api/security/allowed-hosts/claim'],
    ['PUT', '/api/lan/settings'],
    ['POST', '/api/lan/start'],
    ['POST', '/api/lan/stop'],
    ['PUT', '/api/tunnel/settings'],
    ['POST', '/api/tunnel/start'],
    ['PUT', '/api/terminal/settings'],
    ['PUT', '/api/settings/app'],
    ['DELETE', '/api/settings/state/allowed-hosts'],
    ['PUT', '/api/settings/guards'],
    ['PUT', '/api/auth/credentials'],
    ['DELETE', '/api/auth/credentials'],
    ['POST', '/api/accounts/token'],
  ]) {
    assert.equal(deviceForbidden(method ?? '', path ?? '')?.code, 'forward.device-forbidden', `${method} ${path}`);
  }
  for (const path of ['/api/security/auth', '/api/lan', '/api/tunnel', '/api/terminal', '/api/settings/app', '/api/auth']) assert.equal(deviceForbidden('GET', path), null, path);
  for (const [method, path] of [['POST', '/api/projects'], ['POST', '/api/terminals'], ['POST', '/api/system/desktop-update']]) assert.equal(deviceForbidden(method ?? '', path ?? ''), null, `${method} ${path}`);
});

// Security review of the sealed person key: a stolen device would otherwise make a signature with the
// person key wait on the target, a confirmation prompt the person there never asked for
test("a device actor never asks for a shared project's owner signature: share, invites, members, policy, approval rule", () => {
  for (const [method, path] of [
    ['POST', '/api/projects/p1/sharing'],
    ['POST', '/api/projects/p1/sharing/'],
    ['POST', '/api/projects/p1/sharing/invites'],
    ['DELETE', `/api/projects/p1/sharing/invites/${'a'.repeat(64)}`],
    ['PATCH', `/api/projects/p1/sharing/members/${'a'.repeat(64)}`],
    ['DELETE', `/api/projects/p1/sharing/members/${'a'.repeat(64)}`],
    ['PUT', '/api/projects/p1/sharing/intake/policy'],
    ['PUT', '/api/projects/p1/sharing/approval'],
  ]) {
    assert.equal(deviceForbidden(method ?? '', path ?? '')?.code, 'forward.device-forbidden', `${method} ${path}`);
  }
  // Reading them, leaving the project and this person's own intake sign nothing with the person key
  for (const [method, path] of [
    ['GET', '/api/projects/p1/sharing'],
    ['GET', '/api/projects/p1/sharing/invites'],
    ['GET', '/api/projects/p1/sharing/approval'],
    ['GET', '/api/projects/p1/sharing/intake'],
    ['DELETE', '/api/projects/p1/sharing'],
    ['PUT', '/api/projects/p1/sharing/intake/mine'],
  ]) {
    assert.equal(deviceForbidden(method ?? '', path ?? ''), null, `${method} ${path}`);
  }
});

test("another device's reads of transcripts, exports, accounts and Claude's sign-in are the audited ones", () => {
  for (const path of ['/api/chats/abc', '/api/chats/abc/export', '/api/accounts', '/api/accounts/x/config/plan', '/api/auth', '/api/uploads/u1/content', '/api/chats/abc/media/toolu_1/0', '/api/projects/p/export', '/api/memory/p']) assert.equal(sensitiveRead('GET', path), true, path);
  for (const path of ['/api/chats', '/api/me', '/api/projects', '/api/orchestrations']) assert.equal(sensitiveRead('GET', path), false, path);
  assert.equal(sensitiveRead('POST', '/api/accounts'), false, 'writes are audited anyway');
});

// L4 of the security review: the private space between the person's devices is read only by them, and
// another device's read of it is recorded in this device's audit log like a transcript's
test("another device's reads of the private space are audited", () => {
  for (const path of ['/api/projects/p/my-devices', '/api/projects/p/my-devices/' + 'a'.repeat(64), '/api/chats/abc/my-devices']) assert.equal(sensitiveRead('GET', path), true, path);
});
