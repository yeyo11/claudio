import { guides as en, type GuidesCopy } from '@/i18n/guides.en.ts';
import { guides as es } from '@/i18n/guides.es.ts';
import type { Locale } from '@/i18n/index.ts';

const copies: Record<Locale, GuidesCopy> = { en, es };

export const guidesCopy = (locale: Locale): GuidesCopy => copies[locale];

/** The reader's language as Intl knows it: the variant the copy is written in */
export const intlLocale = (locale: Locale) => (locale === 'es' ? 'es-ES' : 'en-GB');

/** A day in the reader's language, as a guide's "Updated" line writes it */
export const formatDay = (iso: string, locale: Locale) =>
  new Intl.DateTimeFormat(intlLocale(locale), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso));

/** `{name}` placeholders filled in */
export const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
