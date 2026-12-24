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
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceFactsPlugin } from '../../../packages/telemetry/scripts/source-facts.mjs';
import { checkBundle, formatProblems } from '../../../scripts/bundle-guard.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
// `--outdir <dir>` bundles somewhere else than dist/: the local `ci-checks` gate bundles into a scratch
// directory, since the e2e runner beside it in the same push runs dist/guard.mjs
const outAt = process.argv.indexOf('--outdir');
const outdir = outAt >= 0 ? resolve(process.argv[outAt + 1] ?? '') : join(root, 'dist');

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

// A package whose `main` is a UMD build is resolved to its ES module build (its `module` field) instead.
// The UMD factory takes `require` as a parameter, which esbuild cannot follow, so its relative requires
// stayed for run time and failed where the bundle ships alone: 0.24.0's harness engine could not load,
// "Cannot find module './impl/format'" (docs/decisions/test-the-bundle.md). Only the packages listed:
// `mainFields: ['module', 'main']` would also swap tsyringe's and two xterm addons' builds.
// scripts/bundle-guard.mjs, run below, fails the bundle when another such package comes in.
const ESM_OF_UMD = ['jsonc-parser'];
const esmOfUmd = {
  name: 'esm-of-umd',
  setup(b) {
    const filter = new RegExp(`^(${ESM_OF_UMD.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`);
    b.onResolve({ filter }, async (args) => {
      // The copy the importer would get, so two versions in the tree stay two
      const manifest = await b.resolve(`${args.path}/package.json`, { kind: args.kind, resolveDir: args.resolveDir });
      if (manifest.errors.length > 0) return { errors: manifest.errors };
      const entry = JSON.parse(readFileSync(manifest.path, 'utf8')).module;
      if (typeof entry !== 'string') return { errors: [{ text: `${args.path} has no \`module\` field any more: take it out of ESM_OF_UMD in apps/api/scripts/bundle.mjs` }] };
      return { path: join(dirname(manifest.path), entry) };
    });
  },
};

// The harness engine (@yeyo11/harnessed) reads its JSON Schemas from the package's schema/ directory,
// two levels above its module (`new URL('../../schema/…', import.meta.url)`), which is no file beside
// a bundle. The three schemas are put in the module's text instead, and `schemaUrl`, which nothing in
// Claudio calls, answers a data: URL of the same schema rather than a path that does not exist.
const inlineHarnessedSchemas = {
  name: 'inline-harnessed-schemas',
  setup(b) {
    b.onLoad({ filter: /[\\/]@yeyo11[\\/]harnessed[\\/]dist[\\/]format[\\/]schemas\.js$/ }, (args) => {
      const source = readFileSync(args.path, 'utf8');
      const read = "readFileSync(schemaUrl(name), 'utf8')";
      const url = 'new URL(`../../schema/${name}.schema.json`, import.meta.url)';
      if (!source.includes(read) || !source.includes(url)) {
        return { errors: [{ text: `the harness engine no longer reads its schemas as ${read} from ${url}: look at ${args.path} again and change inline-harnessed-schemas in apps/api/scripts/bundle.mjs` }] };
      }
      const dir = join(dirname(args.path), '..', '..', 'schema');
      const schemas = Object.fromEntries(
        readdirSync(dir)
          .filter((file) => file.endsWith('.schema.json'))
          .map((file) => [file.slice(0, -'.schema.json'.length), readFileSync(join(dir, file), 'utf8')]),
      );
      const contents =
        `const __harnessedSchemas = ${JSON.stringify(schemas)};\n` +
        source
          .replace(read, '__harnessedSchemas[name]')
          .replace(url, 'new URL(`data:application/json,${encodeURIComponent(__harnessedSchemas[name] ?? "")}`)');
      return { contents, loader: 'js', resolveDir: dirname(args.path) };
    });
  },
};

// What a release build writes into the bundle about its error reports (packages/core/src/telemetry-build.ts).
// Names of their own, so a developer's CLAUDIO_TELEMETRY_DSN, which the server reads at run time, is not
// baked into what they build. Without them the bundle has no DSN and sends nothing.
const telemetryDefines = Object.fromEntries(
  [
    ['__CLAUDIO_TELEMETRY_DSN__', process.env.CLAUDIO_BUILD_TELEMETRY_DSN],
    ['__CLAUDIO_TELEMETRY_ENVIRONMENT__', process.env.CLAUDIO_BUILD_TELEMETRY_ENVIRONMENT],
    ['__CLAUDIO_TELEMETRY_SHA__', process.env.CLAUDIO_BUILD_TELEMETRY_SHA],
  ]
    .filter(([, value]) => value)
    .map(([name, value]) => [name, JSON.stringify(value)]),
);

await build({
  define: telemetryDefines,
  // For the error tracker only: scripts/sentry-sourcemaps.mjs takes them out before anything ships
  sourcemap: process.env.CLAUDIO_SOURCEMAPS ? 'external' : false,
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
  // sourceFactsPlugin: the wording error reports are checked against (packages/telemetry), read from
  // the source being bundled
  plugins: [inlineQuickjsWasm, esmOfUmd, inlineHarnessedSchemas, sourceFactsPlugin()],
  outdir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Some CJS dependencies call require(); ESM output has none, so provide one
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: 'info',
});

// Nothing in the bundles may reach for a file beside a module it was built from (scripts/bundle-guard.mjs)
{
  const { files, problems } = checkBundle(outdir);
  if (problems.length > 0) {
    console.error(`\nThe bundles reach for ${String(problems.length)} file(s) they do not ship:\n${formatProblems(problems)}`);
    process.exit(1);
  }
  console.log(`bundle-guard: ${String(files.length)} bundle(s) reach for nothing outside their directory`);
}

// What ships of node-pty is package.json, lib/ and the Linux x64 prebuild (172 KiB), copied with pnpm's
// symlinks dereferenced. Node's resolution from terminal-host.mjs finds it in dist/node_modules, and
// the Docker image and electron-builder both copy that folder as it is. The pinned beta carries the
// binary, so nothing compiles (docs/plans/terminal.md, "Facts from t0").
const ptyRoot = dirname(createRequire(`${root}../../packages/core/package.json`).resolve('node-pty/package.json'));
const staged = join(outdir, 'node_modules', 'node-pty');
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
const meshStaged = join(outdir, 'mesh');
rmSync(meshStaged, { recursive: true, force: true });
if (meshBin) {
  mkdirSync(meshStaged, { recursive: true });
  copyFileSync(meshBin, join(meshStaged, 'claudio-mesh'));
  chmodSync(join(meshStaged, 'claudio-mesh'), 0o755);
  console.log(`staged the mesh daemon from ${meshBin}`);
} else {
  console.log('no mesh daemon to stage: set CLAUDIO_MESH_BIN, or `cargo build --profile dist` in crates/claudio-mesh');
}
