#!/usr/bin/env node
// Draws the step pieces' static pictures from the product's own engine (plan chat-3d-steps §3.5):
// packages/ui/src/components/pieces/assets/<kind>-<pose>-<theme>.webp at 136 × 136 px, twice the
// desktop box, and assets/manifest.json with the hashes the unit test checks (pieces-manifest.test.ts).
// Run it after changing engine.ts or a `--piece-*` token, and commit what it writes:
//
//   TMPDIR=/tmp node scripts/render-pieces.mjs
//
// It needs a hardware GPU: headless Chrome gets WebGL only with `--enable-gpu --ignore-gpu-blocklist
// --use-angle=gl` (report chat-steps-s0 §4), and a software renderer is refused, since the pictures
// must look like what a real GPU draws. A short TMPDIR keeps Chrome's profile socket under the path
// limit. Node 22.18 or later runs the TypeScript modules it imports (type stripping).
//
// The engine is bundled with Vite into a scratch folder, served on loopback to a fresh Chrome, and
// each picture is drawn on its own animation frame, twice, as S0 did. Everything temporary is removed.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { waitForDebuggingPort } from '../e2e/driver.mjs';
import { killGroup } from '../e2e/processes.mjs';
import { canonicalPieceTokens } from '../packages/ui/src/components/pieces/manifest.ts';
import { PIECE_PICTURES, pictureFile } from '../packages/ui/src/components/pieces/pictures.ts';
import { SOFTWARE_GL } from '../packages/ui/src/components/pieces/policy.ts';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PIECES = join(REPO, 'packages/ui/src/components/pieces');
const ASSETS = join(PIECES, 'assets');
const TOKENS = join(REPO, 'packages/ui/src/styles/tokens.css');
const SIZE = 136;
const QUALITY = 0.88;
const THEMES = ['dark', 'light'];
const WAIT_MS = 60_000;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

function findChrome() {
  const candidates = [process.env.CHROME_BIN, 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].filter(Boolean);
  for (const bin of candidates) if (spawnSync(bin, ['--version'], { stdio: 'ignore' }).status === 0) return bin;
  throw new Error('Chrome/Chromium not found. Set CHROME_BIN.');
}

/** The page: the engine, the pieces' tokens and a function that draws every picture of a theme */
async function buildPage(dir) {
  const entry = join(dir, 'entry.ts');
  const from = (name) => JSON.stringify(join(PIECES, name));
  writeFileSync(
    entry,
    `import { createPieceEngine, poseFrame } from ${from('engine.ts')};
import { createGlCanvas } from ${from('policy.ts')};
import { currentPiecePalette } from ${from('tokens.ts')};
const frame = () => new Promise((done) => requestAnimationFrame(() => done()));
window.renderPieces = async (theme, pictures, size, quality) => {
  document.documentElement.dataset.theme = theme;
  const gl = createGlCanvas();
  if (!gl) throw new Error('no WebGL2 context');
  const info = gl.context.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(info ? gl.context.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.context.getParameter(gl.context.RENDERER));
  const palette = currentPiecePalette();
  if (!palette) throw new Error('the --piece-* tokens are missing');
  const engine = createPieceEngine(gl.canvas, gl.context, palette);
  const out = {};
  for (const { file, kind, pose } of pictures) {
    const canvas = document.createElement('canvas');
    for (let i = 0; i < 2; i++) {
      await frame();
      engine.draw(canvas, poseFrame(kind, pose), size);
    }
    out[file] = canvas.toDataURL('image/webp', quality);
  }
  engine.dispose();
  return { renderer, out };
};
`,
  );
  const { build } = createRequire(join(REPO, 'packages/ui/package.json'))('vite');
  await build({
    configFile: false,
    root: dir,
    logLevel: 'warn',
    build: { outDir: join(dir, 'dist'), emptyOutDir: true, minify: false, lib: { entry, formats: ['es'], fileName: () => 'pieces.js' } },
  });
  writeFileSync(
    join(dir, 'dist', 'index.html'),
    `<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><style>${readFileSync(TOKENS, 'utf8')}</style></head><body><script type="module" src="./pieces.js"></script></body></html>`,
  );
  return join(dir, 'dist');
}

