import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '@claudio/ui/styles/tokens.css';
import './styles/site.css';
import type { ReactNode } from 'react';
import type { Locale } from './i18n/index.ts';
import { THEME_SCRIPT } from './shell/theme.ts';

/** What every page of a language shares: the `lang`, the theme and the fonts */
export function Document({ locale, children }: { locale: Locale; children: ReactNode }) {
  return (
    // Dark is the site's theme unless the reader chooses another. The inline script applies a
    // stored choice before the first paint, which is why React must not mind the attribute changing
    <html lang={locale} data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
