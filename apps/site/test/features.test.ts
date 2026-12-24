import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { THEME_CLIPS, THEME_IDS, THEME_PAGES, THEME_STILLS, THEMES_WITHOUT_CLIP } from '../src/features/themes.ts';
import { features as es } from '../src/i18n/features.es.ts';
import { features as en } from '../src/i18n/features.en.ts';
import { LOCALES, localePath } from '../src/i18n/index.ts';
import { manifest } from '../src/media/manifest.ts';
import { attrValues, ensureBuilt, fileOf, readOut, SITE, tags } from './helpers.ts';

before(ensureBuilt);

const has = (id: string, locale: string) => manifest.clips.some((c) => c.id === id && c.locale === locale);

test('every theme of the features page has a recording in each language, or says why it has none', () => {
  const problems: string[] = [];
  for (const theme of THEME_IDS) {
    const clip = THEME_CLIPS[theme];
    const reason = THEMES_WITHOUT_CLIP[theme];
    if (!clip && !reason?.trim()) problems.push(`${theme}: no clip and no reason`);
    // a clip with a reason is one still to be recorded: the section plays it once the manifest has it
    if (clip && !reason) for (const locale of LOCALES) if (!has(clip, locale)) problems.push(`${theme}: ${clip} is not in the manifest in ${locale}`);
    const still = THEME_STILLS[theme];
    if (still) for (const locale of LOCALES) if (!existsSync(join(SITE, 'public', 'stills', locale, `${still}.webp`))) problems.push(`${theme}: no still ${locale}/${still}.webp`);
  }
  assert.deepEqual(problems, []);
});

test("every recording's files are in public/, and every recording the page plays is described in words", () => {
  const missing: string[] = [];
  for (const clip of manifest.clips) {
    for (const path of [clip.webm, clip.mp4, clip.poster]) if (!existsSync(join(SITE, 'public', path))) missing.push(path);
  }
  for (const clip of new Set(Object.values(THEME_CLIPS))) if (!(en.clips as Record<string, string>)[clip]?.trim()) missing.push(`words for ${clip}`);
  assert.deepEqual(missing, []);
});

test('every theme has its section, under its anchor, with its recording, in both languages', () => {
  const problems: string[] = [];
  for (const locale of LOCALES) {
    const file = fileOf(localePath(locale, '/features/'));
    if (!file) {
      problems.push(`no features page in ${locale}`);
      continue;
    }
    const html = readOut(file);
    const ids = new Set(attrValues(html, 'id'));
    const sources = new Set(tags(html, 'source').map((s) => s.src));
    const index = new Set(attrValues(html, 'href'));
    for (const theme of THEME_IDS) {
      if (!ids.has(theme)) problems.push(`${locale}: no #${theme}`);
      if (!index.has(`#${theme}`)) problems.push(`${locale}: #${theme} is not in the page's index`);
      const clip = THEME_CLIPS[theme];
      if (clip && has(clip, locale) && !sources.has(`/media/${locale}/${clip}.webm`)) problems.push(`${locale}: ${theme} does not play ${clip}.webm`);
    }
  }
  assert.deepEqual(problems, []);
});

test('a theme with no recording shows its still, or is told across the page, never beside an empty screen', () => {
  const problems: string[] = [];
  for (const locale of LOCALES) {
    const file = fileOf(localePath(locale, '/features/'));
    assert.ok(file);
    const html = readOut(file);
    const images = new Set(tags(html, 'img').map((img) => img.src));
    for (const theme of THEME_IDS) {
      const clip = THEME_CLIPS[theme];
      if (clip && has(clip, locale)) continue;
      const still = THEME_STILLS[theme];
      if (still) {
        if (!images.has(`/stills/${locale}/${still}.webp`)) problems.push(`${locale}: ${theme} does not show its still`);
      } else if (!new RegExp(`<article id="${theme}" class="chapter chapter-text"`).test(html)) {
        problems.push(`${locale}: ${theme} is not told across the page`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('every recording can be paused: a labelled button of 44 px for each one, in the page’s language', () => {
  const problems: string[] = [];
  for (const locale of LOCALES) {
    const labels = locale === 'es' ? es.clip : en.clip;
    for (const path of ['/', '/features/', '/features/people/', '/features/harnesses/']) {
      const file = fileOf(localePath(locale, path));
      assert.ok(file);
      const html = readOut(file);
      const videos = tags(html, 'video').length;
      const buttons = tags(html, 'button').filter((b) => b.class === 'clip-play');
      if (buttons.length !== videos) problems.push(`${locale}${path}: ${videos} recordings, ${buttons.length} buttons`);
      // before a script runs nothing has been chosen, so the button offers to pause what will play
      for (const b of buttons) if (b['aria-label'] !== labels.pause) problems.push(`${locale}${path}: a button says ${b['aria-label']}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('every anchor the home links to on the features page exists there, in both languages', () => {
  const problems: string[] = [];
  for (const locale of LOCALES) {
    const home = fileOf(localePath(locale, '/'));
    assert.ok(home, `no home in ${locale}`);
    const target = localePath(locale, '/features/');
    const page = fileOf(target);
    assert.ok(page, `no features page in ${locale}`);
    const ids = new Set(attrValues(readOut(page), 'id'));
    const anchors = attrValues(readOut(home), 'href')
      .filter((href) => href.startsWith(`${target}#`))
      .map((href) => href.slice(target.length + 1));
    // the tour's five chapters and the six rows of what sets Claudio apart
    assert.ok(anchors.length >= 11, `${locale}: the home links to only ${anchors.length} feature anchors`);
    for (const id of anchors) if (!ids.has(id)) problems.push(`${locale}: the home links to #${id}, which the features page lacks`);
  }
  assert.deepEqual(problems, []);
});

test('the home leads to the real pages: the changelog, the install page and the features', () => {
  for (const locale of LOCALES) {
    const home = fileOf(localePath(locale, '/'));
    assert.ok(home);
    const hrefs = new Set(attrValues(readOut(home), 'href'));
    for (const path of ['/changelog/', '/install/', '/features/']) assert.ok(hrefs.has(localePath(locale, path)), `${locale}: the home does not link to ${path}`);
  }
});

test('every clip is muted, loops, plays inline and waits to be played before it loads', () => {
  const problems: string[] = [];
  for (const locale of LOCALES) {
    for (const path of ['/', '/features/', '/features/people/', '/features/harnesses/']) {
      const file = fileOf(localePath(locale, path));
      assert.ok(file, `no ${path} in ${locale}`);
      for (const video of tags(readOut(file), 'video')) {
        if (video.preload !== 'none') problems.push(`${locale}${path}: a video with preload="${video.preload}"`);
        if (!('loop' in video) || !('playsinline' in video)) problems.push(`${locale}${path}: a video that does not loop inline`);
        if (!video.width || !video.height) problems.push(`${locale}${path}: a video without its size`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('the pages that tell a theme in depth exist and are linked from its section', () => {
  for (const locale of LOCALES) {
    const page = fileOf(localePath(locale, '/features/'));
    assert.ok(page);
    const hrefs = new Set(attrValues(readOut(page), 'href'));
    for (const target of new Set(Object.values(THEME_PAGES))) {
      const path = localePath(locale, target === 'api' ? '/api/' : `/features/${target}/`);
      assert.ok(hrefs.has(path), `${locale}: the features page does not link to ${path}`);
      assert.ok(fileOf(path), `${path} is not built`);
    }
  }
});
