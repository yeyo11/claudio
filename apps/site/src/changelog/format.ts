import type { Locale } from '@/i18n/index.ts';

/** Kept apart from the copy so the client-side filters can format a count without carrying both languages */

/** `{name}` placeholders filled from `values` */
export const fill = (template: string, values: Record<string, string | number>): string => template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));

export interface Plural {
  one: string;
  other: string;
}

const intlLocale = (locale: Locale) => (locale === 'es' ? 'es-ES' : 'en-GB');

/** A count with its noun, in the language's plural form */
export function count(locale: Locale, forms: Plural, n: number): string {
  const form = new Intl.PluralRules(intlLocale(locale)).select(n) === 'one' ? forms.one : forms.other;
  return fill(form, { n });
}

/** A release's day in the reader's language, from the ISO day the changelog carries */
export const longDay = (iso: string, locale: Locale) => new Intl.DateTimeFormat(intlLocale(locale), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

/** The same without the year, for a week's label inside a year's chart */
export const shortDay = (iso: string, locale: Locale) => new Intl.DateTimeFormat(intlLocale(locale), { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
