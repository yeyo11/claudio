import type { Locale } from '@/i18n/index.ts';
import { changelog as en } from '@/i18n/changelog.en.ts';
import { changelog as es } from '@/i18n/changelog.es.ts';

export type ChangelogText = typeof en;

const texts: Record<Locale, ChangelogText> = { en, es };
export const changelogText = (locale: Locale): ChangelogText => texts[locale];
