import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { afterFirstPaint, type PaintClock } from '../src/lib/desktop.ts';

// A payload's trial in the desktop shell waits 30 s for the page to say it rendered. The 0.27.0
// update rolled back on every idle desktop because the page waited for two animation frames, and a
// window closed to the tray or minimized gets none: Electron 45 with the window hidden, reproduced
// against the real 0.26.1 and 0.27.0 payloads, never sent `claudio:page-ready`.

/** A page whose frames run only when the test says so, as Chromium runs none for a hidden window */
function fakeClock(hidden: boolean) {
  let state = hidden;
  let next = 1;
  const frames = new Map<number, () => void>();
  const listeners = new Set<() => void>();
  const clock: PaintClock = {
    hidden: () => state,
    requestFrame: (callback) => {
      frames.set(next, callback);
      return next++;
    },
    cancelFrame: (handle) => void frames.delete(handle),
    onVisibilityChange: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    clock,
    /** Runs the frames asked for so far, as one tick of a visible page's frame clock */
    tick: () => {
      const due = [...frames.values()];
      frames.clear();
      for (const frame of due) frame();
    },
    hide: () => {
      state = true;
      for (const listener of [...listeners]) listener();
    },
    pending: () => frames.size,
    listening: () => listeners.size,
  };
}

test('a hidden window, which gets no frames, counts as rendered once the first commit is in', () => {
  const page = fakeClock(true);
  let ready = 0;
  afterFirstPaint(() => ready++, page.clock);
  assert.equal(ready, 1);
  assert.equal(page.pending(), 0, 'no frame is asked for: none would come');
  assert.equal(page.listening(), 0);
});

test('a visible window counts as rendered two frames after the commit, once', () => {
  const page = fakeClock(false);
  let ready = 0;
  afterFirstPaint(() => ready++, page.clock);
  assert.equal(ready, 0);
  page.tick();
  assert.equal(ready, 0, 'the first frame is the one that paints');
  page.tick();
  assert.equal(ready, 1);
  page.hide();
  page.tick();
  assert.equal(ready, 1);
  assert.equal(page.listening(), 0);
});

test('a window hidden while it waits for its frames counts as rendered then', () => {
  const page = fakeClock(false);
  let ready = 0;
  afterFirstPaint(() => ready++, page.clock);
  page.tick();
  page.hide();
  assert.equal(ready, 1);
  assert.equal(page.pending(), 0);
  page.tick();
  assert.equal(ready, 1);
});

test('cancelled before it painted, nothing is said', () => {
  const page = fakeClock(false);
  let ready = 0;
  const cancel = afterFirstPaint(() => ready++, page.clock);
  cancel();
  page.tick();
  page.tick();
  page.hide();
  assert.equal(ready, 0);
  assert.equal(page.pending(), 0);
  assert.equal(page.listening(), 0);
});

test("the page's first render tells the desktop shell through afterFirstPaint, never through bare frames", () => {
  const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
  const pageReady = main.slice(main.indexOf('function PageReady'), main.indexOf('const root ='));
  assert.match(pageReady, /afterFirstPaint\(/);
  assert.doesNotMatch(pageReady, /requestAnimationFrame/);
});
