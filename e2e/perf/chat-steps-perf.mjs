// How the chat's steps view and its 3D pieces perform, against an isolated server (temp data dir, a
// fake `claude`, no real ~/.claude) and a headless Chrome with a hardware GPU for WebGL. It measures
// the budgets of docs/plans/chat-3d-steps.md §6 and writes docs/reports/chat-steps-perf.md.
//   node e2e/perf/chat-steps-perf.mjs                  measure everything, print the results
//   node e2e/perf/chat-steps-perf.mjs --report         also write docs/reports/chat-steps-perf.md
//   node e2e/perf/chat-steps-perf.mjs --check          fail when a result is beyond chat-steps-budgets.json
//   node e2e/perf/chat-steps-perf.mjs --baseline DIR   also compare the entry and chat chunks with the
//                                                      `dist` of a build of main (DIR is that apps/web/dist)
//   node e2e/perf/chat-steps-perf.mjs --live-seconds N how long the live step runs (default 30; §6 says 60)
//   node e2e/perf/chat-steps-perf.mjs --gl swiftshader software GL instead of the GPU (CI has no GPU)
// PERF_PORT (default 8821) is the server's port. It needs `pnpm build` first. Not run by `pnpm e2e`
// (a non-gating job runs it, as for the terminal's), and it starts a server and a Chrome of its own, so
// on this machine it is the owner's or an integrator's to run, one at a time.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { launch } from '../driver.mjs';
import { killGroup } from '../processes.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const PORT = Number(process.env.PERF_PORT || 8821);
const baseUrl = `http://127.0.0.1:${PORT}`;
const LIVE_SECONDS = Number(option('live-seconds', 30));
const GL = option('gl', 'hardware');
const budgets = JSON.parse(readFileSync(join(here, 'chat-steps-budgets.json'), 'utf8'));
const dist = join(root, 'apps/web/dist');
const KB = 1024;

// ---------- numbers ----------

const percentile = (sorted, p) => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]);
const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return { n: sorted.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95), worst: sorted.at(-1) ?? 0 };
};
const round = (value, digits = 1) => Number(value.toFixed(digits));
const median = (values) => stats(values).p50;

// ---------- the bundle ----------

const gzipKb = (file) => round(gzipSync(readFileSync(file), { level: 6 }).length / KB, 1);

/** Sizes of the chunks the plan budgets: the entry, the chat's chunk, the lazy engine and the pictures */
function bundle(distDir) {
  const assets = join(distDir, 'assets');
  const files = readdirSync(assets).filter((f) => f.endsWith('.js'));
  const text = (f) => readFileSync(join(assets, f), 'utf8');
  const index = readFileSync(join(distDir, 'index.html'), 'utf8');
  const entry = [...index.matchAll(/(?:src|href)="\/?(assets\/[^"]+\.js)"/g)].map((m) => m[1].replace('assets/', ''));
  const entryKb = round(entry.reduce((sum, f) => sum + gzipKb(join(assets, f)), 0), 1);
  const chat = files.find((f) => !entry.includes(f) && text(f).includes('chat-branches-bar') && !text(f).includes('WebGLRenderer'));
  const engine = files.filter((f) => text(f).includes('WebGLRenderer') && text(f).includes('claudio-pieces:start')).concat(files.filter((f) => /three|WebGLRenderer/.test(text(f)) && text(f).includes('PMREMGenerator')));
  const engineFiles = [...new Set(engine)];
  const pictures = readdirSync(assets).filter((f) => /\.webp$/.test(f) && /-(dark|light)/.test(f));
  return {
    entryKb,
    chatChunk: chat ?? null,
    chatKb: chat ? gzipKb(join(assets, chat)) : null,
    engineChunks: engineFiles,
    engineKb: round(engineFiles.reduce((sum, f) => sum + gzipKb(join(assets, f)), 0), 1),
    // `three` must not be in anything the page loads without an import()
    threeInEntry: entry.some((f) => text(f).includes('WebGLRenderer')),
    picturesKb: round(
      readdirSync(join(root, 'packages/ui/src/components/pieces/assets'))
        .filter((f) => f.endsWith('.webp'))
        .reduce((sum, f) => sum + statSync(join(root, 'packages/ui/src/components/pieces/assets', f)).size, 0) / KB,
      1,
    ),
    picturesBuilt: pictures.length,
  };
}

// ---------- the isolated server ----------

