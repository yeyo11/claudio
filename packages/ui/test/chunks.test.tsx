// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { CHUNK_BACKOFF_CAP_MS, CHUNK_RETRY_MS, chunkBackoff, chunkFile, chunkRecovery, isChunkLoadError, lazyChunk, loadChunk, setChunkPolicy } from '../src/lib/chunks.tsx';

// What Chrome says when the request for a chunk did not finish: the file was removed by a deploy,
// or the page navigated away (or a service worker stopped) with the request in flight. The words
// are the same; the e2e run that failed (mesh-channel.spec.mjs) logged five of these, one per
// dashboard widget chunk.
const ABORTED = new TypeError('Failed to fetch dynamically imported module: http://claudio.test/assets/pulse-Aa11.js');

/** Renders a tree to the end, every lazy settled, and keeps what React reported as an error. */
async function render(node: ReactNode): Promise<{ html: string; reported: unknown[] }> {
  const reported: unknown[] = [];
  const { prelude } = await prerender(<Suspense fallback={<i>loading</i>}>{node}</Suspense>, {
    onError: (error) => {
      reported.push(error);
    },
  });
  return { html: await new Response(prelude).text(), reported };
}

const withPolicy = (failed: (error: unknown) => void) =>
  setChunkPolicy({
    // No pause between the two tries: the retry is `loadChunk`'s, tested on its own
    load: (load) => loadChunk(load, async () => {}),
    failed,
  });

function Gone({ title }: { title: string }) {
  return <b>{title} gone</b>;
}

test('React.lazy hands a chunk that would not load to the error machinery, which is what reached the console', async () => {
  // The cause, kept as a test: a boundary that catches this still has React log it (createRoot's
  // default onCaughtError is console.error), and an e2e spec fails on any console error
  const Widget = lazy<ComponentType<{ title: string }>>(() => Promise.reject(ABORTED));
  const { reported } = await render(<Widget title="Usage" />);
  assert.equal(reported.length, 1);
  assert.equal(reported[0], ABORTED);
});

test('lazyChunk draws the fallback for a chunk that would not load, and reports nothing', async () => {
  const failures: unknown[] = [];
  const restore = withPolicy((error) => failures.push(error));
  try {
    let asked = 0;
    const Widget = lazyChunk<{ title: string }>(() => {
      asked += 1;
      return Promise.reject(ABORTED);
    }, Gone);
    const { html, reported } = await render(<Widget title="Usage" />);
    assert.deepEqual(reported, [], 'nothing reaches an error boundary, so nothing is logged');
    assert.match(html, /<b>Usage(<!-- -->)? gone<\/b>/, 'the fallback gets the same props');
    assert.equal(asked, 2, 'asked once more before giving up');
    assert.deepEqual(failures, [ABORTED], 'the policy hears the last error, to decide whether the file is gone');
  } finally {
    restore();
  }
});

test('lazyChunk draws the component once the second try loads it', async () => {
  const failures: unknown[] = [];
  const restore = withPolicy((error) => failures.push(error));
  try {
    let asked = 0;
    const Widget = lazyChunk<{ title: string }>(async () => {
      asked += 1;
      if (asked === 1) throw ABORTED;
      return ({ title }) => <u>{title}</u>;
    }, Gone);
    const { html, reported } = await render(<Widget title="Usage" />);
    assert.deepEqual(reported, []);
    assert.match(html, /<u>Usage<\/u>/);
    assert.deepEqual(failures, [], 'a blip that the retry got past is no failure');
  } finally {
    restore();
  }
});

test('any other failure of a lazy module still goes to the boundary', async () => {
  const restore = withPolicy(() => assert.fail('not a chunk failure'));
  try {
    const bug = new TypeError("Cannot read properties of undefined (reading 'Widget')");
    const Widget = lazyChunk<{ title: string }>(() => Promise.reject(bug), Gone);
    const { reported } = await render(<Widget title="Usage" />);
    assert.deepEqual(reported, [bug]);
  } finally {
    restore();
  }
});

test('the file a chunk error names is found in every engine that names one, on this origin only', () => {
  const base = 'http://claudio.test/projects/p1';
  assert.equal(chunkFile(ABORTED, base), 'http://claudio.test/assets/pulse-Aa11.js');
  assert.equal(chunkFile(new TypeError('error loading dynamically imported module: http://claudio.test/assets/live-Bb22.js'), base), 'http://claudio.test/assets/live-Bb22.js');
  assert.equal(chunkFile(new Error('Unable to preload CSS for /assets/flows-Cc33.css'), base), 'http://claudio.test/assets/flows-Cc33.css');
  assert.equal(chunkFile(new TypeError('Load failed: http://claudio.test/assets/forYou-Dd44.js (import)'), base), 'http://claudio.test/assets/forYou-Dd44.js');
  // WebKit does not say which file: nothing to ask about
  assert.equal(chunkFile(new TypeError('Importing a module script failed.'), base), null);
  // Another origin's file is not this server's to answer for
  assert.equal(chunkFile(new TypeError('Failed to fetch dynamically imported module: https://cdn.test/assets/x.js'), base), null);
  // Not a chunk error at all
  assert.equal(chunkFile(new TypeError('Failed to fetch http://claudio.test/api/chats'), base), null);
});

