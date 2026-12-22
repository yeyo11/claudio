// The step pieces' 3D path (docs/plans/chat-3d-steps.md §2, §3.4), under SwiftShader. Every other
// spec runs a Chrome with no GPU, where the pieces are pictures; this one starts a Chrome of its own
// with software GL (the driver's `gl: 'swiftshader'`) and forces the engine on with
// `claudio-chat-pieces=3d`, because the policy refuses software GL by itself.
//
// SwiftShader is slow (docs/reports/chat-steps-s0.md §4.1): the engine's first frame takes about 3 s
// and frames come at about 15 fps, so every wait here is on a condition with a generous limit, and
// nothing is read from a frame rate.
//
// It checks: the engine loads, one WebGL context exists in the document, the live piece animates, it
// stops under `subtle`, `off` and reduced motion, a lost context turns every piece back into its
// picture with nothing blank and no error, and the rebuilt engine takes over again.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../driver.mjs';

export const fakeCli = true;
export const timeout = 240_000;

const KEY = 'STEPS-3D';
const HOLD = 'e2e-steps-3d.hold';

/** Counts the WebGL contexts the page creates, and keeps them for the spec to lose on purpose */
const COUNT_CONTEXTS = `(() => {
  const native = HTMLCanvasElement.prototype.getContext;
  window.__contexts = [];
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const context = native.call(this, type, ...rest);
    if (context && (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl')) window.__contexts.push(context);
    return context;
  };
})();`;

const stats = (tab) => tab.eval(`return window.__claudioPieces ? { ...window.__claudioPieces } : null`);
const live = (tab) => tab.eval(`const p = document.querySelector('.transcript .step-piece[data-piece-state=live]'); return p ? { mode: p.dataset.pieceMode, animating: p.dataset.pieceAnimating ?? 'false', canvas: !!p.querySelector('canvas') } : null`);

