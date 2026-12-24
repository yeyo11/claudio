import type { MetadataRoute } from 'next';
import { apiTagPaths } from '@/api/spec.ts';
import { guideLocales, listGuides } from '@/content/guides.ts';
import { alternates, LOCALES, type Locale } from '@/i18n/index.ts';
import { ROUTES, routeShape } from '@/shell/routes.ts';

export const dynamic = 'force-static';

/** Every page in every language, each with the same page in the others, as out/sitemap.xml */
export default function sitemap(): MetadataRoute.Sitemap {
  const entries: MetadataRoute.Sitemap = [];
  const add = (path: string, locales: readonly Locale[], lastModified?: string) => {
    for (const locale of locales) {
      const links = alternates(locale, path, locales);
      entries.push({ url: links.canonical, alternates: { languages: links.languages }, ...(lastModified ? { lastModified } : {}) });
    }
  };
  for (const r of ROUTES) {
    if (r.key !== 'guide') {
      add(r.path, LOCALES);
      continue;
    }
    const slugs = new Set(LOCALES.flatMap((l) => listGuides(l).map((g) => g.slug)));
    for (const slug of slugs) {
      const locales = guideLocales(slug);
      const updated = listGuides(locales[0] ?? 'en').find((g) => g.slug === slug)?.updated;
      add(routeShape('guide', slug), locales, updated);
    }
  }
  for (const path of apiTagPaths()) add(path, LOCALES);
  return entries;
}
