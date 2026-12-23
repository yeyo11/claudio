import type { Metadata } from 'next';
import { guideLocales, readGuide } from '@/content/guides.ts';
import { alternates, dictionary, type Locale, localePath, OG_LOCALES, SITE_URL } from '@/i18n/index.ts';
import { route, type RouteKey, routeShape } from '@/shell/routes.ts';

/** The Open Graph picture of a language, written at build time by app/og/<locale>.png */
export const ogImagePath = (locale: Locale) => `/og/${locale}.png`;
export const OG_SIZE = { width: 1200, height: 630 } as const;

/** A page's title and description as the dictionary (or, for a guide, its front matter) gives them */
export function pageText(locale: Locale, key: RouteKey, slug?: string): { title: string; description: string } {
  const t = dictionary(locale);
  if (key === 'guide' && slug) {
    const guide = readGuide(locale, slug);
    return { title: guide.title, description: guide.description };
  }
  const { dict } = route(key);
  if (dict === 'meta') return { title: t.meta.title, description: t.meta.description };
  return { title: t.pages[dict].title, description: t.pages[dict].lead };
}

/**
 * Everything a page tells search engines and link previews: its title and description, its
 * canonical address, the same page in every language it is written in (with `x-default`), and the
 * Open Graph and Twitter cards with the language's picture. Every page's metadata comes from here,
 * so the hreflang sets the tests check are built by one function.
 */
export function metadata(locale: Locale, key: RouteKey, slug?: string): Metadata {
  const t = dictionary(locale);
  const { title, description } = pageText(locale, key, slug);
  const fullTitle = key === 'home' ? title : `${title} · Claudio`;
  const path = routeShape(key, slug);
  const locales = key === 'guide' && slug ? guideLocales(slug) : undefined;
  const links = alternates(locale, path, locales);
  const image = { url: ogImagePath(locale), ...OG_SIZE, alt: t.hero.title };
  return {
    metadataBase: new URL(SITE_URL),
    title: { absolute: fullTitle },
    description,
    alternates: links,
    icons: { icon: '/favicon.svg' },
    openGraph: {
      type: key === 'guide' ? 'article' : 'website',
      siteName: 'Claudio',
      title: fullTitle,
      description,
      url: links.canonical,
      locale: OG_LOCALES[locale],
      alternateLocale: (locales ?? (Object.keys(OG_LOCALES) as Locale[])).filter((l) => l !== locale).map((l) => OG_LOCALES[l]),
      images: [image],
    },
    twitter: { card: 'summary_large_image', title: fullTitle, description, images: [image] },
  };
}

/** The 404's metadata: a title, and kept out of every index */
export function notFoundMetadata(locale: Locale): Metadata {
  const t = dictionary(locale);
  return {
    metadataBase: new URL(SITE_URL),
    title: { absolute: `${t.pages.notFound.title} · Claudio` },
    description: t.pages.notFound.lead,
    icons: { icon: '/favicon.svg' },
    robots: { index: false, follow: true },
  };
}

/** A page's absolute address, for structured data */
export const absoluteUrl = (locale: Locale, key: RouteKey, slug?: string) => `${SITE_URL}${localePath(locale, routeShape(key, slug))}`;
