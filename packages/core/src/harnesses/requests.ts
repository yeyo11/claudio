import { isRecord, type HarnessConsent, type HarnessOp, type HarnessResolution } from '@claudio/shared';
import type { EngineRequest } from './engine.ts';
import { HarnessError } from './errors.ts';

const OPS: readonly HarnessOp[] = ['apply', 'update', 'remove'];
const ANSWERS: readonly HarnessResolution['answer'][] = ['ours', 'theirs', 'skip', 'replace', 'adopt', 'content'];
/** `<namespace>/<name>`, as the engine names harnesses */
export const HARNESS_ID = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const MAX_ITEMS = 500;

const bad = (message: string): never => {
  throw new HarnessError('invalid', message);
};

function text(value: unknown, field: string, max = 4096): string {
  if (typeof value !== 'string' || value === '' || value.length > max) return bad(`${field} must be text of at most ${max} characters`);
  return value;
}

function optionalText(value: unknown, field: string): string | undefined {
  return value === undefined ? undefined : text(value, field);
}

export function harnessId(value: unknown, field = 'harness'): string {
  const id = text(value, field, 200);
  if (!HARNESS_ID.test(id)) bad(`${field} must be a harness id such as public/react-vite`);
  return id;
}

function version(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  const v = text(value, field, 100);
  if (!VERSION.test(v)) bad(`${field} must be a version such as 1.2.0`);
  return v;
}

/** Repository-relative, forward slashes, never leaving the repository */
function target(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const t = text(value, 'target', 1024);
  if (t.startsWith('/') || t.split('/').some((segment) => segment === '..') || t.includes('\\') || t.includes('\0')) bad('target must be a path inside the repository');
  return t;
}

export function params(value: unknown): Record<string, string | number | boolean> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return bad('params must be an object');
  const out: Record<string, string | number | boolean> = {};
  for (const [key, v] of Object.entries(value)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key)) bad(`params.${key} is not a parameter name`);
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') bad(`params.${key} must be text, a number or true/false`);
    if (typeof v === 'string' && v.length > 4096) bad(`params.${key} is too long`);
    out[key] = v as string | number | boolean;
  }
  return out;
}

function flag(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') return bad(`${field} must be true or false`);
  return value;
}

export function resolutions(value: unknown): HarnessResolution[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return bad(`resolutions must be a list of at most ${MAX_ITEMS}`);
  return value.map((entry: unknown, i) => {
    if (!isRecord(entry)) return bad(`resolutions[${i}] must be an object`);
    const claim = text(entry.claim, `resolutions[${i}].claim`, 2048);
    const answer = entry.answer;
    if (typeof answer !== 'string' || !(ANSWERS as readonly string[]).includes(answer)) return bad(`resolutions[${i}].answer must be one of ${ANSWERS.join(', ')}`);
    if (answer === 'content') {
      if (typeof entry.content !== 'string' || entry.content.length > 4 * 1024 * 1024) return bad(`resolutions[${i}].content must be the merged text`);
      return { claim, answer, content: entry.content };
    }
    if (entry.content !== undefined) bad(`resolutions[${i}].content goes only with the answer "content"`);
    return { claim, answer: answer as HarnessResolution['answer'] };
  });
}

export function consents(value: unknown): HarnessConsent[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return bad(`consents must be a list of at most ${MAX_ITEMS}`);
  const seen = new Set<string>();
  return value.map((entry: unknown, i) => {
    if (!isRecord(entry)) return bad(`consents[${i}] must be an object`);
    const id = text(entry.id, `consents[${i}].id`, 2048);
    if (seen.has(id)) bad(`consents[${i}].id is answered twice`);
    seen.add(id);
    const hash = text(entry.hash, `consents[${i}].hash`, 100);
    if (typeof entry.accepted !== 'boolean') bad(`consents[${i}].accepted must be true or false`);
    return { id, hash, accepted: entry.accepted === true };
  });
}

/**
 * The ids of declined items, sorted and each once, so the same answers make the same plan whatever
 * order the person gave them in
 */
export function declinedIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return bad(`declined must be a list of at most ${MAX_ITEMS} item ids`);
  const ids = value.map((entry: unknown, i) => text(entry, `declined[${i}]`, 2048));
  return [...new Set(ids)].sort();
}

/** The accepted items as the engine takes them: id to the hash the person saw */
export const acceptedMap = (list: readonly HarnessConsent[]): Map<string, string> => new Map(list.filter((c) => c.accepted).map((c) => [c.id, c.hash]));

/** `POST /projects/:id/harnesses/plan`'s body as the engine's request, and the answers it is planned with */
export function planRequest(raw: unknown): { request: EngineRequest; resolutions: HarnessResolution[]; declined: string[] } {
  if (!isRecord(raw)) return bad('the body must be an object');
  const op = raw.op;
  if (typeof op !== 'string' || !(OPS as readonly string[]).includes(op)) return bad(`op must be one of ${OPS.join(', ')}`);
  const answers = resolutions(raw.resolutions);
  const declined = declinedIds(raw.declined);
  const p = params(raw.params);
  if (op === 'apply') {
    const request: EngineRequest = { op, harness: harnessId(raw.harness) };
    const v = version(raw.version, 'version');
    const t = target(raw.target);
    if (v !== undefined) request.version = v;
    if (t !== undefined) request.target = t;
    if (p !== undefined) request.params = p;
    return { request, resolutions: answers, declined };
  }
  if (op === 'update') {
    const request: EngineRequest = { op };
    if (raw.harness !== undefined) request.harness = harnessId(raw.harness);
    const v = version(raw.version, 'version');
    if (v !== undefined) {
      if (request.harness === undefined) bad('version needs the harness it is a version of');
      request.to = v;
    }
    if (p !== undefined) request.params = p;
    const adopt = flag(raw.adopt, 'adopt');
    if (adopt !== undefined) request.adopt = adopt;
    return { request, resolutions: answers, declined };
  }
  const request: EngineRequest = { op: 'remove', harness: harnessId(raw.harness) };
  const t = target(raw.target);
  if (t !== undefined) request.target = t;
  const seeds = flag(raw.seeds, 'seeds');
  if (seeds !== undefined) request.seeds = seeds;
  return { request, resolutions: answers, declined };
}

export function executeRequest(raw: unknown): { planHash: string; consents: HarnessConsent[]; resolutions: HarnessResolution[] | undefined; declined: string[] | undefined } {
  if (!isRecord(raw)) return bad('the body must be an object');
  const planHash = text(raw.planHash, 'planHash', 100);
  return {
    planHash,
    consents: consents(raw.consents),
    resolutions: raw.resolutions === undefined ? undefined : resolutions(raw.resolutions),
    declined: raw.declined === undefined ? undefined : declinedIds(raw.declined),
  };
}

export function starterRequest(raw: unknown): { harness: string; version?: string; path: string; params?: Record<string, string | number | boolean>; consents: HarnessConsent[]; planHash?: string } {
  if (!isRecord(raw)) return bad('the body must be an object');
  const path = text(raw.path, 'path', 4096);
  if (!path.startsWith('/') || path.split('/').some((segment) => segment === '..') || path.includes('\0')) bad('path must be an absolute path');
  const out: ReturnType<typeof starterRequest> = { harness: harnessId(raw.harness), path, consents: consents(raw.consents) };
  const v = version(raw.version, 'version');
  if (v !== undefined) out.version = v;
  const p = params(raw.params);
  if (p !== undefined) out.params = p;
  const planHash = optionalText(raw.planHash, 'planHash');
  if (planHash !== undefined) out.planHash = planHash;
  return out;
}
