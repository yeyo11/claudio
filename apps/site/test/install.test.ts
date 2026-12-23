import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { installCopy as installEn } from '../src/i18n/install.en.ts';
import { installCopy as installEs } from '../src/i18n/install.es.ts';
import { allBlocks, AFTER_DOCS, APT_FINGERPRINT, type Block, WAY_IDS, WAYS } from '../src/install/ways.ts';
import { ensureBuilt, readOut } from './helpers.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

/**
 * A command spread over lines with backslashes is one command, and runs of blanks are one blank: a
 * document may indent a block or add a trailing comment, and the command is still the same.
 */
const flat = (text: string) => text.replace(/\\\r?\n\s*/g, ' ').replace(/[ \t]+/g, ' ');
/** A file's lines, trimmed: a block of a file must appear in a source line for line */
const trimmed = (text: string) => text.split('\n').map((line) => line.trim()).join('\n');
/** The parts of a command the repository gives literally; what the reader fills in (`<version>`, `vX.Y.Z`) is not one */
const literalParts = (line: string) => line.split(/<[a-z][a-z -]*>|vX\.Y\.Z/).map((part) => part.trim()).filter(Boolean);

/** What of a block no source says: empty when every command (or its key lines) is in one of them */
function unverified(block: Block, read: (path: string) => string): string[] {
  const sources = block.sources.map((path) => ({ flat: flat(read(path)), lines: trimmed(read(path)) }));
  const found = (text: string) => sources.some((source) => source.flat.includes(text));
  if (block.key) return block.key.filter((key) => !found(key));
  const problems: string[] = [];
  // A file (a compose service, an apt source) is not a list of commands: its lines must be there in order
  if (block.lang !== 'bash' && !sources.some((source) => source.lines.includes(trimmed(block.code)))) {
    problems.push(`${block.id}: the block is not in ${block.sources.join(' or ')} as written`);
  }
  for (const line of flat(block.code).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))) {
    for (const part of literalParts(line)) if (!found(part)) problems.push(`${block.id}: "${part}" is in none of ${block.sources.join(', ')}`);
  }
  return problems;
}

test('every command of the page appears in the repository file it was copied from', () => {
  const problems = allBlocks().flatMap(({ where, block }) => unverified(block, read).map((problem) => `${where}: ${problem}`));
  assert.deepEqual(problems, []);
});

test('the check notices a command that the repository does not give', () => {
  const docker = WAYS.find((way) => way.id === 'docker')?.install[0];
  assert.ok(docker);
  assert.deepEqual(unverified(docker, read), []);
  assert.notDeepEqual(unverified({ ...docker, code: docker.code.replace('--restart unless-stopped', '--restart always') }, read), []);
  assert.notDeepEqual(unverified({ ...docker, code: docker.code.replace('claudio-data:/data', 'claudio-state:/data') }, read), []);
  const source = WAYS.find((way) => way.id === 'apt')?.install[1];
  assert.ok(source);
  assert.notDeepEqual(unverified({ ...source, code: source.code.replace('Suites: stable', 'Suites: testing') }, read), []);
});

test('every source a block names exists', () => {
  const missing = allBlocks().flatMap(({ where, block }) => block.sources.filter((path) => !existsSync(join(ROOT, path))).map((path) => `${where}: ${path}`));
  assert.deepEqual(missing, []);
});

test('the apt key fingerprint is the one the installer pins', () => {
  const pinned = /APT_FINGERPRINT="([0-9A-F]{40})"/.exec(read('scripts/install.sh'))?.[1];
  assert.equal(APT_FINGERPRINT, pinned);
  assert.ok(read('packaging/apt/index.html').replaceAll(' ', '').includes(APT_FINGERPRINT), "the repository's own page gives another fingerprint");
});

