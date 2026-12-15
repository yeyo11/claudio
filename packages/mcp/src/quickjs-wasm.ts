import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

/**
 * The bytes of QuickJS compiled to WebAssembly, for `run_query`'s sandbox. From source they are read
 * from the package; the API's bundle (apps/api/scripts/bundle.mjs) replaces this module with the
 * bytes themselves, so `mcp.mjs` needs no file beside it in the desktop app, the image or an update.
 */
const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(readFileSync(createRequire(import.meta.url).resolve('quickjs-wasi/quickjs.wasm')));
export default bytes;
