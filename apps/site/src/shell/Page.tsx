import type { ReactNode } from 'react';
import type { Locale } from '@/i18n/index.ts';
import { breadcrumbs, JsonLd } from '@/seo/jsonld.tsx';
import { pageText } from '@/seo/metadata.ts';
import type { RouteKey } from './routes.ts';

interface PageProps {
  locale: Locale;
  /** Which page this is, for its breadcrumbs and its default title and lead */
  route: Exclude<RouteKey, 'home'>;
  /** A guide's address within /guides/ */
  slug?: string;
  /** The H1; the dictionary's (or the guide's) title when left out */
  title?: string;
  /** The line under it; the dictionary's lead when left out, none when empty */
  lead?: string;
  children?: ReactNode;
}

/**
 * An inner page: its title and lead, the breadcrumbs search engines read, and its content. The
 * fast, sober pages of the site all start here, so they share one measure and one heading scale.
 */
export function Page({ locale, route, slug, title, lead, children }: PageProps) {
  const text = pageText(locale, route, slug);
  const shownLead = lead ?? text.description;
  return (
    <article className="page">
      <JsonLd data={breadcrumbs(locale, route, slug)} />
      <header className="page-head">
        <h1>{title ?? text.title}</h1>
        {shownLead && <p className="page-lead">{shownLead}</p>}
      </header>
      {children}
    </article>
  );
}