test('chunk errors are told apart as before', () => {
  assert.ok(isChunkLoadError(ABORTED));
  assert.ok(isChunkLoadError('Failed to fetch dynamically imported module'));
  assert.ok(isChunkLoadError(Object.assign(new Error('x'), { name: 'ChunkLoadError' })));
  assert.equal(isChunkLoadError(new TypeError('Load failed')), false);
  assert.equal(isChunkLoadError(null), false);
  assert.equal(isChunkLoadError({ message: 42 }), false);
});

// L6 of the web-and-tests review: after a fallback, every later mount (a transcript scrolling past
// messages drawn with LazyMarkdown) started a whole cycle again, two imports and a probe each. Now a
// mount within the wait after a failed cycle draws the fallback without asking, the wait doubles with
// every cycle that fails (capped), and the first mount after it loads again, once
test('a mount after a fallback loads again once its wait is over, and the wait doubles while it keeps failing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const failures: unknown[] = [];
  const restore = withPolicy((error) => failures.push(error));
  try {
    let asked = 0;
    let works = false;
    const Widget = lazyChunk<{ title: string }>(async () => {
      asked += 1;
      if (!works) throw ABORTED;
      return ({ title }) => <u>{title}</u>;
    }, Gone);
    const gone = /<b>Usage(<!-- -->)? gone<\/b>/;
    assert.match((await render(<Widget title="Usage" />)).html, gone);
    assert.equal(asked, 2, 'the first cycle: a load and its retry');
    assert.match((await render(<Widget title="Usage" />)).html, gone, 'a mount within the wait draws the fallback');
    assert.equal(asked, 2, 'and asks for nothing');
    assert.equal(failures.length, 1, 'nor probes the file again');
    t.mock.timers.tick(CHUNK_RETRY_MS * 2 + 1);
    assert.match((await render(<Widget title="Usage" />)).html, gone);
    assert.equal(asked, 4, 'once the wait is over, one more cycle');
    assert.equal(failures.length, 2);
    t.mock.timers.tick(CHUNK_RETRY_MS * 2 + 1);
    await render(<Widget title="Usage" />);
    assert.equal(asked, 4, 'the second wait is twice the first');
    t.mock.timers.tick(CHUNK_RETRY_MS * 2);
    works = true;
    assert.match((await render(<Widget title="Usage" />)).html, /<u>Usage<\/u>/, 'after it, the chunk loads');
    assert.equal(asked, 5);
    await render(<Widget title="Usage" />);
    assert.equal(asked, 5, 'loaded, it is kept: no further request');
  } finally {
    restore();
  }
});

test('the wait between cycles stops doubling at its cap', () => {
  assert.equal(chunkBackoff(1), CHUNK_RETRY_MS * 2);
  assert.equal(chunkBackoff(2), CHUNK_RETRY_MS * 4);
  assert.equal(chunkBackoff(40), CHUNK_BACKOFF_CAP_MS);
});

// web-5 of the final review: a fallback on screen turns into the component when a later cycle loads it,
// told through `chunkRecovery`. A fallback that rendered before the cycle loaded but subscribed after it
// (its passive effect ran once the import had resolved, or its Suspense boundary was hidden) missed the
// one call and stayed a fallback for the life of that mount. A subscriber that comes late is told at once
test('a fallback that subscribes after the cycle that recovered the chunk is still told', () => {
  const recovery = chunkRecovery<string>();
  assert.equal(recovery.get(), null);
  const early: (string | null)[] = [];
  const stopEarly = recovery.subscribe(() => early.push(recovery.get()));
  recovery.recover('Loaded');
  assert.deepEqual(early, ['Loaded'], 'a fallback subscribed before the cycle loaded hears it');
  const late: (string | null)[] = [];
  const stopLate = recovery.subscribe(() => late.push(recovery.get()));
  assert.deepEqual(late, ['Loaded'], 'one that subscribes after it is told at once, not left a fallback');
  stopEarly();
  stopLate();
  recovery.recover('Again');
  assert.deepEqual(early, ['Loaded'], 'unsubscribed, it hears nothing more');
});
