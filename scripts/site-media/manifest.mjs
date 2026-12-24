// The media manifest the site reads (apps/site/src/media/manifest.json), in the shape
// docs/plans/claudio-site.md gives under "The media manifest". Pure, so it is tested without a
// recording: a run of a subset of themes merges into what earlier runs wrote.
import { readFileSync, writeFileSync } from 'node:fs';
import { LOCALES, THEMES } from './themes.mjs';

const KEYS = ['id', 'theme', 'locale', 'webm', 'mp4', 'poster', 'width', 'height', 'seconds'];

/** One clip's entry: the paths are the site's own, under /media/<locale>/. */
export function clipEntry({ id, theme = id, locale, width, height, seconds }) {
  if (!LOCALES.includes(locale)) throw new Error(`unknown locale "${locale}"`);
  if (!THEMES.some((t) => t.id === theme)) throw new Error(`unknown theme "${theme}"`);
  if (!(seconds > 0)) throw new Error(`a clip of ${seconds} s`);
  const base = `/media/${locale}/${id}`;
  // Whole seconds, as the plan's example: the page shows a length, not a timecode
  return { id, theme, locale, webm: `${base}.webm`, mp4: `${base}.mp4`, poster: `${base}.webp`, width, height, seconds: Math.round(seconds) };
}

/** Throws on anything the site's reader would not accept, naming the entry. */
export function validateManifest(manifest) {
  if (!manifest || !Array.isArray(manifest.clips)) throw new Error('the manifest has no "clips" array');
  const seen = new Set();
  for (const [i, clip] of manifest.clips.entries()) {
    const keys = Object.keys(clip);
    if (keys.length !== KEYS.length || !KEYS.every((k) => keys.includes(k))) throw new Error(`clip ${i} has keys ${keys.join(', ')}, not ${KEYS.join(', ')}`);
    for (const k of ['id', 'theme', 'locale', 'webm', 'mp4', 'poster']) if (typeof clip[k] !== 'string' || !clip[k]) throw new Error(`clip ${i}: "${k}" is not a string`);
    for (const k of ['width', 'height', 'seconds']) if (!Number.isInteger(clip[k]) || clip[k] <= 0) throw new Error(`clip ${i}: "${k}" is not a positive whole number`);
    const key = `${clip.id}/${clip.locale}`;
    if (seen.has(key)) throw new Error(`clip ${key} is listed twice`);
    seen.add(key);
  }
  return manifest;
}

const order = (clip) => {
  const theme = THEMES.findIndex((t) => t.id === clip.theme);
  return (theme < 0 ? THEMES.length : theme) * LOCALES.length + LOCALES.indexOf(clip.locale);
};

/** `entries` replace the clips of the same id and locale; the rest of `existing` stays. Sorted by theme, then locale. */
export function mergeManifest(existing, entries) {
  const replaced = new Set(entries.map((e) => `${e.id}/${e.locale}`));
  const kept = (existing?.clips ?? []).filter((c) => !replaced.has(`${c.id}/${c.locale}`));
  return validateManifest({ clips: [...kept, ...entries].sort((a, b) => order(a) - order(b) || a.id.localeCompare(b.id)) });
}

export function readManifest(path) {
  try {
    return validateManifest(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return { clips: [] };
    throw new Error(`${path}: ${error.message}`);
  }
}

export function writeManifest(path, manifest) {
  writeFileSync(path, `${JSON.stringify(validateManifest(manifest), null, 2)}\n`);
}
