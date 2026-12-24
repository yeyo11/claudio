import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SITE } from './helpers.ts';

/**
 * The Spanish copy follows apps/web/src/i18n/GLOSSARY.md and says each concept with one word on
 * every page and guide. A review of the built site found the same idea under two or three words
 * (enlazar and vincular, reclamar and reservar, la CLI and el CLI); these are the forms it replaced,
 * so a later edit that brings one back fails here, naming the file and the line.
 */

/** A letter on either side means the match is inside another word; JavaScript's \b only knows ASCII */
const word = (body: string, flags = 'iu') => new RegExp(`(?<!\\p{L})(?:${body})(?!\\p{L})`, flags);

const BANNED: { pattern: RegExp; use: string }[] = [
  { pattern: word('enlaz\\p{L}*|empareja\\p{L}*'), use: 'vincular (a device), or say what the link does' },
  { pattern: word('d[ií]gitos?'), use: 'cifras ("un código de seis cifras")' },
  { pattern: word('reclam\\p{L}*'), use: 'reserva / reservar ("Ana tiene la reserva")' },
  { pattern: word('por defecto'), use: 'predeterminado, "de forma predeterminada"' },
  // CLI is masculine in the glossary and in the app; the capital keeps "la cli…" inside other words out
  { pattern: word('[Ll]a (?:propia )?CLI', 'u'), use: 'el CLI' },
  { pattern: word('(?:el|un|del|al) AppImage'), use: 'la AppImage, una AppImage' },
  { pattern: word('bifurc\\p{L}*'), use: 'el fork, "Crear un fork", "hacer un fork"' },
  { pattern: word('reparador\\p{L}*|arreglador\\p{L}*'), use: 'el corrector' },
  // Only the model's effort level is banned: "sin esfuerzo" (effortless) is still plain Spanish
  { pattern: word('(?<!sin )(?<!poco )esfuerzos?'), use: 'el effort' },
  { pattern: word('sin interfaz'), use: 'headless ("la imagen headless")' },
  { pattern: word('preajustes?|predefinid[oa]s?'), use: 'el preset, los presets' },
];

const GUIDES = join(SITE, 'content', 'guides', 'es');
const I18N = join(SITE, 'src', 'i18n');

const spanishFiles = (): { name: string; path: string; guide: boolean }[] => [
  ...readdirSync(GUIDES)
    .filter((file) => file.endsWith('.md'))
    .map((file) => ({ name: `content/guides/es/${file}`, path: join(GUIDES, file), guide: true })),
  ...readdirSync(I18N)
    .filter((file) => file === 'es.ts' || file.endsWith('.es.ts'))
    .map((file) => ({ name: `src/i18n/${file}`, path: join(I18N, file), guide: false })),
];

/** Each banned form in a text, as "line N: the form (use …)" */
function bannedForms(text: string): string[] {
  return text.split('\n').flatMap((line, i) =>
    BANNED.flatMap(({ pattern, use }) => {
      const found = line.match(pattern);
      return found ? [`line ${i + 1}: "${found[0]}" (use ${use})`] : [];
    }),
  );
}

/**
 * A guide's prose with everything that is not prose blanked out: the front matter, fenced code,
 * inline code, link targets and HTML tags. Their characters become spaces and their line breaks
 * stay, so a line number still points at the line in the file.
 */
function proseOf(markdown: string): string {
  const blank = (match: string) => match.replace(/[^\n]/g, ' ');
  return markdown
    .replace(/^---\n[\s\S]*?\n---\n/, blank)
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, blank)
    .replace(/(`+)[\s\S]*?\1/g, blank)
    .replace(/\]\([^)]*\)/g, blank)
    .replace(/^\s*\[[^\]]+\]:.*$/gm, blank)
    .replace(/<[^>\n]+>/g, blank);
}

/** Straight double quotes left in a guide's prose: Spanish quotes with «…» */
function straightQuotes(markdown: string): string[] {
  return proseOf(markdown)
    .split('\n')
    .flatMap((line, i) => (line.includes('"') ? [`line ${i + 1}: a straight " quotes prose (use «…»)`] : []));
}

test('no Spanish file brings back a form the glossary replaced', () => {
  const files = spanishFiles();
  assert.ok(files.filter((file) => file.guide).length > 0, 'found no Spanish guide');
  assert.ok(files.some((file) => file.name === 'src/i18n/es.ts'), 'found no src/i18n/es.ts');
  const problems = files.flatMap(({ name, path }) => bannedForms(readFileSync(path, 'utf8')).map((problem) => `${name} ${problem}`));
  assert.deepEqual(problems, []);
});

test('the Spanish guides quote with «…», never with straight double quotes', () => {
  const problems = spanishFiles()
    .filter((file) => file.guide)
    .flatMap(({ name, path }) => straightQuotes(readFileSync(path, 'utf8')).map((problem) => `${name} ${problem}`));
  assert.deepEqual(problems, []);
});

test('the checks catch what they guard and spare what is legitimate', () => {
  assert.equal(bannedForms('Enlaza tus ordenadores con un código de seis dígitos.').length, 2);
  assert.equal(bannedForms('La CLI no puede respetarlos, y el AppImage tampoco.').length, 2);
  assert.equal(bannedForms('Los chips de modelo y esfuerzo.').length, 1);
  // A link (the noun), "reservar", "sin esfuerzo" and a file named …AppImage are all fine
  assert.deepEqual(bannedForms('Su enlace, reservar una tarea, sin esfuerzo, un `Claudio.AppImage` y el CLI.'), []);
  const guide = ['---', 'title: "Un título"', '---', 'Envía `{ "enabled": true }` y [mira](/es/api/ "API").', '', '```json', '{ "a": 1 }', '```', 'Dice «Listo».'].join('\n');
  assert.deepEqual(straightQuotes(guide), []);
  assert.deepEqual(straightQuotes(`${guide}\nEl cuadro dice "Listo".`), ['line 10: a straight " quotes prose (use «…»)']);
});
