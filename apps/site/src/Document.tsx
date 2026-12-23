import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '@claudio/ui/styles/tokens.css';
import './styles/site.css';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { alternates, dictionary, type Locale, SITE_URL } from './i18n/index.ts';

/** What every page of a language shares: the `lang`, the theme and the fonts */
export function Document({ locale, children }: { locale: Locale; children: ReactNode }) {
  return (
    // Dark is the site's theme unless the reader chooses the light one
    <html lang={locale} data-theme="dark">
      <body>{children}</body>
    </html>
  );
}

export function homeMetadata(locale: Locale): Metadata {
  const t = dictionary(locale);
  return {
    metadataBase: new URL(SITE_URL),
    title: t.meta.title,
    description: t.meta.description,
    alternates: alternates(locale),
    icons: { icon: '/favicon.svg' },
    openGraph: { title: t.meta.title, description: t.meta.description, locale: locale === 'es' ? 'es_ES' : 'en_GB', type: 'website' },
  };
}
