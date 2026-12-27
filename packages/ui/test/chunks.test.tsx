// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { chunkFile, isChunkLoadError, lazyChunk, loadChunk, setChunkPolicy } from '../src/lib/chunks.tsx';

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