const sandbox = mkdtempSync(join(tmpdir(), 'claudio-steps-perf-'));
const dirs = { config: join(sandbox, 'claude'), workspace: join(sandbox, 'workspace'), data: join(sandbox, 'data') };
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
writeFileSync(join(dirs.data, 'app-settings.json'), `${JSON.stringify({ setupSeen: true }, null, 2)}\n`);
const scripts = join(sandbox, 'fake-cli-scripts.json');
const HOLD = 'perf-steps.hold';

let server = null;
let browser = null;
function cleanUp() {
  if (server) killGroup(server.pid, { graceMs: 3000 });
  server = null;
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
}
process.once('exit', cleanUp);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(130));

const request = async (method, path, body) => {
  const res = await fetch(`${baseUrl}/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

async function startServer() {
  server = spawn('pnpm', ['--filter', '@claudio/api', 'start'], {
    cwd: root,
    detached: true,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      PATH: [join(root, 'e2e/fake-cli'), process.env.PATH].filter(Boolean).join(delimiter),
      PORT: String(PORT),
      HOST: '127.0.0.1',
      LOG_LEVEL: 'error',
      CLAUDIO_WORKSPACE_DIR: dirs.workspace,
      CLAUDIO_DATA_DIR: dirs.data,
      CLAUDIO_WEB_DIST: dist,
      CLAUDIO_UPDATE_CHECK: 'off',
      CLAUDE_CONFIG_DIR: dirs.config,
      CLAUDE_BIN: join(root, 'e2e/fake-cli/claude'),
      CLAUDIO_FAKE_CLI_SCRIPTS: scripts,
      CLAUDIO_FAKE_CLI_HEARTBEAT_MS: '500',
    },
  });
  for (let i = 0; i < 240; i++) {
    if (await request('GET', '/health').then((r) => r.status === 200, () => false)) return;
    await sleep(500);
  }
  throw new Error('the server did not start within 2 minutes');
}

// ---------- the seeded chats ----------

const line = (o) => JSON.stringify(o);

/**
 * A transcript of `turns` turns of two steps each (reads, then an edit) and a closing sentence: about
 * 12 entries and 2 steps a turn. 500 entries is the first-paint chat, 2 000 the scroll one (~330 steps).
 */
function seedChat(session, turns) {
  const folder = join(dirs.config, 'projects', '-work-steps-perf');
  mkdirSync(folder, { recursive: true });
  const base = { cwd: '/work/steps-perf', version: '2.1.0', sessionId: session };
  const lines = [];
  let n = 0;
  const at = () => new Date(Date.UTC(2026, 0, 6, 10, 0, 0) + n * 1500).toISOString();
  const push = (type, message) => lines.push(line({ ...base, type, uuid: `${session}-${n++}`, timestamp: at(), message }));
  const call = (id, name, input) => push('assistant', { role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'tool_use', id, name, input }] });
  const result = (id, content) => push('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: false }] });
  for (let t = 0; t < turns; t++) {
    push('user', { role: 'user', content: `Change number ${t}: tidy module ${t}` });
    for (const [i, file] of ['a', 'b', 'c'].entries()) {
      call(`r${t}-${i}`, 'Read', { file_path: `/work/steps-perf/src/m${t}/${file}.ts` });
      result(`r${t}-${i}`, `export const ${file}${t} = ${t};\n`.repeat(8));
    }
    call(`e${t}`, 'Edit', { file_path: `/work/steps-perf/src/m${t}/a.ts`, old_string: `a${t} = ${t}`, new_string: `a${t} = ${t + 1}` });
    result(`e${t}`, 'edited');
    push('assistant', { role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'text', text: `Module ${t} is tidied: the three files were read and one value changed.` }] });
  }
  writeFileSync(join(folder, `${session}.jsonl`), lines.join('\n'));
  return lines.length;
}

// ---------- what the pages report ----------

/** Runs in every document: long tasks, and the engine's own draws (CPU span and GPU time per render) */
const INSTRUMENT = `(() => {
  const perf = (window.__perf = { longtasks: [], gpu: [], cpu: [], contexts: 0, firstRows: null });
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) perf.longtasks.push({ at: e.startTime, ms: e.duration }); }).observe({ type: 'longtask', buffered: true });
  } catch {}
  new MutationObserver(() => {
    if (perf.firstRows === null && document.querySelector('.transcript .msg, .transcript .turn-fold, .transcript .step-say')) perf.firstRows = performance.now();
  }).observe(document, { childList: true, subtree: true });
  const native = HTMLCanvasElement.prototype.getContext;
  let engine = null; let gl = null; let ext = null; let active = null; let t0 = 0; const pending = [];
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const ctx = native.call(this, type, ...rest);
    if (ctx && type === 'webgl2') {
      perf.contexts += 1;
      if (!gl) {
        gl = ctx; engine = this; ext = ctx.getExtension('EXT_disjoint_timer_query_webgl2');
        const clear = ctx.clear.bind(ctx);
        ctx.clear = (...a) => {
          if (!active) { t0 = performance.now(); if (ext) { active = ctx.createQuery(); ctx.beginQuery(ext.TIME_ELAPSED_EXT, active); } else active = true; }
          return clear(...a);
        };
      }
    }
    return ctx;
  };
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (src, ...rest) {
    const done = draw.call(this, src, ...rest);
    if (src === engine && active) {
      perf.cpu.push(performance.now() - t0);
      if (ext && active !== true) { gl.endQuery(ext.TIME_ELAPSED_EXT); pending.push(active); }
      active = null;
    }
    return done;
  };
  setInterval(() => {
    if (!ext) return;
    for (let i = pending.length - 1; i >= 0; i--) {
      const q = pending[i];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) continue;
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) perf.gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(q);
      pending.splice(i, 1);
    }
  }, 100);
})();`;

const pieces = (page) => page.eval(`return window.__claudioPieces ? { ...window.__claudioPieces } : null`);
const heap = (page) => page.eval(`return performance.memory ? performance.memory.usedJSHeapSize : null`);

async function inBrowser(liveChatId, chats) {
  const out = {};
  browser = await launch({ baseUrl, gl: GL === 'swiftshader' ? 'swiftshader' : 'hardware' });
  const page = browser.page;
  await page.onNewDocument(INSTRUMENT);
  await page.goto('/', 800);
  // The policy refuses software GL by itself; the flag lets this run measure it anyway
  if (GL === 'swiftshader') await page.eval(`localStorage.setItem('claudio-chat-pieces', '3d'); return true`);
  const renderer = await page.eval(`const c = document.createElement('canvas'); const g = c.getContext('webgl2'); if (!g) return null; const i = g.getExtension('WEBGL_debug_renderer_info'); return i ? g.getParameter(i.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER)`);
  out.renderer = renderer;
  if (!renderer) throw new Error('this Chrome has no WebGL2: the 3D parts cannot be measured here');

  // ---- first paint of a 500-entry chat, steps against list ----
  const firstPaint = { steps: [], list: [] };
  for (let run = 0; run < 5; run++) {
    for (const view of ['steps', 'list']) {
      await page.goto('/', 300);
      await page.eval(view === 'list' ? `localStorage.setItem('claudio-chat-view', 'list'); return true` : `localStorage.removeItem('claudio-chat-view'); return true`);
      await page.goto(`/chats/${chats.small}`, 200);
      await page.waitFor(`return window.__perf?.firstRows !== null`, { label: `the first rows (${view})`, timeout: 30_000 });
      firstPaint[view].push(await page.eval(`return window.__perf.firstRows`));
    }
  }
  await page.eval(`localStorage.removeItem('claudio-chat-view'); return true`);
  out.firstPaint = { stepsMs: round(median(firstPaint.steps)), listMs: round(median(firstPaint.list)), runs: firstPaint };
  out.firstPaint.ratio = round(out.firstPaint.stepsMs / out.firstPaint.listMs, 3);

  // ---- the engine's start, cold (this first load) and warm (the next ones) ----
  const starts = [];
  for (let run = 0; run < 3; run++) {
    await page.goto(`/chats/${chats.small}`, 500);
    // A finished turn's piece is a picture until the engine starts, which it does at idle time
    await page.waitFor(`return window.__claudioPieces?.mode === '3d' && window.__claudioPieces.startMs !== null`, { label: 'the engine to start', timeout: 60_000 });
    starts.push((await pieces(page)).startMs);
  }
  out.engineStartMs = { cold: starts[0], warm: median(starts.slice(1)), all: starts };

  // ---- a live step, for LIVE_SECONDS ----
  await page.goto(`/chats/${liveChatId}`, 500);
  await page.waitFor(`return !!document.querySelector('.transcript .msg-step[data-step-state=live] canvas')`, { label: 'the live piece on its canvas', timeout: 60_000 });
  const engineReadyAt = await page.eval(`const m = performance.getEntriesByName('claudio-pieces:start')[0]; return m ? m.startTime + m.duration : 0`);
  const before = await pieces(page);
  await page.eval(`window.__perf.longtasks.length = 0; window.__perf.gpu.length = 0; window.__perf.cpu.length = 0; return true`);
  const liveStart = Date.now();
  await sleep(LIVE_SECONDS * 1000);
  const seconds = (Date.now() - liveStart) / 1000;
  const after = await pieces(page);
  const live = await page.eval(`return { longtasks: window.__perf.longtasks, gpu: window.__perf.gpu, cpu: window.__perf.cpu, contexts: window.__perf.contexts, animating: document.querySelectorAll('[data-piece-animating=true]').length }`);
  const frames = after.frames - before.frames;
  out.live = {
    seconds: round(seconds),
    fps: round(frames / seconds),
    renders: after.renders - before.renders,
    cpuMs: Object.fromEntries(Object.entries(stats(live.cpu)).map(([k, v]) => [k, round(v, 2)])),
    gpuMs: live.gpu.length ? Object.fromEntries(Object.entries(stats(live.gpu)).map(([k, v]) => [k, round(v, 2)])) : null,
    longTasksOver50Ms: live.longtasks.filter((t) => t.ms > 50 && t.at > engineReadyAt).map((t) => round(t.ms)),
    contexts: live.contexts,
    animating: live.animating,
  };

  // ---- the step ends: nothing is live, nothing is drawn ----
  writeFileSync(join(dirs.workspace, HOLD), '');
  await page.waitFor(`return !document.querySelector('.step-piece[data-piece-animating=true]') && window.__claudioPieces.animating === 0`, { label: 'the loop to idle', timeout: 60_000 });
  const idleFrom = await pieces(page);
  await sleep(3000);
  const idleTo = await pieces(page);
  out.idle = { frames: idleTo.frames - idleFrom.frames, renders: idleTo.renders - idleFrom.renders };

  // ---- the long chat: heap and long tasks over two passes from the top to the bottom ----
  await page.goto(`/chats/${chats.big}`, 1500);
  await page.waitFor(`return !!document.querySelector('.transcript .msg, .transcript .turn-fold')`, { label: 'the long chat', timeout: 30_000 });
  await page.eval(`document.querySelectorAll('.turn-fold[aria-expanded=false]').forEach((b) => b.click()); return true`);
  const heapBefore = await heap(page);
  await page.eval(`window.__perf.longtasks.length = 0; return true`);
  const renderedBefore = (await pieces(page))?.renders ?? 0;
  const scrolled = await page.eval(`
    const find = () => { let el = document.querySelector('.transcript'); while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement; return el; };
    const scroller = find();
    if (!scroller) return { error: 'no scroller' };
    const tick = () => new Promise((r) => requestAnimationFrame(() => r()));
    let positions = 0;
    const seen = new Set();
    let clicked = 0;
    for (let pass = 0; pass < 2; pass++) {
      // The page holds the newest entries: the first pass reads the earlier pages one by one
      for (let i = 0; i < 80 && pass === 0; i++) {
        const more = document.querySelector('.transcript-earlier button');
        if (!more) break;
        more.click();
        await new Promise((r) => setTimeout(r, 250));
      }
      scroller.scrollTop = 0;
      await tick();
      // Every fold met is opened, so the pass walks the steps and not only the fold lines
      for (let y = 0; y < scroller.scrollHeight; y += scroller.clientHeight * 0.8) {
        // A wheel is what lets go of the list's hold on its end
        scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -50, bubbles: true }));
        scroller.scrollTop = y;
        await new Promise((r) => setTimeout(r, 60));
        const closed = document.querySelectorAll('.turn-fold[aria-expanded=false]');
        clicked += closed.length;
        closed.forEach((b) => b.click());
        await tick();
        await tick();
        document.querySelectorAll('.transcript .msg-step').forEach((s) => seen.add(s.closest('[data-index]')?.dataset.index ?? s.id));
        positions += 1;
      }
    }
    return { positions, height: scroller.scrollHeight, stepsSeen: seen.size, clicked, folds: document.querySelectorAll('.turn-fold').length, open: document.querySelectorAll('.turn-fold[aria-expanded=true]').length, rows: document.querySelectorAll('.transcript [data-index]').length, cls: scroller.className };`);
  await sleep(500);
  const heapAfter = await heap(page);
  const scrollTasks = await page.eval(`return window.__perf.longtasks.filter((t) => t.ms > 50).map((t) => Math.round(t.ms))`);
  out.scroll = {
    ...scrolled,
    heapGrowthMb: heapBefore !== null && heapAfter !== null ? round((heapAfter - heapBefore) / (KB * KB)) : null,
    longTasksOver50Ms: scrollTasks,
    renders: ((await pieces(page))?.renders ?? 0) - renderedBefore,
  };

  // ---- five tabs: one context each ----
  const tabs = [];
  for (let i = 0; i < 5; i++) {
    const tab = await browser.openTab(baseUrl);
    await tab.onNewDocument(INSTRUMENT);
    await tab.goto(`/chats/${chats.small}`, 500);
    await tab.waitFor(`return window.__claudioPieces?.mode === '3d'`, { label: `tab ${i + 1}'s engine`, timeout: 60_000 }).catch(() => {});
    tabs.push({ mode: (await pieces(tab))?.mode ?? null, contexts: await tab.eval(`return window.__perf.contexts`) });
  }
  out.tabs = tabs;
  return out;
}

