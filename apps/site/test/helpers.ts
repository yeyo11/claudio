import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { SITE_URL } from '../src/i18n/index.ts';

export const SITE = join(import.meta.dirname, '..');
export const OUT = join(SITE, 'out');
const ROOT = join(SITE, '..', '..');

/** What the build reads: a change to any of these makes out/ stale */
const SOURCES = [join(SITE, 'app'), join(SITE, 'src'), join(SITE, 'content'), join(SITE, 'public'), join(SITE, 'next.config.mjs'), join(SITE, 'package.json'), join(ROOT, 'CHANGELOG.md'), join(ROOT, 'packages', 'ui', 'src', 'styles')];

function newest(path: string): number {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let latest = stat.mtimeMs;
  for (const entry of readdirSync(path)) latest = Math.max(latest, newest(join(path, entry)));
  return latest;
}

const fresh = () => {
  const built = join(OUT, 'index.html');
  return existsSync(built) && statSync(built).mtimeMs >= Math.max(...SOURCES.map(newest));
};

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * The tests read the built site. CI and the Sluice gate build it first; a local run builds it here
 * when out/ is missing or older than its sources. Test files run in parallel processes, so one
 * builds under a lock directory while the others wait for it.
 */
export function ensureBuilt(): void {
  if (fresh()) return;
  const lock = join(SITE, '.build-lock');
  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      // A lock older than the build could take is a crashed run's
      if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 10 * 60_000) rmdirSync(lock);
      if (Date.now() > deadline) throw new Error('waited ten minutes for another test process to build the site');
      sleep(500);
      if (!existsSync(lock) && fresh()) return;
    }
  }
  try {
    if (fresh()) return;
    const next = spawnSync(join(SITE, 'node_modules', '.bin', 'next'), ['build'], { cwd: SITE, stdio: 'inherit' });
    if (next.status !== 0) throw new Error(`next build failed with ${next.status}`);
    const after = spawnSync(process.execPath, [join(SITE, 'src', 'lib', 'after-build.mjs')], { cwd: SITE, stdio: 'inherit' });
    if (after.status !== 0) throw new Error(`after-build failed with ${after.status}`);
  } finally {
    rmdirSync(lock);
  }
}

/** Every file under a directory, as paths relative to it with forward slashes */
export function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(relative(dir, full).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

export const htmlPages = () => filesUnder(OUT).filter((f) => f.endsWith('.html'));
export const readOut = (file: string) => readFileSync(join(OUT, file), 'utf8');

/** The file a site path is served from: a directory's index.html, or the file itself */
export function fileOf(path: string): string | undefined {
  const clean = decodeURIComponent(path.split('#')[0]?.split('?')[0] ?? '');
  const candidates = clean.endsWith('/') ? [`${clean}index.html`] : [clean, `${clean}/index.html`, `${clean}.html`];
  return candidates.map((c) => c.replace(/^\//, '')).find((c) => existsSync(join(OUT, c)) && statSync(join(OUT, c)).isFile());
}

/** The site path of a built page: out/es/install/index.html → /es/install/ */
export const pathOf = (file: string) => `/${file.replace(/index\.html$/, '')}`;

const decode = (value: string) => value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/** The value of every `attr="..."` in the markup, in document order */
export function attrValues(html: string, attr: string): string[] {
  return [...html.matchAll(new RegExp(`\\s${attr}="([^"]*)"`, 'gi'))].map((m) => decode(m[1] ?? ''));
}

/** Each `<tag ...>` start tag as a map of its attributes (names in lowercase) */
export function tags(html: string, tag: string): Record<string, string>[] {
  return [...html.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, 'gi'))].map((m) => {
    const attrs: Record<string, string> = {};
    for (const a of (m[1] ?? '').matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[(a[1] ?? '').toLowerCase()] = decode(a[2] ?? '');
    return attrs;
  });
}

/** A site address without the origin, or undefined when it points elsewhere */
export function internal(href: string): string | undefined {
  if (href.startsWith(SITE_URL)) return href.slice(SITE_URL.length) || '/';
  if (href.startsWith('/') && !href.startsWith('//')) return href;
  return undefined;
}

/** The text of the page, without markup or scripts */
export const visibleText = (html: string) =>
  decode(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  );
