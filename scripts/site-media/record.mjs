// Records the public site's feature clips: `pnpm build && pnpm media:site`.
//
// For each locale (the app takes the language the person picked, stored where its own language
// menu stores it), it boots an ISOLATED wrapper the way scripts/record-media.mjs does: temporary
// config, workspace and data directories, the built UI, the fake `claude` of e2e/fake-cli, the fake
// mesh daemons of packages/core/test/fixtures, and an invented world (Maya of Northwind Labs, her
// repositories harbor-api, lumen-web and atlas-docs, her teammates). One headless Chrome is driven
// through e2e/driver.mjs in the dark theme, and every clip is a run of timed screenshots, encoded by
// ffmpeg into apps/site/public/media/<locale>/<theme>.{webm,mp4,webp}. The manifest the site reads,
// apps/site/src/media/manifest.json, is rewritten for the clips recorded; the hero's posters,
// apps/site/public/media/hero-poster-{dark,light}.webp, are composed from the recordings' posters.
//
//   pnpm media:site                      every theme, in English and Spanish
//   pnpm media:site chats phone          only those themes (ids in scripts/site-media/themes.mjs)
//   pnpm media:site --locale es chats    only one language
//   pnpm media:site --hero               only the hero posters, from posters already recorded
//   MEDIA_KEEP=1                         keeps the sandboxes and the frames for inspection
//   MEDIA_TIMEOUT=<ms>                   the run limit (default 45 minutes)
//
// The wrappers and Chrome are killed by the PIDs this script started (each the leader of its own
// process group) on every way out: the end, a failure, the run limit, a signal, an uncaught error.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { launch } from '../../e2e/driver.mjs';
import { encodeClip, extractCheckFrames, pngToWebp, requireFfmpeg } from './encode.mjs';
import { clipEntry, mergeManifest, readManifest, writeManifest } from './manifest.mjs';
import { SCENES } from './scenes.mjs';
import { LOCALES, selectThemes } from './themes.mjs';
import { bootWorld } from './worlds.mjs';
import { cleanUp, cleanup, makeSandbox, root } from './world.mjs';

const OUT = join(root, 'apps/site/public/media');
const MANIFEST = join(root, 'apps/site/src/media/manifest.json');
const RUN_LIMIT_MS = Number(process.env.MEDIA_TIMEOUT ?? 45 * 60_000);
/** The longest a frame stays up: a capture that stalled under load is not how the app moved */
const MAX_FRAME_MS = 400;
const HERO = { width: 1600, height: 1000 };
/** Three frames of every clip, kept after the run for a person to look at before committing */
const CHECK_DIR = join(process.env.MEDIA_TMP ?? '/tmp', 'claudio-site-media-check');

// Chrome refuses a profile whose singleton socket path is longer than a Unix socket's, which a
// TMPDIR deep under a home directory makes; its profile then goes under /tmp
if (tmpdir().length > 40 && existsSync('/tmp')) process.env.TMPDIR = '/tmp';

const argv = process.argv.slice(2);
const flag = (name) => {
  const at = argv.indexOf(`--${name}`);
  if (at < 0) return null;
  const value = argv[at + 1];
  argv.splice(at, value && !value.startsWith('--') ? 2 : 1);
  return value ?? true;
};
const onlyLocale = flag('locale');
const heroOnly = flag('hero') !== null;
const locales = onlyLocale ? [onlyLocale] : [...LOCALES];
if (!locales.every((l) => LOCALES.includes(l))) {
  console.error(`--locale takes one of ${LOCALES.join(', ')}`);
  process.exit(2);
}

// ---------- every way out ----------

let browser = null;
process.on('exit', () => {
  browser?.close();
  cleanUp();
});
const stop = (code, message) => {
  console.error(`\n${message}`);
  process.exit(code);
};
for (const [signal, number] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]]) process.on(signal, () => stop(128 + number, `${signal}: stopping the recorder`));
process.on('uncaughtException', (error) => stop(1, `the recorder crashed: ${error?.stack ?? error}`));
process.on('unhandledRejection', (error) => stop(1, `the recorder crashed on an unhandled rejection: ${error?.stack ?? error}`));
setTimeout(() => stop(1, `the recorder took longer than ${RUN_LIMIT_MS / 1000}s: stopping it (set MEDIA_TIMEOUT to allow longer, or record fewer themes)`), RUN_LIMIT_MS).unref();

// ---------- a take: timed screenshots ----------

/**
 * What of this machine must never be in frame: its user, its host and its home directory, which an
 * error message or a path can carry into a page. Every frame's text is checked before it is taken.
 */