function serve(root) {
  const types = { '.html': 'text/html', '.js': 'text/javascript' };
  const server = createServer((req, res) => {
    const path = join(root, decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
    if (!path.startsWith(root)) return res.writeHead(403).end();
    try {
      const body = readFileSync(path.endsWith('/') ? join(path, 'index.html') : path);
      res.writeHead(200, { 'content-type': types[extname(path) || '.html'] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

/** A DevTools client of one tab, just what this script needs */
async function devtools(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((done, fail) => {
    ws.onopen = done;
    ws.onerror = () => fail(new Error('could not connect to Chrome over the DevTools socket'));
  });
  let id = 0;
  const pending = new Map();
  /** What the page threw, for the error when it never gets ready */
  const errors = [];
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    const call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id);
    if (message.error) call.fail(new Error(message.error.message));
    else call.done(message.result);
  };
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      id += 1;
      pending.set(id, { done, fail });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  return { send, evaluate, errors, close: () => ws.close() };
}

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), 'claudio-pieces-'));
  const profile = join(scratch, 'profile');
  mkdirSync(profile);
  let chrome;
  let server;
  let tab;
  try {
    const dist = await buildPage(scratch);
    server = await serve(dist);
    const url = `http://127.0.0.1:${server.address().port}/`;
    chrome = spawn(
      findChrome(),
      ['--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=gl', '--no-sandbox', '--hide-scrollbars', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=800,600', 'about:blank'],
      { stdio: ['ignore', 'ignore', 'pipe'], detached: true },
    );
    const output = { text: '' };
    chrome.stderr.setEncoding('utf8');
    chrome.stderr.on('data', (chunk) => {
      if (output.text.length < 64_000) output.text += chunk;
    });
    chrome.on('error', () => {});
    const port = await waitForDebuggingPort(chrome, { profile, output });
    const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    if (!target) throw new Error('Chrome exposed no page');
    tab = await devtools(target.webSocketDebuggerUrl);
    await tab.send('Page.enable');
    await tab.send('Runtime.enable');
    await tab.send('Page.navigate', { url });
    for (const end = Date.now() + WAIT_MS; (await tab.evaluate('typeof window.renderPieces').catch(() => '')) !== 'function'; ) {
      if (Date.now() > end) throw new Error(`the page did not load the engine${tab.errors.length ? `: ${tab.errors.join('\n')}` : ''}`);
      await new Promise((done) => setTimeout(done, 100));
    }

    const written = [];
    let renderer = '';
    for (const theme of THEMES) {
      const pictures = PIECE_PICTURES.map((picture) => ({ ...picture, file: pictureFile(picture, theme) }));
      const result = await tab.evaluate(`window.renderPieces(${JSON.stringify(theme)}, ${JSON.stringify(pictures)}, ${SIZE}, ${QUALITY})`);
      if (SOFTWARE_GL.test(result.renderer)) throw new Error(`refusing a software renderer: ${result.renderer}`);
      renderer = result.renderer;
      mkdirSync(ASSETS, { recursive: true });
      for (const { file } of pictures) {
        const data = result.out[file];
        if (typeof data !== 'string' || !data.startsWith('data:image/webp;base64,')) throw new Error(`${file}: Chrome gave no WebP`);
        writeFileSync(join(ASSETS, file), Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'));
        written.push(file);
      }
    }
    // A picture no pose draws any more is removed, so the folder is exactly the set
    for (const file of readdirSync(ASSETS)) if (file.endsWith('.webp') && !written.includes(file)) unlinkSync(join(ASSETS, file));

    const tokens = canonicalPieceTokens(readFileSync(TOKENS, 'utf8'));
    const manifest = {
      engine: sha256(readFileSync(join(PIECES, 'engine.ts'), 'utf8')),
      tokens: { dark: sha256(tokens.dark), light: sha256(tokens.light) },
      pictures: written,
      size: SIZE,
      renderer,
    };
    writeFileSync(join(ASSETS, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    const bytes = written.reduce((sum, file) => sum + readFileSync(join(ASSETS, file)).length, 0);
    console.log(`${written.length} pictures, ${(bytes / 1024).toFixed(1)} KB, drawn on ${renderer}`);
  } finally {
    tab?.close();
    server?.close();
    if (chrome?.pid) killGroup(chrome.pid);
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