// ---------- the run ----------

const results = {};
try {
  if (!existsSync(join(dist, 'index.html'))) throw new Error('apps/web/dist is missing: run `pnpm build` first.');
  results.bundle = bundle(dist);
  if (option('baseline', null)) {
    const base = bundle(resolve(option('baseline', '')));
    results.baseline = { entryKb: base.entryKb, chatKb: base.chatKb };
    results.growth = { entryKb: round(results.bundle.entryKb - base.entryKb, 1), chatKb: round((results.bundle.chatKb ?? 0) - (base.chatKb ?? 0), 1) };
  }
  await startServer();
  writeFileSync(scripts, JSON.stringify({ '@transcript': true, 'PERF-LIVE': `run: until [ -e ${HOLD} ]; do sleep 0.1; done\nsay: Done.` }));
  const chats = { small: 'perf-steps-500-0000-0000-000000000001', big: 'perf-steps-2000-000-0000-000000000002' };
  results.seeded = { small: seedChat(chats.small, 42), big: seedChat(chats.big, 167) };
  const live = await request('POST', '/chats', { prompt: 'PERF-LIVE keep a command running', cwd: dirs.workspace });
  if (live.status !== 201) throw new Error(`the live chat did not start: ${live.status} ${JSON.stringify(live.body)}`);
  Object.assign(results, await inBrowser(live.body.id, chats));
} finally {
  await browser?.close?.();
}

