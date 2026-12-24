import { notFoundMetadata } from '@/seo/metadata.ts';
import { NotFound } from '@/shell/NotFound.tsx';

// Built as es/404/index.html and moved to es/404.html after the build (src/lib/after-build.mjs):
// Cloudflare Pages answers a missing address with the nearest 404.html up its path
export const metadata = notFoundMetadata('es');
export default function Page() { return <NotFound locale="es" />; }
