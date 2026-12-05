import assert from 'node:assert/strict';
import test from 'node:test';
import type { MotionLevel } from '@claudio/ui/lib/motion';

// The motion level decides whether anything on screen loops. What matters is that it is decided
// before the first paint, that the operating system's answer beats the stored one, and that a
// background tab stops paying for animations nobody is watching.

interface Loaded {
  root: { dataset: Record<string, string> };
  stored: Map<string, string>;
  fire: (type: string) => void;
  setMotionPreference: (level: MotionLevel) => void;
  setHidden: (hidden: boolean) => void;
}

let instance = 0;

async function load({ reduced = false, stored }: { reduced?: boolean; stored?: string } = {}): Promise<Loaded> {
  const root = { dataset: {} as Record<string, string> };
  const store = new Map<string, string>();
  if (stored !== undefined) store.set('claudio-motion', stored);
  const handlers = new Map<string, Set<() => void>>();
  const listen = (type: string, fn: () => void) => {
    const set = handlers.get(type) ?? new Set();
    set.add(fn);
    handlers.set(type, set);
  };
  const doc = { documentElement: root, hidden: false, addEventListener: listen };
  Object.assign(globalThis, {
    document: doc,
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    },
    window: { matchMedia: () => ({ matches: reduced, addEventListener: listen }) },
  });
  const module = await import(`../../../packages/ui/src/lib/motion.ts?case=${++instance}`);
  const fire = (type: string) => handlers.get(type)?.forEach((fn) => fn());
  return {
    root,
    stored: store,
    fire,
    setMotionPreference: module.setMotionPreference,
    setHidden: (hidden: boolean) => {
      doc.hidden = hidden;
      fire('visibilitychange');
    },
  };
}

test('the level is stamped on the document at import time, before React has rendered', async () => {
  const { root } = await load();
  assert.equal(root.dataset.motion, 'full');
  assert.equal(root.dataset.hidden, 'false');
});

test('a stored level is in force from the first paint', async () => {
  const { root } = await load({ stored: 'subtle' });
  assert.equal(root.dataset.motion, 'subtle');
});

test('a stored value that is not a level is ignored rather than stamped', async () => {
  const { root } = await load({ stored: 'sparkly' });
  assert.equal(root.dataset.motion, 'full');
});

test('the operating system asking for reduced motion wins over what is stored', async () => {
  const { root } = await load({ reduced: true, stored: 'full' });
  assert.equal(root.dataset.motion, 'off');
});

test('choosing a level stores it, and choosing the default stops storing anything', async () => {
  const { root, stored, setMotionPreference } = await load();
  setMotionPreference('subtle');
  assert.equal(root.dataset.motion, 'subtle');
  assert.equal(stored.get('claudio-motion'), 'subtle');
  setMotionPreference('full');
  assert.equal(root.dataset.motion, 'full');
  assert.equal(stored.has('claudio-motion'), false);
});

test('a hidden tab is marked, so the stylesheet can pause every loop, and unmarked on return', async () => {
  const { root, setHidden } = await load();
  setHidden(true);
  assert.equal(root.dataset.hidden, 'true');
  setHidden(false);
  assert.equal(root.dataset.hidden, 'false');
});

// Node draws no frames and the motion library asks for them when it is first imported, so give it a clock
Object.assign(globalThis, { requestAnimationFrame: (run: (time: number) => void) => setTimeout(() => run(performance.now()), 16) });

/** What the motion library has reached of a ten-second count, a quarter of a second in */
async function reachedByTheLibrary(): Promise<number> {
  const { animate } = await import('motion/react');
  let reached = 0;
  const controls = animate(0, 100, { duration: 10, ease: 'linear', onUpdate: (value) => (reached = value) });
  await new Promise((resolve) => setTimeout(resolve, 250));
  controls?.stop();
  return reached;
}

test('at off the motion library jumps to the end, and animates again once the level is back', async () => {
  const { setMotionPreference } = await load({ stored: 'off' });
  assert.equal(await reachedByTheLibrary(), 100);
  setMotionPreference('full');
  assert.ok((await reachedByTheLibrary()) < 50);
  setMotionPreference('off');
  assert.equal(await reachedByTheLibrary(), 100);
});

test('the operating system asking for reduced motion stops the motion library too', async () => {
  await load({ reduced: true });
  assert.equal(await reachedByTheLibrary(), 100);
});

test('at subtle the motion library still runs its transitions', async () => {
  await load({ stored: 'subtle' });
  assert.ok((await reachedByTheLibrary()) < 50);
});