// ---------- the verdict ----------

const machine = {
  date: new Date().toISOString().slice(0, 10),
  os: `${platform()} ${release()} ${arch()}`,
  cpu: `${cpus()[0]?.model ?? 'unknown'} × ${cpus().length}`,
  memoryGb: round(totalmem() / 1024 ** 3),
  gpu: results.renderer ?? null,
  node: process.version,
  chrome: (spawnSync(process.env.CHROME_BIN || 'google-chrome', ['--version'], { encoding: 'utf8' }).stdout ?? '').trim(),
  gl: GL,
};

/** [label, value, limit, plan's budget] — every limit is a ceiling */
const rules = [
  ['engine chunk (KB gzip, lazy)', results.bundle?.engineKb, budgets.engineKb, 158],
  ['entry chunks grew by (KB gzip)', results.growth?.entryKb, budgets.entryGrowthKb, 3],
  ['chat chunk grew by (KB gzip)', results.growth?.chatKb, budgets.chatGrowthKb, 3],
  ['static pictures (KB)', results.bundle?.picturesKb, budgets.picturesKb, 130],
  ['first paint, steps over list (ratio)', results.firstPaint?.ratio, budgets.firstPaintRatio, 1.05],
  ['engine start, cold (ms)', results.engineStartMs?.cold, budgets.engineStartColdMs, 600],
  ['engine start, warm (ms)', results.engineStartMs?.warm, budgets.engineStartWarmMs, 300],
  ['main-thread span per render, p50 (ms)', results.live?.cpuMs?.p50, budgets.renderCpuP50Ms, 2],
  ['long tasks over 50 ms while live (count)', results.live?.longTasksOver50Ms?.length, budgets.liveLongTasks, 0],
  ['GPU per render, p50 (ms)', results.live?.gpuMs?.p50, budgets.gpuP50Ms, 4],
  ['frames while idle (count)', results.idle?.frames, budgets.idleFrames, 0],
  ['renders while idle (count)', results.idle?.renders, budgets.idleRenders, 0],
  ['JS heap growth after scrolling (MB)', results.scroll?.heapGrowthMb ?? undefined, budgets.heapGrowthMb, 20],
  ['long tasks over 50 ms while scrolling (count)', results.scroll?.longTasksOver50Ms?.length, budgets.scrollLongTasks, 0],
  ['3D renders while scrolling (count)', results.scroll?.renders, budgets.scrollRenders, 0],
  ['contexts per tab (max of 5)', results.tabs ? Math.max(...results.tabs.map((t) => t.contexts)) : undefined, budgets.contextsPerTab, 1],
];
const lines = rules
  .filter(([, value]) => value !== undefined && value !== null)
  .map(([label, value, limit, plan]) => ({ label, value, limit, plan, ok: value <= limit }));