export default async ({ page, api, check, dirs, fakeCli: fake }) => {
  const savedScripts = existsSync(fake.scripts) ? readFileSync(fake.scripts, 'utf8') : null;
  const hold = join(dirs.workspaceDir, HOLD);
  rmSync(hold, { force: true });
  writeFileSync(fake.scripts, JSON.stringify({ '@transcript': true, [KEY]: `run: until [ -e ${HOLD} ]; do sleep 0.1; done\nsay: Done.` }));
  let chatId = null;
  let browser = null;
  try {
    const created = await api.post('/chats', { prompt: `${KEY} keep a command running`, cwd: dirs.workspaceDir });
    check(created.status === 201, `the chat started (${created.status} ${JSON.stringify(created.body)})`);
    chatId = created.body.id;

    browser = await launch({ baseUrl: page.baseUrl, gl: 'swiftshader' });
    const tab = browser.page;
    await tab.onNewDocument(COUNT_CONTEXTS);
    await tab.goto('/', 800);
    await tab.eval(`localStorage.setItem('claudio-chat-pieces', '3d'); localStorage.removeItem('claudio-motion'); return true`);
    await tab.goto(`/chats/${chatId}`, 1200);
    await tab.waitFor(`return !!document.querySelector('.transcript .msg-step[data-step-state=live]')`, { label: 'the live step', timeout: 30_000 });

    // ---- the engine loads (about 3 s to its first frame on SwiftShader) and the piece swaps to its canvas ----
    await tab.waitFor(`return window.__claudioPieces?.mode === '3d' && window.__claudioPieces.starts >= 1`, { label: 'the 3D engine to start', timeout: 90_000 });
    await tab.waitFor(`return !!document.querySelector('.transcript .step-piece[data-piece-state=live] canvas')`, { label: 'the live piece to draw on a canvas', timeout: 30_000 });
    const first = await stats(tab);
    check(first.mode === '3d' && first.starts === 1 && first.startMs !== null, `the engine started once (${JSON.stringify(first)})`);
    check(await tab.eval(`return document.querySelector('.transcript .step-piece[data-piece-state=live]').getAttribute('aria-hidden') === 'true'`), 'the canvas piece is aria-hidden');
    const contexts = await tab.eval(`return window.__contexts.length`);
    check(contexts === 1, `one WebGL context in the document (${contexts})`);

    // ---- the live piece animates ----
    await tab.waitFor(`return document.querySelector('.transcript .step-piece[data-piece-state=live]')?.dataset.pieceAnimating === 'true'`, { label: 'the live piece to animate', timeout: 30_000 });
    const before = await stats(tab);
    await tab.waitFor(`return window.__claudioPieces.frames > ${before.frames + 2}`, { label: 'frames to come', timeout: 30_000 });
    check((await stats(tab)).animating >= 1, 'the loop counts the moving piece');

    // ---- it stops under subtle, off and reduced motion, and starts again at full ----
    // The level is stamped on <html>, which the loop reads on every frame; reduced motion is the
    // browser's own emulation, which lib/motion turns into `off`
    const stopped = async (why) => {
      await tab.waitFor(`return document.querySelector('.transcript .step-piece[data-piece-state=live]')?.dataset.pieceAnimating !== 'true' && window.__claudioPieces.animating === 0`, { label: `the piece to stop ${why}`, timeout: 30_000 });
      const at = (await stats(tab)).frames;
      // Nothing is drawn while it stays still: a short look, since an absence has no event to wait for
      await tab.sleep(700);
      const after = await stats(tab);
      check(after.frames === at, `${why}: no frame is drawn (${at} then ${after.frames})`);
      const pieceNow = await live(tab);
      check(pieceNow?.canvas === true, `${why}: the piece still shows its lit pose on the canvas`);
    };
    for (const level of ['subtle', 'off']) {
      await tab.eval(`document.documentElement.dataset.motion = ${JSON.stringify(level)}; return true`);
      await stopped(`at ${level}`);
      await tab.eval(`document.documentElement.dataset.motion = 'full'; return true`);
      await tab.waitFor(`return document.querySelector('.transcript .step-piece[data-piece-state=live]')?.dataset.pieceAnimating === 'true'`, { label: `the piece to move again after ${level}`, timeout: 30_000 });
    }
    await tab.reduceMotion(true);
    await tab.eval(`document.documentElement.dataset.motion = 'off'; return true`);
    await stopped('under reduced motion');
    await tab.reduceMotion(false);
    await tab.eval(`document.documentElement.dataset.motion = 'full'; return true`);
    await tab.waitFor(`return document.querySelector('.transcript .step-piece[data-piece-state=live]')?.dataset.pieceAnimating === 'true'`, { label: 'the piece to move at full again', timeout: 30_000 });

    // ---- a lost context turns every piece into its picture: nothing blank, no error ----
    tab.takeErrors();
    await tab.eval(`window.__lose = window.__contexts[0].getExtension('WEBGL_lose_context'); window.__lose.loseContext(); return true`);
    await tab.waitFor(`const ps = [...document.querySelectorAll('.transcript .step-piece')]; return ps.length > 0 && ps.every((p) => p.dataset.pieceMode === 'static' && !p.querySelector('canvas'))`, { label: 'every piece to fall back to its picture', timeout: 30_000 });
    await tab.waitFor(`return [...document.querySelectorAll('.transcript .step-piece img')].every((i) => i.complete && i.naturalWidth > 0)`, { label: 'the pictures to load', timeout: 30_000 });
    const lost = await tab.eval(`const ps = [...document.querySelectorAll('.transcript .step-piece')]; return { n: ps.length, blank: ps.filter((p) => !p.querySelector('img')?.naturalWidth).length, losses: window.__claudioPieces.losses }`);
    check(lost.n > 0 && lost.blank === 0, `no piece is blank after the loss (${JSON.stringify(lost)})`);
    check(lost.losses === 1, `the loss is counted (${lost.losses})`);
    check(tab.takeErrors().length === 0, 'losing the context raises no error');

    // ---- the GPU comes back: the engine is rebuilt and the pieces return to 3D ----
    await tab.eval(`window.__lose.restoreContext(); return true`);
    await tab.waitFor(`return window.__claudioPieces.mode === '3d' && window.__claudioPieces.starts >= 2 && !!document.querySelector('.transcript .step-piece[data-piece-state=live] canvas')`, { label: 'the rebuilt engine to take over', timeout: 90_000 });

    // ---- the step ends: its piece stops, and an idle page renders nothing ----
    writeFileSync(hold, '');
    await tab.waitFor(`return !document.querySelector('.transcript .step-piece[data-piece-state=live]') && !document.querySelector('.step-piece[data-piece-animating=true]')`, { label: 'the finished step to leave its live pose', timeout: 60_000 });
    await tab.waitFor(`return window.__claudioPieces.animating === 0`, { label: 'the loop to idle', timeout: 30_000 });
    const idle = await stats(tab);
    await tab.sleep(700);
    const later = await stats(tab);
    check(later.renders === idle.renders && later.frames === idle.frames, `an idle page draws nothing (${idle.renders}/${idle.frames} then ${later.renders}/${later.frames})`);
    const errors = tab.takeErrors();
    check(errors.length === 0, `no console error in the 3D page: ${errors.join(' | ')}`);
  } finally {
    writeFileSync(hold, '');
    browser?.close();
    if (chatId) {
      await api.post(`/chats/${chatId}/stop`).catch(() => {});
      await api.del(`/chats/${chatId}`).catch(() => {});
    }
    rmSync(hold, { force: true });
    writeFileSync(fake.scripts, savedScripts ?? '{}');
  }
};
