import { en, type Dictionary } from './en.ts';
import { es } from './es.ts';

export const LOCALES = ['en', 'es'] as const;
export type Locale = (typeof LOCALES)[number];

/** English lives at the root; every other language under its own prefix. */
export const DEFAULT_LOCALE: Locale = 'en';
export const SITE_URL = 'https://claudio.josegarrido.dev';
export const REPO_URL = 'https://github.com/yeyo11/claudio';

const dictionaries: Record<Locale, Dictionary> = { en, es };

export const dictionary = (locale: Locale): Dictionary => dictionaries[locale];

export const isLocale = (value: string): value is Locale => (LOCALES as readonly string[]).includes(value);

/** The address of a page in a language: `path` starts and ends with a slash. */
export const localePath = (locale: Locale, path = '/'): string => (locale === DEFAULT_LOCALE ? path : `/${locale}${path}`);

/** The language-free shape of an address (`/es/guides/` → `/guides/`), always with its trailing slash. */
export function unlocalizedPath(pathname: string): { locale: Locale; path: string } {
  const withSlash = pathname.endsWith('/') ? pathname : `${pathname}/`;
  for (const locale of LOCALES) {
    if (locale === DEFAULT_LOCALE) continue;
    if (withSlash.startsWith(`/${locale}/`)) return { locale, path: withSlash.slice(locale.length + 1) };
  }
  return { locale: DEFAULT_LOCALE, path: withSlash };
}

/**
 * The `alternates` of a page: itself and every language it exists in, plus the fallback, as Google
 * asks. `locales` narrows the set for a page that is not written in every language (a guide), so
 * no hreflang ever points at a missing page; the fallback is the default language's page when there
 * is one, and the page's own otherwise.
 */
export function alternates(locale: Locale, path = '/', locales: readonly Locale[] = LOCALES) {
  const languages: Record<string, string> = {};
  for (const l of locales) languages[l] = `${SITE_URL}${localePath(l, path)}`;
  const fallback = locales.includes(DEFAULT_LOCALE) ? DEFAULT_LOCALE : locale;
  languages['x-default'] = `${SITE_URL}${localePath(fallback, path)}`;
  return { canonical: `${SITE_URL}${localePath(locale, path)}`, languages };
}

export const LANGUAGE_NAMES: Record<Locale, string> = { en: 'English', es: 'Español' };

/** Open Graph's locale for each language: the variant its copy is written in */
export const OG_LOCALES: Record<Locale, string> = { en: 'en_GB', es: 'es_ES' };

export type { Dictionary };
