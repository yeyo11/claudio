// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// Every module this test process resolves from here on, to show the static path never reaches three
const resolved: string[] = [];
registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    resolved.push(result.url);
    return result;
  },
});

const { renderToStaticMarkup } = await import('react-dom/server');
const { StepPiece } = await import('../src/components/pieces/StepPiece.tsx');
const { PIECE_KINDS, PIECE_STATES, pictureOf, pictureFile } = await import('../src/components/pieces/pictures.ts');
const { decidePieces } = await import('../src/components/pieces/policy.ts');

// React's server renderer adds a preload hint for each image ahead of the markup; the piece is what follows
const render = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node).replace(/^(?:<link [^>]*\/>)+/, '');

test('without a browser a piece is its picture: an img hidden from assistive technology, in static mode', () => {
  const html = render(<StepPiece kind="build" state="live" />);
  assert.match(html, /^<span class="step-piece" data-piece-mode="static" data-piece-kind="build" data-piece-state="live" aria-hidden="true"><img /);
  assert.match(html, /<img src="[^"]*build-live-dark\.webp" alt="" aria-hidden="true"/);
  assert.doesNotMatch(html, /<canvas/);
});

test('a size sets the box, and a class joins step-piece', () => {
  const html = render(<StepPiece kind="help" state="ok" size={28} className="bar-piece" />);
  assert.match(html, /^<span class="step-piece bar-piece" style="width:28px;height:28px" data-piece-mode="static"/);
  assert.match(html, /help-done-dark\.webp/);
});

test('every kind and state renders a picture of the set', () => {
  for (const kind of PIECE_KINDS)
    for (const state of PIECE_STATES) {
      const html = render(<StepPiece kind={kind} state={state} />);
      assert.ok(html.includes(pictureFile(pictureOf(kind, state), 'dark')), `${kind} ${state}: ${html}`);
    }
});

test('the policy answers static where there is no document, and makes no context', () => {
  assert.deepEqual(decidePieces(), { mode: 'static', flag: null, gl: null });
});

test('three.js, the engine and the runtime were never loaded', () => {
  const loaded = resolved.filter((url) => /\/three\/|\/pieces\/(?:engine|scheduler)\.ts$/.test(url));
  assert.deepEqual(loaded, []);
  // The hook did see the modules above, so an empty list means something
  assert.ok(resolved.some((url) => url.endsWith('/pieces/StepPiece.tsx')), resolved.join('\n'));
});
