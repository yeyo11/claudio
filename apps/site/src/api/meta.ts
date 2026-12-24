import type { Metadata } from 'next';
import { alternates, dictionary, type Locale, localePath, SITE_URL } from '@/i18n/index.ts';
import { metadata } from '@/seo/metadata.ts';
import { routeLabel } from '@/shell/routes.ts';
import { apiTag, tagPath } from './spec.ts';

const tagTitle = (locale: Locale, slug: string) => `${apiTag(slug).name} · ${dictionary(locale).pages.api.title}`;

/**
 * A tag's page as search engines and link previews see it. The shell's helper knows the routes of
 * src/shell/routes.ts; a tag is one level below /api/, so its title, description and addresses are
 * the API reference's with the tag's own put in their place.
 */
export function tagMetadata(locale: Locale, slug: string): Metadata {
  const base = metadata(locale, 'api');
  const tag = apiTag(slug);
  const title = `${tagTitle(locale, slug)} · Claudio`;
  const description = tag.description ?? dictionary(locale).pages.api.lead;
  const links = alternates(locale, tagPath(slug));
  return {
    ...base,
    title: { absolute: title },
    description,
    alternates: links,
    openGraph: { ...base.openGraph, title, description, url: links.canonical },
    twitter: { ...base.twitter, title, description },
  };
}

/** Home, the reference, then the tag: the breadcrumbs of a tag's page */
export function tagBreadcrumbs(locale: Locale, slug: string) {
  const t = dictionary(locale);
  const trail = [
    { name: routeLabel(t, 'home'), item: `${SITE_URL}${localePath(locale, '/')}` },
    { name: t.pages.api.title, item: `${SITE_URL}${localePath(locale, '/api/')}` },
    { name: apiTag(slug).name, item: `${SITE_URL}${localePath(locale, tagPath(slug))}` },
  ];
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((crumb, i) => ({ '@type': 'ListItem', position: i + 1, name: crumb.name, item: crumb.item })),
  };
}