const REAL = [userInfo().username, hostname(), homedir()].filter((s) => s && s.length >= 3);
/** The project's own public names, which the app prints as they are: the harness engine's package and the repository */
const PUBLIC = [/@yeyo11\/harnessed/g, /github\.com\/yeyo11\//g];
async function refuseRealData(page) {
  const text = PUBLIC.reduce((t, re) => t.replace(re, ''), await page.eval('return document.body?.innerText ?? ""').catch(() => ''));
  // An address that is not the invented world's reads as a real one: only example.com is in frame
  const address = [...text.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi)].map((m) => m[0]).find((a) => !/@(?:[\w-]+\.)*example\.com$/i.test(a));
  if (address) {
    throw new Error(`the page shows the address "${address}": every address in frame is on example.com, so the frame is not taken`);
  }
  const found = REAL.find((s) => text.includes(s));
  if (!found) return;
  const at = text.indexOf(found);
  throw new Error(`the page shows "${found}" (…${text.slice(Math.max(0, at - 60), at + 60).replace(/\s+/g, ' ')}…), which is this machine's, not the invented world's: the frame is not taken`);
}

/**
 * Frames of one clip. Each frame stays up for as long as the next one took to arrive, so the clip
 * plays at the speed the app really moved; nothing is drawn into a frame, it is the page as Chrome
 * renders it.
 */
function newTake(page, shotsDir, name) {
  mkdirSync(join(shotsDir, name), { recursive: true });
  const frames = [];
  const take = {
    frames,
    async frame() {
      await refuseRealData(page);
      const shot = `${name}/${String(frames.length).padStart(4, '0')}`;
      await page.shot(shot);
      const now = Date.now();
      const previous = frames.at(-1);
      if (previous) previous.ms = Math.min(now - previous.at, MAX_FRAME_MS);
      frames.push({ file: join(shotsDir, `${shot}.png`), at: now, ms: 120 });
    },
    /** Films for `ms`, or until `done()` answers true */
    async watch(ms, done) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        await take.frame();
        if (done && (await done().catch(() => false))) return true;
      }
      return false;
    },
    /** Films until `done()` answers true; fails after `timeout` */
    async until(done, label, timeout = 30_000) {
      if (!(await take.watch(timeout, done))) throw new Error(`timed out filming: ${label}`);
    },
  };
  return take;
}

// ---------- the hero posters ----------

/**
 * The 1600×1000 picture the home shows where the 3D scene cannot run: the app's windows, as the
 * recordings' posters, standing on a night pool the way the scene stands them, drawn by Chrome from
 * the design tokens in each theme.
 */
async function heroPosters(page, shotsDir) {
  const poster = (id) => join(OUT, 'en', `${id}.webp`);
  const needed = ['chats', 'orchestrations', 'changes', 'phone'];
  const missing = needed.filter((id) => !existsSync(poster(id)));
  if (missing.length) {
    console.log(`  hero posters skipped: no poster yet for ${missing.join(', ')}`);
    return;
  }
  const dataUrl = (file, type) => `data:${type};base64,${readFileSync(file).toString('base64')}`;
  const geist = join(root, 'apps/site/node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2');
  const tokens = readFileSync(join(root, 'packages/ui/src/styles/tokens.css'), 'utf8');
  for (const theme of ['dark', 'light']) {
    const html = `<!doctype html><html lang="en" data-theme="${theme}"><head><meta charset="utf-8"><style>
@font-face { font-family: 'Geist'; src: url(${dataUrl(geist, 'font/woff2')}) format('woff2'); font-weight: 100 900; }
${tokens}
* { box-sizing: border-box; margin: 0; }
html, body { width: ${HERO.width}px; height: ${HERO.height}px; overflow: hidden; }
body { position: relative; background: var(--glow-top), var(--bg); font-family: 'Geist', sans-serif; }
.pool { position: absolute; left: 6%; right: 6%; bottom: 4%; height: 34%; border-radius: 50%; background: radial-gradient(closest-side, var(--bg-sunken), transparent); }
.win { position: absolute; border-radius: var(--radius-xl); overflow: hidden; background: var(--bg-elev); border: 1px solid var(--border-strong); box-shadow: var(--shadow-lg); }
.win img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top left; }
.work { border: 2px solid transparent; background: linear-gradient(var(--bg-elev), var(--bg-elev)) padding-box, var(--grad) border-box; }
.done { border: 2px solid var(--ok); }
.a { left: 120px; top: 250px; width: 620px; height: 388px; transform: perspective(1800px) rotateY(14deg); }
.b { left: 860px; top: 120px; width: 640px; height: 400px; transform: perspective(1800px) rotateY(-12deg); }
.c { left: 600px; top: 520px; width: 520px; height: 325px; transform: perspective(1800px) rotateX(8deg); }
.phone { left: 1260px; top: 560px; width: 170px; height: 368px; border-radius: var(--radius-xl); transform: perspective(1800px) rotateY(-16deg); }
</style></head><body>
<div class="pool"></div>
<div class="win a work"><img src="${dataUrl(poster('chats'), 'image/webp')}" alt=""></div>
<div class="win b"><img src="${dataUrl(poster('orchestrations'), 'image/webp')}" alt=""></div>
<div class="win c done"><img src="${dataUrl(poster('changes'), 'image/webp')}" alt=""></div>
<div class="win phone"><img src="${dataUrl(poster('phone'), 'image/webp')}" alt=""></div>
</body></html>`;
    await page.viewport(HERO.width, HERO.height, 1);
    await page.eval(`location.assign('about:blank'); return true`);
    await sleep(400);
    await page.eval(`document.open(); document.write(${JSON.stringify(html)}); document.close(); return true`);
    await page.eval('await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode())); return true;');
    await sleep(300);
    await page.shot(`hero-${theme}`);
    pngToWebp(join(shotsDir, `hero-${theme}.png`), join(OUT, `hero-poster-${theme}.webp`));
    console.log(`  hero-poster-${theme}.webp (${HERO.width}×${HERO.height})`);
  }
}

