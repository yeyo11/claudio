import { listGuides, readGuide } from '@/content/guides.ts';
import { Markdown } from '@/content/Markdown.tsx';
import { Toc } from '@/content/Toc.tsx';
import { dictionary, type Locale } from '@/i18n/index.ts';
import { metadata } from '@/seo/metadata.ts';
import { Page } from '@/shell/Page.tsx';

/** A guide's day in the reader's language */
const day = (iso: string, locale: Locale) =>
  new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

/**
 * Stand-in for task `guides`'s guide page (apps/site/src/guides/), and the Markdown pipeline at work:
 * the guide's front matter as its title and lead, a table of contents from its headings, and its
 * body drawn at build time.
 */
export function GuidePage({ locale, slug }: { locale: Locale; slug: string }) {
  const t = dictionary(locale);
  const guide = readGuide(locale, slug);
  return (
    <Page locale={locale} route="guide" slug={slug} title={guide.title} lead={guide.description}>
      <div className="guide">
        <aside className="guide-aside">
          <Toc headings={guide.headings} title={t.shell.toc} />
          <p className="guide-updated">
            {t.shell.updated} <time dateTime={guide.updated}>{day(guide.updated, locale)}</time>
          </p>
        </aside>
        <Markdown doc={guide.doc} labels={{ copy: t.hero.copy, copied: t.hero.copied, failed: t.hero.copyFailed, copyCode: t.shell.copyCode }} />
      </div>
    </Page>
  );
}

/** The guides a language has, as the dynamic route's static params */
export const guideParams = (locale: Locale) => listGuides(locale).map((g) => ({ slug: g.slug }));

export const guideMetadata = (locale: Locale, slug: string) => metadata(locale, 'guide', slug);
