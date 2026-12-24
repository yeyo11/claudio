#!/usr/bin/env node
// What `next build` cannot write by itself, run right after it (the package's `build` script).
//
// Cloudflare Pages answers a missing address with the nearest `404.html` up its path. Next writes the
// English one (app/global-not-found.tsx) as out/404.html, but with trailing slashes on it writes the
// Spanish page as out/es/404/index.html: move it to out/es/404.html, so /es/anything-missing gets
// the Spanish page, and /es/404/ is no address of its own.
import { existsSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'out');
const NOT_FOUND_LOCALES = ['es'];

if (!existsSync(join(OUT, '404.html'))) {
  console.error('after-build: out/404.html is missing: app/global-not-found.tsx did not build');
  process.exit(1);
}
for (const locale of NOT_FOUND_LOCALES) {
  const dir = join(OUT, locale, '404');
  const page = join(dir, 'index.html');
  if (!existsSync(page)) {
    console.error(`after-build: ${page} is missing: app/(${locale})/${locale}/404/page.tsx did not build`);
    process.exit(1);
  }
  renameSync(page, join(OUT, locale, '404.html'));
  rmSync(dir, { recursive: true, force: true });
}
// Next also writes the English 404 as pages of their own; the one at out/404.html is the one served
for (const dir of ['404', '_not-found']) rmSync(join(OUT, dir), { recursive: true, force: true });
console.log(`after-build: ${NOT_FOUND_LOCALES.map((l) => `out/${l}/404.html`).join(', ')} in place`);
