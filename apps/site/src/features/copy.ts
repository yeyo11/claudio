import { features as en, type FeaturesCopy } from '@/i18n/features.en.ts';
import { features as es } from '@/i18n/features.es.ts';
import type { Locale } from '@/i18n/index.ts';
import { type ClipId, clip } from '@/media/manifest.ts';
import { routePath } from '@/shell/routes.ts';
import type { ChapterData, ChapterLink } from './Chapters.tsx';
import { THEME_CLIPS, THEME_IDS, THEME_PAGES, type ThemeId } from './themes.ts';

const COPY: Record<Locale, FeaturesCopy> = { en, es };

export const featuresCopy = (locale: Locale): FeaturesCopy => COPY[locale];

/** What a recording shows, in words, in a language */
export function clipAlt(id: ClipId, locale: Locale): string {
  const alts: Partial<Record<ClipId, string>> = COPY[locale].clips;
  return alts[id] ?? '';
}

/** A recording and its words, or nothing when it has not been recorded in this language */
export function clipFor(id: ClipId | undefined, locale: Locale): Pick<ChapterData, 'clip' | 'alt'> {
  const found = id ? clip(id, locale) : undefined;
  return found && id ? { clip: found, alt: clipAlt(id, locale) } : {};
}

function themeLinks(theme: ThemeId, locale: Locale): ChapterLink[] {
  const t = COPY[locale].links;
  const page = THEME_PAGES[theme];
  if (page === 'api') {
    return [
      { href: routePath('api', locale), label: t.api },
      { href: routePath('openai', locale), label: t.openai },
    ];
  }
  return page ? [{ href: routePath(page, locale), label: t[page] }] : [];
}

/** Every theme of the features page as a chapter, in the page's order */
export function themeChapters(locale: Locale): ChapterData[] {
  const t = COPY[locale];
  return THEME_IDS.map((id) => ({
    id,
    ...t.themes[id],
    ...clipFor(THEME_CLIPS[id], locale),
    links: themeLinks(id, locale),
  }));
}
