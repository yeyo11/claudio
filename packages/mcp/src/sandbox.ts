import { QuickJS, type JSValueHandle } from 'quickjs-wasi';
import { errorMessage } from '@claudio/shared';

/** What one run may spend. Every run gets a WebAssembly instance of its own, dropped when it ends */
export interface SandboxLimits {
  /** Wall time for the whole run: the program's CPU and its waits on the API alike */
  timeoutMs: number;
  /** What the QuickJS runtime may allocate; past it the program ends, and the guest cannot catch it */
  memoryBytes: number;
  /** Native stack QuickJS may use: deep recursion ends the program, not the instance */
  stackBytes: number;
  /** `api.get` calls one run may make */
  maxCalls: number;
}

/** The host's side of `api.get`: the JSON text handed to the guest, or a thrown message the guest receives */
export type SandboxGet = (path: string, queryJson: string) => Promise<string>;

export type SandboxFailure = 'timeout' | 'memory' | 'program' | 'result';

export class SandboxError extends Error {
  constructor(
    message: string,
    readonly kind: SandboxFailure,
  ) {
    super(message);
  }
}

let compiled: Promise<WebAssembly.Module> | null = null;

/** Compiled once per process and instantiated per run: compiling the 620 KB binary is the slow part */
function quickjsModule(): Promise<WebAssembly.Module> {
  compiled ??= import('./quickjs-wasm.ts').then(({ default: bytes }) => WebAssembly.compile(bytes));
  return compiled;
}

/**
 * The WASI shim writes the guest's stdout and stderr to the process's own, and this process's
 * stdout is the JSON-RPC stream to the CLI: every write is swallowed, and reported as written so
 * the guest does not retry it.
 */
function silentWasi(memory: WebAssembly.Memory): Record<string, (fd: number, iovs: number, count: number, written: number) => number> {
  return {
    fd_write(_fd, iovs, count, written) {
      const view = new DataView(memory.buffer);
      let total = 0;
      for (let i = 0; i < count; i++) total += view.getUint32(iovs + i * 8 + 4, true);
      view.setUint32(written, total, true);
      return 0;
    },
  };
}

/**
 * The guest's whole surface is `api.get(path, query)`. Only strings cross the boundary: the path and
 * the query go out as text, the answer comes back as JSON text the guest parses itself, and what the
 * program returns is stringified inside the guest, so its getters and `toJSON` run under its limits.
 * No host object or function but `__claudio_get` ever reaches it.
 */
function program(code: string): string {
  return [
    '"use strict";',
    'const api = Object.freeze({ get: async (path, query) => JSON.parse(await __claudio_get(String(path), JSON.stringify(query === undefined ? {} : query))) });',
    '(async () => {',
    code,
    '})().then((value) => JSON.stringify(value === undefined ? null : value));',
  ].join('\n');
}

function classify(message: string, late: boolean): SandboxError {
  if (late || /interrupted/i.test(message)) return new SandboxError('the program ran out of time', 'timeout');
  if (/out of memory/i.test(message)) return new SandboxError('the program ran out of memory', 'memory');
  if (/stack overflow/i.test(message)) return new SandboxError('the program recursed too deep (stack overflow)', 'program');
  return new SandboxError(message, 'program');
}

/** A guest error as one line, its name and message: never a host stack */
function guestError(vm: QuickJS, handle: JSValueHandle): string {
  const dumped: unknown = vm.dump(handle);
  if (dumped instanceof Error) return `${dumped.name}: ${dumped.message}`;
  return typeof dumped === 'string' ? dumped : (JSON.stringify(dumped) ?? 'the program failed');
}

/**
 * Runs a model's program in QuickJS compiled to WebAssembly (never `node:vm`, which is no boundary)
 * and answers the JSON value it returned. Throws a `SandboxError` when the program fails, runs out
 * of time or memory, or returns what is not JSON.
 */
export async function runSandboxed(code: string, get: SandboxGet, limits: SandboxLimits): Promise<unknown> {
  const deadline = Date.now() + limits.timeoutMs;
  const late = (): boolean => Date.now() > deadline;
  const vm = await QuickJS.create({
    wasm: await quickjsModule(),
    memoryLimit: limits.memoryBytes,
    maxStackSize: limits.stackBytes,
    // Called on bytecode and on the regex engine's backtracking, so a loop or a runaway pattern stops too
    interruptHandler: late,
    wasi: silentWasi,
  });
  let closed = false;
  // An error raised by a job that ran after an await (memory, time) surfaces here, not in the program's promise
  let failFatal: (err: SandboxError) => void = () => {};
  const fatal = new Promise<never>((_, reject) => (failFatal = reject));
  // It may fail before the race below observes it: an unobserved rejection would end the process
  fatal.catch(() => {});
  let timer: NodeJS.Timeout | undefined;
  try {
    let calls = 0;
    // One request at a time, in the order the program made them, however many it awaits together
    let queue: Promise<void> = Promise.resolve();
    const drain = (): void => {
      try {
        vm.executePendingJobs();
      } catch (err) {
        failFatal(classify(errorMessage(err), late()));
      }
    };
    const fn = vm.newFunction('__claudio_get', (...args: JSValueHandle[]) => {
      const deferred = vm.newPromise();
      const path = args[0]?.isString ? args[0].toString() : '';
      const query = args[1]?.isString ? args[1].toString() : '{}';
      const call = ++calls;
      queue = queue
        .then(async () => {
          if (call > limits.maxCalls) throw new Error(`api.get may be called at most ${String(limits.maxCalls)} times in one run`);
          const text = await get(path, query);
          if (!closed) deferred.resolve(vm.newString(text));
        })
        .catch((err: unknown) => {
          if (!closed) deferred.reject(vm.newError(new Error(errorMessage(err))));
        })
        .then(() => {
          if (!closed) drain();
        });
      return deferred.handle;
    });
    vm.setProp(vm.global, '__claudio_get', fn);
    fn.dispose();

    let promise: JSValueHandle;
    try {
      promise = vm.evalCode(program(code), 'run_query.js');
    } catch (err) {
      throw classify(errorMessage(err), late());
    }
    drain();
    // An interrupt does not end a wait on the API: the host's own deadline does
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SandboxError('the program ran out of time', 'timeout')), Math.max(0, deadline - Date.now()));
    });
    const outcome = await Promise.race([vm.resolvePromise(promise), fatal, expired]);
    if ('error' in outcome) throw classify(guestError(vm, outcome.error), false);
    const text = outcome.value.isString ? outcome.value.toString() : null;
    if (text === null) throw new SandboxError('the program returned what is not JSON', 'result');
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new SandboxError('the program returned what is not JSON', 'result');
    }
  } catch (err) {
    if (err instanceof SandboxError) throw err;
    throw classify(errorMessage(err), late());
  } finally {
    clearTimeout(timer);
    closed = true;
    // Whatever happened in it, the instance and every byte it allocated go with it
    vm.dispose();
  }
}
