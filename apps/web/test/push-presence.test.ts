// The page tells the server it is open and in front, so the server does not push what the page
// already shows. The rule is when: only while visible and focused, and a goodbye the moment it stops.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PRESENCE_BEAT_MS, startPresence, type PresenceHost } from '../src/lib/push-presence.ts';

function fakeHost(initial: { visible: boolean; focused: boolean }) {
  const state = { ...initial };
  const handlers = new Map<string, Set<() => void>>();
  let tick: (() => void) | null = null;
  let intervals = 0;
  const host: PresenceHost = {
    visibilityState: () => (state.visible ? 'visible' : 'hidden'),
    hasFocus: () => state.focused,
    listen: (type, handler) => {
      const set = handlers.get(type) ?? new Set();
      set.add(handler);
      handlers.set(type, set);
      return () => void set.delete(handler);
    },
    setInterval: (handler, ms) => {
      assert.equal(ms, PRESENCE_BEAT_MS);
      tick = handler;
      intervals++;
      return intervals;
    },
    clearInterval: () => {
      tick = null;
    },
  };
  return {
    host,
    set(change: Partial<typeof state>, event: string) {
      Object.assign(state, change);
      for (const handler of [...(handlers.get(event) ?? [])]) handler();
    },
    beat: () => tick?.(),
    running: () => tick !== null,
    listeners: () => [...handlers.values()].reduce((n, set) => n + set.size, 0),
  };
}

test('a page that opens visible and focused reports at once and then on every beat', () => {
  const page = fakeHost({ visible: true, focused: true });
  const reports: boolean[] = [];
  startPresence(page.host, (present) => reports.push(present));
  assert.deepEqual(reports, [true]);
  page.beat();
  assert.deepEqual(reports, [true, true]);
});

test('a page that opens hidden or unfocused reports nothing until it is in front', () => {
  const page = fakeHost({ visible: true, focused: false });
  const reports: boolean[] = [];
  startPresence(page.host, (present) => reports.push(present));
  assert.deepEqual(reports, []);
  assert.equal(page.running(), false);
  page.set({ focused: true }, 'focus');
  assert.deepEqual(reports, [true]);
  assert.equal(page.running(), true);
});

test('hiding the page, blurring it and leaving it each stop the beat and say so once', () => {
  for (const [change, event] of [
    [{ visible: false }, 'visibilitychange'],
    [{ focused: false }, 'blur'],
    [{ visible: false, focused: false }, 'pagehide'],
  ] as const) {
    const page = fakeHost({ visible: true, focused: true });
    const reports: boolean[] = [];
    startPresence(page.host, (present) => reports.push(present));
    page.set(change, event);
    assert.deepEqual(reports, [true, false], event);
    assert.equal(page.running(), false, event);
    page.set({}, event);
    assert.deepEqual(reports, [true, false], `${event}: a second event says nothing more`);
  }
});

test('stopping reports the page left, and detaches every listener', () => {
  const page = fakeHost({ visible: true, focused: true });
  const reports: boolean[] = [];
  const stop = startPresence(page.host, (present) => reports.push(present));
  stop();
  assert.deepEqual(reports, [true, false]);
  assert.equal(page.running(), false);
  assert.equal(page.listeners(), 0);
});
