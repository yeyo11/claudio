import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { bootGuardScript, bootStrings, injectBootGuard } from './scripts/boot-guard.ts';
import { buildServiceWorker } from './scripts/sw-shell.ts';

// release-please bumps every package.json together, and the root one is where the build reads it
const VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

const API_TARGET = process.env.VITE_API_TARGET ?? 'http://localhost:8797';

/** Files of `public/` the shell needs; the icons are not among them, the platform fetches those. */
const STATIC_SHELL = ['/favicon.svg', '/manifest.webmanifest'];

/**
 * Fills in the service worker's asset list after the bundle is written.
 *
 * What index.html asks for before it can paint — the entry module, its preloaded chunks, the
 * stylesheet — is exactly the app shell, so the list is read back from the built page rather than
 * guessed from the chunk graph. The fonts are added by extension: nothing in the HTML references
 * them, the stylesheet does, and a shell that repaints in a fallback font is not a cold start.
 */
function serviceWorkerShell(): Plugin {
  let dist = '';
  let publicDir = '';
  return {
    name: 'claudio:service-worker-shell',
    apply: 'build',
    configResolved(config) {
      dist = resolve(config.root, config.build.outDir);
      publicDir = config.publicDir;
    },
    // closeBundle, not writeBundle: Vite copies public/ over dist/ as part of writing the bundle,
    // and this has to be the last word on dist/sw.js rather than the copy of the placeholder.
    closeBundle() {
      const html = readFileSync(resolve(dist, 'index.html'), 'utf8');
      const referenced = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].flatMap(([, path]) => (path ? [path] : []));
      const fonts = readdirSync(resolve(dist, 'assets'))
        .filter((name) => name.endsWith('.woff2'))
        .map((name) => `/assets/${name}`);
      const worker = buildServiceWorker(readFileSync(resolve(publicDir, 'sw.js'), 'utf8'), ['/index.html', ...STATIC_SHELL, ...referenced, ...fonts], html);
      writeFileSync(resolve(dist, 'sw.js'), worker);
    },
  };
}

/**
 * Puts the boot guard into index.html's head, in `pnpm dev` too: a page whose module graph failed
 * to load reloads once instead of staying blank (boot-guard.js says why).
 */
function bootGuard(): Plugin {
  let root = '';
  return {
    name: 'claudio:boot-guard',
    configResolved(config) {
      root = config.root;
    },
    transformIndexHtml: {
      // Before Vite adds the module script and its preloads, so the guard is the first script there
      order: 'pre',
      handler: (html) => injectBootGuard(html, bootGuardScript(readFileSync(resolve(root, 'boot-guard.js'), 'utf8'), bootStrings(root))),
    },
  };
}

export default defineConfig({
  plugins: [react(), bootGuard(), serviceWorkerShell()],
  // Compared with the version the server puts in every `stream.hello` (src/lib/reload.ts)
  define: { __CLAUDIO_VERSION__: JSON.stringify(VERSION) },
  // One instance of each stateful library across the app and the packages it imports: two React
  // Query caches or two i18next instances would each be silently empty for half the screens.
  resolve: { dedupe: ['react', 'react-dom', 'i18next', 'react-i18next', '@tanstack/react-query', 'react-router-dom', 'motion'] },
  server: {
    port: 5181,
    strictPort: true,
    proxy: {
      // The OpenAPI document is served by the API
      '/openapi.json': { target: API_TARGET, changeOrigin: true },
      // The terminal's WebSocket. Its own entry, before `/api`, because the API checks the Origin
      // against the Host: `changeOrigin: true` would hand it `localhost:8797` beside the page's
      // `localhost:5181` and refuse every socket. Without `ws: true` the upgrade hangs.
      // `xfwd` tells the API who is really asking: without it every device on the LAN reached the
      // API as the dev server on loopback and passed for this machine (apps/api/src/security.ts,
      // `forwardingOf`, believes the headers only when the client is on loopback too).
      '^/api/terminals/[^/]+/socket': { target: API_TARGET, ws: true, changeOrigin: false, xfwd: true },
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
        // X-Forwarded-For / -Host: the real client and the page's own authority, for the same reason
        xfwd: true,
        // SSE: long-lived responses must never time out or be buffered/transformed.
        timeout: 0,
        proxyTimeout: 0,
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            if (String(proxyRes.headers['content-type'] ?? '').includes('text/event-stream')) {
              proxyRes.headers['cache-control'] = 'no-cache, no-transform';
              proxyRes.headers['x-accel-buffering'] = 'no';
            }
          });
        },
      },
    },
  },
  build: {
    outDir: 'dist',
    // For the error tracker only, with no comment pointing at them: scripts/sentry-sourcemaps.mjs
    // takes them out before anything ships (docs/plans/telemetry.md)
    sourcemap: process.env.CLAUDIO_SOURCEMAPS ? 'hidden' : false,
    // CodeMirror lives in its own lazy chunk (~220 kB gzip); it is only fetched by editor screens
    chunkSizeWarningLimit: 700,
  },
});
