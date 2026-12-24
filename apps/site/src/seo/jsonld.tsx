import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dictionary, type Locale, REPO_URL } from '@/i18n/index.ts';
import { route, type RouteKey, routeLabel } from '@/shell/routes.ts';
import { absoluteUrl, pageText } from './metadata.ts';

type Thing = Record<string, unknown>;

/** Structured data as a script tag; `<` is escaped so no text can close the tag */
export function JsonLd({ data }: { data: Thing }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, '\\u003c') }} />;
}

/** The released version, from the root manifest release-please bumps */
function version(): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(process.cwd(), '..', '..', 'package.json'), 'utf8')) as { version?: string };
    return manifest.version;
  } catch {
    return undefined;
  }
}

/** The home's description of Claudio as a program */
export function softwareApplication(locale: Locale): Thing {
  const t = dictionary(locale);
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Claudio',
    description: t.meta.description,
    url: absoluteUrl(locale, 'home'),
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Linux',
    softwareVersion: version(),
    license: `${REPO_URL}/blob/main/LICENSE`,
    sameAs: [REPO_URL],
    inLanguage: locale,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  };
}

/** Where an inner page sits: the home, the sections above it, then the page itself */
export function breadcrumbs(locale: Locale, key: RouteKey, slug?: string): Thing {
  const t = dictionary(locale);
  const trail: { name: string; item: string }[] = [];
  let current: RouteKey | undefined = route(key).parent;
  while (current) {
    trail.unshift({ name: routeLabel(t, current), item: absoluteUrl(locale, current) });
    current = route(current).parent;
  }
  trail.push({ name: pageText(locale, key, slug).title, item: absoluteUrl(locale, key, slug) });
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((crumb, i) => ({ '@type': 'ListItem', position: i + 1, name: crumb.name, item: crumb.item })),
  };
}
