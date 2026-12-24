import { readGuide } from '@/content/guides.ts';
import { Markdown } from '@/content/Markdown.tsx';
import { Toc } from '@/content/Toc.tsx';
import { dictionary, type Locale } from '@/i18n/index.ts';
import { metadata } from '@/seo/metadata.ts';
import { Page } from '@/shell/Page.tsx';
import { routePath } from '@/shell/routes.ts';
import { catalog, editUrl, neighbours } from './catalog.ts';
import { formatDay, guidesCopy } from './copy.ts';
import './guides.css';

/**
 * A guide: its front matter as the title and lead, its sections beside it, its body drawn at build
 * time, then where to correct it and the guides before and after it in the index's order.
 */
export function GuidePage({ locale, slug }: { locale: Locale; slug: string }) {
  const t = dictionary(locale);
  const copy = guidesCopy(locale).guide;
  const guide = readGuide(locale, slug);
  const { previous, next } = neighbours(locale, slug);
  return (
    <Page locale={locale} route="guide" slug={slug} title={guide.title} lead={guide.description}>
      <div className="guide">
        <aside className="guide-aside">
          <Toc headings={guide.headings} title={t.shell.toc} />
          <p className="guide-updated">
            {t.shell.updated} <time dateTime={guide.updated}>{formatDay(guide.updated, locale)}</time>
          </p>
        </aside>
        <div className="guide-main">
          <Markdown doc={guide.doc} labels={{ copy: t.hero.copy, copied: t.hero.copied, failed: t.hero.copyFailed, copyCode: t.shell.copyCode }} />
          <footer className="guide-foot">
            <a href={editUrl(locale, slug)} className="link guide-edit" rel="noopener">
              {copy.edit}
            </a>
            {(previous ?? next) && (
              <nav className="guide-pager" aria-label={copy.pager}>
                {previous && (
                  <a href={routePath('guide', locale, previous.slug)} rel="prev" data-dir="previous">
                    <span className="guide-pager-dir">{copy.previous}</span>
                    <span className="guide-pager-title">{previous.title}</span>
                  </a>
                )}
                {next && (
                  <a href={routePath('guide', locale, next.slug)} rel="next" data-dir="next">
                    <span className="guide-pager-dir">{copy.next}</span>
                    <span className="guide-pager-title">{next.title}</span>
                  </a>
                )}
              </nav>
            )}
          </footer>
        </div>
      </div>
    </Page>
  );
}

/** The guides a language has, as the dynamic route's static params */
export const guideParams = (locale: Locale) => catalog(locale).map((g) => ({ slug: g.slug }));

export const guideMetadata = (locale: Locale, slug: string) => metadata(locale, 'guide', slug);
