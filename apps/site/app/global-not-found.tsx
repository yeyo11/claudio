import { Document } from '@/Document.tsx';
import { LOCALES, type Locale, localePath } from '@/i18n/index.ts';
import { notFoundMetadata } from '@/seo/metadata.ts';
import { NotFound } from '@/shell/NotFound.tsx';
import { Shell } from '@/shell/Shell.tsx';

// Each language has its own root layout, so no layout can frame a 404 for the whole site: this one
// is out/404.html, the English one; the Spanish one is app/(es)/es/404
export const metadata = notFoundMetadata('en');

/** A missing page's translation is the other language's home */
const homes = Object.fromEntries(LOCALES.map((l) => [l, localePath(l)])) as Record<Locale, string>;

export default function GlobalNotFound() {
  return (
    <Document locale="en">
      <Shell locale="en" languagePaths={homes}>
        <NotFound locale="en" />
      </Shell>
    </Document>
  );
}
