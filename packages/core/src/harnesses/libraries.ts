import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord, type HarnessLibrary, type HarnessLibraryInput } from '@claudio/shared';
import { writeAtomic } from '../config/files.ts';
import { HarnessError } from './errors.ts';

export const HARNESS_LIBRARIES_FILE = 'harness-libraries.json';
export const PUBLIC_LIBRARY_URL = 'https://github.com/yeyo11/harnessed-library';
export const PUBLIC_NAMESPACE = 'public';
export const DEFAULT_WAIT_DAYS = 7;
export const MAX_WAIT_DAYS = 365;
export const MAX_LIBRARIES = 20;
const MAX_URL = 2048;

/** What a fresh install reads: the public library and nothing else (docs/plans/harnesses.md §8) */
export const DEFAULT_LIBRARIES: readonly HarnessLibrary[] = [
  { url: PUBLIC_LIBRARY_URL, namespace: PUBLIC_NAMESPACE, name: 'harnessed-library', waitDays: DEFAULT_WAIT_DAYS, public: true },
];

/** One address, however it was written: case of the host, a trailing slash or `.git` do not make a second library */
export function libraryKey(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const scheme = /^([a-z][a-z0-9+.-]*:\/\/)([^/]*)(.*)$/i.exec(trimmed);
  return scheme ? `${scheme[1]?.toLowerCase()}${scheme[2]?.toLowerCase()}${scheme[3]}` : trimmed;
}

export const isPublicLibrary = (url: string): boolean => libraryKey(url) === libraryKey(PUBLIC_LIBRARY_URL);

/**
 * The person's input, checked before anything is fetched. The engine checks the address again (and
 * fetches it with the person's own git); this only keeps out what must never reach a `git` argv: a
 * leading `-` would be read as an option, a remote helper (`ext::`) runs a program, and control
 * characters or spaces are no address at all.
 */
export function parseLibraryInputs(raw: unknown): HarnessLibraryInput[] {
  if (!isRecord(raw) || !Array.isArray(raw.libraries)) throw new HarnessError('invalid', 'libraries must be a list');
  if (raw.libraries.length > MAX_LIBRARIES) throw new HarnessError('invalid', `at most ${MAX_LIBRARIES} libraries`);
  const seen = new Set<string>();
  return raw.libraries.map((entry: unknown, i: number) => {
    if (!isRecord(entry)) throw new HarnessError('invalid', `libraries[${i}] must be an object`);
    const { url, waitDays } = entry;
    if (typeof url !== 'string' || url.trim() === '') throw new HarnessError('invalid', `libraries[${i}].url must be the address of a git repository`);
    const address = url.trim();
    // eslint-disable-next-line no-control-regex
    if (address.length > MAX_URL || address.startsWith('-') || /^[a-z0-9+.-]+::/i.test(address) || /[\s\u0000-\u001f\u007f]/.test(address)) {
      throw new HarnessError('invalid', `libraries[${i}].url is not an address git can fetch`);
    }
    const key = libraryKey(address);
    if (seen.has(key)) throw new HarnessError('invalid', `libraries[${i}].url is listed twice`);
    seen.add(key);
    if (waitDays !== undefined && (typeof waitDays !== 'number' || !Number.isInteger(waitDays) || waitDays < 0 || waitDays > MAX_WAIT_DAYS)) {
      throw new HarnessError('invalid', `libraries[${i}].waitDays must be a whole number from 0 to ${MAX_WAIT_DAYS}`);
    }
    return waitDays === undefined ? { url: address } : { url: address, waitDays };
  });
}

function parseStored(raw: unknown): HarnessLibrary[] | null {
  if (!isRecord(raw) || !Array.isArray(raw.libraries)) return null;
  const out: HarnessLibrary[] = [];
  for (const entry of raw.libraries) {
    if (!isRecord(entry)) return null;
    const { url, namespace, name, waitDays } = entry;
    if (typeof url !== 'string' || typeof namespace !== 'string' || typeof waitDays !== 'number') return null;
    out.push({ url, namespace, name: typeof name === 'string' ? name : namespace, waitDays, public: isPublicLibrary(url) });
  }
  return out;
}

/**
 * `harness-libraries.json` in the data dir: a settings-shaped document, so a JSON file and not rows
 * (CONTRIBUTING, "Persistence"). Writes are chained, so two saves never interleave.
 */
export class HarnessLibraryStore {
  private readonly file: string;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.file = join(dataDir, HARNESS_LIBRARIES_FILE);
  }

  /** What is configured; a document that is missing reads as the public library alone, one that does not parse too */
  async list(): Promise<HarnessLibrary[]> {
    if (!existsSync(this.file)) return structuredClone([...DEFAULT_LIBRARIES]);
    try {
      return parseStored(JSON.parse(await readFile(this.file, 'utf8'))) ?? structuredClone([...DEFAULT_LIBRARIES]);
    } catch {
      return structuredClone([...DEFAULT_LIBRARIES]);
    }
  }

  /**
   * Replaces the list. A library already configured keeps the namespace it was added with; a new
   * one is fetched (`inspect`) to learn it, and two libraries may not share one.
   */
  replace(raw: unknown, inspect: (url: string) => Promise<{ namespace: string; name: string }>): Promise<HarnessLibrary[]> {
    let inputs: HarnessLibraryInput[];
    try {
      inputs = parseLibraryInputs(raw);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const job = this.writing.then(async () => {
      const current = new Map((await this.list()).map((library) => [libraryKey(library.url), library]));
      const next: HarnessLibrary[] = [];
      for (const input of inputs) {
        const known = current.get(libraryKey(input.url));
        const waitDays = input.waitDays ?? known?.waitDays ?? DEFAULT_WAIT_DAYS;
        if (known) {
          next.push({ ...known, waitDays });
          continue;
        }
        const { namespace, name } = await inspect(input.url);
        if (namespace === PUBLIC_NAMESPACE && !isPublicLibrary(input.url)) {
          throw new HarnessError('invalid', `${input.url} claims the namespace "public", which only ${PUBLIC_LIBRARY_URL} may use`);
        }
        next.push({ url: input.url, namespace, name, waitDays, public: isPublicLibrary(input.url) });
      }
      const namespaces = new Map<string, string>();
      for (const library of next) {
        const clash = namespaces.get(library.namespace);
        if (clash !== undefined) throw new HarnessError('invalid', `${clash} and ${library.url} both use the namespace "${library.namespace}"; keep one of them`);
        namespaces.set(library.namespace, library.url);
      }
      const stored = { libraries: next.map(({ url, namespace, name, waitDays }) => ({ url, namespace, name, waitDays })) };
      await writeAtomic(this.file, `${JSON.stringify(stored, null, 2)}\n`);
      return next;
    });
    this.writing = job.catch(() => undefined);
    return job;
  }
}
