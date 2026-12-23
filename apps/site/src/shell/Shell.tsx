import type { ReactNode } from 'react';
import { dictionary, type Locale } from '@/i18n/index.ts';
import { Footer } from './Footer.tsx';
import { TopBar } from './TopBar.tsx';

/**
 * The frame of every page in a language: the skip link, the top bar, the page and the footer.
 * The root layout of each language wraps its pages in it, so a page renders only its own content.
 */
export function Shell({ locale, children, languagePaths }: { locale: Locale; children: ReactNode; languagePaths?: Record<Locale, string> }) {
  const t = dictionary(locale);
  return (
    <>
      <a className="skip" href="#main">
        {t.nav.skip}
      </a>
      <TopBar locale={locale} languagePaths={languagePaths} />
      <main id="main">{children}</main>
      <Footer locale={locale} />
    </>
  );
}
