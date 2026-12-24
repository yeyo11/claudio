import { Toc } from '@/content/Toc.tsx';
import type { Heading } from '@/content/markdown.ts';
import { dictionary, type Locale } from '@/i18n/index.ts';
import { Page } from '@/shell/Page.tsx';
import { routePath } from '@/shell/routes.ts';
import { catalog, repoFileUrl } from './catalog.ts';
import { guidesCopy } from './copy.ts';
import { Community } from './Community.tsx';
import { discussionsOn, loadDiscussions } from './discussions.ts';
import './guides.css';

/**
 * The repository's own lessons on running agents, each with the reason it holds, the guide that
 * shows how and the document it comes from; then the community, from GitHub Discussions as the
 * build last read them.
 */
export async function BestPracticesPage({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const copy = guidesCopy(locale).bestPractices;
  const titles = new Map(catalog(locale).map((g) => [g.slug, g.title]));
  const discussions = await loadDiscussions();
  const linkDiscussions = await discussionsOn();
  const headings: Heading[] = [...copy.practices.map((p) => ({ id: p.id, text: p.title, depth: 2 as const })), { id: 'community', text: copy.community.title, depth: 2 }];
  return (
    <Page locale={locale} route="bestPractices">
      <div className="guide">
        <aside className="guide-aside">
          <Toc headings={headings} title={t.shell.toc} />
        </aside>
        <div className="guide-main">
          <div className="prose practices">
            {copy.practices.map((p) => {
              const guideTitle = titles.get(p.guideSlug);
              if (!guideTitle) throw new Error(`best practice ${p.id} points at the guide ${p.guideSlug}, which ${locale} does not have`);
              return (
                <section key={p.id} className="practice" aria-labelledby={p.id}>
                  <h2 id={p.id}>{p.title}</h2>
                  <p>{p.body}</p>
                  <p>
                    <strong>{copy.why}</strong> {p.why}
                  </p>
                  <p className="practice-links">
                    <span>
                      {copy.guide}{' '}
                      <a href={routePath('guide', locale, p.guideSlug)} className="link">
                        {guideTitle}
                      </a>
                    </span>
                    <span>
                      {copy.source}{' '}
                      {p.sources.map((source, i) => (
                        <span key={source}>
                          {i > 0 && ', '}
                          <a href={repoFileUrl(source)} className="link" rel="noopener">
                            <code>{source}</code>
                          </a>
                        </span>
                      ))}
                    </span>
                  </p>
                </section>
              );
            })}
            <Community locale={locale} result={discussions} linkDiscussions={linkDiscussions} />
          </div>
        </div>
      </div>
    </Page>
  );
}
