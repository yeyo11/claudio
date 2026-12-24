import { api as en } from '@/i18n/api.en.ts';
import { api as es } from '@/i18n/api.es.ts';
import type { Locale } from '@/i18n/index.ts';

/** The API pages' copy in a language */
export const apiCopy = (locale: Locale) => ({ en, es })[locale];
