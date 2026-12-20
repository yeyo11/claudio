import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isTerminalWindowUrl, navigationFor, scopeOf } from '../src/terminal-window.ts';

const ORIGIN = 'http://127.0.0.1:8787';
const DEVICE = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);

describe('isTerminalWindowUrl', () => {
  it('allows the detached terminal route on the local server', () => {
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/terminal-window/abc-123`, ORIGIN), true);
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/terminal-window/abc%20d/?x=1`, ORIGIN), true);
  });

  it('allows it under another device’s scope, on the same origin', () => {
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/d/${DEVICE}/terminal-window/7`, ORIGIN), true);
    assert.equal(isTerminalWindowUrl(`https://example.com/d/${DEVICE}/terminal-window/7`, ORIGIN), false);
    // Only a device id: not upper case, not a word, and the scope of the removed Servers is no scope
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/d/${DEVICE.toUpperCase()}/terminal-window/7`, ORIGIN), false);
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/d/local/terminal-window/7`, ORIGIN), false);
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/d/${DEVICE}/d/${DEVICE}/terminal-window/7`, ORIGIN), false);
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/s/0123456789ab/terminal-window/7`, ORIGIN), false);
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/s/a/terminals/7`, ORIGIN), false);
  });

  it('refuses another origin, even with the same path', () => {
    assert.equal(isTerminalWindowUrl('https://example.com/terminal-window/abc', ORIGIN), false);
    assert.equal(isTerminalWindowUrl('http://127.0.0.1:9999/terminal-window/abc', ORIGIN), false);
  });

  it('refuses every other path of the local server', () => {
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/`, ORIGIN), false);
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/terminals/abc`, ORIGIN), false);
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/terminal-window/`, ORIGIN), false);
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/terminal-window/a/b`, ORIGIN), false);
  });

  it('refuses anything while the server is not up, and a malformed address', () => {
    assert.equal(isTerminalWindowUrl(`${ORIGIN}/terminal-window/abc`, undefined), false);
    assert.equal(isTerminalWindowUrl('not a url', ORIGIN), false);
  });
});

describe('scopeOf', () => {
  it('reads another device’s prefix and nothing else', () => {
    assert.equal(scopeOf(`/d/${DEVICE}/chats`), `/d/${DEVICE}`);
    assert.equal(scopeOf(`/d/${DEVICE}`), `/d/${DEVICE}`);
    assert.equal(scopeOf('/chats/c1'), '');
    assert.equal(scopeOf('/d/local/chats'), '');
    assert.equal(scopeOf('/s/srv_1/chats'), '');
    assert.equal(scopeOf(`/dx/${DEVICE}/chats`), '');
  });
});

describe('navigationFor', () => {
  it('drives the page’s own router when the path is of the scope the page is in', () => {
    assert.deepEqual(navigationFor(`${ORIGIN}/chats`, '/chats/c1', ORIGIN), { kind: 'ipc', path: '/chats/c1' });
    // The router of another device's scope has `/d/<id>` as its basename: it is given the path inside it
    assert.deepEqual(navigationFor(`${ORIGIN}/d/${DEVICE}/chats`, `/d/${DEVICE}/chats/c1?x=1`, ORIGIN), { kind: 'ipc', path: '/chats/c1?x=1' });
    assert.deepEqual(navigationFor(`${ORIGIN}/d/${DEVICE}/chats`, `/d/${DEVICE}`, ORIGIN), { kind: 'ipc', path: '/' });
  });

  it('loads the address afresh when the path is of another scope, so a path of this server never lands in another device', () => {
    assert.deepEqual(navigationFor(`${ORIGIN}/d/${DEVICE}/chats`, '/settings/general#updates', ORIGIN), { kind: 'load', url: `${ORIGIN}/settings/general#updates` });
    assert.deepEqual(navigationFor(`${ORIGIN}/chats`, `/d/${DEVICE}/chats/c1`, ORIGIN), { kind: 'load', url: `${ORIGIN}/d/${DEVICE}/chats/c1` });
    assert.deepEqual(navigationFor(`${ORIGIN}/d/${DEVICE}/chats`, `/d/${OTHER}/chats`, ORIGIN), { kind: 'load', url: `${ORIGIN}/d/${OTHER}/chats` });
  });

  it('never drives a page that is not the local server’s', () => {
    assert.deepEqual(navigationFor('https://example.com/chats', '/chats/c1', ORIGIN), { kind: 'load', url: `${ORIGIN}/chats/c1` });
    assert.deepEqual(navigationFor('file:///splash.html', '/chats/c1', ORIGIN), { kind: 'load', url: `${ORIGIN}/chats/c1` });
    assert.deepEqual(navigationFor('', '/chats/c1', ORIGIN), { kind: 'load', url: `${ORIGIN}/chats/c1` });
  });
});
