import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECKED_AT_EGRESS, createRebuilder, createScrubber, HOLE, rebuildEnvelope } from '../src/index.ts';
import { CANARIES, leaked, random, type Canary } from './canaries.ts';
import { sourceFacts } from './facts.ts';
import { rawError, rawTransaction, ROOT } from './raw-events.ts';

/*
 * The promise of docs/plans/telemetry.md, "What never leaves a machine": nothing planted anywhere in
 * an event comes out of it. The events are held to it whole, field by field, so a field added to the
 * allow-list is under test without anybody adding a case.
 */

type Json = Record<string, unknown> | unknown[];
type Path = readonly (string | number)[];

const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null;

/** Every place in `value` that holds a leaf, and every object, by its path */
function places(value: unknown, at: Path = []): { leaves: Path[]; objects: Path[] } {
  if (!isJson(value)) return { leaves: [at], objects: [] };
  const inside = Object.entries(value).map(([key, child]) => places(child, [...at, Array.isArray(value) ? Number(key) : key]));
  return { leaves: inside.flatMap((one) => one.leaves), objects: [at, ...inside.flatMap((one) => one.objects)] };
}

const at = (event: Json, path: Path): Json => path.reduce<Json>((value, key) => (value as Record<string | number, Json>)[key]!, event);

function planted(make: () => Json, path: Path, value: unknown): Json {
  const event = make();
  (at(event, path.slice(0, -1)) as Record<string | number, unknown>)[path.at(-1)!] = value;
  return event;
}

/** How a value turns up in a text: alone, and in the company of ours and of others */
const sentences = (text: string): string[] => [
  `ENOENT: no such file or directory, open '${text}'`,
  `guards: the sweep of the guard folder failed: ${text}`,
  `${text}: database is locked`,
  `TypeError: ${text} is not a function`,
  `run(${text}) [${text}]`,
];

/**
 * Alone, and in the sentence whose turn it is. Every pair of field, canary and sentence would take
 * minutes, and a field cannot tell one sentence from another: they all go through the one scrubber.
 */
const settings = (text: string, turn: number): string[] => [text, sentences(text)[turn % 5]!];

/** An identifier in a file of ours is a name from our own source, so a person's name is no canary there */
const isOwnFunction = (path: Path): boolean => path.at(-1) === 'function';
const isIdentifier = ({ text }: Canary): boolean => /^\w+$/.test(text);

test("no canary is a word of Claudio's own, or finding it would prove nothing", async () => {
  const wording = (await sourceFacts()).templates.join('\n');
  for (const canary of CANARIES) assert.deepEqual(leaked(wording, canary).filter((mark) => mark.length > 3), [], canary.kind);
});

test('nothing planted in any field of an event survives', async () => {
  const rebuild = createRebuilder({ facts: await sourceFacts(), roots: [ROOT], installId: '7d1c2f0e-5b8a-4c3d-9e6f-0a1b2c3d4e5f' });
  let checked = 0;
  let turn = 0;
  for (const make of [rawError, rawTransaction]) {
    for (const path of places(make()).leaves) {
      for (const canary of CANARIES) {
        turn += 1;
        if (isOwnFunction(path) && isIdentifier(canary)) continue;
        for (const text of settings(canary.text, turn)) {
          const out = JSON.stringify(rebuild(planted(make, path, text)));
          assert.deepEqual(leaked(out, canary), [], `${canary.kind} at ${path.join('.')} as ${text}: ${out}`);
          checked += 1;
        }
      }
    }
  }
  assert.ok(checked > 4000, String(checked));
});

test('nothing planted beside the fields survives, as a key or as a value of any shape', async () => {
  const rebuild = createRebuilder({ facts: await sourceFacts(), roots: [ROOT] });
  for (const make of [rawError, rawTransaction]) {
    for (const path of places(make()).objects) {
      for (const canary of CANARIES) {
        const event = make();
        const target = at(event, path);
        const shapes = [canary.text, [canary.text], { value: canary.text }, { [canary.text]: true }];
        if (Array.isArray(target)) target.push(...shapes);
        else Object.assign(target, { [canary.text]: canary.text, unknown: shapes, nested: { deep: { deeper: shapes } } });
        assert.deepEqual(leaked(JSON.stringify(rebuild(event)), canary), [], `${canary.kind} beside ${path.join('.')}`);
      }
    }
  }
});

