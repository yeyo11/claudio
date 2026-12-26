import assert from 'node:assert/strict';
import test from 'node:test';
import { LOOP_WAKES, LOOP_WINDOW_MS, WakeLoopDetector } from '../src/coordination/wake-loop.ts';

// The loop notice's detector (docs/my-devices-channel.md#a-wake-loop): the same two chats alternating
// LOOP_WAKES times within LOOP_WINDOW_MS, told once while it lasts
function rig() {
  let now = 0;
  const detector = new WakeLoopDetector({ now: () => now });
  const at = (ms: number) => {
    now = ms;
  };
  /** `n` wakes alternating between a and b, one every `everyMs`, starting with a; the loops told */
  const exchange = (n: number, everyMs = 30_000, a = 'a', b = 'b') => {
    const told = [];
    for (let i = 0; i < n; i += 1) {
      now += everyMs;
      const loop = i % 2 === 0 ? detector.record(a, b) : detector.record(b, a);
      if (loop) told.push(loop);
    }
    return told;
  };
  return { detector, at, exchange };
}

test('a question and its answer, and a follow-up, are no loop; eight wakes back and forth in ten minutes are, told once', () => {
  const { exchange } = rig();
  assert.equal(LOOP_WAKES, 8);
  assert.equal(LOOP_WINDOW_MS, 600_000);
  assert.deepEqual(exchange(4), [], 'a legitimate exchange');
  assert.deepEqual(exchange(4), [{ chats: ['a', 'b'] }], 'the eighth wake in a row makes it a loop');
  assert.deepEqual(exchange(40), [], 'not told again while it lasts');
});

test('a loop that went quiet for a window is over, and a new one is told again', () => {
  const { exchange, at } = rig();
  assert.equal(exchange(8).length, 1);
  at(10 * LOOP_WINDOW_MS);
  assert.equal(exchange(8).length, 1);
});

test('one chat waking the other again and again, slow alternation, or a self message are no loop', () => {
  const { detector, exchange } = rig();
  for (let i = 0; i < 20; i += 1) assert.equal(detector.record('a', 'b'), null, 'one direction only');
  assert.deepEqual(exchange(20, 2 * 60_000, 'c', 'd'), [], 'one wake every two minutes: never eight inside ten minutes');
  assert.equal(detector.record('e', 'e'), null);
});

test('two pairs are counted apart, and the pair is the same whichever chat starts', () => {
  const { exchange } = rig();
  assert.deepEqual(exchange(8, 30_000, 'z', 'y'), [{ chats: ['y', 'z'] }]);
  assert.deepEqual(exchange(8, 30_000, 'm', 'n'), [{ chats: ['m', 'n'] }]);
});