// ---------- the recording ----------

const mb = (bytes) => `${(bytes / 1048576).toFixed(2)} MB`;

async function recordWorld(kind, themes, locale, shotsDir, entries, failures) {
  console.log(`\n${locale}: booting the ${kind} world for ${themes.map((t) => t.id).join(', ')}`);
  const world = await bootWorld(kind, locale);
  try {
    browser = await launch({ baseUrl: world.url, shotsDir });
    const page = browser.page;
    await world.prepare(page);
    for (const theme of themes) {
      const name = `${locale}-${theme.id}`;
      const phone = theme.viewport.width < 600;
      // A phone is filmed at twice its CSS size, as a phone's screen draws it
      const scale = phone ? 2 : 1;
      try {
        await page.viewport(theme.viewport.width, theme.viewport.height, scale);
        if (phone) await page.emulateTouch(true);
        const take = newTake(page, shotsDir, name);
        await SCENES[theme.id]({ page, take, world, locale });
        if (phone) await page.emulateTouch(false);
        const dir = join(OUT, locale);
        mkdirSync(dir, { recursive: true });
        const work = join(shotsDir, `${name}-encode`);
        mkdirSync(work, { recursive: true });
        const width = theme.viewport.width * scale;
        const height = theme.viewport.height * scale;
        const result = encodeClip({ frames: take.frames, out: join(dir, theme.id), width, height, work });
        entries.push(clipEntry({ id: theme.id, locale, width, height, seconds: result.seconds }));
        const checks = extractCheckFrames(join(dir, `${theme.id}.mp4`), result.seconds, join(CHECK_DIR, name));
        console.log(`  ${locale}/${theme.id}: ${take.frames.length} frames, ${result.seconds.toFixed(1)} s, webm ${mb(result.webmBytes)} (CRF ${result.crf}), mp4 ${mb(result.mp4Bytes)}; check frames ${checks.join(' ')}`);
      } catch (error) {
        failures.push(`${locale}/${theme.id}: ${error.message.split('\n')[0]}`);
        console.error(`  ${locale}/${theme.id} FAILED: ${error.stack ?? error}`);
        // Kept beside the check frames: what the page showed when the scene gave up
        await page.shot(`${name}-FAILED`).then(() => copyFileSync(join(shotsDir, `${name}-FAILED.png`), join(CHECK_DIR, `${name}-FAILED.png`))).catch(() => {});
        await page.emulateTouch(false).catch(() => {});
      }
    }
  } finally {
    browser?.close();
    browser = null;
    await world.stop();
  }
}

async function main() {
  requireFfmpeg();
  if (!existsSync(join(root, 'apps/web/dist/index.html'))) throw new Error('apps/web/dist is missing: run `pnpm build` first.');
  const shotsDir = join(makeSandbox('claudio-site-media-frames'), 'shots');
  mkdirSync(CHECK_DIR, { recursive: true });
  mkdirSync(shotsDir, { recursive: true });
  const entries = [];
  const failures = [];
  if (!heroOnly) {
    const themes = selectThemes(argv);
    console.log(`recording ${themes.map((t) => t.id).join(', ')} in ${locales.join(', ')} into ${OUT}`);
    for (const locale of locales) {
      for (const kind of ['main', 'devices']) {
        const inWorld = themes.filter((t) => t.world === kind);
        if (inWorld.length) await recordWorld(kind, inWorld, locale, shotsDir, entries, failures);
      }
    }
    writeManifest(MANIFEST, mergeManifest(readManifest(MANIFEST), entries));
    console.log(`\n${entries.length} clips written; manifest ${MANIFEST}`);
  }
  if (heroOnly || argv.length === 0) {
    browser = await launch({ baseUrl: 'http://127.0.0.1:9', shotsDir });
    await heroPosters(browser.page, shotsDir);
    browser.close();
    browser = null;
  }
  if (failures.length) {
    console.error(`\n${failures.length} clips failed:\n  ${failures.join('\n  ')}`);
    process.exitCode = 1;
  }
}

try {
  await main();
} finally {
  browser?.close();
}
if (cleanup.keep) console.log('frames and sandboxes kept (MEDIA_KEEP=1)');
console.log('done');
process.exit(process.exitCode ?? 0);
