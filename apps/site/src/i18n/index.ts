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

/** The address of a page in a language: `path` starts and ends with a slash. */
export const localePath = (locale: Locale, path = '/'): string => (locale === DEFAULT_LOCALE ? path : `/${locale}${path}`);

/** The `alternates` of a page: itself and every other language, plus the fallback, as Google asks. */
export function alternates(locale: Locale, path = '/') {
  const languages: Record<string, string> = { 'x-default': `${SITE_URL}${localePath(DEFAULT_LOCALE, path)}` };
  for (const l of LOCALES) languages[l] = `${SITE_URL}${localePath(l, path)}`;
  return { canonical: `${SITE_URL}${localePath(locale, path)}`, languages };
}

export const LANGUAGE_NAMES: Record<Locale, string> = { en: 'English', es: 'Español' };

export type { Dictionary };
