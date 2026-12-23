// Compiles the API into self-contained ESM files under dist/, one per entrypoint:
//   server.mjs  the child process the desktop app spawns (src/standalone.ts)
//   api.mjs     the long-lived service the container starts (src/index.ts)
//   mcp.mjs     the MCP server a chat's CLI starts (packages/mcp/src/main.ts)
//   guard.mjs  the guard program, the hook the CLI runs before each tool call (packages/core/src/guards/main.ts)
//   launcher.mjs  what the container starts: it runs api.mjs from /app or a verified update (packages/core/src/launcher/main.ts)
//   terminal-host.mjs  the process the server forks for the person's terminals (packages/core/src/terminals/host/main.ts)
//   cli.mjs     `claudio login` and `claudio status`, the operator's command over the API (src/cli/main.ts)
// Only node: builtins stay external (node:sqlite among them), so no file needs node_modules, a source
// tree or a transpiler beside it. The exception is the one native module Claudio ships, staged beside
// the bundles below: node-pty, which only terminal-host.mjs loads.
import { build } from 'esbuild';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceFactsPlugin } from '../../../packages/telemetry/scripts/source-facts.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

// run_query's sandbox (packages/mcp/src/sandbox.ts) instantiates QuickJS from these bytes. The module
// that reads them from the package is replaced by the bytes themselves, so mcp.mjs stays one file in
// the desktop app, the image and an update overlay, with nothing to stage beside it.
const quickjsWasm = createRequire(`${root}../../packages/mcp/package.json`).resolve('quickjs-wasi/quickjs.wasm');
const inlineQuickjsWasm = {
  name: 'inline-quickjs-wasm',
  setup(b) {
    b.onResolve({ filter: /(^|[\\/])quickjs-wasm\.ts$/ }, () => ({ path: quickjsWasm, namespace: 'quickjs-wasm' }));
    b.onLoad({ filter: /.*/, namespace: 'quickjs-wasm' }, () => ({ contents: readFileSync(quickjsWasm), loader: 'binary' }));
  },
};

await build({
  // Both outputs repeat the code they share on purpose: splitting would emit a chunk beside them,
  // and each one ships alone (electron-builder copies server.mjs, the image copies api.mjs).
  // mcp.mjs is Claudio's own MCP server (packages/mcp): the CLI starts it as a child of a chat, so it is a
  // file of its own and not part of the API.
  entryPoints: {
    server: `${root}src/standalone.ts`,
    api: `${root}src/index.ts`,
    mcp: `${root}../../packages/mcp/src/main.ts`,
    'terminal-host': `${root}../../packages/core/src/terminals/host/main.ts`,
    // The PreToolUse hook the CLI runs per tool call (packages/core/src/guards/main.ts): it ships alone and read-only
    guard: `${root}../../packages/core/src/guards/main.ts`,
    // The container's launcher (packages/core/src/launcher/main.ts): root-owned in the image like the guard, never part of an update
    launcher: `${root}../../packages/core/src/launcher/main.ts`,
    // `claudio`, the operator's command (src/cli/main.ts): the headless image links it as /usr/local/bin/claudio
    cli: `${root}src/cli/main.ts`,
  },
  external: ['node-pty'],
  // The wording error reports are checked against (packages/telemetry), read from the source being bundled
  plugins: [inlineQuickjsWasm, sourceFactsPlugin()],
  outdir: `${root}dist`,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Some CJS dependencies call require(); ESM output has none, so provide one
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: 'info',
});

// What ships of node-pty is package.json, lib/ and the Linux x64 prebuild (172 KiB), copied with pnpm's
// symlinks dereferenced. Node's resolution from terminal-host.mjs finds it in dist/node_modules, and
// the Docker image and electron-builder both copy that folder as it is. The pinned beta carries the
// binary, so nothing compiles (docs/plans/terminal.md, "Facts from t0").
const ptyRoot = dirname(createRequire(`${root}../../packages/core/package.json`).resolve('node-pty/package.json'));
const staged = join(root, 'dist', 'node_modules', 'node-pty');
rmSync(staged, { recursive: true, force: true });
mkdirSync(join(staged, 'prebuilds'), { recursive: true });
for (const entry of ['package.json', 'lib']) cpSync(realpathSync(join(ptyRoot, entry)), join(staged, entry), { recursive: true, dereference: true });
cpSync(realpathSync(join(ptyRoot, 'prebuilds', 'linux-x64')), join(staged, 'prebuilds', 'linux-x64'), { recursive: true, dereference: true });

// The mesh daemon (crates/claudio-mesh, docs/mesh-daemon.md), staged as dist/mesh/claudio-mesh when a build
// of it exists, and shipped from there like node-pty: electron-builder copies the folder to <resources>/mesh,
// the image's Dockerfile copies the binary its `mesh` stage compiled into it, and the server bundle (the whole
// of dist) carries it, so an in-app update brings the daemon that matches its core. The core finds it beside
// the bundle (packages/core/src/mesh/supervisor.ts, `packagedMeshBinaries`). Taken from CLAUDIO_MESH_BIN (the
// release's artifact) or the crate's own `dist` build; with neither the folder stays absent and the desktop
// package carries no mesh, which the release workflow refuses (desktop.yml).
const meshBin = [process.env.CLAUDIO_MESH_BIN, join(root, '../../crates/claudio-mesh/target/dist/claudio-mesh')].find((path) => path && existsSync(path));
const meshStaged = join(root, 'dist', 'mesh');
rmSync(meshStaged, { recursive: true, force: true });
if (meshBin) {
  mkdirSync(meshStaged, { recursive: true });
  copyFileSync(meshBin, join(meshStaged, 'claudio-mesh'));
  chmodSync(join(meshStaged, 'claudio-mesh'), 0o755);
  console.log(`staged the mesh daemon from ${meshBin}`);
} else {
  console.log('no mesh daemon to stage: set CLAUDIO_MESH_BIN, or `cargo build --profile dist` in crates/claudio-mesh');
}
