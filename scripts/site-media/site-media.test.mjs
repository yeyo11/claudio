// The recorder's pure parts: the theme list against docs/features.md, and the manifest writer.
//   node --test scripts/site-media/site-media.test.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fitDurations } from './encode.mjs';
import { clipEntry, mergeManifest, readManifest, validateManifest, writeManifest } from './manifest.mjs';
import { featureTitles, LOCALES, NOT_FILMED, selectThemes, THEMES } from './themes.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const features = readFileSync(join(root, 'docs/features.md'), 'utf8');

test('every bullet of docs/features.md belongs to one theme, or says why it is not filmed', () => {
  const titles = featureTitles(features);
  assert.ok(titles.length > 20, `read ${titles.length} bullets: the section moved?`);
  for (const title of titles) {
    const owners = THEMES.filter((t) => t.features.includes(title)).map((t) => t.id);
    if (title in NOT_FILMED) assert.deepEqual(owners, [], `"${title}" is both filmed and not`);
    else assert.equal(owners.length, 1, `"${title}" belongs to ${owners.length ? owners.join(' and ') : 'no theme'}`);
  }
});

test('a theme names only bullets and documents that exist', () => {
  const titles = new Set(featureTitles(features));
  for (const theme of THEMES) {
    for (const title of theme.features) assert.ok(titles.has(title), `${theme.id}: "${title}" is not a bullet of docs/features.md`);
    for (const doc of theme.docs) assert.ok(existsSync(join(root, doc)), `${theme.id}: ${doc} does not exist`);
    assert.ok(theme.features.length + theme.docs.length > 0, `${theme.id} stands for nothing`);
  }
  for (const title of Object.keys(NOT_FILMED)) assert.ok(titles.has(title), `NOT_FILMED names "${title}", which is not a bullet`);
});

test('the themes are the ones the plan lists, with stable ids', () => {
  assert.deepEqual(
    THEMES.map((t) => t.id),
    ['chats', 'orchestrations', 'changes', 'accounts', 'projects-board', 'people', 'devices', 'harnesses', 'assistant', 'schedules', 'usage-spend', 'safety', 'terminal', 'from-code', 'phone', 'settings'],
  );
  for (const t of THEMES) assert.match(t.id, /^[a-z]+(-[a-z]+)*$/);
});

test('nothing the product removed is a theme', () => {
  // The Servers and Collaborators pages and the in-app API reference are gone ("Tools and servers
  // per chat" is about MCP servers, and stays)
  for (const t of THEMES) for (const gone of ['server', 'collaborator', 'api']) assert.ok(!t.id.includes(gone), `theme ${t.id} is one the product removed`);
});

test('arguments pick themes, in the list order; a typo fails', () => {
  assert.equal(selectThemes([]).length, THEMES.length);
  assert.deepEqual(
    selectThemes(['phone', 'chats']).map((t) => t.id),
    ['chats', 'phone'],
  );
  assert.throws(() => selectThemes(['chat']), /no theme "chat"/);
});

test('a clip entry has the plan shape and the site paths', () => {
  assert.deepEqual(clipEntry({ id: 'chats', locale: 'en', width: 1280, height: 800, seconds: 14.4 }), {
    id: 'chats',
    theme: 'chats',
    locale: 'en',
    webm: '/media/en/chats.webm',
    mp4: '/media/en/chats.mp4',
    poster: '/media/en/chats.webp',
    width: 1280,
    height: 800,
    seconds: 14,
  });
  assert.throws(() => clipEntry({ id: 'chats', locale: 'fr', width: 1, height: 1, seconds: 1 }), /locale/);
  assert.throws(() => clipEntry({ id: 'servers', locale: 'en', width: 1, height: 1, seconds: 1 }), /theme/);
});

test('a run of a subset replaces its own clips and keeps the rest, in theme then locale order', () => {
  const entry = (id, locale, seconds = 10) => clipEntry({ id, locale, width: 1280, height: 800, seconds });
  const before = { clips: [entry('phone', 'en'), entry('chats', 'es'), entry('chats', 'en', 9)] };
  const after = mergeManifest(before, [entry('chats', 'en', 16), entry('accounts', 'es')]);
  assert.deepEqual(
    after.clips.map((c) => `${c.id}/${c.locale}/${c.seconds}`),
    ['chats/en/16', 'chats/es/10', 'accounts/es/10', 'phone/en/10'],
  );
  assert.deepEqual(mergeManifest(null, []), { clips: [] });
});

test('the validator refuses what the site could not read', () => {
  const good = clipEntry({ id: 'chats', locale: 'en', width: 1280, height: 800, seconds: 12 });
  assert.throws(() => validateManifest({}), /clips/);
  assert.throws(() => validateManifest({ clips: [good, good] }), /twice/);
  assert.throws(() => validateManifest({ clips: [{ ...good, extra: 1 }] }), /keys/);
  assert.throws(() => validateManifest({ clips: [{ ...good, seconds: 0 }] }), /seconds/);
});

test('the writer and the reader round-trip, and a missing file reads as empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-media-test-'));
  try {
    const path = join(dir, 'manifest.json');
    assert.deepEqual(readManifest(path), { clips: [] });
    const manifest = { clips: LOCALES.map((locale) => clipEntry({ id: 'schedules', locale, width: 1280, height: 800, seconds: 11 })) };
    writeManifest(path, manifest);
    assert.deepEqual(readManifest(path), manifest);
    assert.ok(readFileSync(path, 'utf8').endsWith('}\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the committed manifest is valid and its files exist', () => {
  const manifest = readManifest(join(root, 'apps/site/src/media/manifest.json'));
  for (const clip of manifest.clips) {
    for (const key of ['webm', 'mp4', 'poster']) assert.ok(existsSync(join(root, 'apps/site/public', clip[key])), `${clip[key]} is missing`);
  }
});

test('a clip that ran long plays faster, one that ran short holds its last frame', () => {
  const sum = (a) => a.reduce((s, d) => s + d, 0);
  assert.equal(Math.round(sum(fitDurations([10_000, 20_000]))), 20_000);
  assert.deepEqual(fitDurations([1000, 2000]), [1000, 7000]);
  assert.deepEqual(fitDurations([4000, 6000]), [4000, 6000]);
});
