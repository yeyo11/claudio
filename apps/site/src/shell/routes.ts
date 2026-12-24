import { type Dictionary, LOCALES, type Locale, localePath } from '@/i18n/index.ts';

/**
 * Every page of the site, once. The navigation, the sitemap, the metadata and the tests all read
 * this list, so a page added here is linked, indexed and checked in every language, and a page
 * missing from a language fails the build's tests instead of shipping a broken hreflang.
 *
 * Paths are the same in every language under its prefix (`/install/`, `/es/install/`), which is
 * what lets the language switch be a plain link to the same page.
 */
export type PageKey = keyof Dictionary['pages'];
export type RouteKey = 'home' | Exclude<PageKey, 'notFound'> | 'guide';

export interface RouteDef {
  key: RouteKey;
  /** The page's address in the default language; `[slug]` marks the one dynamic segment */
  path: string;
  /** The entry of the dictionary's `pages` holding its title and lead (the home has `meta`) */
  dict: PageKey | 'meta';
  /** The page above it, for breadcrumbs */
  parent?: RouteKey;
}

export interface Route extends RouteDef {
  /** The address in each language */
  paths: Record<Locale, string>;
}

const DEFS: RouteDef[] = [
  { key: 'home', path: '/', dict: 'meta' },
  { key: 'features', path: '/features/', dict: 'features', parent: 'home' },
  { key: 'people', path: '/features/people/', dict: 'people', parent: 'features' },
  { key: 'harnesses', path: '/features/harnesses/', dict: 'harnesses', parent: 'features' },
  { key: 'install', path: '/install/', dict: 'install', parent: 'home' },
  { key: 'api', path: '/api/', dict: 'api', parent: 'home' },
  { key: 'openai', path: '/api/openai/', dict: 'openai', parent: 'api' },
  { key: 'guides', path: '/guides/', dict: 'guides', parent: 'home' },
  // A guide's title comes from its own front matter; `guides` is the fallback
  { key: 'guide', path: '/guides/[slug]/', dict: 'guides', parent: 'guides' },
  { key: 'bestPractices', path: '/best-practices/', dict: 'bestPractices', parent: 'home' },
  { key: 'changelog', path: '/changelog/', dict: 'changelog', parent: 'home' },
];

export const ROUTES: Route[] = DEFS.map((def) => ({
  ...def,
  paths: Object.fromEntries(LOCALES.map((l) => [l, localePath(l, def.path)])) as Record<Locale, string>,
}));

/** The 404 in each language: a file, as Cloudflare Pages looks for the nearest `404.html` */
export const NOT_FOUND_PATHS: Record<Locale, string> = Object.fromEntries(LOCALES.map((l) => [l, localePath(l, '/404.html')])) as Record<Locale, string>;

export function route(key: RouteKey): Route {
  const found = ROUTES.find((r) => r.key === key);
  if (!found) throw new Error(`no route is named ${key}`);
  return found;
}

/** The language-free path of a route, with its slug filled in */
export function routeShape(key: RouteKey, slug?: string): string {
  const { path } = route(key);
  if (!path.includes('[slug]')) return path;
  if (!slug) throw new Error(`the route ${key} needs a slug`);
  return path.replace('[slug]', slug);
}

/** Where a route is in a language */
export const routePath = (key: RouteKey, locale: Locale, slug?: string): string => localePath(locale, routeShape(key, slug));

/** The sections of the top bar, in order. GitHub follows them as an outside link. */
export const TOP_NAV: RouteKey[] = ['features', 'api', 'guides', 'changelog'];

/** Every page the footer and the phone menu list */
export const SITE_NAV: RouteKey[] = ['features', 'people', 'harnesses', 'install', 'api', 'openai', 'guides', 'bestPractices', 'changelog'];

/** A route's name in the navigation: its page title, or the top bar's shorter word where it has one */
export function routeLabel(t: Dictionary, key: RouteKey): string {
  if (key === 'home') return t.shell.breadcrumbHome;
  const nav = t.nav as Record<string, string>;
  if (key in nav && key !== 'install') return nav[key] ?? key;
  const { dict } = route(key);
  return dict === 'meta' ? t.shell.breadcrumbHome : t.pages[dict].title;
}