test('an object where a text belongs is dropped, not printed', async () => {
  const rebuild = createRebuilder({ facts: await sourceFacts(), roots: [ROOT] });
  for (const make of [rawError, rawTransaction]) {
    for (const path of places(make()).leaves) {
      for (const canary of CANARIES) {
        const value = { toString: () => canary.text, toJSON: () => canary.text, message: canary.text };
        assert.deepEqual(leaked(JSON.stringify(rebuild(planted(make, path, value))), canary), [], `${canary.kind} at ${path.join('.')}`);
      }
    }
  }
});

test('nothing survives the way of a page: rebuilt there, sent to the server and rebuilt again', async () => {
  const web = createRebuilder({ facts: CHECKED_AT_EGRESS, roots: ['http://192.168.47.203:8797'] });
  const server = createRebuilder({ facts: await sourceFacts(), roots: [ROOT] });
  let turn = 0;
  for (const make of [rawError, rawTransaction]) {
    for (const path of places(make()).leaves) {
      for (const canary of CANARIES) {
        turn += 1;
        if (isOwnFunction(path) && isIdentifier(canary)) continue;
        for (const text of settings(canary.text, turn)) {
          const page = rebuildEnvelope([{}, [[{ type: make().type ?? 'event' }, planted(make, path, text)]]], web);
          const sent = page && rebuildEnvelope(page, server);
          assert.deepEqual(leaked(JSON.stringify(sent), canary), [], `${canary.kind} at ${path.join('.')} as ${text}`);
        }
      }
    }
  }
});

test('nothing put in the hole of any message Claudio has survives', async () => {
  const facts = await sourceFacts();
  const scrub = createScrubber({ facts, roots: [ROOT] });
  const withHoles = facts.templates.filter((template) => template.includes(HOLE));
  withHoles.forEach((template, i) => {
    for (let k = 0; k < 4; k += 1) {
      const canary = CANARIES[(i + k * 5) % CANARIES.length]!;
      const text = template.replaceAll(HOLE, canary.text);
      const out = scrub(text);
      assert.deepEqual(leaked(out, canary).filter((mark) => mark.length > 3), [], `${text} → ${out}`);
    }
  });
});

test('every word that comes out of a random text is one of our own', async () => {
  const facts = await sourceFacts();
  const scrub = createScrubber({ facts, roots: [ROOT] });
  const words = (text: string): string[] => text.match(/\p{L}+/gu) ?? [];
  const ours = new Set([...words(facts.templates.join(' ')), ...words(facts.errorTypes.join(' ')), 'url', 'email', 'ip', 'path', 'id', 'n', 'str', 'secret', 'json', 'w', 'app', 'server', 'mjs', ...words('EACCES ECONNRESET')]);
  const glue = ['', ' ', '  ', ': ', ', ', "'", '"', '`', '/', '\\', '.', '-', '_', '=', '@', '<', '>', '(', '{"', '\n', '\u2028', '\u200b', '\u202e', '😀', '<w>', '<path>', HOLE, '$&', '12', '4096'];
  const fragments = [...facts.templates.filter((_, i) => i % 97 === 0).flatMap((template) => template.split(HOLE)), 'EACCES', 'TypeError: ', `${ROOT}/server.mjs`];
  for (let seed = 1; seed <= 8000; seed += 1) {
    const { next, pick } = random(seed);
    let text = '';
    const used: Canary[] = [];
    for (let i = 0; i < 2 + next() * 6; i += 1) {
      const canary = pick(CANARIES);
      const roll = next();
      if (roll < 0.45) {
        text += canary.text;
        used.push(canary);
      } else if (roll < 0.7) text += pick(fragments);
      else text += String.fromCodePoint(...Array.from({ length: 1 + next() * 10 }, () => 0x20 + Math.floor(next() * 0x500)));
      text += pick(glue);
    }
    const out = scrub(text);
    const where = `seed ${String(seed)}: ${JSON.stringify(text)} → ${JSON.stringify(out)}`;
    assert.deepEqual(words(out).filter((word) => !ours.has(word)), [], where);
    assert.deepEqual(out.match(/\d{4,}|[^ -~]/g), null, where);
    for (const canary of used) assert.deepEqual(leaked(out, canary).filter((mark) => mark.length > 3), [], where);
  }
});
