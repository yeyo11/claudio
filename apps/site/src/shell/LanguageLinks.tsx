'use client';

import { usePathname } from 'next/navigation';
import { LANGUAGE_NAMES, LOCALES, type Locale, localePath, unlocalizedPath } from '@/i18n/index.ts';

/**
 * The same page in each language, as plain links rendered into the HTML at build time: no redirect
 * and no script decides the language for the reader. Every page has the same path under each
 * language's prefix, so the address being rendered says where its translation is; `paths` overrides
 * that for a page that is not at its own address (the 404).
 */
export function LanguageLinks({ locale, label, paths, className = 'lang' }: { locale: Locale; label: string; paths?: Record<Locale, string>; className?: string }) {
  const pathname = usePathname() ?? '/';
  const { path } = unlocalizedPath(pathname);
  // The Spanish 404 is built at /es/404/ and served for any missing address: its translation is the home
  const target = path === '/404/' ? '/' : path;
  return (
    <div className={className} role="group" aria-label={label}>
      {/* The name says the language and keeps the code on screen, so voice control finds the link by what it shows */}
      {LOCALES.map((l) => (
        <a key={l} href={paths?.[l] ?? localePath(l, target)} hrefLang={l} lang={l} aria-current={l === locale ? 'true' : undefined} aria-label={`${LANGUAGE_NAMES[l]}, ${l.toUpperCase()}`}>
          {l.toUpperCase()}
        </a>
      ))}
    </div>
  );
}