test('the script options on the page are the options the installer takes', () => {
  const installer = read('scripts/install.sh');
  const shown = WAYS.flatMap((way) => [...way.install, ...(way.remove ?? [])]).flatMap((block) => block.code.match(/--(?:version|appimage|deb|uninstall)\b/g) ?? []);
  assert.deepEqual([...new Set(shown)].sort(), ['--appimage', '--deb', '--uninstall', '--version']);
  for (const option of shown) assert.ok(installer.includes(`${option})`), `scripts/install.sh has no ${option} option`);
});

test('the headless example carries the spend cap the image requires', () => {
  const compose = WAYS.find((way) => way.id === 'headless')?.install[0];
  assert.ok(compose?.code.includes('CLAUDIO_DAILY_SPEND_CAP_USD'));
  assert.ok(read('docs/configuration.md').includes('CLAUDIO_DAILY_SPEND_CAP_USD'));
});

test('the documents the page points to exist', () => {
  const paths = [...WAYS.map((way) => way.doc), ...Object.values(AFTER_DOCS).flat()];
  assert.deepEqual(paths.filter((path) => !existsSync(join(ROOT, path))), []);
});

for (const [locale, copy] of [['en', installEn], ['es', installEs]] as const) {
  test(`the ${locale} copy has a section, a caption for every install block and a way for every question`, () => {
    assert.deepEqual(Object.keys(copy.ways).sort(), [...WAY_IDS].sort());
    for (const way of WAYS) {
      const words = copy.ways[way.id];
      for (const block of way.install) assert.ok(words.captions[block.id], `${way.id}: no caption for the block ${block.id}`);
      assert.deepEqual(Object.keys(words.captions).filter((id) => !way.install.some((block) => block.id === id)), [], `${way.id}: a caption for a block that is not there`);
    }
    for (const item of copy.choose.items) assert.ok(WAY_IDS.includes(item.way), `the chooser leads to ${item.way}`);
    assert.ok(copy.ways.apt.captions.key?.includes('{fingerprint}'));
  });

  test(`the ${locale} copy never suggests a token made with claude setup-token, and names nothing the product removed`, () => {
    const text = JSON.stringify(copy);
    assert.doesNotMatch(text, /setup-token/);
    assert.doesNotMatch(text, /\bServers\b|\bCollaborators\b|Servidores|Colaboradores/);
    assert.doesNotMatch(text, /@[\w-]+\.(?:com|net|dev)/);
  });
}

test('no command or file block carries a real person’s address or a token', () => {
  const text = allBlocks().map(({ block }) => block.code).join('\n');
  assert.doesNotMatch(text, /@[\w-]+\.(?:com|net|dev)/);
  assert.doesNotMatch(text, /setup-token|sk-ant-/);
});

test('the page says plainly that there is no macOS or Windows app, and points to Docker', () => {
  assert.match(JSON.stringify(installEn.need), /no macOS or Windows app/);
  assert.match(JSON.stringify(installEs.need), /No hay app para macOS ni para Windows/);
});

// The built pages: the section of every way is there, with its commands, in both languages
const built = { en: 'install/index.html', es: 'es/install/index.html' };
before(ensureBuilt);

for (const [locale, file] of Object.entries(built)) {
  test(`the built ${locale} install page has a section for every way and every command in its HTML`, () => {
    const html = readOut(file);
    const missing = [...WAY_IDS, 'need', 'after'].filter((id) => !html.includes(`id="${id}"`));
    assert.deepEqual(missing, []);
    assert.ok(!html.includes('data-slot="install"'), 'the skeleton’s placeholder is still there');
    // The first line of every block, as the reader copies it: the HTML escapes &, <, > and quotes
    // Tags first, then the entities: a `<version>` the reader fills in is escaped in the HTML, not a tag
    const text = html
      .replace(/<[^>]+>/g, '')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&#x27;', "'")
      .replaceAll('&amp;', '&');
    const absent = allBlocks().flatMap(({ block }) => block.code.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).filter((l) => !text.includes(l)).map((l) => `${block.id}: ${l}`));
    assert.deepEqual(absent, []);
    assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1);
  });
}