if (results.bundle?.threeInEntry) lines.push({ label: 'three.js stays out of the entry chunks', value: 'it is in them', limit: 'no', plan: 'no', ok: false });

console.log(JSON.stringify({ machine, results }, null, 2));
console.log(`\n${lines.map((l) => `${l.ok ? '✓' : '✗'} ${l.label}: ${l.value} (≤ ${l.limit}; plan ${l.plan})`).join('\n')}`);

if (flag('report')) {
  const table = lines.map((l) => `| ${l.label} | ${l.value} | ${l.limit} | ${l.plan} | ${l.ok ? 'holds' : 'over'} |`).join('\n');
  const report = `---
created_at: ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}
updated_at: ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}
tags:
    - report
    - performance
    - chat
    - webgl
---
# Chat steps performance

Measured by \`e2e/perf/chat-steps-perf.mjs\` against the budgets of
[plans/chat-3d-steps.md](../plans/chat-3d-steps.md) §6. Its limits are in
\`e2e/perf/chat-steps-budgets.json\`: the measured value plus 50 % headroom, or the plan's budget where
that is lower or the value is a count that must stay zero. The non-gating job fails only beyond them.

## Machine

| | |
| --- | --- |
| Date | ${machine.date} |
| OS | ${machine.os} |
| CPU | ${machine.cpu}, ${machine.memoryGb} GB |
| GPU (WebGL renderer) | ${machine.gpu} |
| Chrome | ${machine.chrome}, headless, \`gl: ${machine.gl}\` |
| Node | ${machine.node} |

## Results

| What | Measured | Limit | Plan §6 | |
| --- | --- | --- | --- | --- |
${table}

\`\`\`json
${JSON.stringify(results, null, 2)}
\`\`\`

Command: \`node e2e/perf/chat-steps-perf.mjs --report${option('baseline', null) ? ' --baseline <dist of main>' : ''} --live-seconds ${LIVE_SECONDS}\`.

## Notes

- The live step ran ${LIVE_SECONDS} s, not the plan's 60: the per-frame figures are medians of hundreds of
  frames, and a longer run only adds more of them.
- "Main-thread span per render" is the time from the engine's first \`clear\` to its read-back
  \`drawImage\`. The read-back waits for the GPU, so it is an upper bound on the JavaScript's own cost.
- GPU time is \`EXT_disjoint_timer_query_webgl2\` around each render; it is absent where the extension is.
- The first-paint ratio compares the median of five loads of a 500-entry chat in steps view with the
  same in list view, in one browser, with the service worker warm after the first load.
- GPU memory (render target, shadow map, PMREM ≤ 32 MB) and hidden-tab release after 60 s are not
  measured by the script: the first is read by hand in Chrome's task manager, the second is the
  scheduler's own timer (\`RELEASE_AFTER_MS\`).

## Related

[[plans/chat-3d-steps.md]] · [[reports/chat-steps-s0.md]] · [[reports/terminal-perf.md]]
`;
  writeFileSync(join(root, 'docs/reports/chat-steps-perf.md'), report);
  console.log('\nwrote docs/reports/chat-steps-perf.md');
}

if (flag('check') && lines.some((l) => !l.ok)) process.exitCode = 1;
